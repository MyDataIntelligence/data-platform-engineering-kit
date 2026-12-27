// dpek demo: show finished stories. `start` reads the facts and makes one file to fill in; `slides` is the sprint review for
// users, `live` the page with Fabric links to show it to the team. Reads only: nothing is written to Azure DevOps or Fabric.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import * as D from "../lib/demo.js";
import { DpekError } from "../lib/errors.js";
import { outputLanguage } from "../lib/language.js";
import { pool } from "../lib/pool.js";
import { markShot } from "../lib/shotMark.js";
import { portalUrl, slugOf } from "../lib/workshop.js";
import { failed, jsonOf, runner } from "./workshop.js";

const NL = "\n";

export const DEMO_USAGE = [
  'dpek demo start (--story <id>[,<id>] | --sprint current|<name> [--team <team>]) [--title "<title>"] [--id <slug>] [--env DEV|ACC|PRD | --workspace <name|id>] [--all] [--lang nl|en] [--json]   reads the stories, their criteria and pull requests and the Fabric items they changed into one file to fill in (demo.json); a sprint: its finished stories, --all: every story. Again with the same demo: new facts and links, the words you wrote stay',
  "    the links go to --workspace, else to the workspace of --env (team.yaml fabric.environments), else to the one of the current feature branch",
  "dpek demo list [--json]                                                       the demos on this PC",
  "dpek demo items --id <slug> [--json]                                          everything in the workspace of the demo, each with its portal link",
  "dpek demo shots --id <slug> [--json]                                          the screenshots to take: per step its link, what to capture there, the file to save it as, and which are made",
  "dpek demo mark --id <slug> --shot <shot> [--mask x,y,w,h]... [--box x,y,w,h] [--crop x,y,w,h] [--json]   on images/<shot>.png: names covered, one frame, the crop; the original stays on this PC",
  "dpek demo check --id <slug> [--for slides|live] [--json]                      what is missing or not fit for its audience",
  "dpek demo slides --id <slug> [--template <.pptx|.potx>] [--json]              the sprint review, for users: a PowerPoint with per story now and later, its screenshots (1 to 3), and what it means for you, without technology; in the team's own PowerPoint when team.yaml workshop.slides or --template names it",
  "dpek demo live --id <slug> [--json]                                           the team review: a page with what you tell, the links to open in order (Fabric, the run, the repository, the website) and what you point at",
  "    The files are in <config home>/demos; nothing goes into the repository.",
].join(NL);

type V = Record<string, string | boolean | undefined>;
const str = (v: V, k: string): string | undefined => (typeof v[k] === "string" && (v[k] as string).trim() ? (v[k] as string).trim() : undefined);
const dpek = (ctx: Ctx, argv: string[]) => runner.dpek(ctx, argv);

interface ShownItem {
  id: number;
  title: string;
  state: string;
  stateCategory?: string;
  type?: string;
  url: string;
  sections: { heading: string; markdown: string }[];
  development?: { prs?: { repo: string; id: number; title: string; status: string; url: string }[]; builds?: { id: number; url: string }[] };
}

const rows = <T>(j: { result?: T[] } | T[]): T[] => (Array.isArray(j) ? j : (j.result ?? []));

/** Where the links go. A workspace that cannot be found is said, never guessed. */
async function workspaceOf(ctx: Ctx, v: V): Promise<{ id: string; name: string }> {
  let name = str(v, "workspace");
  const { loadTeamNear } = await import("../lib/team.js");
  const { environmentsOf } = await import("../lib/releaseEnv.js");
  const envs = environmentsOf(loadTeamNear(ctx.cwd));
  const named = Object.keys(envs).filter((e) => envs[e].workspace);
  const env = str(v, "env")?.toUpperCase();
  if (!name && env) {
    name = envs[env]?.workspace;
    if (!name) throw new DpekError(`team.yaml has no fabric.environments.${env}.workspace${named.length ? `; it has ${named.join(", ")}` : ""}`);
  }
  if (!name) {
    const r = await dpek(ctx, ["fabric", "branch-workspace", "--json"]);
    const j = r.code === 0 ? jsonOf<{ result?: { status?: string; id?: string; name?: string } }>(r, "the branch's Fabric workspace").result : undefined;
    if (j?.status === "found" && j.id) return { id: j.id, name: j.name ?? j.id };
    throw new DpekError(`which Fabric workspace? This branch has none of its own: --workspace <name>${named.length ? ` or --env ${named.join("|")}` : ""}`);
  }
  const r = await dpek(ctx, ["fabric", "workspaces", "--json"]);
  if (r.code !== 0) throw failed(r, "the Fabric workspaces");
  const want = name.toLowerCase();
  const hit = rows<{ id: string; displayName?: string; name?: string }>(jsonOf(r, "the Fabric workspaces")).find((w) => w.id.toLowerCase() === want || (w.displayName ?? w.name ?? "").toLowerCase() === want);
  if (!hit) throw new DpekError(`Fabric workspace '${name}' was not found for your account (dpek fabric workspaces)`);
  return { id: hit.id, name: hit.displayName ?? hit.name ?? hit.id };
}

async function linksOf(ctx: Ctx, ws: { id: string }): Promise<D.Link[]> {
  const r = await dpek(ctx, ["fabric", "items", "--workspace", ws.id, "--json"]);
  if (r.code !== 0) throw failed(r, "the items of the workspace");
  return rows<{ id: string; displayName: string; type: string }>(jsonOf(r, "the items of the workspace"))
    .filter((i) => i.type !== "SQLEndpoint")
    .map((i) => ({ id: i.id, name: i.displayName, type: i.type, ...portalUrl(ws.id, i) }));
}

/** The changed paths of a pull request in any repository of the organisation (its last iteration, no git), and the branch that holds them. */
async function changeOf(ctx: Ctx, url: string): Promise<{ files: string[]; branch: string }> {
  const m = /\/([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)$/.exec(url);
  if (!m) return { files: [], branch: "" };
  const { storiesOf } = await import("../lib/stories/core.js");
  const c = storiesOf(ctx, {}, false).b.client.forProject(decodeURIComponent(m[1]));
  const pr = `git/repositories/${m[2]}/pullrequests/${m[3]}`;
  const p = await c.get<{ status?: string; sourceRefName?: string; targetRefName?: string }>(pr);
  const branch = ((p.status === "completed" ? p.targetRefName : p.sourceRefName) ?? "").replace(/^refs\/heads\//, "");
  const last = Math.max(0, ...(await c.list<{ id: number }>(`${pr}/iterations`)).map((i) => i.id));
  if (!last) return { files: [], branch };
  const r = await c.get<{ changeEntries?: { item?: { path?: string; isFolder?: boolean } }[] }>(`${pr}/iterations/${last}/changes`, { $top: "2000" });
  return { files: (r.changeEntries ?? []).flatMap((e) => (e.item?.path && !e.item.isFolder ? [e.item.path.replace(/^\//, "")] : [])), branch };
}
/** A test puts its own reader in. */
export const reader = { changeOf };

const ORDER = ["Report", "DataPipeline", "Notebook", "Lakehouse", "Warehouse"];
const rank = (t: string) => (ORDER.indexOf(t) + 1 || ORDER.length + 1);

async function storyOf(ctx: Ctx, item: ShownItem, ws: { id: string } | undefined, links: D.Link[], notes: string[]): Promise<D.DemoStory> {
  const desc = item.sections[0]?.markdown ?? "";
  const from = item.sections.map((s) => D.fromStory(s.markdown)).find((x) => x.now || x.later) ?? D.fromStory(desc);
  const prs = (item.development?.prs ?? []).filter((p) => p.status !== "abandoned");
  const files: string[] = [];
  const repo: string[] = [];
  for (const p of prs) {
    try {
      const c = await reader.changeOf(ctx, p.url);
      files.push(...c.files);
      const at = D.repoUrl(p.url, c.files, c.branch);
      if (at) repo.push(at);
    } catch (e) {
      notes.push(`story ${item.id}: the files of pull request !${p.id} could not be read (${(e as Error).message.split(NL)[0]})`);
    }
  }
  const c = await dpek(ctx, ["criteria", "status", "--id", String(item.id), "--json"]);
  const criteria = c.code === 0 ? (jsonOf<{ criteria?: { text: string; result: "pass" | "fail" | "notrun"; evidence?: string }[] }>(c, "the criteria").criteria ?? []) : [];
  const items = D.changedItems(files)
    .map((i) => ({ ...i, link: links.find((l) => l.name.toLowerCase() === i.name.toLowerCase() && l.type.toLowerCase() === i.type.toLowerCase()) }))
    .sort((a, b) => rank(a.type) - rank(b.type));
  const gone = items.filter((i) => !i.link);
  if (links.length && gone.length) notes.push(`story ${item.id}: not in this workspace: ${gone.map((i) => `${i.name} (${i.type})`).join(", ")}`);
  const build = [...(item.development?.builds ?? [])].sort((a, b) => b.id - a.id)[0]?.url;
  const show = D.proposedSteps(item.id, { items, build, repo });
  const runs: D.Facts["runs"] = [];
  for (const x of show.filter((y) => y.kind === "run")) {
    const l = D.linkOf(x, links);
    if (typeof l === "string" || !l.id || !ws) continue;
    const r = await dpek(ctx, ["fabric", "jobs", "--workspace", ws.id, "--item", l.id, "--top", "1", "--json"]);
    const j = r.code === 0 ? rows<{ status: string; startTimeUtc?: string; endTimeUtc?: string }>(jsonOf(r, "the runs"))[0] : undefined;
    if (j) runs.push({ item: x.item!, status: j.status, ...(j.startTimeUtc ? { start: j.startTimeUtc } : {}), ...(j.endTimeUtc ? { end: j.endTimeUtc } : {}) });
    else notes.push(`story ${item.id}: ${r.code === 0 ? `${x.item} has no run yet: run it before the review, or take that step out` : `the runs of ${x.item} could not be read`}`);
  }
  return {
    id: item.id,
    url: item.url,
    users: D.usersNotice(files),
    title: item.title,
    ...from,
    todo: "",
    live: "",
    noPicture: "",
    show,
    how: "",
    choice: "",
    watch: "",
    question: "",
    facts: {
      state: item.state,
      done: ["Completed", "Resolved"].includes(item.stateCategory ?? ""),
      prs: prs.map(({ id, repo, title, status, url }) => ({ id, repo, title, status, url })),
      criteria: criteria.map(({ text, result }) => ({ text, result })),
      items,
      runs,
      tables: D.changedTables(files),
      source: [item.title, ...item.sections.map((s) => s.markdown), ...criteria.map((x) => x.evidence ?? "")].join(NL),
    },
  };
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(
    rest,
    {
      story: { type: "string" },
      sprint: { type: "string" },
      team: { type: "string" },
      title: { type: "string" },
      id: { type: "string" },
      env: { type: "string" },
      workspace: { type: "string" },
      all: { type: "boolean" },
      lang: { type: "string" },
      shot: { type: "string" },
      mask: { type: "string", multiple: true },
      box: { type: "string", multiple: true },
      crop: { type: "string" },
      for: { type: "string" },
      template: { type: "string" },
      json: { type: "boolean" },
    },
    false,
  );
  const v = p.values as V;
  const out = (data: unknown, text: string) => ctx.out(v.json ? JSON.stringify(data) : text);

  if (sub === "start") {
    const ids = (str(v, "story") ?? "").split(",").map((x) => x.trim().replace(/^(AB)?#/i, "")).filter(Boolean);
    const bad = ids.find((x) => !/^\d+$/.test(x));
    if (bad) throw new DpekError(`'${bad}' is not a story id`);
    const sprint = str(v, "sprint");
    if (!ids.length === !sprint) throw new DpekError("which stories? --story 123,124 or --sprint current (one of the two)");
    let title = str(v, "title");
    let sprintName: string | undefined;
    if (sprint) {
      // the team of the stories board on this PC, else the project's default team
      const { storiesOf } = await import("../lib/stories/core.js");
      const saved = () => {
        try {
          return storiesOf(ctx, {}, false).settings.team;
        } catch {
          return undefined; // no organisation known here: the sprint command says what to do
        }
      };
      const team = str(v, "team") ?? saved();
      const r = await dpek(ctx, ["boards", "sprint", "items", ...(team ? ["--team", team] : []), ...(sprint.toLowerCase() === "current" ? [] : ["--sprint", sprint]), "--json"]);
      if (r.code !== 0) throw failed(r, "the items of the sprint");
      const j = jsonOf<{ sprint: string; items: { id: number; type: string }[] }>(r, "the items of the sprint");
      sprintName = j.sprint;
      ids.push(...j.items.filter((i) => !/^(task|test case|test suite|test plan|epic|feature)$/i.test(i.type)).map((i) => String(i.id)));
      if (!ids.length) throw new DpekError(`${j.sprint} has no stories`);
    }
    const notes: string[] = [];
    const shown = await pool([...new Set(ids)], 4, async (id) => {
      const r = await dpek(ctx, ["stories", "show", "--id", id, "--json"]);
      if (r.code !== 0) throw failed(r, `story ${id}`);
      return jsonOf<ShownItem>(r, `story ${id}`);
    });
    const open = shown.filter((s) => !["Completed", "Resolved"].includes(s.stateCategory ?? ""));
    const take = sprint && !v.all ? shown.filter((s) => !open.includes(s)) : shown;
    if (sprint && !v.all && open.length) notes.push(`not finished, left out (--all takes them too): ${open.map((s) => `${s.id} ${s.title}`).join("; ")}`);
    if (!take.length) throw new DpekError(`no finished stories in ${sprintName}: --all takes the open ones too`);
    const slug = str(v, "id") ?? slugOf(sprintName ?? `story ${ids.join(" ")}`);
    if (!/^[a-z0-9-]+$/.test(slug)) throw new DpekError("--id is lower-case letters, digits and hyphens");
    const old = existsSync(D.demoFile(ctx.env, slug)) ? D.readDemo(ctx.env, slug) : undefined;

    // without a workspace the slides can still be made: said, and the links come with the next start
    let ws: { id: string; name: string } | undefined;
    let links: D.Link[] = [];
    try {
      ws = !str(v, "workspace") && !str(v, "env") && old?.workspace ? old.workspace : await workspaceOf(ctx, v);
      links = await linksOf(ctx, ws);
    } catch (e) {
      if (str(v, "workspace") || str(v, "env")) throw e;
      notes.push(`no Fabric links yet: ${(e as Error).message}`);
    }
    const lang: D.Lang = str(v, "lang") === "en" ? "en" : str(v, "lang") === "nl" ? "nl" : (old?.lang ?? outputLanguage(ctx.cwd));
    title ??= sprintName ?? (take.length === 1 ? take[0].title : `Stories ${take.map((s) => s.id).join(", ")}`);
    const stories: D.DemoStory[] = [];
    for (const s of take) stories.push(await storyOf(ctx, s, ws, links, notes));
    const demo = D.merge(old, { slug, title, lang, ...(ws ? { workspace: ws } : {}), allowWords: [], numbers: [], stories });
    const folder = D.demoFolder(ctx.env, slug);
    mkdirSync(join(folder, "images"), { recursive: true });
    D.writeDemo(ctx.env, demo);
    const file = D.demoFile(ctx.env, slug);
    return out({ id: slug, file, workspace: ws ?? null, notes, stories: demo.stories.map((s) => ({ ...s, facts: { ...s.facts, source: undefined } })) }, [
      `demo ${slug}: ${file}${old ? " (new facts, your words kept)" : ""}`,
      ...(ws ? [`  workspace: ${ws.name}`] : []),
      ...demo.stories.flatMap((s) => [`  ${s.id} ${s.title}${s.users ? "" : " (only the team notices it: one line in the sprint review)"}`, ...s.facts.items.filter((i) => i.link).map((i) => `      ${i.name} (${i.type}): ${i.link!.url}`), ...(s.facts.tables.length ? [`      tables: ${s.facts.tables.join(", ")} (open them in the lakehouse or warehouse)`] : [])]),
      ...notes.map((n) => `  ! ${n}`),
      `  next: fill in the empty fields and take out the steps that show nothing, take the screenshots (dpek demo shots --id ${slug}), then dpek demo slides --id ${slug} (users) or dpek demo live --id ${slug} (team)`,
    ].join(NL));
  }

  if (sub === "list") {
    const rows: { id: string; title: string; stories: number[]; folder: string }[] = [];
    const unreadable: string[] = [];
    for (const slug of D.listDemos(ctx.env)) {
      try {
        const d = D.readDemo(ctx.env, slug);
        const stories = d.stories.map((s) => s.id);
        if (d.slug !== slug || typeof d.title !== "string" || stories.some((id) => !Number.isSafeInteger(id) || id < 1))
          throw new DpekError("invalid demo metadata");
        rows.push({ id: slug, title: d.title, stories, folder: D.demoFolder(ctx.env, slug) });
      } catch {
        unreadable.push(JSON.stringify(slug));
      }
    }
    const empty = unreadable.length ? "no readable demos on this PC" : "no demos on this PC yet: dpek demo start --story <id>";
    out(rows, rows.map((d) => `${d.id}: ${d.title} (${d.stories.length} stories)`).join(NL) || empty);
    if (unreadable.length) throw new DpekError(`invalid or unreadable demo.json for ${unreadable.join(", ")}; check those files or run dpek demo start again`);
    return;
  }
  if (!["items", "shots", "mark", "check", "slides", "live"].includes(sub ?? "")) throw new DpekError(`usage:${NL}${DEMO_USAGE}`);

  const id = str(v, "id") ?? p.positionals[0];
  if (!id) throw new DpekError("which demo? --id <slug> (dpek demo list)");
  const d = D.readDemo(ctx.env, id);
  const folder = D.demoFolder(ctx.env, d.slug);

  if (sub === "mark") {
    const shot = str(v, "shot") ?? "";
    const steps = d.stories.flatMap((x) => x.show ?? []);
    const s = steps.find((x) => x.shot === shot && /^[\w-]+$/.test(shot));
    if (!s) throw new DpekError(`--shot is a screenshot of this demo: ${steps.map((x) => x.shot).join(", ")}`);
    const r = markShot(join(folder, D.shotFile(s)), D.shotFile(s), { masks: (p.values.mask as string[] | undefined) ?? [], boxes: (p.values.box as string[] | undefined) ?? [], crop: str(v, "crop") });
    return out({ id: d.slug, shot: s.shot, ...r }, `${D.shotFile(s)}: ${r.width}×${r.height}, ${r.kb} KB; look at it: no name may be readable`);
  }

  const links = d.workspace ? await linksOf(ctx, d.workspace) : [];
  if (sub === "items") {
    if (!d.workspace) throw new DpekError(`demo ${d.slug} has no workspace yet: dpek demo start again with --workspace <name> or --env <DEV|ACC|PRD>`);
    return out({ workspace: d.workspace, items: links }, [`${d.workspace.name}:`, ...links.map((l) => `  ${l.name} (${l.type}): ${l.url}${l.verified ? "" : " (link not tried)"}`)].join(NL));
  }

  if (sub === "shots") {
    const shots = d.stories.flatMap((s) =>
      (s.show ?? []).map((x) => {
        const l = D.linkOf(x, links);
        const bad = typeof l === "string";
        return { story: s.id, shot: x.shot, kind: x.kind, slide: !!x.slide, ...(bad ? { problem: l } : { url: l.url, capture: D.captureHint(x, l.type) }), file: join(folder, D.shotFile(x)), made: D.hasShot(folder, x) };
      }),
    );
    return out({ id: d.slug, shots }, [`${shots.filter((x) => x.made).length} of ${shots.length} screenshots of ${d.slug} made:`, ...shots.map((x) => `  ${x.made ? "✓" : "-"} ${x.shot} (${x.kind}${x.slide ? ", on a slide" : ""}): ${"problem" in x ? x.problem : `${x.url}${NL}      capture ${x.capture}; save as ${x.file}`}`)].join(NL));
  }

  const what = sub === "check" ? (str(v, "for") ?? "slides") : sub;
  if (what !== "slides" && what !== "live") throw new DpekError("--for is slides (users) or live (team)");
  const checked = D.checkDemo(d, folder, links, what);
  const said = [...checked.errors.map((e) => `  ✗ ${e}`), ...checked.notes.map((n) => `  ! ${n}`)];
  if (sub === "check") {
    out({ id: d.slug, for: what, ...checked }, said.length ? [`demo ${d.slug} for ${what}:`, ...said].join(NL) : `demo ${d.slug}: ready for ${what}`);
    if (checked.errors.length) throw new DpekError(`${checked.errors.length} to fix in ${D.demoFile(ctx.env, d.slug)}`);
    return;
  }
  if (checked.errors.length) throw new DpekError([`fix ${D.demoFile(ctx.env, d.slug)}:`, ...said].join(NL));
  const notes = checked.notes.map((n) => `  ! ${n}`);
  const nl = d.lang === "nl";

  if (sub === "slides") {
    const { slidesTemplate, writeDeck } = await import("../lib/teamSlides.js");
    const { demoDeck } = await import("../lib/demoDeck.js");
    const file = join(folder, nl ? "sprint-review.pptx" : "sprint-review-en.pptx");
    await writeDeck(file, await slidesTemplate(ctx, str(v, "template")), (house) => demoDeck(d, folder, links, house));
    return out({ id: d.slug, file, notes: checked.notes }, [`sprint review ${d.title}: ${file}`, ...notes, "  look at every slide before you show it"].join(NL));
  }
  const { livePage, liveText } = await import("../lib/demoPage.js");
  const wsUrl = d.workspace && portalUrl(d.workspace.id).url;
  const file = join(folder, nl ? "teamreview.html" : "team-review.html");
  writeFileSync(file, livePage(d, links, folder, wsUrl), "utf8");
  out({ id: d.slug, file, workspace: d.workspace ?? null, text: liveText(d, links, wsUrl), notes: checked.notes }, [liveText(d, links, wsUrl), "", `page to keep open beside Fabric: ${file}`, ...notes].join(NL));
}
