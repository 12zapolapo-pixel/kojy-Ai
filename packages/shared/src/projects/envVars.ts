/**
 * The settings (environment variables) a bot's code reads, and which it can't
 * do without. Used by Kojy's find_env_vars and, step 39, by Run: a bot
 * missing a needed secret gets the secrets form instead of a crash loop.
 * OWNERSHIP: packages/shared/projects
 */

export interface EnvVarUse { where: string; fallback: string | null }

const IGNORED = (k: string): boolean => ["PATH", "HOME", "HR_BOTAPI_URL", "PORT", "NODE_ENV"].includes(k) || k.startsWith("KOJY_") || k.startsWith("PYTHON") || k.startsWith("npm_");

/** name → where it's read and its default (null: none, so it's needed). */
export function envVarsIn(files: { path: string; text: string }[]): Map<string, EnvVarUse> {
  const vars = new Map<string, EnvVarUse>();
  const note = (name: string, where: string, fallback: string | null): void => {
    const prev = vars.get(name);
    // Required anywhere = required.
    if (!prev) vars.set(name, { where, fallback });
    else if (fallback === null) prev.fallback = null;
  };
  const required = /os\.environ\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g;
  const optional = /(?:os\.environ\.get|os\.getenv|environ\.get|getenv)\(\s*["']([A-Z][A-Z0-9_]*)["']\s*(?:,\s*([^)\n]{1,80}))?\)/g;
  const js = /process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\])(\s*(?:\?\?|\|\|)\s*([^;,)\n]{1,80}))?/g;
  for (const f of files) {
    const isExample = /(^|\/)\.env(\.\w+)?$|\.env\.example$/i.test(f.path);
    if (/^(tests?|tools|scripts|node_modules)\//.test(f.path)) continue;
    if (isExample) {
      for (const m of f.text.matchAll(/^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/gm)) if (!vars.has(m[1]!)) vars.set(m[1]!, { where: f.path, fallback: m[2]!.trim() || null });
      continue;
    }
    if (f.path.endsWith(".py")) {
      for (const m of f.text.matchAll(required)) note(m[1]!, f.path, null);
      for (const m of f.text.matchAll(optional)) {
        const d = m[2]?.trim();
        // No default, or None / "", means the bot can't do without it.
        const empty = !d || /^(None|""|'')$/.test(d);
        // An empty default on a credential still means "required"; on anything
        // else (a webhook URL, a feature flag) it means "off unless set".
        note(m[1]!, f.path, !empty ? d : /TOKEN|KEY|SECRET|PASSWORD|ROOM_ID/.test(m[1]!) || !d ? null : "empty, feature off");
      }
    } else if (/\.(m?js|cjs|ts)$/.test(f.path)) {
      for (const m of f.text.matchAll(js)) {
        const name = (m[1] ?? m[2])!;
        const d = m[4]?.trim();
        note(name, f.path, d && !/^(""|''|undefined|null)$/.test(d) ? d : /TOKEN|KEY|SECRET|PASSWORD/.test(name) || !m[3] ? null : "empty, feature off");
      }
    }
  }
  for (const k of [...vars.keys()]) if (IGNORED(k)) vars.delete(k);
  return vars;
}

/** The secrets a bot needs to start and doesn't have (Highrise bots always need their token and room). */
export function missingSecrets(launcherBot: boolean, files: { path: string; text: string }[], set: Set<string>): string[] {
  const need = new Set<string>();
  if (launcherBot) { need.add("HIGHRISE_BOT_TOKEN"); need.add("HIGHRISE_ROOM_ID"); }
  for (const [name, use] of envVarsIn(files)) if (use.fallback === null) need.add(name);
  return [...need].filter((n) => !set.has(n)).slice(0, 12);
}
