import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendJournal } from "../src/lib/journal.js";
import { cliVersion } from "../src/lib/pack.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

const NOW = Date.parse("2026-12-12T10:00:00Z");
const SECRET = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0LXVzZXIifQ.c2lnbmF0dXJlLXRlc3Q";

describe("dpek report", () => {
  it("writes one local file with versions, doctor, settings keys and the failed commands; secrets, names and the home folder are out; nothing is sent", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch([]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    const config = ctx.env.DPEK_CONFIG_HOME!;
    const repeat = join(tmp(), "repeat.json");
    ctx.env = { ...ctx.env, HOME: tmp(), USERPROFILE: tmp(), DPEK_REPEAT_FILE: repeat, USERNAME: "jdoe-test" };
    ctx.now = () => NOW;
    writeFileSync(join(config, "settings.json"), JSON.stringify({ iHaveAdhd: false, teamNote: "a value that stays out" }), "utf8");
    appendJournal(dir, "commit", ["--push"], true, ["committed abc1234 on feature/1-x and pushed"], "", NOW - 3600_000);
    appendJournal(dir, "pr", ["create"], false, [], `PR create failed for ferron-org/test-project/test-repo in C:\\Users\\jdoe-test\\source\\test-repo (jdoe-test@example.com): Authorization: Bearer ${SECRET}`, NOW - 1800_000);
    appendJournal(dir, "story", ["start"], false, [], "an old failure", NOW - 10 * 24 * 3600_000);
    // the 12-hour file covers every folder: only this repository's failures go into its report
    const other = tmp();
    writeFileSync(repeat, JSON.stringify({ [`${dir}|pipeline follow|run 812 failed on ${hostname()}`]: { n: 2, first: NOW - 600_000 }, [`${other}|pr create|failed in other-org/other-project`]: { n: 1, first: NOW - 300_000 } }), "utf8");

    const out = join(tmp(), "hand-over", "report.md");
    expect(await main(["report", "--out", out], ctx)).toBe(0);
    expect(lines.join("\n")).toBe(
      `wrote ${out}: versions, doctor, settings keys, the last commands and errors; secrets, e-mail addresses, your home folder, this repository's organisation, project and name, your user and machine name are replaced; branch names, titles and other names stay. Nothing was sent: read it, then hand it over.`,
    );
    const text = readFileSync(out, "utf8");
    expect(text).toContain(`- dpek ${cliVersion()}`);
    expect(text).toContain(`- node ${process.version}`);
    expect(text).toMatch(/- skills codex: not installed/);
    const doctor = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)![1]) as { checks: { name: string }[] };
    expect(doctor.checks.map((c) => c.name)).toContain("remote");
    expect(text).toContain("keys iHaveAdhd, teamNote (values left out)");
    expect(text).not.toContain("a value that stays out");
    // the failed command of the period, made safe; the one of ten days ago is outside --days 3
    expect(text).toContain("| dpek pr create | failed | PR create failed for <org>/<project>/<repo> in ~\\source\\<repo> ((e-mail)): Authorization: <redacted>");
    expect(text).not.toContain("an old failure");
    expect(text).toContain("dpek pipeline follow: run 812 failed on <machine> (2x)");
    expect(text).not.toContain("other-org");
    for (const leak of [SECRET, "ferron-org", "test-project", "jdoe-test", "@example.com", hostname()]) expect(text, leak).not.toContain(leak);
    expect(f.calls).toEqual([]);
  });

  it("works outside a repository and writes into the config folder by default", async () => {
    const { ctx, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.now = () => NOW;
    expect(await main(["report"], ctx)).toBe(0);
    const file = /^wrote (.+?): versions/.exec(lines[0])![1];
    expect(file.startsWith(join(ctx.env.DPEK_CONFIG_HOME!, "reports"))).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("- not in a repository: no journal read");
  });
});
