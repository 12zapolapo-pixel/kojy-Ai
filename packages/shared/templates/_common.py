# ── shared helpers (copied into every template's bot.py by gen-templates) ──
import json
from pathlib import Path

DATA = Path("data")


def load(name, default):
    """Read data/<name> (JSON), or the default if it doesn't exist yet."""
    try:
        return json.loads((DATA / name).read_text())
    except Exception:
        return default


def save(name, value):
    """Write data/<name> safely (a crash mid-write never leaves half a file)."""
    DATA.mkdir(exist_ok=True)
    tmp = DATA / (name + ".tmp")
    tmp.write_text(json.dumps(value, indent=1))
    tmp.replace(DATA / name)


def chunks(text, size=240):
    """Highrise chat messages are short; split long text into pieces.

    Splits at line breaks first. A single line that is too long by itself is
    cut at a space when there is one, mid-word only for one very long word.
    """
    pieces = []
    for part in str(text).split("\n"):
        while len(part) > size:
            cut = part.rfind(" ", 0, size + 1)
            if cut <= 0:
                cut = size
            pieces.append(part[:cut].rstrip())
            part = part[cut:].lstrip()
        pieces.append(part)
    out, line = [], ""
    for part in pieces:
        if len(line) + len(part) + 1 > size and line:
            out.append(line)
            line = part
        else:
            line = f"{line}\n{part}" if line else part
    if line:
        out.append(line)
    return out
