/**
 * Step 34: the Python versions a bot can choose. Highrise bots stay on 3.11:
 * the version highrise-bot-sdk 25.x needs.
 */
export const PYTHON_VERSIONS = ["3.11", "3.12", "3.13"] as const;
export type PythonVersion = (typeof PYTHON_VERSIONS)[number];

export function isPythonVersion(v: unknown): v is PythonVersion {
  return typeof v === "string" && (PYTHON_VERSIONS as readonly string[]).includes(v);
}

/** The interpreter for a bot: python3.X for a chosen version, the server's default otherwise. */
export function pythonFor(version: string | null | undefined, fallback: string): string {
  return isPythonVersion(version) ? `python${version}` : fallback;
}
