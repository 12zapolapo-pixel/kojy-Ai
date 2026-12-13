import { describe, expect, it } from "vitest";
import { envVarsIn, missingSecrets } from "../../../packages/shared/src/projects/envVars.js";

describe("the secrets a bot needs (step 39)", () => {
  const py = { path: "main.py", text: 'import os\nTOKEN = os.environ["DISCORD_TOKEN"]\nKEY = os.getenv("API_KEY", "")\nHOOK = os.getenv("WEBHOOK_URL", "")\nMODE = os.getenv("MODE", "fast")\nos.environ.get("KOJY_WEB_URL")\n' };
  const js = { path: "index.js", text: "const t = process.env.BOT_TOKEN;\nconst p = process.env.PREFIX ?? '!';\nconst d = process.env['DEBUG'] || '';\nconst port = process.env.PORT || 3000;\n" };

  it("finds what the code reads and which have no default", () => {
    const v = envVarsIn([py, js]);
    expect(v.get("DISCORD_TOKEN")!.fallback).toBeNull();
    expect(v.get("API_KEY")!.fallback).toBeNull(); // a credential with an empty default is still needed
    expect(v.get("WEBHOOK_URL")!.fallback).toBe("empty, feature off");
    expect(v.get("MODE")!.fallback).toBe('"fast"');
    expect(v.get("BOT_TOKEN")!.fallback).toBeNull();
    expect(v.get("PREFIX")!.fallback).toBe("'!'");
    expect(v.get("DEBUG")!.fallback).toBe("empty, feature off");
    expect(v.has("KOJY_WEB_URL")).toBe(false);
    expect(v.has("PORT")).toBe(false);
  });

  it("Run lists only the missing needed ones; Highrise bots always need their token and room", () => {
    expect(missingSecrets(false, [py, js], new Set(["DISCORD_TOKEN"]))).toEqual(["API_KEY", "BOT_TOKEN"]);
    expect(missingSecrets(true, [], new Set(["HIGHRISE_ROOM_ID"]))).toEqual(["HIGHRISE_BOT_TOKEN"]);
    expect(missingSecrets(true, [], new Set(["HIGHRISE_ROOM_ID", "HIGHRISE_BOT_TOKEN"]))).toEqual([]);
  });
});
