import { describe, expect, it } from "vitest";
import { onlyUnreadableBotFolders } from "../../apps/runner/src/sandbox.js";

describe("granting a bot's folder", () => {
  it("doesn't fail on folders the bot made private (a browser's cache)", () => {
    expect(onlyUnreadableBotFolders("find: '/app/projects/x/.cache/chromium-headless': Permission denied\nfind: '/app/projects/x/.config': Permission denied\n")).toBe(true);
  });

  it("still fails on anything else", () => {
    expect(onlyUnreadableBotFolders("")).toBe(false);
    expect(onlyUnreadableBotFolders("setfacl: /app/projects/x/a: Operation not permitted")).toBe(false);
    expect(onlyUnreadableBotFolders("find: '/app/projects/x/.config': Permission denied\nsetfacl: /app/projects/x/a: Operation not permitted")).toBe(false);
    expect(onlyUnreadableBotFolders("find: '/app/projects/x': No such file or directory")).toBe(false);
  });
});
