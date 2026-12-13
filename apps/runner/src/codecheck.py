"""Finds imports in a KojyAI project that nothing installed provides.

Run by the runner for check_code, in a copy of the project, with the bot's
own virtualenv and user:
    python codecheck.py

Prints one line per missing top-level module:
    MISSING <module>|<file>:<line>

With --load (run by the supervisor after every install), each package that
is found is also imported for real, and one that fails to import prints:
    BROKEN <module>|<file>:<line>|<error>
That catches a package that is installed but can't load, for example because
another package pinned an old version of a library it needs.

Imports of the bot's own files that point at nothing (`from core.dbb import x`
with no core/dbb.py), and `load_extension("cogs.x")` with no cogs/x.py, print:
    NOLOCAL <module>|<file>:<line>

Without --load only the code is read (ast); nothing is imported or run. Skipped: the
standard library, the project's own modules and packages, relative imports,
and imports inside `try: ... except ImportError` (optional dependencies).
"""

from __future__ import annotations

import ast
import importlib.util
import os
import re
import sys

SKIP_DIRS = {".git", "node_modules", "__pycache__", "venv", ".venv", "data", "env"}
OPTIONAL = {"ImportError", "ModuleNotFoundError", "Exception", "BaseException"}


def local_modules(root: str) -> set[str]:
    names = set()
    for entry in os.listdir(root):
        if entry.endswith(".py"):
            names.add(entry[:-3])
        elif os.path.isdir(os.path.join(root, entry)) and not entry.startswith("."):
            names.add(entry)
    return names


def handles_import_errors(node: ast.Try) -> bool:
    for h in node.handlers:
        if h.type is None:
            return True
        types = h.type.elts if isinstance(h.type, ast.Tuple) else [h.type]
        for t in types:
            name = t.id if isinstance(t, ast.Name) else t.attr if isinstance(t, ast.Attribute) else ""
            if name in OPTIONAL:
                return True
    return False


def imports(tree: ast.AST):
    """(module, line) for every import outside an ImportError guard."""
    def walk(node, guarded):
        if isinstance(node, ast.Try) and handles_import_errors(node):
            for child in node.body:
                yield from walk(child, True)
            for part in (node.handlers, node.orelse, node.finalbody):
                for child in part:
                    yield from walk(child, guarded)
            return
        if not guarded:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    yield alias.name.split(".")[0], node.lineno
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                yield node.module.split(".")[0], node.lineno
        for child in ast.iter_child_nodes(node):
            yield from walk(child, guarded)

    yield from walk(tree, False)


def own_imports(tree: ast.AST):
    """(module, level, line) for every import outside an ImportError guard, full dotted names."""
    def walk(node, guarded):
        if isinstance(node, ast.Try) and handles_import_errors(node):
            for child in node.body:
                yield from walk(child, True)
            for part in (node.handlers, node.orelse, node.finalbody):
                for child in part:
                    yield from walk(child, guarded)
            return
        if not guarded:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    yield alias.name, 0, node.lineno
            elif isinstance(node, ast.ImportFrom) and node.module:
                yield node.module, node.level, node.lineno
        for child in ast.iter_child_nodes(node):
            yield from walk(child, guarded)

    yield from walk(tree, False)


def resolves(base: str, parts: list[str]) -> bool:
    """Whether a dotted module of the bot's own exists under `base` (never a false alarm: unsure means yes)."""
    cur = base
    for part in parts:
        if os.path.isdir(os.path.join(cur, part)):
            cur = os.path.join(cur, part)
            continue
        if os.path.isfile(os.path.join(cur, part + ".py")):
            return True
        init = os.path.join(cur, "__init__.py")
        try:
            with open(init, encoding="utf-8") as f:
                if re.search(r"\b" + re.escape(part) + r"\b", f.read()):
                    return True  # maybe set up by the package itself
        except OSError:
            pass
        return False
    return True


LOAD_EXTENSION = re.compile(r"""load_extension\(\s*["']([\w.]+)["']""")


def load_error(module: str) -> str | None:
    """Imports a package; the error in one line, or None when it loads."""
    try:
        importlib.import_module(module)
    except BaseException as e:  # noqa: BLE001 - a package can raise anything, even SystemExit
        if isinstance(e, KeyboardInterrupt):
            raise
        text = f"{type(e).__name__}: {e}".replace("\n", " ").replace("|", "/")
        return text[:300]
    return None


def main() -> None:
    load = "--load" in sys.argv[1:]
    root = os.getcwd()
    sys.path.insert(0, root)
    local = local_modules(root)
    stdlib = set(getattr(sys, "stdlib_module_names", ())) | set(sys.builtin_module_names)
    seen = set()
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        for name in files:
            if not name.endswith(".py"):
                continue
            path = os.path.join(folder, name)
            rel = os.path.relpath(path, root)
            try:
                with open(path, encoding="utf-8") as f:
                    tree = ast.parse(f.read(), rel)
            except (SyntaxError, UnicodeDecodeError, OSError):
                continue  # compileall reports these
            here = local_modules(folder)
            for module, level, line in own_imports(tree):
                parts = module.split(".")
                if level == 0 and parts[0] in local and parts[0] != "__future__":
                    ok = resolves(root, parts)
                elif level > 0:
                    base = folder
                    for _ in range(level - 1):
                        base = os.path.dirname(base)
                    ok = resolves(base, parts)
                else:
                    continue
                if not ok:
                    print(f"NOLOCAL {'.' * level}{module}|{rel}:{line}", flush=True)
            try:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
            except OSError:
                text = ""
            for m in LOAD_EXTENSION.finditer(text):
                ext = m.group(1)
                if ext.split(".")[0] in local and not resolves(root, ext.split(".")):
                    print(f"NOLOCAL {ext}|{rel}:{text.count(chr(10), 0, m.start()) + 1}", flush=True)
            for module, line in imports(tree):
                if module in seen or module in stdlib or module in local or module in here or module == "__future__":
                    continue
                try:
                    found = importlib.util.find_spec(module) is not None
                except (ImportError, ValueError):
                    found = False
                seen.add(module)
                if not found:
                    print(f"MISSING {module}|{rel}:{line}", flush=True)
                elif load:
                    error = load_error(module)
                    if error:
                        print(f"BROKEN {module}|{rel}:{line}|{error}", flush=True)


if __name__ == "__main__":
    main()
