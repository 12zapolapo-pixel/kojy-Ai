/**
 * Unquoted version specs in pip commands.
 * OWNERSHIP: apps/runner
 *
 * `pip install wavelink>=4.5.0` in a shell is `pip install wavelink` with its
 * output written to a file named "=4.5.0": the version is ignored and a stray
 * file appears in the bot's folder (Crii got one). Kojy's run_command quotes
 * such specs before running the command. Only specs with < or > are touched
 * (== and ~= mean nothing to the shell), and only in pip install commands.
 */

const PIP_INSTALL = /\b(?:pip3?|uv\s+pip|python(?:3(?:\.\d+)?)?\s+-m\s+pip)\s+install\b/;
const OPERATOR = String.raw`(?:[<>]=?|[=!~]=)`;
const VERSION = String.raw`[0-9*][A-Za-z0-9.*+!_-]*`;
const SPEC = new RegExp(String.raw`(^|\s)([A-Za-z0-9][A-Za-z0-9._\-[\]]*)\s*(${OPERATOR}\s*${VERSION}(?:\s*,\s*${OPERATOR}\s*${VERSION})*)(?=\s|$)`, "g");

/** Stands in for a quoted part while the rest is looked at (never in a command: it's a NUL). */
const MARK = String.fromCharCode(0);

/** The command with unquoted pip version specs quoted, and the specs it quoted. */
export function quotePipSpecs(command: string): { command: string; quoted: string[] } {
  const quoted: string[] = [];
  // Quoted parts stay exactly as written: masked while the rest is looked at.
  const kept: string[] = [];
  const masked = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (m) => { kept.push(m); return `${MARK}${kept.length - 1}${MARK}`; });
  const out = masked.split(/(;|&&|\|\||\||\n)/).map((part) => {
    if (!PIP_INSTALL.test(part)) return part;
    return part.replace(SPEC, (all, lead: string, name: string, spec: string) => {
      if (!/[<>]/.test(spec)) return all;
      const fixed = `${name}${spec.replace(/\s+/g, "")}`;
      quoted.push(fixed);
      return `${lead}'${fixed}'`;
    });
  }).join("");
  return { command: out.replace(new RegExp(`${MARK}(\\d+)${MARK}`, "g"), (_m, i: string) => kept[Number(i)]!), quoted };
}

/** A file in the bot's folder named like a version ("4.5.0", "=4.5.0"): left by an unquoted pip spec. */
export const STRAY_VERSION_FILE = /^[=<>~!]{0,2}\d+(?:\.\d+)+$/;
