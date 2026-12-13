/** Step 34: a failed npm install, in plain words. */
import { describe, expect, it } from "vitest";
import { explainNpmFailure } from "../../../apps/runner/src/supervisor.js";

describe("explainNpmFailure", () => {
  it("names the package that doesn't exist", () => {
    expect(explainNpmFailure("npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/discord.jss - Not found\nnpm error 404  'discord.jss@^14' is not in this registry.")?.message)
      .toBe("The npm package discord.jss doesn't exist: check its name in package.json.");
  });
  it("a version that doesn't exist, the network, a lockfile out of sync, a build that failed", () => {
    expect(explainNpmFailure("npm error code ETARGET\nnpm error notarget No matching version found for ms@^99.0.0.")?.message).toContain("No version of ms@^99.0.0 matches");
    expect(explainNpmFailure("npm error code EAI_AGAIN request to https://registry.npmjs.org failed")?.message).toContain("Couldn't reach the npm registry");
    expect(explainNpmFailure("npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync")?.message).toContain("package-lock.json doesn't match");
    expect(explainNpmFailure("gyp ERR! build error")?.message).toContain("node-gyp");
    expect(explainNpmFailure("something else")).toBeNull();
  });
});
