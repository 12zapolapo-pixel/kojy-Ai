/** Which editor language a file is, by its extension (kept apart from Monaco so pages can use it without loading the editor). */
const BY_EXT: Record<string, string> = {
  py: "python", js: "javascript", mjs: "javascript", ts: "typescript", json: "json", yml: "yaml", yaml: "yaml",
  md: "markdown", toml: "ini", ini: "ini", cfg: "ini", env: "ini", sh: "shell", txt: "plaintext",
};

export function languageFor(path: string): string {
  return BY_EXT[path.split(".").pop()?.toLowerCase() ?? ""] ?? "plaintext";
}
