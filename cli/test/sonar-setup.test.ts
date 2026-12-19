import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { opencodeHasSonarPlugin, sonarSetup, stepLines, type Run, type SetupDeps } from "../src/lib/sonarSetup.js";
import { tmp } from "./helpers.js";

/** A PC with the given commands; `sonar` appears after the install script ran; `signedIn` after the browser sign-in. */
function pc(o: { commands: string[]; sonar?: boolean; signedIn?: boolean; tty?: boolean; fail?: string[] }) {
  const calls: string[] = [];
  let sonar = o.sonar ?? false;
  let signedIn = o.signedIn ?? false;
  const d: SetupDeps = {
    has: (cmd) => o.commands.includes(cmd),
    platform: "linux",
    tty: o.tty ?? true,
    sonar: () => (sonar ? "/home/u/.local/share/sonarqube-cli/bin/sonar" : undefined),
    run: (cmd, args, opt) => {
      const line = `${cmd.endsWith("sonar") ? "sonar" : cmd} ${args.join(" ")}${opt?.interactive ? " (interactive)" : ""}`;
      calls.push(line);
      const r = (status: number, stdout = ""): Run => ({ status, stdout, stderr: "" });
      if (o.fail?.some((f) => line.startsWith(f))) return { status: 1, stdout: "", stderr: "boom" };
      if (cmd === "bash") return (sonar = true), r(0);
      if (args[0] === "auth" && args[1] === "status") return r(0, JSON.stringify({ status: signedIn ? "connected" : "not_authenticated", server: "https://sonarcloud.io", org: "team-org" }));
      if (args[0] === "auth" && args[1] === "login") return (signedIn = true), r(0);
      return r(0);
    },
  };
  return { d, calls };
}

const env = () => {
  const home = tmp();
  return { HOME: home, XDG_CONFIG_HOME: join(home, ".config") } as NodeJS.ProcessEnv;
};

describe("dpek sonar setup: SonarSource's tools in the agent clients", () => {
  it("installs the CLI, signs in in the browser, adds the plugin and runs sonar integrate per client on this PC", () => {
    const { d, calls } = pc({ commands: ["opencode", "claude"] });
    const steps = sonarSetup(env(), { login: true, dryRun: false, org: "team-org" }, d);
    expect(calls).toEqual([
      "bash -c curl -o- https://raw.githubusercontent.com/SonarSource/sonarqube-cli/refs/heads/master/user-scripts/install.sh | bash",
      "sonar auth status --format json",
      "sonar auth login -o team-org (interactive)",
      "sonar auth status --format json",
      "opencode plugin add github:SonarSource/sonarqube-agent-plugins#master",
      "sonar integrate opencode --non-interactive",
      "claude plugin install sonarqube@claude-plugins-official",
      "sonar integrate claude --non-interactive",
    ]);
    expect(steps.map((s) => s.state)).toEqual(["done", "ok", "done", "done", "done", "done"]);
    expect(stepLines(steps)[1]).toBe("ok      sign-in: https://sonarcloud.io (team-org)");
  });

  it("without a sign-in nothing is added; no terminal, no browser; a failing step names what to run by hand", () => {
    const a = pc({ commands: ["opencode"], sonar: true, tty: false });
    const s1 = sonarSetup(env(), { login: true, dryRun: false }, a.d);
    expect(a.calls).toEqual(["sonar auth status --format json"]);
    expect(s1.find((s) => s.what === "sign-in")).toMatchObject({ state: "todo", detail: "sign in once in the browser: sonar auth login; then dpek sonar setup again" });
    expect(s1.find((s) => s.what.startsWith("opencode"))).toMatchObject({ state: "skipped", detail: "after the sign-in" });
    const b = pc({ commands: ["codex"], sonar: true, signedIn: true, fail: ["codex plugin marketplace"] });
    const s2 = sonarSetup(env(), { login: true, dryRun: false }, b.d);
    expect(s2.find((s) => s.what === "codex: Sonar agent plugin")).toMatchObject({ state: "failed" });
    expect(s2.find((s) => s.what === "codex: Sonar agent plugin")?.detail).toContain("by hand: codex plugin marketplace add SonarSource/sonarqube-agent-plugins");
  });

  it("an opencode that has the plugin already gets no second one; a dry run changes nothing", () => {
    const e = env();
    mkdirSync(join(e.XDG_CONFIG_HOME!, "opencode"), { recursive: true });
    writeFileSync(join(e.XDG_CONFIG_HOME!, "opencode", "opencode.json"), JSON.stringify({ plugins: ["github:SonarSource/sonarqube-agent-plugins#master"] }));
    expect(opencodeHasSonarPlugin(e)).toBe(true);
    const a = pc({ commands: ["opencode"], sonar: true, signedIn: true });
    expect(sonarSetup(e, { login: true, dryRun: false }, a.d).find((s) => s.what === "opencode: Sonar agent plugin")?.state).toBe("ok");
    expect(a.calls).not.toContain("opencode plugin add github:SonarSource/sonarqube-agent-plugins#master");
    const dry = pc({ commands: ["opencode"] });
    const s = sonarSetup(env(), { login: true, dryRun: true }, dry.d);
    expect(dry.calls).toEqual([]);
    expect(s[0]).toMatchObject({ what: "SonarQube CLI", state: "todo" });
  });
});
