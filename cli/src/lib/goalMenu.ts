// `dpek goal suggest` before the goal: the task, then one form with a tab per subject, so the user ticks what this task
// needs. The advice says "(aanbevolen)": a question tool cannot tick options beforehand (opencode's cannot), the user ticks.
//   1 Task:  Story | Bug | Snelle fix | Fout uitzoeken | Research | Snel zoeken | Vrije taak (Hervatten first, after earlier work)
//   Story, Bug, Vrije taak:  Refinen · Bouwen · Testen · Pull request · Review · Afronden (the steps of the work)
//   Snelle fix:              Bouwen · Testen · Pull request
//   Fout uitzoeken:          Bronnen · Hulp · Daarna
//   Research:                Aanpak · Afronden
// Within a tab the options go the way the work goes. Only options that apply to the repository are shown (preflight,
// Fabric, data before/after). Every question has a free-text answer too: it becomes a line of the goal (--extra). Then a
// read-only check per tick, the plan per tick and the goal with a criterion per tick.
import type { GoalSuggestion } from "./goalSuggest.js";
import type { PendingTest } from "./prPendingTest.js";
import ROWS from "./goalMenuOptions.json" with { type: "json" };

export type TaskKind = "resume" | "story" | "bug" | "quickfix" | "diagnose" | "research" | "search" | "free";
type WorkKind = Exclude<TaskKind, "search" | "resume">;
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
};
const KIND_ORDER: TaskKind[] = ["story", "bug", "quickfix", "diagnose", "research", "search", "free"];

const norm = (x: string) => x.toLowerCase().replace(/\((aanbevolen|recommended)\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ALIAS: Record<string, TaskKind> = {
  resume: "resume", hervatten: "resume", verder: "resume", story: "story", bug: "bug", bugfix: "bug", fix: "bug", quickfix: "quickfix", "snelle fix": "quickfix", "quick fix": "quickfix", "snel fixen": "quickfix",
  diagnose: "diagnose", "fout uitzoeken": "diagnose", "find the cause": "diagnose", research: "research", onderzoek: "research",
  search: "search", zoeken: "search", "snel zoeken": "search", "quick search": "search", free: "free", "vrije taak": "free", "free task": "free", taak: "free",
};
/** The kind from its id or from the label the question tool gives back ("Fout uitzoeken (aanbevolen)"). */
export function parseKind(v: string): TaskKind {
  const k = ALIAS[norm(v)] ?? ALIAS[norm(v).replace(/\s+/g, "-")];
  if (!k) throw new Error(`--kind: story, bug, quickfix, diagnose, research, search, free or resume (or their label; not "${v}")`);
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

export interface MenuQuestion {
  id: string;
  header: string;
  question: string;
  multiple: boolean;
  options: { value: string; label: string; description?: string; recommended: boolean }[];
}

const REC = (nl: boolean) => (nl ? " (aanbevolen)" : " (recommended)");

/** Question 1: the kind of task, the advice first; resume only after earlier work, then first. */
export function roundOne(f: MenuFacts, o: { nl: boolean; request?: string }): { kind: TaskKind; question: MenuQuestion } {
  const guessed = guessKind(o.request, f);
  const kind: TaskKind = f.earlier ? "resume" : guessed;
  const order = [...new Set<TaskKind>([kind, guessed, ...KIND_ORDER])].filter((k) => k !== "resume" || f.earlier);
  return {
    kind,
    question: {
      id: "kind", header: o.nl ? "Taak" : "Task", question: o.nl ? "Wat wil je doen?" : "What do you want to do?", multiple: false,
      options: order.map((k) => ({ value: k, label: `${o.nl ? KINDS[k].nl : KINDS[k].en}${k === kind ? REC(o.nl) : ""}`, description: o.nl ? KINDS[k].help.nl : KINDS[k].help.en, recommended: k === kind })),
    },
  };
}

const tabOf = (o: Opt, kind: TaskKind): Tab => (kind !== "search" && kind !== "resume" && o.tabFor?.[kind]) || o.tab;
const tabRank = (tab: Tab) => TABS.findIndex((x) => x.id === tab);

/** The options of a kind that apply here, in the order of the work, each advised or not. */
export function optionsFor(kind: TaskKind, f: MenuFacts, request = ""): (Opt & { on: boolean; at: Tab })[] {
  if (kind === "search" || kind === "resume") return [];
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

/** Question 1 as the instruction the agent follows: read first, a short inventory, the one question, the command for the rest. */
export function formatRoundOne(r: ReturnType<typeof roundOne>, f: MenuFacts, nl: boolean, request?: string): string {
  const direct = choiceCommand(r.kind, r.kind === "search" || r.kind === "resume" ? undefined : recommendedWith(r.kind, f, request), f.story);
  return [
    nl
      ? "vraag 1 (Taak): lees eerst zelf de story, de bestanden die je gaat raken en een rode run (dpek pipeline since-green). Wijzig nog niets. Stuur een korte inventaris (3-6 regels: wat er moet gebeuren, per repository en per Fabric-item) en stel dan deze ene vraag."
      : "question 1 (Task): first read the story, the files you will touch and a red run (dpek pipeline since-green) yourself. Change nothing yet. Send a short inventory (3-6 lines: what must happen, per repository and per Fabric item), then ask this one question.",
    askHow(nl),
    line(r.question, nl),
    `${nl ? "Daarna, met het antwoord (het label mag)" : "Then, with the answer (the label will do)"}: ${choiceCommand("<kind>" as TaskKind, undefined, f.story)} [--text "<${nl ? "eigen tekst van de gebruiker" : "the user's own text"}>"]${nl ? '; typte de gebruiker een eigen antwoord: --kind free --text "<dat antwoord>"' : '; the user typed an own answer: --kind free --text "<that answer>"'}`,
    `${nl ? '"direct" in het verzoek: geen vragen, meteen' : '"direct" in the request: no questions, at once'}: ${direct}`,
  ].join("\n");
}

/** The form after question 1 as the instruction: one call with a tab per subject, then the command with every tick. */
export function formatLaterRounds(kind: TaskKind, f: MenuFacts, nl: boolean, request = ""): string {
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
    after: 'na "ja" (of "direct", dan zonder op antwoord te wachten): ',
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
    after: 'after "yes" (or "direct", then without waiting for an answer): ',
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
