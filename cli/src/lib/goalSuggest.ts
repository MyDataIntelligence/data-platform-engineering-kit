// `dpek goal suggest`: the goal an end-to-end run starts with, so the chat goes on until it is really reached. The team's
// usual "done": a PR to the target branch with the template filled, the integration test green for the branch and/or PR,
// every functional test with its result in the PR, the PR pipeline green and the threads answered.
import type { PendingTest } from "./prPendingTest.js";

export interface GoalSuggestion {
  text: string;
  criteria: string[];
  /** the line for the chat's own goal (opencode or Claude Code `/goal`) */
  slash: string;
  /** the same goal for dpek (its check and autopilot) */
  set: string;
}

const q = (s: string) => `"${s.replace(/"/g, "'")}"`;

/**
 * The default goal of a run.
 * @example suggestGoal({ story: 123, branch: "feature/123-x", target: "staging", nl: true }).text
 * // "Story #123 af: integratietest groen voor feature/123-x en de PR naar staging, functionele tests in de PR, template ingevuld."
 */
export function suggestGoal(o: { story?: number; branch: string; target: string; integration?: PendingTest; nl: boolean; /** the PR this branch has already (its link) */ pr?: string; /** linked wiki pages this change touches (dpek wiki links) */ wiki?: { title: string; page: string }[] }): GoalSuggestion {
  const what = o.story ? `Story #${o.story}` : o.branch;
  // "pipeline X op deze branch": the branch is named once, in the criterion
  const test = (o.integration?.what ?? (o.nl ? "de integratietest" : "the integration test")).replace(/ (op|voor|on|for) (deze|this) branch$/, "");
  const start = o.integration?.command ? (o.nl ? ` (starten: ${o.integration.command})` : ` (start: ${o.integration.command})`) : "";
  const text = o.nl
    ? `${what} af: integratietest groen voor ${o.branch} en de PR naar ${o.target}, functionele tests in de PR, template ingevuld.`
    : `${what} done: integration test green for ${o.branch} and the PR to ${o.target}, functional tests in the PR, template filled.`;
  const criteria = o.nl
    ? [
        o.pr ? `De bestaande pull request ${o.pr} bijgewerkt, het teamtemplate volledig ingevuld (dpek pr update)` : `Pull request van ${o.branch} naar ${o.target}, het teamtemplate volledig ingevuld (dpek pr create / dpek pr update)`,
        `${test[0].toUpperCase()}${test.slice(1)} groen voor deze branch en/of de PR${start}; een rode run: eerst dpek pipeline since-green --run <id>, alle fouten in één keer`,
        "Elke functionele test met resultaat en bewijs in de PR (dpek pr tests add)",
        ...(o.story ? [`Elk acceptatiecriterium van story #${o.story} bewezen`] : []),
        ...(o.wiki ?? []).map((w) => `Wiki bijgewerkt: "${w.title}" (dpek wiki update --page "${w.page}" --body-file <bestand>)`),
        "PR-pipeline groen en elke reviewthread beantwoord",
      ]
    : [
        o.pr ? `The existing pull request ${o.pr} updated, the team template filled in completely (dpek pr update)` : `Pull request from ${o.branch} to ${o.target}, the team template filled in completely (dpek pr create / dpek pr update)`,
        `${test[0].toUpperCase()}${test.slice(1)} green for this branch and/or the PR${start}; a red run: first dpek pipeline since-green --run <id>, every error at once`,
        "Every functional test with its result and evidence in the PR (dpek pr tests add)",
        ...(o.story ? [`Every acceptance criterion of story #${o.story} proven`] : []),
        ...(o.wiki ?? []).map((w) => `Wiki updated: "${w.title}" (dpek wiki update --page "${w.page}" --body-file <file>)`),
        "PR pipeline green and every review thread answered",
      ];
  // short, so it is pasted whole: the full criteria live in the dpek goal (dpek goal check)
  const short = o.nl
    ? [o.pr ? "de bestaande PR bijgewerkt, template ingevuld" : `PR naar ${o.target}, template ingevuld`, "integratietest groen", "functionele tests in de PR", ...(o.story ? ["criteria bewezen"] : []), ...(o.wiki?.length ? ["wiki bijgewerkt"] : []), "PR-pipeline groen, threads beantwoord"]
    : [o.pr ? "the existing PR updated, template filled" : `PR to ${o.target}, template filled`, "integration test green", "functional tests in the PR", ...(o.story ? ["criteria proven"] : []), ...(o.wiki?.length ? ["wiki updated"] : []), "PR pipeline green, threads answered"];
  const slash = `/goal ${what} ${o.nl ? "af" : "done"} (${o.branch}). ${o.nl ? "Klaar als" : "Done when"}: ${short.map((c, i) => `${i + 1}) ${c}`).join("; ")}; check: dpek goal check`;
  const set = `dpek goal set${o.story ? ` --id ${o.story}` : ""} --text ${q(text)} ${criteria.map((c) => `--criterion ${q(c)}`).join(" ")}`;
  return { text, criteria, slash, set };
}

/**
 * The message the agent sends before it changes anything: filled in, word for word, with the /goal line in it. Every task
 * that is more than a question or one small change starts with it (a story, "rond af", "ga door tot", a fix).
 * @example formatGoalSuggestion(suggestGoal({ branch: "feature/x", target: "staging", nl: true }), true)
 * // "intake: lees eerst zelf ... ---\n**Wat er gaat gebeuren**\n- Probleem: <...> ... /goal feature/x af: ... ---\nna \"ja\": dpek goal set ..."
 */
export function formatGoalSuggestion(g: GoalSuggestion, nl: boolean, pr?: string, wiki: { title: string }[] = []): string {
  const prLine = nl ? (pr ? `${pr} bestaat al en wordt bijgewerkt` : "<van welke branch naar welk doel; wat er in het template komt>") : pr ? `${pr} exists already and is updated` : "<from which branch to which target; what goes in its template>";
  return (
    nl
      ? [
          "intake: lees eerst zelf de bestanden die je gaat raken (en de story, een rode run: dpek pipeline since-green). Wijzig nog niets. Stuur dan alleen het bericht tussen BERICHT en EINDE, ingevuld met echte bestandsnamen; de /goal-regel heel. Het doel hieronder is het volle doel van een story; vraagt de gebruiker minder (alleen fixen en pushen, geen PR), maak het doel en de /goal-regel kleiner, in zijn woorden, en zeg dat. Geen tekst voor of na het bericht:",
          "BERICHT",
          "**Wat er gaat gebeuren**",
          "- Probleem: <1-2 regels; de foutregel als die er is>",
          "- Wijziging: <per repository: bestand of object -> wat er verandert>",
          "- Niet: <wat blijft liggen>",
          "- Testen: <welke tests waar draaien; wat het bewijs is>",
          `- PR: ${prLine}`,
          ...(wiki.length ? [`- Wiki: ${wiki.map((w) => `"${w.title}"`).join(", ")} bijwerken (gekoppeld aan wat deze wijziging raakt)`] : []),
          "<hooguit 3 vragen over echte keuzes, elk met je voorstel; geen echte keuze: laat dit weg>",
          "",
          "Doel, zet dit in de chat:",
          g.slash,
          "",
          'Zeg "ja" om te starten, of verbeter wat niet klopt.',
          "EINDE",
          `na "ja" (of "direct", dan zonder op antwoord te wachten): ${g.set}`,
          "en werk door tot het doel bereikt is, zonder te vragen.",
        ]
      : [
          "intake: first read the files you will touch yourself (and the story, a red run: dpek pipeline since-green). Change nothing yet. Then send only the message between MESSAGE and END, filled in with real file names; the /goal line whole. The goal below is the full goal of a story; when the user asks for less (only fix and push, no PR), make the goal and the /goal line smaller, in their words, and say so. No text before or after the message:",
          "MESSAGE",
          "**What will happen**",
          "- Problem: <1-2 lines; the error line when there is one>",
          "- Change: <per repository: file or object -> what changes>",
          "- Not: <what is left alone>",
          "- Tests: <which tests run where; what the proof is>",
          `- PR: ${prLine}`,
          ...(wiki.length ? [`- Wiki: update ${wiki.map((w) => `"${w.title}"`).join(", ")} (linked to what this change touches)`] : []),
          "<at most 3 questions about real choices, each with your proposal; no real choice: leave this out>",
          "",
          "Goal, set this in the chat:",
          g.slash,
          "",
          'Say "yes" to start, or correct what is wrong.',
          "END",
          `after "yes" (or "direct", then without waiting for an answer): ${g.set}`,
          "and work on until the goal is reached, without asking.",
        ]
  ).join("\n");
}

// ---- a small request: concrete, reversible actions only ---------------------------------------------------------------------

/** Work that needs the intake: a story, "maak af", a fix or a change the agent still has to find out. */
const BIG = /\b(story|stories|maak\s+(het|dit|'m|hem|alles)?\s*af|afmaken|rond\s+(het|dit|alles)?\s*af|afronden|ga\s+door\s+tot|finish|complete|until|fix(en|t)?|los\b.*\bop|oplossen|repare(er|ren)|repair|debug(gen)?|onderzoek(en)?|investigate|zoek\s+uit|uitzoeken|find\s+out|waarom|why|implementeer|implementeren|implement|bouw(en)?|refactor(en)?|schrijf|schrijven|write|wijzig(en)?|change|pas\b.*\baan|aanpassen|voeg\b.*\btoe|toevoegen|add|verwijder(en)?|remove|delete|merge(n)?|complete(er|ren))\b/i;
/** "de fix", "the change": the work that is done already and now only has to be committed or pushed. */
const DONE_WORK = /\b(de|het|deze|dit|die|mijn|m'n|the|this|that|my)\s+(fix(es)?|change(s)?|wijziging(en)?|aanpassing(en)?)\b/gi;

const COMMIT = /\b(commit(ten|s|ted)?|inchecken|check\s?in)\b/i;
const PUSH = /\bpush(en|t|ed)?\b/i;
const TEST_NAME = /\b(integratie-?\s?test(en|s)?|integration\s?test(s)?|pipeline|test(en|s)?|build)\b/.source;
const START_WORD = /\b(start(en|t)?|draai(en|t)?|run(nen)?|trigger(en)?|aftrappen|opnieuw|again|kick\s?off)\b/.source;
/** "start de integratietest", "de pipeline opnieuw draaien": a start word and a test in one sentence, in either order. */
const START_TEST = new RegExp(`${START_WORD}[^.!?]*${TEST_NAME}|${TEST_NAME}[^.!?]*${START_WORD}`, "i");
/** "maak de PR", "update the pull request": a question about the PR ("hoe staat de PR?") is no order to make one. */
const PR = /\b(maak|maken|aanmaken|create|open|update|bijwerken|werk)\b[^.!?]*\b(pr|pull[\s-]?request)\b|\b(pr|pull[\s-]?request)\b[^.!?]*\b(maken|aanmaken|bijwerken|updaten|openen)\b/i;

export interface SmallRequest {
  /** the steps as dpek commands, in order */
  steps: string[];
  /** the one line `dpek goal suggest` prints */
  line: string;
}

/**
 * A request that only names concrete, reversible actions (commit, push, start a pipeline or test, make or update the PR):
 * the commands to run now. No intake message and no "ja" from the user for it; undefined for anything bigger (a story,
 * "maak af", a fix whose cause is not known), which keeps the full intake.
 * @example smallRequest("kun je committen en pushen en integratietest hierop starten?", { branch: "feature/1-x", integration: { what: "pipeline it", command: "dpek pipeline run --name it --branch feature/1-x" } })?.steps
 * // ['dpek commit --type <type> --subject "<what changed>" --push', "dpek pipeline run --name it --branch feature/1-x"]
 */
export function smallRequest(text: string | undefined, o: { branch: string; integration?: PendingTest; pr?: string }): SmallRequest | undefined {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 300) return undefined;
  if (BIG.test(t.replace(DONE_WORK, " "))) return undefined;
  const steps: string[] = [];
  const commit = COMMIT.test(t);
  const push = PUSH.test(t);
  if (commit) steps.push(`dpek commit --type <type> --subject "<what changed>"${push ? " --push" : ""}`);
  // opencode refuses a bare git push (it goes wherever HEAD is); dpek commit --push checks the branch first
  else if (push) steps.push("dpek commit --push");
  if (START_TEST.test(t)) {
    const integration = /integrat|pipeline|build/i.test(t);
    steps.push(integration ? (o.integration?.command ?? `dpek pipeline run --name "<pipeline>" --branch ${o.branch}`) : "dpek test changed --run");
  }
  if (PR.test(t)) steps.push(o.pr ? "dpek pr update" : "dpek pr create");
  if (!steps.length) return undefined;
  return { steps, line: `small request: do it now (no message, no question): ${steps.join("; ")}` };
}

// ---- what the request is: a question, "ga verder" and a light change need no intake ---------------------------------------

const QUESTION_WORD = /^(wat|wie|waar|waarom|wanneer|welke?|hoe|hoeveel|what|who|where|why|when|which|how)\b/i;
/** A question by its first word: a question word, a verb about a state ("draait de pipeline nog?"), "kan ik ...", "kan een pipeline ...". */
const QUESTION_OPEN = new RegExp(
  String.raw`${QUESTION_WORD.source}|^(is|zijn|was|waren|heeft|hebben|had|wordt|worden|werd|staat|loopt|draait|runt|werkt|faalt|slaagt|lukt|klopt|zit|bestaat|gaat|doet|moet|weet|does|did|are|were|has|have|should)\s|^(kan|kun|kunnen|can|could)\s+(?!(je|jij|u|we|wij|you)\b)`,
  "i",
);
const MODAL_YOU = String.raw`(kun|kan|kunt|kunnen|wil|wilt|zou|zullen|can|could|would|will|shall)\s+(je|jij|u|we|wij|you)\b`;
const EXPLAIN = String.raw`((me|mij|ons|us|even|eens|ff|nog)\s+)*(uitleggen|vertellen|laten\s+zien|zeggen|explain|tell|show|describe)\b`;
/** "kun je committen?", "waarom faalt het, kun je het fixen?": a request in a question's form, at the start of any clause. */
const ASKS_FOR_WORK = new RegExp(String.raw`(^|[,;:]\s*|\b(en|and|maar|but|dus|so|of|or)\s+)${MODAL_YOU}(?!\s+${EXPLAIN})`, "i");
/** "kun je (even) uitleggen ...?" asks for an answer. */
const ASKS_ANSWER = new RegExp(String.raw`^${MODAL_YOU}\s+${EXPLAIN}`, "i");
/** An order at the start of a clause: "waarom faalt de build, fix het" is no question any more. */
const ORDER = /(^|[,;]\s*|\b(en|and|dan|then)\s+)(fix|start|draai|run|maak|bouw|push|commit|zet|pas|voeg|verwijder|merge|deploy|update|schrijf|implementeer|ruim|rond|herstel|repair|change|add|remove|delete|create|open|write|build)\b/i;
const ACK = String.raw`((ja|ok|oke|oké|okay|prima|goed|top|yes)[,.!]?\s+)?`;
const GO_ON = String.raw`(((ga|gaan|we\s+gaan)\s+(maar\s+)?(verder|door))|verder|doorgaan|continue|go\s+on|keep\s+going|carry\s+on|resume)`;
/** "ga verder", "waar was ik gebleven?" and little else: "ga door met story 88" and "verder wil ik ..." name new work. */
const RESUME = new RegExp(
  String.raw`^${ACK}(${GO_ON}(\s+(met\s+(het|dit|dat)|with\s+(it|this|that)))?|(waar|where)\s+(was|were)\s+(ik|we|i)(\s+(gebleven|ook\s+alweer|again))?)(\s+(aub|graag|alsjeblieft|please|pls|ajb))?\s*[.!?]*$`,
  "i",
);
/** "ga verder met waar we waren": whatever follows "waar" only says where it was. A prefix test: no ".*$" to backtrack over. */
const RESUME_WHERE = new RegExp(String.raw`^${ACK}${GO_ON}\s+(met\s+waar|with\s+where)\b`, "i");
/** "even", "ff", a typo: the user's sign for a small change of their own. */
const LIGHT = /\b(even|eventjes|ff|effe|typo|tikfout|spelfout|quick(ly)?)\b/i;
/** Never light, "even" or not: a story, PR, pipeline, merge, deploy or release, a cause still to find, new code, many files. */
const HEAVY =
  /\b(story|stories|pr|pull[\s-]?request|pipeline\w*|build|releas\w*|deploy\w*|merg\w*|e2e|integrati\w*|integration|fabric\w*|acc|prd|productie|production|implement\w*|refactor\w*|debug\w*|onderzoek\w*|uitzoek\w*|zoek\s+uit|investigat\w*|find\s+out|waarom|why|bouw\w*|falend\w*|faalt|failing|fails|kapot|broken|alle\s+(repos|modules|bestanden)|all\s+(repos|modules|files))\b/i;

/** Every sentence a question and none asks for work; "even de README bijwerken?" asks for a light change. */
const isQuestion = (t: string) =>
  !ORDER.test(t) &&
  t
    .split(/(?<=[.!?;])\s+/)
    .filter(Boolean)
    .every((s) => !ASKS_FOR_WORK.test(s) && (QUESTION_OPEN.test(s) || ASKS_ANSWER.test(s) || (/\?$/.test(s) && !LIGHT.test(s))));

export interface RequestKind {
  kind: "question" | "resume" | "small" | "now" | "light" | "task";
  /** the one line `dpek goal suggest` prints; a task has none (it gets the intake) */
  line?: string;
  steps?: string[];
}

/** "vrij veel tests falen": "vrij" before one of these is the adverb, not the user's sign for a free task. */
const DEGREE = "veel|weinig|vaak|snel|traag|groot|klein|lang|kort|lastig|moeilijk|simpel|eenvoudig|complex|goed|slecht|zeker|recent|nieuw|laat|vervelend|irritant|raar|vreemd|belangrijk|urgent";
/** The first words of a request that ask for a free task: "vrij: ...", "vrije keuze", "gewoon ...". */
const JUST_FIRST = new RegExp(String.raw`^(vrij\b(?!\s+(${DEGREE})\b)|vrije\s+(taak|keuze)\b|free\s+(task|choice)\b|gewoon\b)`, "i");
/** The same wish anywhere in a short request: "gewoon doen", "doe het maar gewoon", "vrije keuze", "just do it". */
const JUST = /\bgewoon\s+((even|ff|effe|snel|maar|meteen)\s+)*doen\b|\bdoe\s+((het|dit|dat|maar|nou|even)\s+)*gewoon\b|\bvrije\s+keuze\b|\bjust\s+do\s+(it|this|that)\b/i;

/**
 * What "just do it" means, as the line the agent follows: the request itself, now, with nothing round it. The user picked
 * "Gewoon doen" at question 1, or said so in the request ("gewoon doen", "vrij: ...", "vrije keuze", `/vrij`).
 */
export const justDoIt = (nl: boolean): string =>
  nl
    ? 'gewoon doen: geen vragen, geen formulier, geen intake en geen doel. Doe nu wat de gebruiker vroeg, met je eigen tools: lees eerst wat je raakt en doe dan wat gevraagd is, niet meer (geen refactor, opruimwerk of extra tests waar niet om gevraagd is). Geen worktree, story of rapport; commit, push of een pull request alleen als het verzoek erom vraagt (dpek commit --type <type> --subject "<wat er veranderde>" [--push]; dpek pr create). Zeg aan het eind in één of twee regels wat je deed.'
    : 'just do it: no questions, no form, no intake and no goal. Do what the user asked now, with your own tools: read what you touch first, then do what was asked and no more (no refactoring, clean-up or extra tests nobody asked for). No worktree, story or report; commit, push or a pull request only when the request asks for it (dpek commit --type <type> --subject "<what changed>" [--push]; dpek pr create). Say at the end in one or two lines what you did.';

const ASKING = "vragen|keuzemenu|intake|questions?";
/** "direct", "zonder vragen", "sla het menu over": no question at all, every question of the intake gets its advice. */
const NO_QUESTIONS = new RegExp(
  String.raw`\bdirect\b|\b(zonder|without|skip|sla)\s+((het|de|een|the|a|any|verdere|extra|more|further)\s+)*(${ASKING}|menu|formulier|form)\b|\b(geen|no)\s+((verdere|extra|more|further)\s+)*(${ASKING})\b`,
  "i",
);
/**
 * The request says to ask nothing: the intake takes its own advice at every question.
 * @example noQuestions("pak story 12 op zonder vragen") // true
 */
export const noQuestions = (request: string | undefined): boolean => NO_QUESTIONS.test(request ?? "");

/**
 * What the user's request is, so the agent need not decide it: a question is answered, "ga verder" goes on, a small request
 * runs its commands, "gewoon doen" or "vrij: ..." is done as it stands, a light change ("even", "ff") is made with the agent's
 * own tools; anything else is a task (the intake).
 * @example requestKind("wat doet dit?", { branch: "feature/1-x" }).kind // "question"
 * @example requestKind("vrij: zet de versie in de README", { branch: "feature/1-x" }).kind // "now"
 */
export function requestKind(text: string | undefined, o: { branch: string; integration?: PendingTest; pr?: string; /** the team's language is Dutch: the line of a free task is too */ nl?: boolean }): RequestKind {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return { kind: "task" };
  const now: RequestKind = { kind: "now", line: justDoIt(!!o.nl) };
  // a long request is a task, unless its first words say otherwise ("vrij: ..." and then a long dictated text)
  if (t.length > 300) return JUST_FIRST.test(t) ? now : { kind: "task" };
  if (RESUME.test(t) || RESUME_WHERE.test(t)) return { kind: "resume", line: "go on: no new task and no intake; this chat has a task: go on with it; a new chat: dpek status and do its Next step" };
  const small = smallRequest(t, o);
  const question = isQuestion(t);
  // "pushen?", "PR maken?", "kunnen we de PR maken?" ask for the work; "hoe maak ik een PR?" and "draait de pipeline nog?" do not
  if (small && !(question && QUESTION_OPEN.test(t))) return { kind: "small", line: small.line, steps: small.steps };
  if (question) return { kind: "question", line: "question: answer it in words (read and look things up); change, start and push nothing; no intake and no goal" };
  if (JUST_FIRST.test(t) || JUST.test(t)) return now;
  if (LIGHT.test(t) && !HEAVY.test(t)) return { kind: "light", line: 'light change: make it now with your own tools (read, edit); no intake, worktree, story, goal or report; commit or push only when the request says so: dpek commit --type <type> --subject "<what changed>" [--push]' };
  return { kind: "task" };
}
