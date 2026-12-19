import { describe, expect, it } from "vitest";
import { withoutTrailing } from "../src/lib/trailing.js";

// The closing slashes of a wiki page, a folder or an install path: only those at the end go, however many.

describe("a value without its closing slashes", () => {
  it("drops every closing character named, keeps those inside, and reads a long run of slashes at once", () => {
    expect(withoutTrailing("/Team/Home//", "/")).toBe("/Team/Home");
    expect(withoutTrailing("/Team/Home", "/")).toBe("/Team/Home");
    expect(withoutTrailing("///", "/")).toBe("");
    expect(withoutTrailing("", "/")).toBe("");
    expect(withoutTrailing("C:\\work\\test-repo\\/", "/")).toBe("C:\\work\\test-repo\\");
    expect(withoutTrailing("C:\\work\\test-repo\\/", "/\\")).toBe("C:\\work\\test-repo");
    expect(withoutTrailing("C:\\", "/\\")).toBe("C:");
    // a regex for the closing slashes starts again at every slash of this run: seconds instead of a moment
    const run = `/Team${"/".repeat(200_000)}Home`;
    const start = performance.now();
    expect(withoutTrailing(run, "/")).toBe(run);
    expect(withoutTrailing(run.replace(/\//g, "\\"), "/\\")).toBe(run.replace(/\//g, "\\"));
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
