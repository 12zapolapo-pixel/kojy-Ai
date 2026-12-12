/** Unquoted pip version specs are quoted before run_command runs them (Crii's stray "4.5.0" file). */
import { describe, expect, it } from "vitest";
import { STRAY_VERSION_FILE, quotePipSpecs } from "../../../apps/runner/src/agent/pipQuote.js";

describe("quotePipSpecs", () => {
  it.each([
    ["pip install wavelink>=4.5.0", "pip install 'wavelink>=4.5.0'", ["wavelink>=4.5.0"]],
    ["pip install discord.py>=2.4,<3 aiohttp", "pip install 'discord.py>=2.4,<3' aiohttp", ["discord.py>=2.4,<3"]],
    ["python -m pip install pillow >= 10.0", "python -m pip install 'pillow>=10.0'", ["pillow>=10.0"]],
    ["uv pip install x[extra]>1.0", "uv pip install 'x[extra]>1.0'", ["x[extra]>1.0"]],
    ["cd sub && pip3 install a<2 && python main.py > out.txt", "cd sub && pip3 install 'a<2' && python main.py > out.txt", ["a<2"]],
  ])("%s", (input, output, quoted) => {
    expect(quotePipSpecs(input)).toEqual({ command: output, quoted });
  });

  it.each([
    "pip install 'wavelink>=4.5.0'",
    "pip install \"discord.py>=2.4,<3\"",
    "pip install requests==2.31.0 x~=1.2",
    "pip install -r requirements.txt > install.log 2>&1",
    "python main.py > out.txt",
    "echo a>=1",
  ])("leaves %s alone", (input) => {
    expect(quotePipSpecs(input)).toEqual({ command: input, quoted: [] });
  });

  it("knows a stray version file", () => {
    for (const name of ["4.5.0", "=4.5.0", ">=2.0"]) expect(STRAY_VERSION_FILE.test(name)).toBe(true);
    for (const name of ["main.py", "4", "v1.2.txt"]) expect(STRAY_VERSION_FILE.test(name)).toBe(false);
  });
});
