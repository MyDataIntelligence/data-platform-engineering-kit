// `dpek goal suggest` before the goal: two short questions, so a user who wants to get going is not held up by a form.
//   1 Task:      Gewoon doen | Bouwen tot een PR | Uitzoeken   (Hervatten first, after earlier work)
//                Gewoon doen has no second question, no goal and no pull request unless the request asks for one.
//                Which kind of building (story, bug, quick fix) or finding out (the cause of a failure, research, a look in
//                the code) it is, the request and the work item say; a user who names another kind gets that one.
//   2 Approach:  Standaard | Snel | Grondig | Zelf kiezen      (Uitzoeken: Standaard | Ook oplossen | Zelf kiezen)
//                A package is a set of ticks of the form below. "Zelf kiezen" opens that form.
// The form (--form), one tab per subject, the options the way the work goes:
//   Story, Bug, Vrije taak:  Refinen · Bouwen · Testen · Pull request · Review · Afronden
//   Snelle fix:              Bouwen · Testen · Pull request
//   Fout uitzoeken:          Bronnen · Hulp · Daarna
//   Research:                Aanpak · Afronden
// The advice says "(aanbevolen)": a question tool cannot tick options beforehand (opencode's cannot), the user ticks. Only
// options that apply to the repository are shown (preflight, Fabric, data before/after). Every question has a free-text
// answer too: it becomes a line of the goal (--extra). Then a read-only check per tick, the plan per tick and the goal with
// a criterion per tick.
import { DpekError } from "./errors.js";
import { justDoIt, type GoalSuggestion } from "./goalSuggest.js";
import type { PendingTest } from "./prPendingTest.js";
import ROWS from "./goalMenuOptions.json" with { type: "json" };

export type TaskKind = "resume" | "now" | "story" | "bug" | "quickfix" | "diagnose" | "research" | "search" | "free";
type WorkKind = Exclude<TaskKind, "search" | "resume" | "now">;
type Show = "on" | "off" | "-";
type Tab = "aanpak" | "bronnen" | "hulp" | "refinen" | "bouwen" | "testen" | "pr" | "review" | "daarna" | "afronden";
type Two = { nl: string; en: string };

/** What the repository and the work item have: an option that cannot apply is not shown. */
export interface MenuFacts {
  story?: number;
  /** the work item is a Bug */
  bug?: boolean;
  branch: string;
  target: string;
  /** the PR this branch has already */
  pr?: string;
  fabric: boolean;
  /** team.yaml has a deploy job to run locally (dpek preflight) */
  preflight: boolean;
  /** team.yaml has dataChecks (dpek pr data-diff) */
  dataChecks: boolean;
  /** team.yaml robot, or .robot files */
  robot: boolean;
  /** earlier work on this branch or story (a commit, a PR, a run, a goal): resuming is offered */
  earlier?: boolean;
  /** the team's integration test: the Robot pipeline, else the pipeline whose purpose says so (team.yaml) */
  integration?: PendingTest;
  wiki: { title: string; page: string }[];
}

interface Opt {
  id: string;
  tab: Tab;
  /** another tab for one kind (Fout uitzoeken records its fix under Daarna) */
  tabFor?: Partial<Record<WorkKind, Tab>>;
  /** a short name, the one the user ticks */
  label: Two;
  /** what it does, one line under the label */
  help: Two;
  /** per kind: on (advised), off (offered) or - (not shown) */
  show: Partial<Record<WorkKind, Show>>;
  applies?: (f: MenuFacts) => boolean;
  /** advised anyway when this holds (a linked wiki page is touched, "minimaal" or "pipeline" in the request) */
  auto?: (f: MenuFacts, request: string) => boolean;
  /** the criterion of the goal; none: the tick only changes how the work is done */
  crit?: (f: MenuFacts, nl: boolean, picked: string[]) => string;
  short?: Two;
  plan?: Two;
  /** a read-only check, before the goal, that this step can run here; its outcome makes the goal concrete */
  check?: (f: MenuFacts, nl: boolean) => string;
  /** how the work is done with this tick, said after the goal */
  how?: Two;
}

const t = (nl: string, en: string): Two => ({ nl, en });
const pipelineName = (f: MenuFacts, nl: boolean) => (f.integration?.what ?? (nl ? "de integratietest" : "the integration test")).replace(/ (op|voor|on|for) (deze|this) branch$/, "");
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);
const MINIMAL = /\b(minimaal|minimale|minimal|zo\s+klein\s+mogelijk|alleen\s+het\s+nodige)\b/i;
const THOROUGH = /\b(grondig|diepgaand|thorough|in\s+depth)\b/i;
const FAST = /\b(snel|quick(ly)?|fast)\b/i;
const PIPELINE = /\b(pipeline|build|ci|_build\/results|buildId)\b/i;
const FABRIC = /\b(fabric|notebook|lakehouse|spark)\b/i;
const ROBOT = /\brobot\b/i;

/** One option as goalMenuOptions.json keeps it: texts per language, {story}, {branch} and {target} filled in when asked. */
interface Row {
  id: string;
  tab: Tab;
  tabFor?: Partial<Record<WorkKind, Tab>>;
  /** on, off or - for story, bug, diagnose, research, free and quickfix, space-separated */
  show: string;
  applies?: keyof typeof APPLIES;
  auto?: keyof typeof AUTO;
  label: [string, string];
  help: [string, string];
  crit?: [string, string];
  short?: [string, string];
  plan?: [string, string];
  check?: [string, string];
  how?: [string, string];
}

const APPLIES = {
  fabric: (f: MenuFacts) => f.fabric,
  preflight: (f: MenuFacts) => f.preflight,
  dataChecks: (f: MenuFacts) => f.dataChecks,
  robot: (f: MenuFacts) => f.robot,
  story: (f: MenuFacts) => !!f.story,
  storyNotBug: (f: MenuFacts) => !!f.story && !f.bug,
};
const AUTO = {
  minimal: (_f: MenuFacts, r: string) => MINIMAL.test(r),
  thorough: (_f: MenuFacts, r: string) => THOROUGH.test(r),
  fast: (_f: MenuFacts, r: string) => FAST.test(r),
  pipeline: (_f: MenuFacts, r: string) => PIPELINE.test(r),
  fabric: (_f: MenuFacts, r: string) => FABRIC.test(r),
  robot: (_f: MenuFacts, r: string) => ROBOT.test(r),
  wiki: (f: MenuFacts) => f.wiki.length > 0,
};

/** The texts that depend on more than {story}, {branch} or {target}: the story, the pipeline, an existing PR, the wiki pages. */
const CODED: Record<string, Pick<Opt, "crit" | "check">> = {
  reproduce: {
    crit: (f, nl) => nl ? `De bug eerst gereproduceerd met een test die rood is en na de fix groen${f.story ? ` (#${f.story})` : ""}` : `The bug reproduced first with a test that is red and green after the fix${f.story ? ` (#${f.story})` : ""}`,
    check: (f, nl) => (f.story ? `dpek workitem get --id ${f.story} --full; ` : "") + (nl ? "de test die de bug laat zien is aan te wijzen" : "the test that shows the bug can be named"),
  },
  minimal: {
    crit: (_f, nl, picked) => nl ? `Minimale wijziging: alleen de regels die nodig zijn; geen refactor, geen opruimwerk${picked.includes("unit-tests") ? "" : ", geen nieuwe tests"}` : `Minimal change: only the lines that are needed; no refactoring, no clean-up${picked.includes("unit-tests") ? "" : ", no new tests"}`,
  },
  integration: {
    crit: (f, nl) => `${cap(pipelineName(f, nl))} ${nl ? "groen voor deze branch en/of de PR" : "green for this branch and/or the PR"}${f.integration?.command ? ` (${nl ? "starten" : "start"}: ${f.integration.command})` : ""}; ${nl ? "een rode run: eerst dpek pipeline since-green --run <id>, alle fouten in één keer" : "a red run: first dpek pipeline since-green --run <id>, every error at once"}`,
    check: (f, nl) => f.integration?.command ? (nl ? `de test is bekend: ${f.integration.command}` : `the test is known: ${f.integration.command}`) : (nl ? "dpek pipeline def list (welke pipeline de integratietest is; geen: zeg het)" : "dpek pipeline def list (which pipeline is the integration test; none: say so)"),
  },
  pr: {
    crit: (f, nl) => (f.pr
      ? (nl ? `De bestaande pull request ${f.pr} bijgewerkt` : `The existing pull request ${f.pr} updated`)
      : (nl ? `Pull request van ${f.branch} naar ${f.target}` : `Pull request from ${f.branch} to ${f.target}`)) + (nl ? ", het teamtemplate volledig ingevuld en elke gedraaide test met resultaat en bewijs erin (dpek pr create / dpek pr update, dpek pr tests add)" : ", the team template filled in completely and every test that ran with its result and evidence in it (dpek pr create / dpek pr update, dpek pr tests add)"),
  },
  wiki: {
    crit: (f, nl) => f.wiki.length
      ? f.wiki.map((w) => (nl ? `Wiki "${w.title}" bijgewerkt (dpek wiki update --page "${w.page}" --body-file <bestand>)` : `Wiki "${w.title}" updated (dpek wiki update --page "${w.page}" --body-file <file>)`)).join("; ")
      : (nl ? "De wiki bijgewerkt waar dit hoort, met de link in het doel (dpek wiki update --page <pagina> --body-file <bestand>)" : "The wiki updated where this belongs, with the link in the goal (dpek wiki update --page <page> --body-file <file>)"),
    check: (f, nl) => f.wiki.length ? f.wiki.map((w) => `dpek wiki read --page "${w.page}"`).join("; ") + (nl ? " (de pagina bestaat; zet de link in het doel)" : " (the page exists; put the link in the goal)") : (nl ? "dpek wiki links list en dpek wiki read --page <pagina> (welke pagina; zet de link in het doel)" : "dpek wiki links list and dpek wiki read --page <page> (which page; put the link in the goal)"),
  },
};

const fill = (text: string, f: MenuFacts) => text.replace(/\{(story|branch|target)\}/g, (_m, k: "story" | "branch" | "target") => String(f[k] ?? ""));
const pair = (x?: [string, string]) => (x ? t(x[0], x[1]) : undefined);
const said = (x?: [string, string]) => (x ? (f: MenuFacts, nl: boolean) => fill(nl ? x[0] : x[1], f) : undefined);
const KIND_COLUMNS: WorkKind[] = ["story", "bug", "diagnose", "research", "free", "quickfix"];

/** In the order the work goes: the tabs, and the options within a tab (goalMenuOptions.json, the texts that vary in CODED). */
export const OPTIONS: Opt[] = (ROWS as Row[]).map((r) => {
  const cols = r.show.split(/\s+/);
  return {
    id: r.id,
    tab: r.tab,
    tabFor: r.tabFor,
    label: pair(r.label)!,
    help: pair(r.help)!,
    show: Object.fromEntries(KIND_COLUMNS.map((k, i) => [k, (cols[i] ?? "-") as Show])),
    applies: r.applies ? APPLIES[r.applies] : undefined,
    auto: r.auto ? AUTO[r.auto] : undefined,
    crit: CODED[r.id]?.crit ?? said(r.crit),
    short: pair(r.short),
    plan: pair(r.plan),
    check: CODED[r.id]?.check ?? said(r.check),
    how: pair(r.how),
  };
});

/** The tabs in the order the work goes (story, refine, build, test, pull request, review); Fout uitzoeken ends with its own Daarna and Afronden. */
const TABS: { id: Tab; title: Two }[] = [
  { id: "aanpak", title: t("Aanpak", "Approach") },
  { id: "bronnen", title: t("Bronnen", "Sources") },
  { id: "hulp", title: t("Hulp", "Help") },
  { id: "refinen", title: t("Refinen", "Refine") },
  { id: "bouwen", title: t("Bouwen", "Build") },
  { id: "testen", title: t("Testen", "Test") },
  { id: "pr", title: t("Pull request", "Pull request") },
  { id: "review", title: t("Review", "Review") },
  { id: "daarna", title: t("Daarna", "Then") },
  { id: "afronden", title: t("Afronden", "Wrap up") },
];

const KINDS: Record<TaskKind, Two & { help: Two; done: Two }> = {
  story: { nl: "Story", en: "Story", help: t("implementeren tot een groene PR", "implement until a green PR"), done: t("af", "done") },
  bug: { nl: "Bug", en: "Bug", help: t("fixen, met een PR", "fix it, with a PR"), done: t("gefixt", "fixed") },
  quickfix: { nl: "Snelle fix", en: "Quick fix", help: t("kleinste fix, tests groen, PR met groene pipeline", "smallest fix, tests green, a PR with a green pipeline"), done: t("gefixt", "fixed") },
  diagnose: { nl: "Fout uitzoeken", en: "Find the cause", help: t("oorzaak zoeken in logs en runs", "find the cause in logs and runs"), done: t("oorzaak gevonden", "cause found") },
  research: { nl: "Research", en: "Research", help: t("uitgebreid uitzoeken, rapport met advies", "research in depth, a report with advice"), done: t("uitgezocht", "researched") },
  search: { nl: "Snel zoeken", en: "Quick search", help: t("iets opzoeken in de code, direct antwoord", "look something up in the code, a direct answer"), done: t("gevonden", "found") },
  free: { nl: "Vrije taak", en: "Free task", help: t("iets anders, jij kiest de stappen", "something else, you pick the steps"), done: t("af", "done") },
  resume: { nl: "Hervatten", en: "Resume", help: t("verder waar het de vorige keer bleef", "go on where it stopped last time"), done: t("verder", "resumed") },
  now: { nl: "Gewoon doen", en: "Just do it", help: t("meteen uitvoeren: geen formulier, geen doel, geen PR tenzij je erom vraagt", "carry it out at once: no form, no goal, no PR unless you ask"), done: t("gedaan", "done") },
};

/** Question 1 asks three things, not every kind: just do it, build until a pull request, or find out. */
type Group = "now" | "build" | "find";
const GROUPS: Record<Group, Two & { help: Two }> = {
  now: KINDS.now,
  build: { nl: "Bouwen tot een PR", en: "Build to a PR", help: t("story, bug of fix: nog één vraag over de aanpak, eindigt met een groene PR", "a story, a bug or a fix: one more question on the approach, ends in a green PR") },
  find: { nl: "Uitzoeken", en: "Find out", help: t("een fout, een vraag of een onderzoek: er verandert niets, je krijgt de oorzaak of een rapport", "a failure, a question or research: nothing changes, you get the cause or a report") },
};
const groupOf = (k: TaskKind): Group | "resume" => (k === "resume" ? "resume" : k === "now" ? "now" : k === "diagnose" || k === "research" || k === "search" ? "find" : "build");

const norm = (x: string) => x.toLowerCase().replace(/\((aanbevolen|recommended)\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ALIAS: Record<string, TaskKind> = {
  resume: "resume", hervatten: "resume", verder: "resume", story: "story", bug: "bug", bugfix: "bug", fix: "bug", quickfix: "quickfix", "snelle fix": "quickfix", "quick fix": "quickfix", "snel fixen": "quickfix",
  diagnose: "diagnose", "fout uitzoeken": "diagnose", "find the cause": "diagnose", research: "research", onderzoek: "research",
  search: "search", zoeken: "search", "snel zoeken": "search", "quick search": "search", free: "free", "vrije taak": "free", "free task": "free", taak: "free",
  now: "now", "gewoon doen": "now", "just do it": "now", doen: "now",
};
const GROUP_ALIAS: Record<string, "build" | "find"> = { build: "build", bouwen: "build", "bouwen tot een pr": "build", "build to a pr": "build", find: "find", "find out": "find", uitzoeken: "find" };
/**
 * The kind from its id or from the label the question tool gives back ("Fout uitzoeken (aanbevolen)"). "Bouwen tot een
 * PR" and "Uitzoeken" name a group: which kind of it, the request and the work item say.
 */
export function parseKind(v: string, o: { request?: string; facts?: Pick<MenuFacts, "story" | "bug"> } = {}): TaskKind {
  const group = GROUP_ALIAS[norm(v)];
  if (group) return group === "build" ? buildKind(o.request, o.facts ?? {}) : findKind(o.request);
  const k = ALIAS[norm(v)] ?? ALIAS[norm(v).replace(/\s+/g, "-")];
  if (!k) throw new DpekError(`--kind: now, story, bug, quickfix, diagnose, research, search, free or resume (or a label of the question; not "${v}")`);
  return k;
}

const SEARCH = /(?:^(?:waar|welke|wie|where|which|who)\b)|(?:\b(?:zoek\s+(?:op|in\s+de\s+code)|vind|find|grep|waar\s+(?:wordt|staat|zit))\b)/i;
const RESEARCH = /\b(onderzoek(en)?|research|zoek\s+uit|uitzoeken|evalu(eer|eren|ate)|vergelijk(en)?|compare|mogelijke?\s+oplossing(en)?|possible\s+solution|kan\s+(ik|een|het|dit|dat)|is\s+het\s+mogelijk|is\s+it\s+possible|investigate|inventari(s|seer|seren)|proef|probeer|uitproberen|try\s+out|spike|prototype|poc|werkt\s+.{1,40}?\s+(voor|in|met|bij)\s+ons|handig\s+voor)\b/i;
const DIAGNOSE = /\b(waarom\s+(faalt|is|gaat|crasht|breekt)|oorzaak|logs?|stack\s?trace|exception|rood|is\s+rood|red\s+build|why\s+(did|does|is))\b/i;
const FIX = /\b(fix(en|t)?|los\b.*\bop|oplossen|repare(er|ren)|repair)\b/i;
const QUICKFIX = /\b(snel(le)?\s+fix(en)?|snel\s+(even\s+)?fixen|quick\s*fix|hotfix|kleine\s+fix)\b/i;
const BUG = /\b(bug|fix(en|t)?|kapot|broken|faalt|fails?|fout|error|crash(t)?|repare(er|ren)|los\b.*\bop|oplossen)\b/i;

/** The kind a request reads as. "waarom is de pipeline rood" is finding the cause; "fix het" a bug, "snelle fix" a quick fix; a Bug work item a bug. */
export function guessKind(request: string | undefined, f: Pick<MenuFacts, "story" | "bug">): TaskKind {
  const r = request ?? "";
  if (DIAGNOSE.test(r) && !FIX.test(r)) return "diagnose";
  if (RESEARCH.test(r)) return "research";
  if (QUICKFIX.test(r)) return "quickfix";
  if (f.bug || BUG.test(r)) return "bug";
  if (!f.story && SEARCH.test(r)) return "search";
  return "story";
}

/** "Bouwen tot een PR": a quick fix, a bug or a story, as the request and the work item say. */
export function buildKind(request: string | undefined, f: Pick<MenuFacts, "story" | "bug">): TaskKind {
  const r = request ?? "";
  if (QUICKFIX.test(r)) return "quickfix";
  return f.bug || BUG.test(r) ? "bug" : "story";
}

/** "Uitzoeken": the cause of a failure, a look in the code, or research (also when the request says nothing of it). */
export function findKind(request: string | undefined): TaskKind {
  const r = request ?? "";
  if (DIAGNOSE.test(r)) return "diagnose";
  if (RESEARCH.test(r)) return "research";
  return SEARCH.test(r) ? "search" : "research";
}

/** Words that ask for the whole route to a pull request: with them building stays the advice, also without a work item. */
const TO_A_PR = /\b(story|stories|pr|pull[\s-]?request|e2e|end[\s-]to[\s-]end|maak\s+(het|dit|alles)\s+af|rond\s+(het|dit|alles)\s+af|afmaken|afronden|ga\s+door\s+tot)\b/i;

/**
 * The advice of question 1, and the kind taken when nothing is asked ("direct", "zonder vragen"): what the request and the
 * work item say. Without a work item and with nothing in the request that names a kind or a pull request, that is to just
 * do it.
 * @example adviceKind("zet de versie in de README", {}) // "now"
 * @example adviceKind("zet de versie in de README", { story: 12 }) // "story"
 */
export function adviceKind(request: string | undefined, f: Pick<MenuFacts, "story" | "bug">): TaskKind {
  const k = guessKind(request, f);
  return k === "story" && !f.story && !TO_A_PR.test(request ?? "") ? "now" : k;
}

export interface MenuQuestion {
  id: string;
  header: string;
  question: string;
  multiple: boolean;
  options: { value: string; label: string; description?: string; recommended: boolean }[];
}

const REC = (nl: boolean) => (nl ? " (aanbevolen)" : " (recommended)");

/**
 * Question 1: three choices, the advice first; resume only after earlier work, then first. Without a work item and with
 * nothing in the request that names a kind, the advice is to just do it. The value of a choice is the kind it stands for.
 */
export function roundOne(f: MenuFacts, o: { nl: boolean; request?: string }): { kind: TaskKind; question: MenuQuestion } {
  const kind: TaskKind = f.earlier ? "resume" : adviceKind(o.request, f);
  const top = groupOf(kind);
  const all: { value: TaskKind; group: Group | "resume" }[] = [
    ...(f.earlier ? [{ value: "resume" as const, group: "resume" as const }] : []),
    { value: "now", group: "now" },
    { value: top === "build" ? kind : buildKind(o.request, f), group: "build" },
    { value: top === "find" ? kind : findKind(o.request), group: "find" },
  ];
  const text = (g: Group | "resume") => (g === "resume" ? KINDS.resume : GROUPS[g]);
  return {
    kind,
    question: {
      id: "kind", header: o.nl ? "Taak" : "Task", question: o.nl ? "Wat wil je doen?" : "What do you want to do?", multiple: false,
      options: [...all.filter((x) => x.group === top), ...all.filter((x) => x.group !== top)].map((x) => ({
        value: x.value,
        label: `${o.nl ? text(x.group).nl : text(x.group).en}${x.group === top ? REC(o.nl) : ""}`,
        description: o.nl ? text(x.group).help.nl : text(x.group).help.en,
        recommended: x.group === top,
      })),
    },
  };
}

const tabOf = (o: Opt, kind: TaskKind): Tab => (kind !== "search" && kind !== "resume" && kind !== "now" && o.tabFor?.[kind]) || o.tab;
const tabRank = (tab: Tab) => TABS.findIndex((x) => x.id === tab);

/** The options of a kind that apply here, in the order of the work, each advised or not. */
export function optionsFor(kind: TaskKind, f: MenuFacts, request = ""): (Opt & { on: boolean; at: Tab })[] {
  if (kind === "search" || kind === "resume" || kind === "now") return [];
  return OPTIONS.map((o, i) => ({ o, i }))
    .filter(({ o }) => (o.show[kind] ?? "-") !== "-" && (!o.applies || o.applies(f)))
    .map(({ o, i }) => ({ ...o, on: o.show[kind] === "on" || !!o.auto?.(f, request), at: tabOf(o, kind), i }))
    .sort((a, b) => tabRank(a.at) - tabRank(b.at) || a.i - b.i)
    .map(({ i: _i, ...o }) => o);
}

/** The form after question 1: a question (a tab) per subject, every option ticked by the user; the advice says so. */
export function laterRounds(kind: TaskKind, f: MenuFacts, nl: boolean, request = ""): { tab: Tab; question: MenuQuestion }[] {
  const L = (x: Two) => (nl ? x.nl : x.en);
  const opts = optionsFor(kind, f, request);
  return TABS.filter((tab) => opts.some((o) => o.at === tab.id)).map((tab) => ({
    tab: tab.id,
    question: {
      id: tab.id,
      header: L(tab.title),
      question: `${L(tab.title)}: ${nl ? "wat moet er gebeuren?" : "what must happen?"}`,
      multiple: true,
      options: opts.filter((o) => o.at === tab.id).map((o) => ({ value: o.id, label: `${L(o.label)}${o.on ? REC(nl) : ""}`, description: L(o.help), recommended: o.on })),
    },
  }));
}

/** The advised ticks together (what "direct" takes). */
export const recommendedWith = (kind: TaskKind, f: MenuFacts, request = "") => optionsFor(kind, f, request).filter((o) => o.on).map((o) => o.id);

/** Question 2 is one choice of a package, not a form: a package is a set of ticks of the form. */
export type PackageId = "standard" | "quick" | "thorough" | "fix";
const PACKAGES: Record<PackageId, Two> = { standard: t("Standaard", "Standard"), quick: t("Snel", "Quick"), thorough: t("Grondig", "Thorough"), fix: t("Ook oplossen", "Fix it too") };
const OWN = t("Zelf kiezen", "Choose myself");
const PACKAGE_ALIAS: Record<string, PackageId | "form"> = {
  standard: "standard", standaard: "standard", quick: "quick", snel: "quick", thorough: "thorough", grondig: "thorough", fix: "fix", oplossen: "fix", "ook oplossen": "fix", "fix it too": "fix",
  form: "form", formulier: "form", "zelf kiezen": "form", "choose myself": "form",
};

/** The package from its id or from the label the question tool gives back ("Standaard (aanbevolen)"); "Zelf kiezen" is the form. */
export function parsePackage(v: string): PackageId | "form" {
  const p = PACKAGE_ALIAS[norm(v)];
  if (!p) throw new DpekError(`--package: standard, quick, thorough or fix (or their label; not "${v}"); the form with every option: --form`);
  return p;
}

/**
 * The ticks of a package for this kind, here: only options the kind has and the repository can run. Standard is the
 * advice; quick the shortest route to a pull request; thorough the advice with new tests, the proof per criterion and a
 * review before the pull request; fix (finding a cause) the advice and then the fix as a bug.
 */
export function packageIds(kind: TaskKind, f: MenuFacts, id: PackageId, request = ""): string[] {
  const has = new Set(optionsFor(kind, f, request).map((o) => o.id));
  const advised = recommendedWith(kind, f, request);
  const pick = (ids: string[]) => ids.filter((x) => has.has(x));
  if (id === "quick") return pick(["minimal", "fast", "run-tests", "pr", "pipeline"]);
  if (id === "thorough") return [...new Set([...advised.filter((x) => x !== "minimal" && x !== "fast"), ...pick(["thorough", "unit-tests", "integration", "fabric", "criteria", "comments"])])];
  if (id === "fix") return [...new Set([...advised, ...pick(["fix"])])];
  return advised;
}

/**
 * The packages to choose from: the standard one, and each other one that ticks something else for this kind here. A free
 * task has none: its user picks the steps themself, in the form.
 */
export function packagesFor(kind: TaskKind, f: MenuFacts, request = ""): { id: PackageId; ids: string[] }[] {
  if (kind === "now" || kind === "search" || kind === "resume" || kind === "free") return [];
  const standard = packageIds(kind, f, "standard", request);
  const same = (a: string[]) => a.length === standard.length && a.every((x) => standard.includes(x));
  const others: PackageId[] = groupOf(kind) === "find" ? ["fix"] : ["quick", "thorough"];
  return [{ id: "standard" as const, ids: standard }, ...others.map((id) => ({ id, ids: packageIds(kind, f, id, request) })).filter((p) => p.ids.length && !same(p.ids))];
}

/**
 * The ticks of the package chosen at question 2. A package this kind does not offer here is refused, with the ones it does
 * offer: its ticks would be none (the shortest route to a pull request for finding a cause) or not what was asked (a fix
 * after research), and the goal would come out empty or as another one than the user chose.
 * @example packageTicks("diagnose", facts, "quick") // throws: --package quick is not offered for --kind diagnose here: standard, fix (every option: --form)
 */
export function packageTicks(kind: TaskKind, f: MenuFacts, id: PackageId, request = ""): string[] {
  const offered = packagesFor(kind, f, request);
  const hit = offered.find((p) => p.id === id);
  if (hit) return hit.ids;
  throw new DpekError(
    offered.length
      ? `--package ${id} is not offered for --kind ${kind} here: ${offered.map((p) => p.id).join(", ")} (every option: --form)`
      : `--kind ${kind} has no packages: its steps are picked in the form (--form)`,
  );
}

/**
 * The ticks as the question tool gives them back, ids or labels ("PR maken (aanbevolen)"), to option ids; what names no
 * option is the user's own text: it goes into the goal as it is.
 */
export function resolveWith(items: string[]): { ids: string[]; extra: string[] } {
  const ids: string[] = [];
  const extra: string[] = [];
  for (const raw of items) {
    const item = raw.trim();
    if (!item || item === "none") continue;
    const n = norm(item);
    const o = OPTIONS.find((x) => x.id === item || norm(x.label.nl) === n || norm(x.label.en) === n);
    if (o) ids.push(o.id);
    else extra.push(item);
  }
  return { ids: [...new Set(ids)], extra };
}

export const choiceCommand = (kind: TaskKind, withIds: string[] | undefined, story?: number) =>
  `dpek goal suggest${story ? ` --id ${story}` : ""} --kind ${kind}${withIds ? ` --with ${withIds.join(",") || "none"}` : ""}`;

const askHow = (nl: boolean) =>
  nl
    ? 'Vraag het met je vraag-tool: per vraag het kopje (header), de opties met hun uitleg (description), meerdere keuzes waar [meerdere] staat; het advies heeft "(aanbevolen)" in het label en staat waar mogelijk bovenaan. Vink niets namens de gebruiker aan. opencode: alle vragen in één aanroep (elke vraag een tab). Een tool met hooguit 4 vragen of 4 opties per vraag: verdeel de opties over meer vragen en aanroepen. Geen vraag-tool: een genummerde lijst, het advies met *.'
    : 'Ask it with your question tool: per question its header, the options with their description, several choices where it says [several]; the advice has "(recommended)" in its label and comes first where it can. Tick nothing for the user. opencode: every question in one call (each question a tab). A tool with at most 4 questions or 4 options per question: spread the options over more questions and calls. No question tool: a numbered list, the advice marked *.';
const line = (q: MenuQuestion, nl: boolean) =>
  `[${q.header}] ${q.question} [${q.multiple ? (nl ? "meerdere" : "several") : nl ? "één" : "one"}] ${q.options.map((o) => `${o.label}: ${o.description ?? ""}`).join(" | ")}`;

/**
 * Question 1 as the instruction the agent follows: the one question and what to do with each answer. When the advice is to
 * just do it the question comes at once, and that answer needs no further call; otherwise the agent reads first and sends a
 * short inventory.
 */
export function formatRoundOne(r: ReturnType<typeof roundOne>, f: MenuFacts, nl: boolean, request?: string): string {
  const noForm = (k: TaskKind) => k === "search" || k === "resume" || k === "now";
  const advice = adviceKind(request, f);
  const direct = choiceCommand(advice, noForm(advice) ? undefined : recommendedWith(advice, f, request), f.story);
  const label = (o: MenuQuestion["options"][number]) => o.label.replace(REC(nl), "");
  const stands = r.question.options.filter((o) => o.value !== "now").map((o) => `${label(o)} = ${o.value}`).join(", ");
  const pick = choiceCommand((nl ? "<soort>" : "<kind>") as TaskKind, undefined, f.story);
  return [
    r.kind === "now"
      ? nl
        ? "vraag 1 (Taak): stel meteen deze ene vraag. Lees en wijzig nog niets."
        : "question 1 (Task): ask this one question at once. Read and change nothing yet."
      : nl
        ? "vraag 1 (Taak): lees eerst zelf de story, de bestanden die je gaat raken en een rode run (dpek pipeline since-green). Wijzig nog niets. Stuur een korte inventaris (3-6 regels: wat er moet gebeuren, per repository en per Fabric-item) en stel dan deze ene vraag."
        : "question 1 (Task): first read the story, the files you will touch and a red run (dpek pipeline since-green) yourself. Change nothing yet. Send a short inventory (3-6 lines: what must happen, per repository and per Fabric item), then ask this one question.",
    askHow(nl),
    line(r.question, nl),
    nl
      ? `Antwoord "${KINDS.now.nl}", of een eigen antwoord dat zegt wat er moet gebeuren: geen aanroep meer. ${justDoIt(true)}`
      : `Answer "${KINDS.now.en}", or an answer of their own that says what must happen: no further call. ${justDoIt(false)}`,
    nl
      ? `Een ander antwoord: ${pick} [--text "<eigen tekst van de gebruiker>"], met voor <soort>: ${stands}. Noemt de gebruiker zelf een soort (story, bug, snelle fix, fout uitzoeken, research, snel zoeken, vrije taak): die soort.`
      : `Another answer: ${pick} [--text "<the user's own text>"], with for <kind>: ${stands}. The user names a kind themself (story, bug, quick fix, find the cause, research, quick search, free task): that kind.`,
    `${nl ? '"direct" of "zonder vragen" in het verzoek: geen vragen, meteen' : '"direct" or "no questions" in the request: no questions, at once'}: ${direct}`,
  ].join("\n");
}

/** Question 2 as the instruction: one choice of a package, then the command with it; "Zelf kiezen" asks for the form. */
export function formatPackages(kind: TaskKind, f: MenuFacts, nl: boolean, request = ""): string {
  const packs = packagesFor(kind, f, request);
  if (!packs.length) return formatLaterRounds(kind, f, nl, request);
  const names = (ids: string[]) => OPTIONS.filter((o) => ids.includes(o.id)).map((o) => (nl ? o.label.nl : o.label.en)).join(", ");
  const standard = packs[0].ids;
  const says = (p: { id: PackageId; ids: string[] }) =>
    p.id === "standard" ? names(p.ids) : p.id === "quick" ? `${nl ? "de kortste route" : "the shortest route"}: ${names(p.ids)}` : `${nl ? "standaard, en ook" : "standard, and also"}: ${names(p.ids.filter((x) => !standard.includes(x)))}`;
  const own = nl ? OWN.nl : OWN.en;
  const question: MenuQuestion = {
    id: "package", header: nl ? "Aanpak" : "Approach", question: nl ? "Hoe wil je het?" : "How do you want it?", multiple: false,
    options: [
      ...packs.map((p, i) => ({ value: p.id as string, label: `${nl ? PACKAGES[p.id].nl : PACKAGES[p.id].en}${i === 0 ? REC(nl) : ""}`, description: says(p), recommended: i === 0 })),
      { value: "form", label: own, description: nl ? "het formulier met alle opties, per stap aan te vinken" : "the form with every option, to tick per step", recommended: false },
    ],
  };
  const base = choiceCommand(kind, undefined, f.story);
  return [
    nl ? `vraag 2 (${KINDS[kind].nl}): nog één vraag, daarna het plan en het doel.` : `question 2 (${KINDS[kind].en}): one more question, then the plan and the goal.`,
    askHow(nl),
    line(question, nl),
    `${nl ? "Daarna, met het antwoord (het label mag)" : "Then, with the answer (the label will do)"}: ${base} --package <${packs.map((p) => p.id).join("|")}>${nl ? ' [--extra "<eigen tekst van de gebruiker>"]...' : ' [--extra "<the user\'s own text>"]...'}`,
    `"${own}": ${base} --form`,
  ].join("\n");
}

/** The form (after "Zelf kiezen") as the instruction: one call with a tab per subject, then the command with every tick. A kind without a form gets its one line. */
export function formatLaterRounds(kind: TaskKind, f: MenuFacts, nl: boolean, request = ""): string {
  if (kind === "now") return justDoIt(nl);
  if (kind === "resume")
    return nl
      ? "hervatten: geen vragen en geen nieuwe intake. Kijk waar het bleef (dpek status; het doel: dpek goal show) en ga verder met de volgende stap tot het doel bereikt is; zeg in één regel waar je verdergaat."
      : "resume: no questions and no new intake. See where it stopped (dpek status; the goal: dpek goal show) and go on with the next step until the goal is reached; say in one line where you go on.";
  if (kind === "search")
    return nl
      ? "snel zoeken: geen vragen, geen intake en geen doel. Zoek in de code (ook andere repositories als de vraag dat vraagt) en antwoord met bestand:regel; wijzig niets."
      : "quick search: no questions, no intake and no goal. Search the code (other repositories too when the question asks so) and answer with file:line; change nothing.";
  const rounds = laterRounds(kind, f, nl, request);
  const adv = recommendedWith(kind, f, request);
  return [
    nl
      ? `het formulier (${KINDS[kind].nl}): ${rounds.length} vragen, in deze volgorde: ${rounds.map((r) => r.question.header).join(", ")}.`
      : `the form (${KINDS[kind].en}): ${rounds.length} questions, in this order: ${rounds.map((r) => r.question.header).join(", ")}.`,
    askHow(nl),
    ...rounds.map((r) => line(r.question, nl)),
    `${nl ? "Daarna, met alle vinkjes samen (labels of ids, komma's ertussen)" : "Then, with every tick together (labels or ids, commas between)"}: ${choiceCommand(kind, ["<...>"], f.story)}${nl ? ' [--extra "<eigen tekst van een vraag>"]...' : ' [--extra "<own text of a question>"]...'}`,
    `${nl ? "Het advies samen" : "The advice together"}: --with ${adv.join(",") || "none"}`,
  ].join("\n");
}

const q = (x: string) => `"${x.replace(/"/g, "'")}"`;

export type ChoiceGoal = GoalSuggestion & { plans: string[]; checks: string[]; how: string[]; extra: string[] };

/** The goal of the choices: a criterion per tick (in the order of the work), the user's own text as it is, a check and a plan block per tick that has one. */
export function goalFromChoice(f: MenuFacts, c: { kind: TaskKind; with: string[]; extra?: string[] }, nl: boolean): ChoiceGoal {
  const L = (x: Two) => (nl ? x.nl : x.en);
  const extra = (c.extra ?? []).map((x) => x.trim()).filter(Boolean);
  const order = optionsFor(c.kind, { ...f, fabric: true, preflight: true, dataChecks: true, robot: true, story: f.story ?? 1 }).map((o) => o.id);
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length + OPTIONS.findIndex((o) => o.id === id));
  const chosen = OPTIONS.filter((o) => c.with.includes(o.id)).sort((a, b) => rank(a.id) - rank(b.id));
  const withCrit = chosen.filter((o) => o.crit);
  const criteria = [...withCrit.map((o) => o.crit!(f, nl, c.with)), ...extra];
  const short = [...withCrit.map((o) => L(o.short!)), ...extra.map((x) => (x.length > 40 ? `${x.slice(0, 39)}…` : x))];
  const what = f.story ? `${f.bug ? "Bug" : "Story"} #${f.story}` : f.branch;
  const done = L(KINDS[c.kind].done);
  const text = `${what} ${done}: ${short.join(", ") || (nl ? "zoals afgesproken" : "as agreed")}.`;
  const slash = `/goal ${what} ${done} (${f.branch}). ${nl ? "Klaar als" : "Done when"}: ${short.map((x, i) => `${i + 1}) ${x}`).join("; ")}; check: dpek goal check`;
  const set = `dpek goal set${f.story ? ` --id ${f.story}` : ""} --text ${q(text)} ${criteria.map((x) => `--criterion ${q(x)}`).join(" ")}`;
  return {
    text, criteria, slash, set, extra,
    plans: chosen.filter((o) => o.plan).map((o) => L(o.plan!)),
    checks: chosen.filter((o) => o.check).map((o) => `${L(o.label)}: ${o.check!(f, nl)}`),
    how: [...(c.kind === "research" ? [nl ? "het sterke model, proeven alleen lezend tenzij Fabric uitproberen is gekozen" : "the strong model, probes read only unless Try in Fabric was picked"] : []), ...chosen.filter((o) => o.how).map((o) => L(o.how!))],
  };
}

/** After the form: the checks, what will happen, the plan per tick, the goal; "ja" sets it. */
export function formatChoiceIntake(g: ChoiceGoal, c: { kind: TaskKind; with: string[] }, nl: boolean): string {
  const w = nl ? INTAKE.nl : INTAKE.en;
  const plans = g.plans.map((p) => `- ${p}`);
  const noCode = c.kind === "research" || (c.kind === "diagnose" && !c.with.includes("fix"));
  return [
    w.first,
    ...g.checks.map((x) => `- ${x}`),
    w.concrete,
    w.open,
    w.title,
    `${w.task}${nl ? KINDS[c.kind].nl : KINDS[c.kind].en}`,
    w.problem,
    noCode ? w.approach : w.change,
    w.not,
    ...(g.checks.length ? [w.checked] : []),
    ...(plans.length ? ["", w.plan, ...plans] : []),
    "",
    w.goal,
    g.slash,
    "",
    w.yes,
    w.close,
    `${w.after}${g.set}`,
    `${c.with.includes("plan-first") ? w.workOnPlan : w.workOn}${g.how.length ? `; ${g.how.join("; ")}` : ""}.`,
  ].join("\n");
}

/** The fixed lines of the message after the form, per language. */
const INTAKE = {
  nl: {
    first: "plan en doel: eerst, vóór het bericht, per stap de check (alleen lezen, niets starten):",
    concrete: "Maak dan alles concreet: vul elke <...> in, in het bericht én in de dpek goal set-regel (echte bestanden, workspace, item, pipeline, de link van de wikipagina). Een check die faalt: zet het onder Niet en laat dat criterium weg. Stuur dan alleen het bericht tussen BERICHT en EINDE; de /goal-regel heel. Geen tekst voor of na het bericht:",
    open: "BERICHT",
    title: "**Wat er gaat gebeuren**",
    task: "- Taak: ",
    problem: "- Probleem of vraag: <1-2 regels; de foutregel als die er is>",
    approach: "- Aanpak: <wat je uitzoekt of uitprobeert, en waar; niets naar staging of main>",
    change: "- Wijziging: <per repository: bestand of object -> wat er verandert>",
    not: "- Niet: <wat blijft liggen; een check die faalde>",
    checked: "- Gecontroleerd: <per stap wat je checkte: kan draaien>",
    plan: "**Plan per stap**",
    unknown: "(onbekend en weggelaten: ",
    goal: "Doel, zet dit in de chat:",
    yes: 'Zeg "ja" om te starten, of verbeter wat niet klopt.',
    close: "EINDE",
    after: 'na "ja" (of "direct" of "zonder vragen" in het verzoek, dan zonder op antwoord te wachten): ',
    workOn: "en werk door tot het doel bereikt is, zonder te vragen; een stap die niet gekozen is, doe je niet",
    workOnPlan: "daarna, na het OK op het plan, werk door tot het doel bereikt is, zonder verder te vragen; een stap die niet gekozen is, doe je niet",
  },
  en: {
    first: "plan and goal: first, before the message, the check per step (read only, start nothing):",
    concrete: "Then make everything concrete: fill in every <...>, in the message and in the dpek goal set line (real files, workspace, item, pipeline, the link of the wiki page). A check that fails: put it under Not and leave that criterion out. Then send only the message between MESSAGE and END; the /goal line whole. No text before or after the message:",
    open: "MESSAGE",
    title: "**What will happen**",
    task: "- Task: ",
    problem: "- Problem or question: <1-2 lines; the error line when there is one>",
    approach: "- Approach: <what you find out or try, and where; nothing to staging or main>",
    change: "- Change: <per repository: file or object -> what changes>",
    not: "- Not: <what is left alone; a check that failed>",
    checked: "- Checked: <per step what you checked: it can run>",
    plan: "**Plan per step**",
    unknown: "(unknown and left out: ",
    goal: "Goal, set this in the chat:",
    yes: 'Say "yes" to start, or correct what is wrong.',
    close: "END",
    after: 'after "yes" (or "direct" or "no questions" in the request, then without waiting for an answer): ',
    workOn: "and work on until the goal is reached, without asking; a step that was not picked is not done",
    workOnPlan: "then, after the OK on the plan, work on until the goal is reached without asking more; a step that was not picked is not done",
  },
};

/** Facts from the repository's own file list and team.yaml, no network. */
export function repoFacts(files: string[], o: { preflight: boolean; dataChecks: boolean; robot: boolean }): Pick<MenuFacts, "fabric" | "preflight" | "dataChecks" | "robot"> {
  return {
    fabric: files.some((p) => /\.(Notebook|DataPipeline|Lakehouse|SemanticModel|Dataflow|Warehouse)\//.test(p)),
    preflight: o.preflight,
    dataChecks: o.dataChecks,
    robot: o.robot || files.some((p) => /\.robot$/.test(p)),
  };
}
