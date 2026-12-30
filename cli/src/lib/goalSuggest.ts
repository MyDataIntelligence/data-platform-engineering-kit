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

/** Only entire action clauses qualify. A sample sentence, a pipeline log or "after the commit" cannot grant a write. */
const TEST_NOUN = "(?:de |het |the )?(?:integratie[ -]?tests?|integration tests?|pipeline|tests?|testen|build)";
const DIRECT_TEST = new RegExp(`^(?:(?:start(?:en)?|draai(?:en)?|run(?:nen)?|trigger(?:en)?|kick off) ${TEST_NOUN}(?: opnieuw| again)?|${TEST_NOUN} (?:hierop |opnieuw |again )?(?:starten|draaien|runnen|triggeren|aftrappen))$`, "i");
const PR_NOUN = String.raw`(?:(?:de|die|een|the|a) )?(?:pr|pull[ -]?request)`;
const CREATE_PR = new RegExp(`^(?:(?:maak(?: ook)?|create) ${PR_NOUN}(?: aan)?|${PR_NOUN} (?:aan)?maken)$`, "i");
const UPDATE_PR = new RegExp(`^(?:werk ${PR_NOUN} bij|update ${PR_NOUN}|${PR_NOUN} (?:bijwerken|updaten))$`, "i");
const OPEN_PR = new RegExp(`^(?:open ${PR_NOUN}|${PR_NOUN} openen)$`, "i");

function actionWords(text: string): string {
  return text.replace(/^(?:vrij:\s*|hoe staat het,\s*)/i, "")
    .replace(/\b(?:(?:kun|kan|wil|zou|zullen|kunnen) (?:je|jij|we)|(?:can|could|would) you|ja|ok[eé]?|top|please|aub|graag|even|ff|alvast|maar|nu)\b/gi, " ")
    .replace(/\s+/g, " ").trim().replace(/^[,. ]+|[.!? ]+$/g, "");
}

export interface SmallRequest {
  /** the steps as dpek commands, in order */
  steps: string[];
  /** the one line `dpek goal suggest` prints */
  line: string;
}

/**
 * A request that only names concrete actions (commit, push, start a pipeline or test, make or update the PR):
 * the commands to run now. No intake message and no "ja" from the user for it; undefined for anything bigger (a story,
 * "maak af", a fix whose cause is not known), which keeps the full intake.
 * @example smallRequest("kun je committen en pushen en integratietest hierop starten?", { branch: "feature/1-x", integration: { what: "pipeline it", command: "dpek pipeline run --name it --branch feature/1-x" } })?.steps
 * // ['dpek commit --type <type> --subject "<what changed>" --push', "dpek pipeline run --name it --branch feature/1-x"]
 */
export function smallRequest(text: string | undefined, o: { branch: string; integration?: PendingTest; pr?: string }): SmallRequest | undefined {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 300) return undefined;
  const actions = actionWords(t)
    // Only the whole two-action phrase. No fuzzy matching of action words inside sentences.
    .replace(/^(?:doe )?(?:comit|commpit) en push$/i, "commit en push");
  // A narrowly scoped exception for a plain local commit or "commit and push, no PR". Never strip a leading negation.
  const onlyCommit = /^commit(?:ten)?[, ]+(?:but )?(?:niet pushen|(?:do not|don't) push)$/i.test(actions);
  const plan = onlyCommit ? "commit" : actions.replace(/[, ]+(?:geen|zonder|no|without) (?:een |a )?(?:pr|pull[ -]?request)$/i, "");
  const parts = plan.split(/(?:\s+(?:en|and|dan|then)\s+|\s*[,;]\s*)/i);
  const steps: string[] = [];
  for (const part of parts) {
    if (/^(?:commit(?:ten)?|inchecken|check in)(?: dit| this| de fix| the change)?$/i.test(part))
      steps.push('dpek commit --type <type> --subject "<what changed>"');
    else if (/^push(?:en)?(?: (?:(?:de|die|the) )?(?:branch|fix))?$/i.test(part)) {
      if (steps.at(-1)?.startsWith("dpek commit --type")) steps[steps.length - 1] += " --push";
      else steps.push("dpek commit --push");
    } else if (DIRECT_TEST.test(part)) {
      const integration = /integrat|pipeline|build/i.test(part);
      steps.push(integration ? (o.integration?.command ?? `dpek pipeline run --name "<pipeline>" --branch ${o.branch}`) : "dpek test changed --run");
    } else if (plan === actions && (CREATE_PR.test(part) || UPDATE_PR.test(part))) {
      steps.push(o.pr || UPDATE_PR.test(part) ? "dpek pr update" : "dpek pr create");
    } else return undefined;
  }
  if (!steps.length || new Set(steps.map(s => s.split(" ")[1])).size !== steps.length) return undefined;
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
const ORDER = /(^|[,;]\s*|\b(en|and|dan|then)\s+)(fix|los (?:het |dit |dat )?op|start|draai|run|maak|bouw|push|commit|zet|pas|voeg|verwijder|merge|deploy|update|schrijf|implementeer|ruim|rond|herstel|repair|change|add|remove|delete|create|open|write|build)\b/i;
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

const QUESTION: RequestKind = { kind: "question", line: "question: answer it in words (read and look things up); change, start and push nothing; no intake and no goal." };
const DISCUSS = /\b(?:(?:mijn vraag is|my question is)\w*|eerst\b[^.!?]{0,60}\b(?:overleg(?:gen)?|bespreken|afstemmen|laten zien|teruggeven)|(?:even|ff|maar|alleen) (?:overleggen|bespreken|nadenken)|eerst (?:even |ff )?(?:checken|controleren) of|^wacht (?:even|ff)|wat moest ik|(?:laat|toon|bespreek) eerst|(?:discuss|show me|plan) first|(?:don't|do not) \w+ yet|is (?:het|dit|dat|it) (?:überhaupt |uberhaupt )?(?:mogelijk|possible))\b/i;
const READ = /\b(?:lees|inlezen|bekijken|kijken (?:of|waar|hoe)|nalezen|uitleggen|raadplegen|laten zien|explain|look up|read only|alleen lezen)\b/i;
const STATUS = /^(?:en(?: nu)?|nu|status|hoe ver|gelukt|is (?:het|t) (?:klaar|af)|waar|wat nu|wat is (?:de )?volgende stap|what now|what's next)[\s.!?]*$/i;
/** User-role messages can be inserted by a handoff, a slash command or a background job. */
export function generatedPrompt(text: string, metadata?: Record<string, unknown>): boolean {
  return metadata?.sessionOrigin != null || /^\s*(?:<!--\s*(?:dpek|aihub)\s+[\d.]+[^>]*-->|(?:dpek|aihub):\s+(?:(?:the )?pipeline (?:of|for)\b|your own chat\b)|Overdracht van het vorige gesprek\.\s+Lees (?:dpek|aihub) status\b|You are a subagent spawned by\b)/i.test(text);
}

export const CONFIRMATION = /^(?:ja+|yes|doe (?:dat )?maar|ok[eé]*|prima|top|precies|dat klopt|klopt|akkoord|goed|graag|ja graag|ja doe maar|go ahead)[.!]*$/i;
const WATCH_MERGE = /^(?:monitor|volg|watch|wait)(?: (?:ff|even|de|die|deze|the|both|beide|pr['’]?s?))* (?:tot(?:dat)? (?:erin|er in|(?:ze |hij )?(?:gemerged|samengevoegd)(?: (?:is|zijn))?)|until merged)[.!?]*$/i;
const WATCH_PR = /^(?:wacht(?: ff| even)? tot (?:de |die |deze )?pr erin zit|houd? (?:de |die |beide )?pr['’]?s? in de gaten tot de merge)[.!?]*$/i;
const LIMIT = /\b(?:geen|niet|zonder|no|not|never|don't|without)\s+(?:(?:de|een|hele|deze|the|any|nieuwe|full)\s+){0,3}(?:ci|cd|pr|pull[ -]?request|commi\w*|push\w*|integrati\w*|pipeline\w*|test\w*|wijzig\w*|aanpass\w*|bijwerk\w*|uitvoer\w*|deploy\w*|start\w*|monitor\w*|watch|run|create|edit|change|publish|merge\w*|story|wiki)\b|\b(?:alleen|only)\s+(?:(?:de|een|the|a)\s+)?(?:wiki|lokaal|locally|cd|ci|comments?|reacties?)\b/i;
const MENTIONS_ACTION = /\b(?:commit(?:s|ten|ted)?|push(?:en|ed)?|check in)\b|\b(?:maak|maken|aanmaken|create|open|update|bijwerken|werk)\b.{0,65}\b(?:pr|pull[ -]?request)\b|\b(?:pr|pull[ -]?request)\b.{0,65}\b(?:maken|aanmaken|bijwerken|updaten|openen)\b/i;
const RUN = /\b(?:draai(?:en)?|start(?:en)?|run(?:nen)?|trigger(?:en)?|aftrappen)\b/i;
const TEST = /\b(?:build|pipeline|(?:integratie[ -]?)?tests?|testen)\b/i;

/** The scope of a mixed request is in the user's words. Do not silently drop a step or add the default PR and test run. */
// "ff" and "even" say little about scope. A small edit also needs a concrete local target.
const LOCAL_EDIT = /\b(?:typo|tikfout|spelfout|komma|punctuation|variabelenaam|variable name|readme(?:\.md)?|docstring|whitespace|inspringing)\b/i;
const NOT_LOCAL_EDIT = /\b(?:alle|all|geen|niet|niets|no|not|never|voorbeeld|example|instructie|repo\w*|herschrij\w*|rewrit\w*|later|daarna|wiki|test\w*|verwijder\w*|delete|moet\w*|branch\w*|zoeken|pagina\w*)\b|[:`"\n]/i;
export const HANDOFF = /\b(?:nieuwe? (?:chat|gesprek|sessie)|new (?:chat|session|conversation)|(?:sessie|gesprek|chat) (?:doorzetten|voortzetten|vervolgen) in (?:een )?nieuwe)\b/i;
const SERIES = /\b(?:lessen|lessons|pagina['’]?s|pages)\b/i;
const PR_NOTE = /\b(?:pr|pull[ -]?request)(?:['’]?s)?\b/i;
const COMMENT = /\b(?:comments?|reactie\w*|inline|toelichting|thread\w*)\b/i;
const MISSED = /\b(?:is de rest (?:af|klaar)|what about the rest)\b|\b(?:andere|overige|eerdere|other|previous|remaining) (?:vragen|vraag|opmerking(?:en)?|punten|questions?|comments?|points?)\b/i;
const LOCATE_CHAT = /\b(?:gesprek|chat|sessie|session)\b/i;
const LOCATE = /\b(?:waar|waarom|zie|vind|vinden|open(?:en)?|gebleven|niet bijgewerkt|where|why|find|see|missing|status)\b/i;
const CHECK_SERIES = "For a workshop: dpek workshop check --series <slug>. With a chosen example add --like <lesson>. Compare all requested pages and report gaps.";

/** A limit on changed code is different from a minimum row count or a required version. */
export const MINIMAL_CHANGE = /\b(?:minim(?:aal|al)e?(?=\s*(?:$|[.,!?])|\s+(?:code|diff|wijzig\w*|aanpass\w*|changes?|edit\w*|houden|doen)\b)|zo klein mogelijk|alleen het nodige|hergebruik\w*|reuse\b.{0,30}\b(?:code|files?|tests?|scripts?)|(?:gebruik|uit|volg|vergelijk|hergebruik) (?:de |het )?bestaande (?:modules?|scripts?|bestanden|code)|(?:de )?code (?:nog )?kleiner)\b/i;
const FILE_LIMIT = /\b(?:nieuwe (?:bestanden|files)|new files|niet (?:aangepast|bijgewerkt|gewijzigd) worden|leave (?:the )?(?:docs|documentation) alone)\b/i;
const EVIDENCE = /\b(?:(?:acc|acceptatie|acceptance)[ -]?criteria|(?:ac|acc|criteria) (?:bewijzen|bewezen)|(?:echt|ge[iï]soleerd) testen|testen we .{0,16}echt|al getest)\b/i;
const TALLY = /\b\d+\s*\/\s*\d+ (?:acceptance criteria proven|acceptatiecriteria bewezen)\b/i;
const NOTE_TARGET = /\b(?:inline (?:bij|op|in) (?:de )?(?:files|bestanden|regels)|(?:in|als|onder|via|bij|per) (?:een |de |a |the )?(?:comments?|reacties?|thread)|comment geplaatst|aparte? comment|story.{0,18}reacties?)\b/i;
const PROOF_HINT = "Plan only the requested proof. For a story: dpek criteria plan --id <id>. No broader run.";

/** Whole, unquoted amounts only. Convert a question without ever turning it into a limit. */
function budgetRequest(t: string): RequestKind | undefined {
  const match = /^(?:(?:stel (?:mijn |het )?|set (?:my |the )?)?(maandbudget|monthly budget)(?: in op| to)? |(hoeveel (?:%|procent)|what percentage) is |)\$(\d+(?:[.,]\d{1,2})?)( voor deze chat| for this chat)?([?!.]?)$/i.exec(t);
  if (!match) return;
  const [, month, convert, raw, chat, end] = match;
  const amount = raw.replace(",", ".");
  if (!Number.isSafeInteger(Number(amount.replace(".", ""))) || Number(amount) <= 0 || !!(month || convert) === !!chat) return;
  if (convert) return { kind: "question", line: `${QUESTION.line} dpek budget convert ${amount} uses the configured monthly amount.` };
  if (end === "?") return;
  return { kind: "task", line: `scope: dpek budget ${month ? "monthly" : "set --usd"} ${amount}. Change only the requested ${month ? "monthly reference" : "chat limit"}.` };
}

/** A correction can refine a task even when it contains no verb. These checks are all read-only. */
function checksFor(t: string): string[] {
  const hints: string[] = [];
  if (MINIMAL_CHANGE.test(t) || FILE_LIMIT.test(t))
    hints.push("Check dpek impact --scope in the target checkout. Respect excluded paths, prefer existing code and tests, explain new files.");
  if (/\b(?:geen nieuwe (?:bestanden|files)|no new files)\b/i.test(t)) hints.push("Use dpek impact --scope --no-new.");
  if (/\b(?:laat (?:de )?(?:docs|documentatie) met rust|geen (?:docs|documentatie)|leave (?:the )?docs alone)\b/i.test(t)) hints.push("Use dpek impact --scope --no-docs.");
  if (/\bya?ml\b/i.test(t) && /\b(?:verwijder\w*|verplaats\w*|hernoem\w*|referenc\w*|verwijz\w*|remove\w*|delet\w*|renam\w*)\b/i.test(t))
    hints.push("For paths already removed locally, dpek impact --references. Before editing, look up references directly. Check dynamic paths separately.");
  if (/\b(?:tijdelijk|temporary|temporarily)\b/i.test(t) && /\btest\w*\b/i.test(t))
    hints.push("Record the baseline and isolate the test. Only restore your own temporary changes and verify the resulting diff.");
  if (NOTE_TARGET.test(t) || (PR_NOTE.test(t) && (COMMENT.test(t) || /\bbij (?:de )?(?:files|bestanden)\b/i.test(t))))
    hints.push("Distinguish story comment, PR description, PR comment and inline file thread. No code edit just to post a comment.");
  if (TALLY.test(t)) hints.push("Compare the summary and PR table with dpek status --delivery. Verify the evidence on this revision.");
  else if (EVIDENCE.test(t)) hints.push(PROOF_HINT);
  return hints;
}

/** Follow-up questions stay read-only. Point to existing checks instead of guessing that something is complete. */
function answer(t: string): RequestKind {
  const hints = [QUESTION.line, ...checksFor(t)];
  if (/\b(?:(?:welke?|which) (?:pipeline|run|build|stap|step)|(?:echt|écht|al) getest|really tested|testbewijs|overgeslagen|skipped)\b/i.test(t.normalize("NFD").replace(/\p{M}/gu, "")))
    hints.push("Find the actual run and task. Use dpek pipeline verify --run <id> --step <task> against the requested revision. Give the link and missing evidence.");
  if (/\b(?:401|403|unauthorized|forbidden)\b/i.test(t) && /\b(?:pipeline|build|ci|service connection)\b/i.test(t))
    hints.push("Compare the local, build and service identities and the exact target. Use dpek pipeline permissions --pipeline <name>. Do not grant access.");
  if (/\b(?:na (?:de )?(?:merge|uitrol|deploy(?:ment)?)|after (?:the )?(?:merge|deploy(?:ment)?)|post-merge)\b/i.test(t))
    hints.push("Read dpek pr show --pr <id> --after-merge. Separate the author's claims from verified outcomes.");
  if (/\b(?:aan zet|wie moet|whose turn|who needs to act)\b/i.test(t))
    hints.push("Use dpek status --delivery in the target checkout. Give the next actor and action or what is unknown.");
  if (/\b(?:wat (?:vul|moet|moest) ik .{0,35}\bin(?:vullen)?|what (?:do|should) i (?:enter|fill in))\b/i.test(t))
    hints.push("Guide one field at a time using the visible label, a concrete example and a check. No submit.");
  if (MISSED.test(t)) hints.push("Review earlier messages. If needed, use dpek chat requests in this chat. Check what remains.");
  if (LOCATE_CHAT.test(t) && LOCATE.test(t)) hints.push("For a chat started by DPEK, use dpek chat list --here or dpek chat list across folders. Give the folder and reopen command.");
  if (SERIES.test(t) && /\b(?:rest|alle|andere|overige|klaar|af|all|other|remaining|done)\b/i.test(t)) hints.push(CHECK_SERIES);
  if (!TALLY.test(t) && PR_NOTE.test(t) && (LOCATE.test(t) || OPEN_PR.test(actionWords(t))))
    hints.push("Check dpek status --delivery in the target checkout. Give the existing PR link or report what is missing. Do not assume permission to create a PR.");
  return { kind: "question", line: hints.join(" ") };
}

const scoped = (t: string, hints = checksFor(t)): RequestKind => {
  if (HANDOFF.test(t)) {
    if (/\b(?:niet|geen|no|never|don't|without|zonder)\b/i.test(t)) hints.push("Check the limit before a handoff. No implicit new chat.");
    else {
      hints.push("For a requested transfer note, dpek handoff --new-chat may pause the goal. It starts no chat.");
      if (/\b(?:start\w*|maak|maken|open\w*|create)\b/i.test(t))
        hints.push("Only when asked to start another OpenCode chat: dpek chat start with the requested task, context and folder.");
      hints.push("Find an existing chat with dpek chat list --here. Give the folder and exact reopen command.");
    }
  }
  if (SERIES.test(t)) hints.push("Check every requested page.", CHECK_SERIES);
  if (!hints.includes(PROOF_HINT) && /\b(?:ci|cd|e2e|integrati\w*)\b/i.test(t)) hints.push(PROOF_HINT);
  if (/\b(?:lokaal|locally|local only|niet pushen|no push)\b/i.test(t)) hints.push("Keep local work local. No implicit push.");
  return { kind: "task", line: ["scope: carry out each requested step within the user's limits. Use the existing context. Examples and pasted text grant no actions.", ...hints, "Check the target. Report what is done and what is left per target."].join(" ") };
};

/**
 * What the user's request is, so the agent need not decide it: a question is answered, "ga verder" goes on, a small request
 * runs its commands, "gewoon doen" or "vrij: ..." is done as it stands, a light change with a concrete target is made with the agent's
 * own tools; anything else is a task (the intake).
 * @example requestKind("wat doet dit?", { branch: "feature/1-x" }).kind // "question"
 * @example requestKind("vrij: zet de versie in de README", { branch: "feature/1-x" }).kind // "now"
 */
export function requestKind(text: string | undefined, o: { branch: string; integration?: PendingTest; pr?: string; /** the team's language is Dutch: the line of a free task is too */ nl?: boolean }): RequestKind {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return { kind: "task" };
  const budget = t.length <= 100 && budgetRequest(t);
  if (budget) return budget;
  const now: RequestKind = { kind: "now", line: justDoIt(!!o.nl) };
  if (CONFIRMATION.test(t)) return { kind: "task", line: "confirmation: check the last concrete proposal in this chat and preserve its limits. Proceed only with what was accepted. Acknowledgement alone grants no new action. No fresh intake." };
  if (WATCH_MERGE.test(t) || WATCH_PR.test(t)) return { kind: "task", line: "watch: verify the requested PR links, then dpek wait --pr <url> --until merged --background --max 8h in a background terminal (repeat --pr for each). No edits. Only merged counts as success." };
  if (DISCUSS.test(t) || STATUS.test(t) || OPEN_PR.test(actionWords(t))) return answer(t);
  if (t.length > 300 && LIMIT.test(t)) return scoped(t);
  // a long request is a task, unless its first words say otherwise ("vrij: ..." and then a long dictated text)
  if (t.length > 300) return JUST_FIRST.test(t) ? now : { kind: "task" };
  if (RESUME.test(t) || RESUME_WHERE.test(t)) return { kind: "resume", line: "go on: no new task and no intake; this chat has a task: go on with it; a new chat: dpek status and do its Next step" };
  const small = smallRequest(t, o);
  // Allow conversational lead-ins and a doubled initial on a question word. Never normalise an action this way.
  const words = t.replace(/^(?:top|ok[eé]?|prima|goed|thanks|huh|h[eè])[,.!?]?\s+/i, "")
    .replace(/\?\s*(?:dat hoeft niet|no need)[.!]*$/i, "?").replace(/\?+\/+$/, "?");
  const lead = /^(?:(?:dit|dat) is [^.!?]{1,60}|ik wil [^.!?]{0,40}(?:snappen|begrijpen))\.{2,}\s+/i.exec(words);
  const rest = lead && !ORDER.test(lead[0]) && !ASKS_FOR_WORK.test(lead[0]) ? words.slice(lead[0].length) : words;
  const question = isQuestion(/^(.)\1/i.test(rest) && QUESTION_WORD.test(rest.slice(1)) ? rest.slice(1) : rest);
  // "pushen?", "PR maken?", "kunnen we de PR maken?" ask for the work; "hoe maak ik een PR?" and "draait de pipeline nog?" do not
  if (small && !(question && QUESTION_OPEN.test(t))) return { kind: "small", line: small.line, steps: small.steps };
  if (question || (READ.test(t) && !ORDER.test(t) && !MENTIONS_ACTION.test(t))) return answer(t);
  const checks = checksFor(t);
  if (checks.length || LIMIT.test(t) || MENTIONS_ACTION.test(t) || (RUN.test(t) && TEST.test(t)) || HANDOFF.test(t) || SERIES.test(t)) return scoped(t, checks);
  if (/\b(?:niet|nooit) gewoon doen\b/i.test(t)) return answer(t);
  if (JUST_FIRST.test(t) || JUST.test(t)) return now;
  if (LIGHT.test(t) && (HEAVY.test(t) || !LOCAL_EDIT.test(t) || NOT_LOCAL_EDIT.test(text ?? ""))) return scoped(t);
  if (LIGHT.test(t)) return { kind: "light", line: 'light change: make it now with your own tools (read, edit); no intake, worktree, story, goal or report; commit or push only when the request says so: dpek commit --type <type> --subject "<what changed>" [--push]' };
  return { kind: "task" };
}
