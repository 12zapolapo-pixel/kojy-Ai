"""Kojy's code intelligence: reads Python with the ast module (nothing runs) or
inspects an installed library's real API.

  codeintel.py outline <file>      classes, functions and methods with line ranges and signatures
  codeintel.py symbol <name>       where a name is defined and where it is used, in every .py file under .
  codeintel.py inspect <target>    the API of a module, class or function (imports it: run in the bot's venv)
  codeintel.py metrics [path]      per-function complexity/length/nesting, duplicated code, code nothing uses (JSON)
  codeintel.py rename <old> <new> [folder]   every use of a name renamed (code only, never strings or comments), as JSON
  codeintel.py commands [folder]   every command the bot answers (Discord slash/prefix/hybrid, Highrise chat, Telegram), as JSON

Plain text out, one finding per line, so the model can read it directly.
OWNERSHIP: apps/runner/src
"""

import ast
import inspect
import io
import json
import keyword
import re
import tokenize
import importlib
import os
import sys

SKIP_DIRS = {"venv", ".venv", "data", "node_modules", "__pycache__", ".git", "site-packages"}
MAX_FILES = 400
MAX_LINES = 160


def py_files(root="."):
    n = 0
    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        for f in sorted(files):
            if f.endswith(".py"):
                p = os.path.join(base, f)
                try:
                    if os.path.getsize(p) > 400_000:
                        continue
                except OSError:
                    continue
                yield os.path.relpath(p, root)
                n += 1
                if n >= MAX_FILES:
                    return


def parse(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
        return ast.parse(text, filename=path), text.split("\n")
    except SyntaxError as e:
        return e, []
    except OSError as e:
        return e, []


def signature(node):
    try:
        args = ast.unparse(node.args)
    except Exception:
        args = "..."
    ret = ""
    if getattr(node, "returns", None) is not None:
        try:
            ret = " -> " + ast.unparse(node.returns)
        except Exception:
            pass
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    return f"{prefix} {node.name}({args}){ret}"


def first_doc(node):
    doc = ast.get_docstring(node)
    return doc.strip().split("\n")[0][:100] if doc else ""


def decorators(node):
    out = []
    for d in getattr(node, "decorator_list", []):
        try:
            out.append("@" + ast.unparse(d)[:60])
        except Exception:
            pass
    return out


def outline(path):
    tree, _ = parse(path)
    if isinstance(tree, Exception):
        print(f"Can't read {path}: {tree}")
        return
    lines = []

    def walk(body, indent):
        for node in body:
            if len(lines) >= MAX_LINES:
                return
            if isinstance(node, ast.ClassDef):
                bases = ", ".join(ast.unparse(b) for b in node.bases) if node.bases else ""
                doc = first_doc(node)
                lines.append(f"{'  ' * indent}{node.lineno}-{node.end_lineno} class {node.name}({bases}){'  # ' + doc if doc else ''}")
                walk(node.body, indent + 1)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                deco = " ".join(decorators(node))
                doc = first_doc(node)
                lines.append(f"{'  ' * indent}{node.lineno}-{node.end_lineno} {(deco + ' ') if deco else ''}{signature(node)}{'  # ' + doc if doc else ''}")
            elif indent == 0 and isinstance(node, (ast.Assign, ast.AnnAssign)):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                names = [t.id for t in targets if isinstance(t, ast.Name)]
                if names and all(n.isupper() or n[0].isupper() for n in names):
                    lines.append(f"{node.lineno} {', '.join(names)} = ...")
            elif indent == 0 and isinstance(node, (ast.Import, ast.ImportFrom)):
                continue

    walk(tree.body, 0)
    imports = []
    for node in tree.body:
        if isinstance(node, ast.Import):
            imports += [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            imports.append(f"{'.' * node.level}{node.module or ''}: {', '.join(a.name for a in node.names)}")
    total = getattr(tree.body[-1], "end_lineno", 0) if tree.body else 0
    print(f"{path} ({total} lines)")
    if imports:
        print("imports: " + " | ".join(imports)[:600])
    print("\n".join(lines) if lines else "(no classes or functions)")
    if len(lines) >= MAX_LINES:
        print("… more (read the file in parts)")


def symbol(name):
    defs, uses = [], []
    for rel in py_files():
        tree, src = parse(rel)
        if isinstance(tree, Exception):
            continue
        line = lambda n: src[n - 1].strip()[:140] if 0 < n <= len(src) else ""
        parents = {}
        for node in ast.walk(tree):
            for child in ast.iter_child_nodes(node):
                parents[child] = node
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == name:
                owner = parents.get(node)
                where = f" (in class {owner.name})" if isinstance(owner, ast.ClassDef) else ""
                what = signature(node) if not isinstance(node, ast.ClassDef) else f"class {node.name}"
                defs.append(f"{rel}:{node.lineno}-{node.end_lineno}: {what}{where}")
            elif isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                for t in targets:
                    for sub in ast.walk(t):
                        if (isinstance(sub, ast.Name) and sub.id == name) or (isinstance(sub, ast.Attribute) and sub.attr == name):
                            defs.append(f"{rel}:{node.lineno}: assigned: {line(node.lineno)}")
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                for a in node.names:
                    if (a.asname or a.name.split(".")[-1]) == name or a.name == name:
                        uses.append(f"{rel}:{node.lineno}: imported: {line(node.lineno)}")
            elif isinstance(node, ast.Name) and node.id == name and isinstance(node.ctx, ast.Load):
                uses.append(f"{rel}:{node.lineno}: {line(node.lineno)}")
            elif isinstance(node, ast.Attribute) and node.attr == name and isinstance(node.ctx, ast.Load):
                uses.append(f"{rel}:{node.lineno}: {line(node.lineno)}")
            elif isinstance(node, ast.keyword) and node.arg == name:
                uses.append(f"{rel}:{getattr(node, 'lineno', 0)}: keyword: {line(getattr(node, 'lineno', 0))}")
    defs = list(dict.fromkeys(defs))
    uses = list(dict.fromkeys(uses))
    print(f"Defined ({len(defs)}):")
    print("\n".join(defs[:40]) or "(nowhere in the project's code — maybe it comes from a library: inspect_package)")
    print(f"\nUsed ({len(uses)}):")
    print("\n".join(uses[:80]) or "(nowhere)")
    if len(uses) > 80:
        print(f"… {len(uses) - 80} more")


def describe(obj, name):
    try:
        sig = str(inspect.signature(obj))
    except (TypeError, ValueError):
        sig = ""
    doc = (inspect.getdoc(obj) or "").strip().split("\n")[0][:110]
    kind = "async def" if inspect.iscoroutinefunction(obj) else "class" if inspect.isclass(obj) else "def" if callable(obj) else type(obj).__name__
    return f"{kind} {name}{sig}{'  # ' + doc if doc else ''}"


def inspect_target(target):
    parts = target.split(".")
    obj, mod = None, None
    for i in range(len(parts), 0, -1):
        try:
            mod = importlib.import_module(".".join(parts[:i]))
            obj = mod
            for attr in parts[i:]:
                obj = getattr(obj, attr)
            break
        except ModuleNotFoundError as e:
            tried = ".".join(parts[:i])
            # The module exists but something it imports doesn't: say which.
            if e.name and e.name != tried and not tried.startswith(e.name + "."):
                print(f'Importing {tried} failed: it needs "{e.name}", which isn\'t installed (add its package to requirements.txt and run check_code)')
                return
            continue
        except AttributeError as e:
            print(f"{target}: {e}")
            if mod is not None:
                names = [n for n in dir(mod) if not n.startswith("_")]
                import difflib
                want = parts[-1].lower()
                close = list(dict.fromkeys(difflib.get_close_matches(parts[-1], names, 8, 0.6) + [n for n in names if want in n.lower() or n.lower() in want]))[:20]
                print(f"Names in {mod.__name__} like it: {', '.join(close) or '(none)'}")
            return
        except Exception as e:  # importing ran code that failed
            print(f"Importing {'.'.join(parts[:i])} failed: {type(e).__name__}: {e}")
            return
    if obj is None:
        print(f"No installed module named {parts[0]} (add its package to requirements.txt and run check_code)")
        return
    version = ""
    try:
        from importlib.metadata import version as v, packages_distributions
        dists = packages_distributions().get(parts[0], [])
        if dists:
            version = f" ({dists[0]} {v(dists[0])})"
    except Exception:
        pass
    print(f"{target}{version}")
    src = getattr(obj, "__file__", None) or (inspect.getsourcefile(obj) if not inspect.ismodule(obj) and (inspect.isclass(obj) or inspect.isfunction(obj)) else None)
    if src:
        print(f"source: {src}")
    if inspect.ismodule(obj):
        doc = (inspect.getdoc(obj) or "").strip().split("\n")[0][:200]
        if doc:
            print(doc)
        names = getattr(obj, "__all__", None) or [n for n in dir(obj) if not n.startswith("_")]
        shown = 0
        for n in names:
            try:
                member = getattr(obj, n)
            except Exception:
                continue
            if inspect.ismodule(member):
                print(f"module {n}")
            else:
                print(describe(member, n))
            shown += 1
            if shown >= MAX_LINES:
                print("… more")
                break
    elif inspect.isclass(obj):
        print(describe(obj, obj.__name__))
        print("bases: " + ", ".join(b.__name__ for b in obj.__mro__[1:]))
        shown = 0
        for n, member in inspect.getmembers(obj):
            if n.startswith("_") and n != "__init__":
                continue
            own = next((k for k in obj.__mro__ if n in k.__dict__), obj)
            origin = "" if own is obj else f"  (from {own.__name__})"
            if isinstance(inspect.getattr_static(obj, n, None), property):
                print(f"property {n}{origin}")
            else:
                print(f"  {describe(member, n)}{origin}")
            shown += 1
            if shown >= MAX_LINES:
                print("… more")
                break
    else:
        print(describe(obj, parts[-1]))
        doc = inspect.getdoc(obj) or ""
        if doc:
            print("\n".join(doc.split("\n")[:25]))


def rename(old, new, folder="."):
    """New text of every .py file that uses `old` as a name (strings and comments untouched)."""
    out = {"files": {}, "counts": {}, "fstrings": [], "errors": []}
    word = re.compile(r"(?<![\w.])" + re.escape(old) + r"(?!\w)")
    for rel in py_files(folder):
        rel = os.path.normpath(os.path.join(folder, rel)) if folder != "." else rel
        try:
            with open(rel, encoding="utf-8") as fh:
                text = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        if old not in text:
            continue
        try:
            tokens = list(tokenize.generate_tokens(io.StringIO(text).readline))
        except (tokenize.TokenError, SyntaxError, IndentationError) as e:
            out["errors"].append(f"{rel}: can't read it ({e}); fix its syntax first")
            continue
        lines = text.splitlines(keepends=True)
        hits = []
        for t in tokens:
            if t.type == tokenize.NAME and t.string == old:
                hits.append(t.start)
            elif t.type == tokenize.STRING and t.string.lstrip("rbuRBU")[:1] in ("f", "F") and word.search(t.string):
                # Python 3.11 keeps an f-string as one token: names inside its {…} are reported, not changed.
                out["fstrings"].append(f"{rel}:{t.start[0]}")
            elif t.type == getattr(tokenize, "FSTRING_MIDDLE", -1):
                continue
        if not hits:
            continue
        for (row, col) in sorted(hits, reverse=True):
            line = lines[row - 1]
            lines[row - 1] = line[:col] + new + line[col + len(old):]
        out["files"][rel] = "".join(lines)
        out["counts"][rel] = len(hits)
    print(json.dumps(out))


BRANCHES = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.IfExp, ast.ExceptHandler, ast.With, ast.AsyncWith, ast.Assert)


def complexity(fn):
    """McCabe-style: 1 + decisions (branches, boolean operators, comprehension ifs, match cases)."""
    n = 1
    for node in ast.walk(fn):
        if node is not fn and isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        if isinstance(node, BRANCHES) and not isinstance(node, (ast.With, ast.AsyncWith)):
            n += 1
        elif isinstance(node, ast.BoolOp):
            n += len(node.values) - 1
        elif isinstance(node, ast.comprehension):
            n += len(node.ifs)
        elif isinstance(node, getattr(ast, "match_case", ())):
            n += 1
    return n


BLOCKS = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.With, ast.AsyncWith)


def nesting(node, depth=0):
    """Deepest block nesting; an elif is the same depth as its if."""
    deepest = depth
    elifs = set()
    if isinstance(node, ast.If) and len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If):
        elifs.add(id(node.orelse[0]))
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if id(child) in elifs:
            deepest = max(deepest, nesting(child, depth))
            continue
        d = depth + 1 if isinstance(child, BLOCKS) else depth
        deepest = max(deepest, nesting(child, d))
    return deepest


class _Anon(ast.NodeTransformer):
    """Local names, arguments and the function's own name made anonymous: a copy with renamed variables looks the same."""

    def visit_Name(self, node):
        return ast.copy_location(ast.Name(id="_", ctx=node.ctx), node)

    def visit_arg(self, node):
        node.arg = "_"
        node.annotation = None
        return node


def shape(fn):
    """A function's structure without its names (copied code with renamed variables has the same shape)."""
    import copy
    body = copy.deepcopy(fn.body)
    if body and isinstance(body[0], ast.Expr) and isinstance(getattr(body[0], "value", None), ast.Constant) and isinstance(body[0].value.value, str):
        body = body[1:]  # the docstring
    mod = _Anon().visit(ast.Module(body=body, type_ignores=[]))
    args = _Anon().visit(copy.deepcopy(fn.args))
    return ast.dump(args, annotate_fields=False) + ast.dump(mod, annotate_fields=False)


KEEP = re.compile(r"^(on_[a-z_]+|test_\w+|setup|setup_hook|main|run|__\w+__)$")


def metrics(target="."):
    files = [target] if os.path.isfile(target) else [os.path.normpath(os.path.join(target, f)) if target != "." else f for f in py_files(target)]
    funcs, defined, referenced, windows = [], {}, set(), {}
    bodies, shapes, long_files, unparsable = {}, {}, [], []
    total_lines = 0
    for rel in files:
        tree, src = parse(rel)
        if isinstance(tree, SyntaxError):
            # Said first by the tool: "no problems" about a file that doesn't
            # even parse would be wrong.
            unparsable.append(f"{rel} (line {tree.lineno or '?'}): {tree.msg}")
            continue
        if isinstance(tree, Exception):
            continue
        total_lines += len(src)
        if len(src) > 800:
            long_files.append(f"{rel} ({len(src)} lines)")
        parents = {}
        for node in ast.walk(tree):
            for child in ast.iter_child_nodes(node):
                parents[child] = node
            if isinstance(node, ast.Name):
                referenced.add(node.id)
            elif isinstance(node, ast.Attribute):
                referenced.add(node.attr)
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                for a in node.names:
                    referenced.add(a.name.split(".")[-1])
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.isidentifier():
                referenced.add(node.value)  # getattr(self, "name"), __all__
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                owner = parents.get(node)
                name = f"{owner.name}.{node.name}" if isinstance(owner, ast.ClassDef) else node.name
                length = (node.end_lineno or node.lineno) - node.lineno + 1
                args = [a for a in node.args.args + node.args.kwonlyargs + node.args.posonlyargs if a.arg not in ("self", "cls")]
                funcs.append({"file": rel, "line": node.lineno, "name": name, "complexity": complexity(node), "length": length,
                              "nesting": nesting(node), "params": len(args), "async": isinstance(node, ast.AsyncFunctionDef)})
                if length >= 5:
                    key = ast.dump(ast.Module(body=node.body, type_ignores=[]), annotate_fields=False)
                    bodies.setdefault(key, []).append(f"{rel}:{node.lineno} {name}")
                    shapes.setdefault(shape(node), []).append(f"{rel}:{node.lineno} {name}")
                decorated = bool(node.decorator_list)
                if not decorated and not KEEP.match(node.name):
                    defined.setdefault(node.name, []).append(f"{rel}:{node.lineno} {name}")
            elif isinstance(node, ast.ClassDef) and not node.decorator_list:
                bases = {ast.unparse(b) for b in node.bases}
                if not any("Bot" in b or "Cog" in b or "TestCase" in b or "Model" in b for b in bases):
                    defined.setdefault(node.name, []).append(f"{rel}:{node.lineno} class {node.name}")
        # Duplicated stretches of 6 meaningful lines.
        lines = [(i + 1, l.strip()) for i, l in enumerate(src) if l.strip() and not l.strip().startswith("#")]
        for i in range(len(lines) - 5):
            chunk = "\n".join(l for _, l in lines[i:i + 6])
            if len(chunk) < 120:
                continue
            windows.setdefault(chunk, []).append((rel, lines[i][0]))
    # A name defined but referenced nowhere (by name, attribute or string) is probably unused.
    unused = []
    for name, places in defined.items():
        if name not in referenced:
            unused.extend(places)
    dupes, seen = [], set()
    for chunk, places in windows.items():
        uniq = sorted(set(places))
        if len(uniq) < 2:
            continue
        key = tuple(uniq[:2])
        near = any((p[0], p[1] - d) in seen for p in uniq for d in range(1, 6))
        for p in uniq:
            seen.add(p)
        if not near:
            dupes.append([f"{f}:{l}" for f, l in uniq[:4]])
    same_bodies = [v for v in bodies.values() if len(v) > 1]
    exact = {tuple(v) for v in same_bodies}
    # The same code with only names changed (and not already an exact copy).
    similar = [v for v in shapes.values() if len(v) > 1 and tuple(v) not in exact]
    print(json.dumps({"files": len(files), "lines": total_lines, "functions": funcs, "unused": unused[:40],
                      "duplicates": dupes[:15], "same_functions": same_bodies[:10], "similar_functions": similar[:10],
                      "long_files": long_files[:10], "unparsable": unparsable[:20]}))


# ─── commands: every command the bot answers, found by reading the code ──────

CMD_WORD = re.compile(r"^[!/.?$%&+\-][A-Za-z][\w-]{0,31}$")
PLAIN_WORD = re.compile(r"^[A-Za-z][\w-]{0,31}$")
RESTRICTED = re.compile(r"owner|admin|moderator|is_mod|\bmods?\b|privileged|staff|allowed_users|whitelist", re.I)
ARG_NAMES = {"arg", "args", "rest", "params", "parts", "argument", "arguments", "target", "amount", "text"}


def _src(lines, node):
    try:
        return "\n".join(lines[node.lineno - 1:node.end_lineno])
    except Exception:
        return ""


def _dotted(node):
    """a.b.c for Name/Attribute chains (calls are looked through: bot.tree.command() → bot.tree.command)."""
    parts = []
    while True:
        if isinstance(node, ast.Call):
            node = node.func
        elif isinstance(node, ast.Attribute):
            parts.append(node.attr)
            node = node.value
        elif isinstance(node, ast.Name):
            parts.append(node.id)
            break
        else:
            break
    return ".".join(reversed(parts))


def _const_str(node):
    return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else None


def _kw(call, name):
    if isinstance(call, ast.Call):
        for k in call.keywords:
            if k.arg == name:
                return k.value
    return None


def _ann(node):
    """An option's type, in words: str, int, Member, Literal choices…"""
    if node is None:
        return "str", None
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value, None
    if isinstance(node, ast.Subscript):
        base = _dotted(node.value).split(".")[-1]
        inner = node.slice
        items = inner.elts if isinstance(inner, ast.Tuple) else [inner]
        if base == "Literal":
            return "choice", [str(i.value) for i in items if isinstance(i, ast.Constant)]
        if base in ("Optional",):
            return _ann(items[0])
        if base == "Range":
            return _ann(items[0])[0], None
        if base == "Union":
            return "/".join(_ann(i)[0] for i in items if not (isinstance(i, ast.Constant) and i.value is None)), None
        return base, None
    if isinstance(node, ast.BinOp):  # X | None
        left, _ = _ann(node.left)
        return left, None
    return _dotted(node).split(".")[-1] or "str", None


def _options(fn, choices_by_arg, describe):
    args = fn.args.args + fn.args.kwonlyargs
    defaults = [None] * (len(fn.args.args) - len(fn.args.defaults)) + list(fn.args.defaults) + list(fn.args.kw_defaults)
    out = []
    for i, a in enumerate(args):
        if a.arg in ("self", "cls"):
            continue
        typ, choices = _ann(a.annotation)
        if typ.split(".")[-1] in ("Interaction", "Context") or a.arg in ("interaction", "ctx", "inter", "context") and not out:
            continue
        default = defaults[i] if i < len(defaults) else None
        required = default is None
        if default is not None and isinstance(default, ast.Constant) and default.value is None:
            required = False
        opt = {"name": a.arg, "type": typ, "required": required}
        if choices_by_arg.get(a.arg):
            opt["choices"], values = choices_by_arg[a.arg]
            if values != opt["choices"]:
                opt["values"] = values
        elif choices:
            opt["choices"] = choices
        if describe.get(a.arg):
            opt["description"] = describe[a.arg]
        out.append(opt)
    if fn.args.vararg:
        out.append({"name": fn.args.vararg.arg, "type": "str", "required": False, "rest": True})
    return out


def _decorated_commands(path, tree, lines, prefix, groups):
    """Discord: @app_commands.command / @bot.tree.command / @commands.command / @bot.command / hybrid / groups."""
    found = []

    def visit(body, class_group=None, in_cog=False):
        for node in body:
            if isinstance(node, ast.ClassDef):
                group = None
                bases = [_dotted(b) for b in node.bases]
                if any(b.endswith("Group") and "app_commands" in b or b == "Group" for b in bases):
                    group = None
                    for k in node.keywords:
                        if k.arg in ("name", "group_name"):
                            group = _const_str(k.value)
                    if group is None:
                        for item in ast.walk(node):
                            if isinstance(item, ast.Call) and _dotted(item).endswith("__init__"):
                                group = _const_str(_kw(item, "name")) or group
                    group = group or node.name.lower()
                if any(b.endswith("GroupCog") for b in bases):
                    kws = {k.arg: _const_str(k.value) for k in node.keywords}
                    group = kws.get("group_name") or kws.get("name") or node.name.lower()
                visit(node.body, group, in_cog=any(b.endswith("Cog") for b in bases) or in_cog)
                continue
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and len(node.targets) == 1:
                # config_group = app_commands.Group(name="config", ...): its @config_group.command()s are "/config …"
                made = _dotted(node.value)
                if made.split(".")[-1] == "Group" and isinstance(node.targets[0], ast.Name):
                    gname = _const_str(_kw(node.value, "name")) or node.targets[0].id
                    full = f"{class_group} {gname}" if class_group else gname
                    groups[node.targets[0].id] = ("slash" if "app_commands" in made or made == "Group" else "prefix", full,
                                                  _kw(node.value, "default_permissions") is not None)
                continue
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            kind, name, desc, aliases, parent = None, None, None, [], class_group
            limited = False
            choices_by_arg, describe = {}, {}
            for d in node.decorator_list:
                full = _dotted(d)
                last = full.split(".")[-1]
                head = full.rsplit(".", 1)[0] if "." in full else ""
                if last == "describe" and isinstance(d, ast.Call):
                    for k in d.keywords:
                        if _const_str(k.value):
                            describe[k.arg] = _const_str(k.value)
                    continue
                if last in ("default_permissions", "has_permissions", "has_guild_permissions", "has_role", "has_any_role", "is_owner", "check", "check_any"):
                    limited = True
                    continue
                if last == "choices" and isinstance(d, ast.Call):
                    for k in d.keywords:
                        if isinstance(k.value, (ast.List, ast.Tuple)):
                            names, values = [], []
                            for c in k.value.elts:
                                n = _const_str(_kw(c, "name")) or (_const_str(c.args[0]) if isinstance(c, ast.Call) and c.args else None)
                                v = _kw(c, "value") or (c.args[1] if isinstance(c, ast.Call) and len(c.args) > 1 else None)
                                if n:
                                    names.append(n)
                                    values.append(str(v.value) if isinstance(v, ast.Constant) else n)
                            choices_by_arg[k.arg] = (names, values)
                    continue
                if last not in ("command", "hybrid_command", "group", "hybrid_group"):
                    continue
                if last.startswith("hybrid"):
                    kind = "hybrid"
                elif "app_commands" in full or ".tree." in f".{full}." or head.endswith("tree"):
                    kind = "slash"
                elif head in groups:
                    kind = groups[head][0]
                    parent = groups[head][1]
                    limited = limited or groups[head][2]
                elif head == "commands" or head:
                    kind = "prefix"
                name = _const_str(_kw(d, "name")) or node.name
                desc = _const_str(_kw(d, "description")) or _const_str(_kw(d, "help")) or _const_str(_kw(d, "brief"))
                al = _kw(d, "aliases")
                if isinstance(al, (ast.List, ast.Tuple)):
                    aliases = [a.value for a in al.elts if isinstance(a, ast.Constant) and isinstance(a.value, str)]
                if last in ("group", "hybrid_group"):
                    groups[node.name] = (kind, f"{parent} {name}".strip() if parent else name, limited)
            if not kind:
                continue
            full_name = f"{parent} {name}" if parent else name
            if kind in ("prefix",) or (kind == "hybrid"):
                shown = f"{prefix}{full_name}" if kind == "prefix" else f"/{full_name}"
            else:
                shown = f"/{full_name}"
            entry = {"name": shown, "kind": kind, "file": path, "line": node.lineno,
                     "description": desc or first_doc(node) or None,
                     "options": _options(node, choices_by_arg, describe), "restricted": limited}
            if kind == "hybrid":
                entry["also"] = f"{prefix}{full_name}"
            if aliases:
                entry["aliases"] = [f"{prefix}{a}" for a in aliases]
            found.append(entry)

    visit(tree.body)
    return found


def _prefix_of(trees):
    """The Discord command prefix: commands.Bot(command_prefix="!") or when_mentioned_or("?")."""
    for _path, tree, _lines in trees:
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                v = _kw(node, "command_prefix")
                if v is None:
                    continue
                if _const_str(v):
                    return _const_str(v)
                if isinstance(v, ast.Call) and v.args and _const_str(v.args[0]):
                    return _const_str(v.args[0])
                if isinstance(v, (ast.List, ast.Tuple)) and v.elts and _const_str(v.elts[0]):
                    return _const_str(v.elts[0])
    return "!"


def _module_prefix(tree):
    """PREFIX = "!" at module or class level (Highrise bots that strip it before comparing)."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if "prefix" in node.targets[0].id.lower():
                v = _const_str(node.value)
                if v and len(v) <= 2 and not v.isalnum():
                    return v
    return None


def _telegram(path, tree):
    found = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fn = _dotted(node).split(".")[-1]
        names = []
        if fn in ("CommandHandler", "Command") and node.args:
            a = node.args[0]
            names = [_const_str(a)] if _const_str(a) else [_const_str(e) for e in getattr(a, "elts", [])]
        v = _kw(node, "commands")
        if fn in ("message_handler", "Command", "on_message") and isinstance(v, (ast.List, ast.Tuple)):
            names += [_const_str(e) for e in v.elts]
        for n in names:
            if n:
                found.append({"name": f"/{n.lstrip('/')}", "kind": "telegram", "file": path, "line": node.lineno, "description": None, "options": []})
    return found


def _chat_commands(path, tree, lines, kind):
    """Highrise chat (and Discord on_message) commands: msg == "!x", startswith("!x"), in ("!a", "!b"), tables, match/case."""
    parents = {}
    for node in ast.walk(tree):
        for child in ast.iter_child_nodes(node):
            parents[child] = node
    prefix = _module_prefix(tree)
    found = {}

    def word(value, subject=""):
        if not isinstance(value, str):
            return None
        v = value.strip().split(" ")[0].lower() if value.strip() else ""
        if CMD_WORD.match(v):
            return v
        if prefix and PLAIN_WORD.match(v) and re.search(r"cmd|command|name|word", subject, re.I):
            return prefix + v
        return None

    def restricted(node):
        """Inside an owner/admin check, after one in the same 'and', or after an early-return guard."""
        cur = node
        while cur in parents:
            par = parents[cur]
            if isinstance(par, ast.BoolOp) and RESTRICTED.search(_src(lines, par)):
                return True
            if isinstance(par, ast.If) and cur is not par.test and RESTRICTED.search(_src(lines, par.test)):
                if cur in par.body:
                    return True
            if isinstance(par, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for stmt in par.body:
                    if getattr(stmt, "lineno", 10**9) >= node.lineno:
                        break
                    if isinstance(stmt, ast.If) and RESTRICTED.search(_src(lines, stmt.test)) and \
                            any(isinstance(b, ast.Return) for b in stmt.body) and isinstance(stmt.test, (ast.Compare, ast.UnaryOp, ast.BoolOp, ast.Call)):
                        src = _src(lines, stmt.test)
                        if "!=" in src or "not " in src:
                            return True
                return par.name in owner_only_functions
            cur = par
        return False

    def takes_args(node):
        par = parents.get(node)
        if isinstance(par, ast.BoolOp):
            for v in par.values:
                for n in ast.walk(v):
                    if isinstance(n, ast.Name) and n.id in ARG_NAMES:
                        return True
        return False

    # Functions that are only called from inside an owner check (e.g. owner_command).
    owner_only_functions = set()
    calls = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            calls.setdefault(_dotted(node).split(".")[-1], []).append(node)
    for fn in ast.walk(tree):
        if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) and fn.name in calls:
            sites = calls[fn.name]

            def guarded(site):
                cur = site
                while cur in parents:
                    par = parents[cur]
                    if isinstance(par, ast.If) and cur in par.body and RESTRICTED.search(_src(lines, par.test)):
                        return True
                    cur = par
                return False
            if sites and all(guarded(c) for c in sites):
                owner_only_functions.add(fn.name)

    def add(name, node, **extra):
        if name in found:
            if extra.get("args"):
                found[name]["args"] = True
            return
        found[name] = {"name": name, "kind": kind, "file": path, "line": node.lineno, "description": None,
                       "options": [], "args": bool(extra.get("args")), "restricted": restricted(node)}

    for node in ast.walk(tree):
        if isinstance(node, ast.Compare):
            subject = _src(lines, node.left)[:80]
            for op, comp in zip(node.ops, node.comparators):
                if isinstance(op, ast.Eq):
                    w = word(_const_str(comp), subject) or word(_const_str(node.left), _src(lines, comp))
                    if w:
                        add(w, node, args=takes_args(node))
                elif isinstance(op, ast.In) and isinstance(comp, (ast.Tuple, ast.List, ast.Set)):
                    for e in comp.elts:
                        w = word(_const_str(e), subject)
                        if w:
                            add(w, node, args=takes_args(node))
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "startswith" and node.args:
            a = node.args[0]
            values = [_const_str(a)] if _const_str(a) else [_const_str(e) for e in getattr(a, "elts", [])]
            for v in values:
                if v and CMD_WORD.match(v.strip()):
                    add(v.strip().lower(), node, args=v.endswith(" ") or takes_args(node))
        elif isinstance(node, ast.Dict) and node.keys:
            keys = [_const_str(k) for k in node.keys]
            target = parents.get(node)
            label = _src(lines, target.targets[0]) if isinstance(target, ast.Assign) else ""
            words = [k for k in keys if k and (CMD_WORD.match(k) or prefix and PLAIN_WORD.match(k) and re.search("command|cmd|handler", label, re.I))]
            if len(words) >= 2 and len(words) == len([k for k in keys if k is not None]):
                for k in words:
                    add(k if CMD_WORD.match(k) else prefix + k, node)
        elif isinstance(node, ast.match_case if hasattr(ast, "match_case") else ()):
            pats = [node.pattern] + list(getattr(node.pattern, "patterns", []))
            for p in pats:
                if isinstance(p, ast.MatchValue):
                    w = word(_const_str(p.value), "cmd")
                    if w:
                        add(w, p.value)

    # Usage written in the bot's own strings: "!give <name> <amount>".
    texts = [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    for name, entry in found.items():
        pat = re.compile(re.escape(name) + r"((?:\s+[<\[][^<>\[\]\n]{1,30}[>\]])+)", re.I)
        for t in texts:
            m = pat.search(t)
            if m:
                entry["usage"] = f"{name}{m.group(1)}"
                entry["args"] = True
                break
    return list(found.values())


def commands_in(folder="."):
    trees = []
    for path in py_files(folder):
        tree, lines = parse(os.path.join(folder, path))
        if isinstance(tree, ast.AST):
            trees.append((path, tree, lines))
    prefix = _prefix_of(trees)
    found, groups, unparsable = [], {}, []
    for path, tree, lines in trees:
        text = "\n".join(lines)
        found += _decorated_commands(path, tree, lines, prefix, groups)
        found += _telegram(path, tree)
        if "highrise" in text:
            found += _chat_commands(path, tree, lines, "chat")
        elif re.search(r"def on_message\b|\.content\b", text) and "discord" in text:
            found += _chat_commands(path, tree, lines, "message")
    seen, out = set(), []
    for c in found:
        key = (c["kind"], c["name"])
        if key in seen:
            continue
        seen.add(key)
        out.append(c)
    platform = "discord" if any(c["kind"] in ("slash", "prefix", "hybrid", "message") for c in out) else \
        "telegram" if any(c["kind"] == "telegram" for c in out) else "highrise" if any(c["kind"] == "chat" for c in out) else None
    return {"platform": platform, "prefix": prefix if platform == "discord" else None, "commands": out}


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "commands":
        print(json.dumps(commands_in(sys.argv[2] if len(sys.argv) > 2 else ".")))
        return
    if len(sys.argv) < 3:
        print("usage: codeintel.py outline|symbol|inspect|metrics|rename|commands <arg>")
        sys.exit(2)
    mode, arg = sys.argv[1], sys.argv[2]
    if mode == "outline":
        outline(arg)
    elif mode == "symbol":
        symbol(arg)
    elif mode == "metrics":
        metrics(arg)
    elif mode == "rename":
        if len(sys.argv) < 4 or not sys.argv[3].isidentifier() or keyword.iskeyword(sys.argv[3]):
            print(json.dumps({"error": "the new name must be a valid Python name"}))
            sys.exit(2)
        rename(arg, sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else ".")
    elif mode == "inspect":
        sys.path.insert(0, os.getcwd())
        inspect_target(arg)
    else:
        print(f"unknown mode {mode}")
        sys.exit(2)


if __name__ == "__main__":
    main()
