// Optional Linux end-to-end check of the installed npm tarball. Requires tmux, git and opencode 2 on PATH.
// The only model is a loopback fixture. The TUI, installer, CLI, git, side requests and keystrokes are real.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

if (!process.argv[2]) throw new Error("Usage: node cli/scripts/opencode-panel-smoke.mjs <installed dpek executable>");
const bin = resolve(process.argv[2]);
const root = mkdtempSync(join(tmpdir(), "dpek-ui-"));
const home = join(root, "home");
const cwd = join(root, "test-project");
const config = join(home, ".config", "opencode", "opencode.json");
const env = {
  HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
  XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
  PATH: dirname(bin) + delimiter + process.env.PATH, LANG: "C.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor",
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost",
};
const calls = [];
let release;
const busy = new Promise((done) => { release = done; });
const answer = "De klant blijft zichtbaar.";
const option = (label) => ({ label, steps: ["Klant", label], before: ["Klant", "Leeg"], after: ["Klant", label], benefit: "Zichtbaar", risk: "Controle nodig", detail: `Keuze ${label}` });
const server = createServer(async (req, res) => {
  let data = "";
  for await (const chunk of req) data += chunk;
  const body = JSON.parse(data || "{}");
  const prompt = body.messages?.at(-1)?.content;
  const question = typeof prompt === "string" ? prompt : JSON.stringify(prompt ?? "");
  calls.push(question);
  if (question === "Werk nog even door") await busy;
  const text = question.includes("Use OpenCode Browse") ? (question.includes("hoe werkt de filter") ? "Browse met focus ontvangen." : "Browse zonder invoer ontvangen.")
    : question.includes("DPEK_VISUAL")
    ? JSON.stringify({ title: "Regio controleren", options: ["Onbekend", "Uitvallijst", "Bronherstel"].map(option) })
    : question.includes("vervolgvraag") ? "Een tweede antwoord." : answer;
  const base = { id: "chatcmpl-demo", created: Math.floor(Date.now() / 1000), model: "test", usage: { prompt_tokens: 200, completion_tokens: 22, total_tokens: 222 } };
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const delta of [{ role: "assistant", content: "" }, { content: text }, {}]) {
      const row = { ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: delta.content === undefined ? "stop" : null }] };
      res.write("data: " + JSON.stringify(row) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  } else {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] }));
  }
});

const run = (cmd, args, dir = cwd) => {
  const result = spawnSync(cmd, args, { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0, `${cmd} ${args[0]} failed: ${result.error || result.stderr}`);
  return result.stdout.trimEnd();
};
const tm = (...args) => run("tmux", ["-S", join(root, "socket"), ...args]);
const keys = (...args) => tm("send-keys", "-t", "panel", ...args);
const text = (s) => keys("-l", s);
const screen = () => tm("capture-pane", "-pt", "panel");
const waitFor = async (label, condition = (s) => s.includes(label)) => {
  const limit = Date.now() + 15_000;
  do {
    const current = screen();
    if (condition(current)) return current;
    await pause(90);
  } while (Date.now() < limit);
  throw new Error(`Did not see ${label}\n${screen()}`);
};
const click = async (label) => {
  const lines = (await waitFor(label)).split("\n");
  const y = lines.findIndex((l) => l.includes(label)) + 1;
  const x = lines[y - 1].indexOf(label) + 2;
  text(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`);
};
const step = (s) => console.log(`PASS ${s}`);

try {
  mkdirSync(home);
  const branch = "feature/123-segment";
  const repos = ["input", "test-project", "report"].map((name) => {
    const path = join(root, name);
    mkdirSync(join(path, "models"), { recursive: true });
    const git = (...args) => run("git", args, path);
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(path, "dbt_project.yml"), `name: ${name}\n`);
    writeFileSync(join(path, "models", "raw.sql"), "select * from {{ source('example', 'raw') }}\n");
    writeFileSync(join(path, "models", "segment.sql"), "select * from {{ ref('raw') }}\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git("switch", "-q", "-c", branch);
    return { name, path, source: path };
  });
  writeFileSync(join(root, ".dpek-set.json"), JSON.stringify({ story: 123, storyTitle: "Klant per regio", branch, repos }));
  writeFileSync(join(cwd, "models", "segment.sql"), "select distinct * from {{ ref('input','raw') }}\n");
  writeFileSync(join(repos[2].path, "models", "dashboard.sql"), "select * from {{ ref('test-project','segment') }}\n");
  const before = run("git", ["diff"]);
  console.log(run("opencode", ["--version"]), "dpek", run(bin, ["--version"]));
  run(bin, ["skills", "install", "--client", "opencode", "--no-agents"]);
  const profile = (scope) => JSON.parse(run(bin, ["prefs", "profile", "--for", scope, "--json"]));
  for (const id of ["first", "second"]) run(bin, ["prefs", "learn", "Graag een tabel voor pipeline.", "--session", id, "--json"]);
  assert.equal(profile("pipeline").proposed[0]?.chats, 2);
  run(bin, ["jobs", "add", "--id", "123", "--task", "Klanttotaal", "--start"]);
  run(bin, ["jobs", "done", "--id", "123", "--job", "T1", "--failed", "--reason", "Totaal wijkt af"]);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const provider = { npm: "@ai-sdk/openai-compatible", name: "Example", options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "test" }, models: { test: { name: "Test" } } };
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), autoupdate: false, enabled_providers: ["demo"], model: "demo/test", small_model: "demo/test", provider: { demo: provider } }));
  tm("new-session", "-d", "-s", "panel", "-x", "160", "-y", "48", "opencode --standalone");
  await waitFor("Test Example");
  text("Leg de wijziging kort uit");
  keys("Enter");
  await waitFor("Paneel · /dpek");
  await waitFor("Agent klaar met eerste antwoord", (s) => s.includes(answer) && !s.includes("Agent bezig"));
  await click("▼ DPEK #123");
  assert.match(await waitFor("▶ DPEK #123"), /Mislukt · Klanttotaal/);
  await click("Mislukt · Klanttotaal");
  await waitFor("Totaal wijkt af");
  keys("Escape");
  await waitFor("closed task", (s) => !s.includes("Totaal wijkt af"));
  await click("▶ DPEK #123");
  await waitFor("± 2 gewijzigd");
  step("fold, inspect a failed job, reopen and count changed repositories");
  const beforeChoice = calls.length;
  await click("Voorkeuren · 1 voorstel");
  const offer = await waitFor("Ja, persoonlijk");
  assert.match(offer, /Alleen deze keer/);
  assert.match(offer, /Niet meer voorstellen/);
  await click("Ja, persoonlijk");
  await waitFor("Voorkeuren · 1 actief");
  assert.equal(profile("pipeline").active[0]?.value, "table");
  assert.deepEqual(profile("standup").active, []);
  await click("[Vergeet]");
  await waitFor("preference removed", (s) => !s.includes("[Vergeet]"));
  assert.deepEqual(profile("pipeline").active, []);
  assert.equal(calls.length, beforeChoice);
  keys("Escape");
  await waitFor("Paneel · /dpek");
  step("a failed job stays first, accept and forget one command preference without a model call");
  await click("[Browse]");
  await waitFor("Browse zonder invoer ontvangen.");
  assert(calls.some((p) => p.includes("Use OpenCode Browse") && p.includes("readOnly: true") && !p.includes("$ARGUMENTS")));
  text("/browse hoe werkt de filter");
  keys("Enter");
  await waitFor("Browse met focus ontvangen.");
  assert(calls.some((p) => p.includes("Use OpenCode Browse") && p.includes("hoe werkt de filter")));
  step("Browse button and /browse with a focus reach the main conversation");
  text("Werk nog even door");
  keys("Enter");
  await waitFor("Agent bezig", (s) => s.includes("Agent bezig") && calls.includes("Werk nog even door"));
  await click("[/btw]");
  await waitFor("Stel je eigen vraag");
  keys("v");
  await waitFor("Tussendoor · eigen vraag");
  text("Waarom ontbreekt de regio?");
  keys("Enter");
  await waitFor("Visualiseer dit");
  assert.match(screen(), /1\/1 · Waarom ontbreekt de regio/);
  assert.match(calls.at(-1), /side question/);
  release();
  step("free side question during a pending main turn");
  keys("1");
  await waitFor("Doorvragen", (s) => s.includes("Vervolg op") || s.includes("esc") && s.match(/Doorvragen\s+esc/));
  text("vervolgvraag");
  keys("Enter");
  await waitFor("Een tweede antwoord.");
  assert(calls.some((p) => p.includes("vervolgvraag") && p.includes(answer)));
  keys("5");
  await waitFor("1/2 · Waarom");
  keys("3");
  await waitFor("C · Bronherstel");
  keys("Right");
  await waitFor("› B · Uitvallijst");
  keys("6");
  const delta = await waitFor("local and proposed delta", (s) => s.includes("Oplossing · Voor en na") && s.includes("Klant → Uitvallijst") && s.includes("DISTINCT"));
  assert.match(delta, /Van origin\/main/);
  keys("8");
  await waitFor("Specificeer wat je wilt zien");
  text("Volg K017");
  keys("Enter");
  await waitFor("focus on the chosen alternative", (s) => s.includes("Focus · Volg K017") && calls.at(-1)?.includes("Volg K017") && s.includes("› B · Uitvallijst") && s.includes("Na ") && s.includes("Als concept in chat"));
  keys("z");
  await waitFor("chosen alternative in the draft", (s) => /Concept voor de hoofdchat[\s\S]{1,420}B · Uitvallijst/.test(s));
  keys("Escape");
  await waitFor("draft dismissed", (s) => !s.includes("Concept voor de hoofdchat") && s.includes("› B · Uitvallijst"));
  step("follow-up, history, three alternatives, choice B and local before/after");
  keys("y");
  await waitFor("Oplossing · Overzicht");
  await waitFor("input::raw → segment");
  const count = calls.length;
  keys("4");
  await waitFor("Toon selectie (3)");
  keys("Enter");
  await waitFor("report/dashboard");
  keys("4");
  await waitFor("Toon selectie (3)");
  keys("Down", "Down", "Down", "Enter");
  await waitFor("Toon selectie (2)");
  keys("Enter");
  await waitFor("Meerdere repo’s · input · test-project · Overzicht");
  await waitFor("input/raw → test-project/segment");
  assert(!screen().includes("report/dashboard"));
  await click("test-project · open repo");
  await waitFor("Hele repo · test-project · Overzicht");
  await waitFor("kies onderdeel");
  keys("q");
  await waitFor("Meerdere repo’s · input · test-project · Overzicht");
  keys("2");
  await waitFor("Kies één repo");
  text("test-project");
  keys("Enter");
  await waitFor("Kies een bestand");
  text("segment");
  keys("Enter");
  await waitFor("Onderdeel · test-project · models/segment.sql");
  await waitFor("input::raw → segment");
  keys("q");
  await waitFor("Meerdere repo’s · input · test-project · Overzicht");
  assert.equal(calls.length, count);
  step("local chain, subset, full repository, single item and back without model calls");
  keys("Escape");
  await waitFor("Paneel · /dpek");
  text("Bestaande tekst");
  await waitFor("Bestaande tekst");
  await click("[/btw]");
  await waitFor("Als concept in chat");
  keys("4");
  await waitFor("Concept voor de hoofdchat");
  keys("Enter");
  const result = await waitFor("draft in the main editor", (s) => !s.includes("Concept voor de hoofdchat") && s.includes("Wacht met wijzigingen op mijn akkoord"));
  assert(result.indexOf("Bestaande tekst") >= 0 && result.indexOf("Bestaande tekst") < result.indexOf("Wacht met wijzigingen"));
  assert.equal(calls.length, count);
  assert.equal(run("git", ["diff"]), before);
  step("draft appended, existing text retained, nothing sent or applied");
  await click("[/btw]");
  await waitFor("Open /btw van opencode");
  keys("8");
  await waitFor("native /btw", (s) => /\/btw\s+esc/.test(s));
  keys("Escape");
  await waitFor("draft restored", (s) => !/\/btw\s+esc/.test(s) && s.includes("Bestaande tekst"));
  step("native /btw remains available");
} finally {
  release();
  try { tm("kill-server"); } catch { /* not started */ }
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
}
