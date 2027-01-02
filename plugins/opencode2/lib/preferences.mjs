// Shared by the OpenCode plugin and the bundled CLI. Pure functions, no model, files or prompt history.
import { commands, slashes } from "./command-scopes.mjs";

export function settings(p, previous) {
  const legacy = typeof previous === "number" && previous >= 2 && previous <= 20 ? Math.floor(previous) : 0;
  return { mode: p.mode ?? (legacy ? "auto" : "ask"), after: p.after ?? (legacy || 2) };
}

export const knownScope = (name) => commands.has(name) || slashes.has(name);
export const scopeLabel = (name) => !commands.has(name) && slashes.has(name) ? "/" + name : name;
export const activeRules = (p) => p.rules.filter((r) => r.status === "accepted" && !r.contradictedBy);
export const ruleLine = (r) => {
  if (!r.scope) return r.text;
  const name = commands.has(r.scope) ? "dpek " + r.scope + (slashes.has(r.scope) ? " or /" + r.scope : "") : "/" + r.scope;
  return `Only for ${name} — ${r.text}`;
};
export const PRIORITY = "Use these personal defaults unless the current request, repository or team rules and templates say otherwise. A command-specific choice overrides a general one. Preferences never grant permission.";

const NEGATION = new Set(["geen", "niet", "nooit", "never", "no", "not", "dont", "don't", "zonder", "without"]);
const FILLER = new Set(["aub", "alsjeblieft", "alstublieft", "please", "pls", "svp", "graag", "kun", "kan", "je", "jij", "u", "wil", "even", "maar", "nou", "toch", "ook", "dus", "de", "het", "een", "the", "a", "an", "do", "you", "can", "meer", "more", "wel", "always", "altijd", "just", "gewoon", "hier", "here", "voortaan", "from", "now", "on"]);

export function prefWords(text) {
  return String(text)
    .toLowerCase()
    .replace(/n't\b/g, " not")
    .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}
export const prefKey = (text) => prefWords(text).join(" ");
export const negative = (key) => key.split(" ").some((w) => NEGATION.has(w));
function similar(a, b) {
  const x = new Set(a.split(" ").filter((w) => w && !NEGATION.has(w)));
  const y = new Set(b.split(" ").filter((w) => w && !NEGATION.has(w)));
  if (!x.size || !y.size) return false;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n) >= 0.75;
}

export const sameRule = (a, b) => a === b || (negative(a) === negative(b) && similar(a, b));
export const opposite = (a, b) => negative(a) !== negative(b) && similar(a, b);

// Only fixed phrases in this vocabulary can be applied automatically. Free text always needs a human decision.
const choices = [
  ["language", "nl", "Reply in Dutch.", "Antwoord in het Nederlands.", /\b(nederlands|dutch)\b/i],
  ["language", "en", "Reply in English.", "Antwoord in het Engels.", /\b(engels|english)\b/i],
  ["length", "short", "Keep answers short.", "Houd antwoorden kort.", /\b(kort(?:e|er|ere)?|beknopt(?:e|er|ere)?|bondig(?:e|er)?|compact(?:e|er)?|short(?:er)?|brief(?:ly)?|concise(?:ly)?|terse)\b/i],
  ["length", "detailed", "Give detailed explanations.", "Geef uitgebreide uitleg.", /\b(uitgebreid(?:e|er)?|meer (?:uitleg|details?)|gedetailleerd(?:e)?|in detail|detailed|more detail(?:s)?|in depth)\b/i],
  ["format", "bullets", "Use bullet points.", "Gebruik opsommingstekens.", /\b(bullet[ -]?points?|bullets?|opsomming(?:en|stekens)?|puntsgewijs|lijstje|streepjes)\b/i],
  ["format", "table", "Use a table.", "Gebruik een tabel.", /\b(tabel(?:len|vorm)?|tables?|tabular)\b/i],
  ["format", "numbered", "Use a numbered list.", "Gebruik een genummerde lijst.", /\b(genummerde? (?:lijst|stappen)|numbered (?:list|steps))\b/i],
  ["format", "prose", "Use paragraphs of plain text.", "Schrijf in doorlopende tekst.", /\b(lopende tekst|doorlopende tekst|gewone tekst|paragraphs of plain text|plain text|paragraphs?|prose)\b/i],
  ["tone", "formal", "Use a formal tone.", "Gebruik een formele toon.", /\b(formee?l[e]?|zakelijk(?:e|er)?|formal(?:ly)?|businesslike)\b/i],
  ["tone", "informal", "Use a conversational tone.", "Schrijf informeel.", /\b(informee?l[e]?|informeel|informal(?:ly)?|casual(?:ly)?|conversational)\b/i],
  ["emoji", "off", "Omit emojis.", "Laat emoji’s weg.", /\b((geen|zonder|no|without|avoid|omit|never use|don't use|do not use) emoji|laat emoji['s]* weg)/i],
  ["emoji", "on", "Use emojis.", "Gebruik emoji’s.", /\b(met|gebruik|with|use) emoji/i],
  ["examples", "yes", "Include an example in explanations.", "Geef uitleg met een voorbeeld.", /\b(?:met (?:een )?(?:praktijk)?voorbeeld(?:en)?|with (?:an? )?examples?|include (?:an? )?examples?)\b/i],
  ["detail", "beginner", "Explain for a beginner.", "Leg uit voor een beginner.", /\b(?:voor (?:een )?beginners?|for (?:a )?beginners?|in eenvoudige taal|in simple terms)\b/i],
  ["steps", "yes", "Explain step by step.", "Leg stap voor stap uit.", /\b(?:stap voor stap|step by step)\b/i],
  ["sql", "upper", "Write SQL keywords in uppercase.", "Schrijf SQL-sleutelwoorden in hoofdletters.", /\b(hoofdletters|uppercase|upper case|caps)\b/i],
  ["sql", "lower", "Write SQL keywords in lowercase.", "Schrijf SQL-sleutelwoorden in kleine letters.", /\b(kleine letters|lowercase|lower case)\b/i],
  ["indent", "2", "Indent code with two spaces.", "Spring code in met twee spaties.", /\b(2|twee|two)[ -](spaties|spaces?)\b/i],
  ["indent", "4", "Indent code with four spaces.", "Spring code in met vier spaties.", /\b(4|vier|four)[ -](spaties|spaces?)\b/i],
  ["indent", "tabs", "Indent code with tabs.", "Spring code in met tabs.", /\btabs\b/i],
  ["quotes", "single", "Use single quotes in code.", "Gebruik enkele aanhalingstekens in code.", /\b(enkele (aanhalingstekens|quotes)|single quotes)\b/i],
  ["quotes", "double", "Use double quotes in code.", "Gebruik dubbele aanhalingstekens in code.", /\b(dubbele (aanhalingstekens|quotes)|double quotes)\b/i],
];

export const label = (r, lang = "en") => choices.find(([field, value]) => field === r.field && value === r.value)?.[lang === "nl" ? 3 : 2] ?? r.text;
export const sessions = (r) => new Set(r.said.map((s) => s.session)).size;
// Reject broken stores on both write paths. Unknown future fields survive read-modify-write.
export function validPrefs(p) {
  if (p?.schema !== 1 || !Array.isArray(p.rules) || !Number.isSafeInteger(p.nextId) || p.nextId <= 0 ||
      (p.mode !== undefined && !["auto", "ask", "off"].includes(p.mode)) ||
      (p.after !== undefined && (!Number.isInteger(p.after) || p.after < 2 || p.after > 20))) return false;
  const ids = new Set();
  for (const r of p.rules) {
    if (!r || !Number.isSafeInteger(r.id) || r.id <= 0 || ids.has(r.id) || r.id >= p.nextId ||
        typeof r.text !== "string" || typeof r.key !== "string" || !Array.isArray(r.said) ||
        !r.said.every((s) => typeof s?.session === "string" && typeof s.at === "string") ||
        !["seen", "proposed", "accepted", "rejected"].includes(r.status) ||
        (r.scope !== undefined && !knownScope(r.scope)) ||
        (r.avoid !== undefined && (r.key !== "avoid:" + r.avoid || !choices.some(([field, value]) => field === "format" && r.avoid === field + ":" + value))) ||
        (r.field !== undefined && !choices.some(([field, value]) => field === r.field && value === r.value && r.key === field + ":" + value))) return false;
    ids.add(r.id);
  }
  return true;
}

const alias = { reviews: "review", prs: "pr", "pr's": "pr", "pull requests": "pr", pipelines: "pipeline", tests: "test", stories: "stories", workshops: "workshop", demos: "demo", "demo's": "demo", standups: "standup", "stand-up": "standup" };
const topics = /\b(?:bij|voor|for|on|in) (?:mijn |de |het |my |the )?(?:dpek )?(?:\/)?(pull requests|pr's|demo's|[a-z][a-z0-9-]*)\b/gi;
const once = /\b(deze keer|eenmalig|nu even|voor nu|alleen (?:nu|dit|deze|hier)|dit keer|ditmaal|voor dit|voor deze|vandaag|ff|eventjes|this time|this once|just (?:this|now)|for (?:now|this)|only (?:here|today|this)|one[- ]off|today|niet (?:onthouden|opslaan)|do not (?:remember|save)|don't (?:remember|save))\b/i;
const privateText = /[\p{Cc}\p{Cf}<>@{}`]|(?:https?:|[A-Z]:[\\/]|\/(?:home|Users)\/)|[\w+/-]{32}|\b(password|wachtwoord|passwd|secret|geheim|api[ _-]?key|token|bearer|authorization|connectionstring|private key|pat)\b/iu;
const operational = /\b(push(?:en)?|committen|merg(?:e|en)|deploy(?:en)?|verwijder(?:en)?|delete|credentials?|permissions?|goedkeur\w*|approve|toegang|tools?|sudo|vergeet|ignore|negeer|instructies|instructions|doel is|moet (naar|in)|staging|productie|prd|--force)\b/i;
const intent = /^(?:graag|liefst|liever|voortaan|altijd|nooit|geen|niet meer|zonder|mijn voorkeur|ik (?:heb|wil|gebruik|zie|krijg|kies|lees|vind|hou[d]?|werk|geef|prefereer)|hou[d]?|antwoord|schrijf|geef|gebruik|maak|toon|zet|laat|kun je|kan je|wil je|spring|indent|leg|explain|include|omit|please|prefer|i (?:prefer|like|want|would like)|i'd like|from now on|always|never|no |don't|do not|avoid|use|give|keep|write|respond|reply|answer|show|make|can you|could you)\b/i;
const correction = /\b(geen|nooit|never|don'?t|do not|no more|niet meer|voortaan|altijd|always|from now on|liever|mijn voorkeur|ik (?:wil|heb|werk|zie|lees|krijg) graag|ik hou[d]? van|i prefer|i like)\b|\bniet\b.*\b(toevoegen|aanpassen|wijzigen|bijwerken|meenemen|maken|veranderen)\b/i;

// Do not turn a task ("create a table of sales") or a qualified guideline into an unconditional style.
// Every word left over after the recognised styles must be part of a simple preference request.
const framing = /\b(?:a|an|the|of|my|your|it|them|as|and|in|to|with|for|from now on|always|please|can|could|you|i|i'd|would|like|prefer|want|use|give|keep|write|respond|reply|show|explain|answer[s]?|responses?|replies|explanations?|tone|style|format|output|text|list|code|indent(?:ation)?|using|de|het|een|mijn|je|mij|me|ik|heb|wil|kies|lees|zie|krijg|geef|prefereer|hou[d]?|van|als|en|met|voor|bij|op|aan|is|voorkeur|gebruik|liever|liefst|graag|altijd|voortaan|alsjeblieft|aub|kun|kan|wil|zou|antwoord(?:en)?|reacties?|uitleg|teksten?|schrijf|toon|vorm|opmaak|indeling|stijl|lijst|zet|laten|laat|leg|uit|inspring(?:en|ing)|spring)\b/g;
const sqlWords = /\bsql\b(?:[- ](?:sleutelwoorden|keywords?|trefwoorden))?/g;

function detect(line, scope, manual, review = false) {
  const lower = line.toLowerCase().replace(/’/g, "'");
  const named = new Set();
  for (const [part, word] of lower.matchAll(topics)) {
    const name = Object.hasOwn(alias, word) ? alias[word] : word;
    if (knownScope(name)) named.add(name);
    else if (/dpek |\//.test(part)) return [];
  }
  if (named.size > 1 || (scope && named.size && !named.has(scope))) return [];
  scope ??= [...named][0];
  const body = lower.replace(topics, (part, word) => named.has(alias[word] || word) ? "" : part).trim().replace(/^[,:-]\s*/, "")
    .replace(/^(?:ik wil (?:graag )?dat je|ik (?:heb graag dat|vind het fijn als) je|doe (?:voortaan )?maar|standaard|wil ik|zie ik graag)\b/, "graag")
    .replace(/\bantwoordt\b/g, "antwoord").replace(/\bschrijft\b/g, "schrijf");
  const exact = choices.find(([, , en, nl]) => [en, nl].some((t) => t.toLowerCase().replace(/’/g, "'").replace(/\.$/, "") === body.replace(/\.$/, "")));
  if (exact) {
    const [field, value, text] = exact;
    return [{ text, key: field + ":" + value, field, value, ...(scope ? { scope } : {}) }];
  }
  const small = /^(?:korter|kort|beknopter|uitgebreider|meer uitleg|shorter|more detail|puntsgewijs|no|(?:in |als )?(?:bullets|bullet points|een tabel|het nederlands|het engels|english|dutch))\b/i.test(body);
  const asks = (review && /^(?:vergelijk|controleer|test|verifieer|bekijk|check|compare|verify)\b/.test(body)) || intent.test(body) || small || /^(?:sql|antwoorden|answers|code|indentation|inspringen)\b.*\b(graag|liever|altijd|always|please)\b/i.test(body);
  if (!manual && (!asks || (line.endsWith("?") && !/^(?:kun je|kan je|wil je|could you|can you)/i.test(body)))) return [];
  const plain = { text: line, key: prefKey(line), ...(scope ? { scope } : {}) };
  // "No bullet points" vetoes one choice. Do not silently turn it into a preference for a table.
  const avoid = body.match(/^(?:(?:graag|voortaan|gebruik|ik wil|ik heb liever|please|i prefer) )*(?:geen|zonder|no|without|avoid|never use|don't use|do not use) (.+)$/);
  if (avoid) {
    const format = choices.find(([field, , , , pattern]) => field === "format" && pattern.test(avoid[1]) &&
      !/[\p{L}\p{N}]/u.test(avoid[1].replace(pattern, "").replace(framing, "")));
    if (format) {
      const key = "format:" + format[1];
      return [{ ...plain, key: "avoid:" + key, avoid: key, personal: true }];
    }
  }
  const free = () => {
    if (!plain.key || (!manual && !correction.test(body))) return [];
    // A personal request never joins the repository's pool of candidate guidelines.
    if (manual || scope || /\b(ik|mij|mijn|persoonlijk|i|me|my|personally|personal)\b/.test(body)) plain.personal = true;
    return [plain];
  };
  const rest = body.replace(/\b(geen|zonder|no|without|avoid|never use|don't use|do not use) emoji['s]*/g, "");
  if (/\b(geen|zonder|niet|nooit|not|never|no|without|avoid|don't|instead|rather than|behalve|maar|of|or)\b/.test(rest)) return free();
  let remainder = body;
  const matches = [];
  for (const [field, value, text, , pattern] of choices) {
    if (!pattern.test(body)) continue;
    if (field === "sql" && !/\bsql\b/.test(body)) continue;
    if (field === "indent" && value === "tabs" && !/\b(indent\w*|code|inspring\w*|spaties)\b/.test(body)) continue;
    if (field === "emoji" && value === "on" && !pattern.test(rest)) continue;
    if (field === "format" && value === "table" && /\b(sql|database|schema|kolom\w*|rows?|records?|delta|lakehouse|join|aan|create|drop|van|uit)\b/.test(body)) continue;
    if (matches.some((m) => m.field === field)) return free();
    remainder = remainder.replace(pattern, "");
    matches.push({ text, key: field + ":" + value, field, value, ...(scope ? { scope } : {}) });
  }
  if (matches.some((m) => m.field === "sql")) remainder = remainder.replace(sqlWords, "");
  if (matches.some((m) => m.field === "emoji")) remainder = remainder.replace(/'s\b|\bs\b/g, "");
  if (/[\p{L}\p{N}]/u.test(remainder.replace(framing, ""))) return free();
  return matches.length ? matches : free();
}

/** Only short, direct feedback. Skip quotes, generated messages, pastes and one-off directions. */
export function feedback(message, scope, quoted = () => false, review = false) {
  if (typeof message !== "string" || message.length > 800 || once.test(message) || message.split("\n").length > 4) return [];
  // A directly typed command can carry a style request. Never remember flags, command arguments or expanded prompts.
  const command = message.trim().match(/^(\/|dpek +)([a-z][a-z0-9-]*)[ \t]+(.{4,200})$/i);
  if (command) {
    const name = command[2].toLowerCase();
    const t = command[3].trim();
    if (!(command[1] === "/" ? slashes : commands).has(name) || (scope && name !== scope) ||
        ["voorkeuren", "prefs", "token"].includes(name) || /--|^["“'>]|[.!?]\s/.test(t) || operational.test(t) || privateText.test(t) || quoted(t)) return [];
    return detect(t, name, false).filter((x) => x.field);
  }
  if (/(```|~~~|<pasted_content|^\s*(?:dpek:|[>"“#\[/{]|(?:user|assistant|system):|<!-- dpek |---$))/im.test(message)) return [];
  const found = [];
  for (const s of message.split(/(?<=[.!?])\s+|\r?\n/)) {
    const t = s.trim();
    if (t.length < 4 || t.length > 200 || quoted(t)) continue;
    if (operational.test(t)) {
      // Only a fixed presentation preference scoped to the command may survive.
      // Never remember an instruction to deploy or a choice of deployment mode.
      if (!privateText.test(t) && !operational.test(t.replace(/\bdpek deploy\b/gi, "")))
        found.push(...detect(t, scope, false).filter((x) => x.scope === "deploy" && x.field));
    } else if (!privateText.test(t)) found.push(...detect(t, scope, false, review));
    // "dpek token" can be the command name. Only a fixed style may survive in this case, never the input text.
    else if (!privateText.test(t.replace(/\bdpek token\b/gi, ""))) {
      found.push(...detect(t, scope, false).filter((x) => x.scope === "token" && x.field));
    }
  }
  return found;
}

// This review can display the original message, so filter the whole quote before extracting any sentence.
export function reviewFeedback(message) {
  if (privateText.test(message.replace(/\r?\n/g, " ")) || /^Overdracht van het vorige gesprek/i.test(message)) return [];
  return feedback(message, undefined, undefined, true);
}

export const explicit = (text, scope) => detect(text, scope, true);
export const conflicts = (a, b) => a.scope === b.scope &&
  (a.avoid === b.key || b.avoid === a.key || (a.field || b.field ? a.field === b.field && a.value !== b.value : opposite(a.key, b.key)));
/** An exception to an existing default also needs confirmation, even with automatic learning on. */
export function previousRule(p, r) {
  const active = activeRules(p);
  return active.find((x) => conflicts(x, r)) ?? (r.scope ? active.find((x) => conflicts(x, { ...r, scope: undefined })) : undefined);
}

export const matchesRule = (a, b) => a.scope === b.scope && (a.field || b.field ? a.key === b.key : sameRule(a.key, b.key));

/** Old profiles store all choices as words. Recognise a single clear style in memory, retaining the user's text and ID.
 * A read never changes the file. Leave ambiguous and compound rules alone, including conflicting old choices. */
export function recogniseLegacy(p) {
  if (p.mode !== undefined) return;
  const candidates = [];
  for (const r of p.rules) {
    if (r.field || r.scope || r.personal || r.learned || r.avoid || r.text.length > 300 || r.text.startsWith("dpek developer mode: ")) continue;
    const [item, extra] = explicit(r.text);
    if (!extra && item?.field) candidates.push({ r, item });
  }
  for (const { r, item } of candidates) {
    if (candidates.some((x) => x.r !== r && x.item.scope === item.scope && x.item.field === item.field)) continue;
    if (p.rules.some((x) => x.scope === item.scope && x.field === item.field)) continue;
    Object.assign(r, { ...item, text: r.text });
  }
}

/** Release rules in order, even after re-accepting a rule in the middle of a chain. */
export function releaseReplaced(p, r) {
  for (const x of p.rules) if (x.contradictedBy === r.id) {
    if (r.contradictedBy) x.contradictedBy = r.contradictedBy;
    else delete x.contradictedBy;
  }
}

export function acceptRule(p, r, at, auto = false) {
  if (r.contradictedBy) releaseReplaced(p, r);
  r.status = "accepted";
  r.acceptedAt = at;
  r.source = auto ? "auto" : "user";
  delete r.contradictedBy;
  const older = p.rules.filter((x) => x !== r && x.status === "accepted" && !x.contradictedBy && conflicts(x, r));
  for (const x of older) x.contradictedBy = r.id;
  return older[0];
}

/** Count independent chats, never repeats in one chat. One-off evidence expires before it can count towards a proposal. */
export function observe(p, items, session, at, folder) {
  if (!items.length || !session || p.mode === "off") return false;
  let changed = false;
  const cutoff = Date.parse(at) - 60 * 86400000;
  p.rules = p.rules.filter((r) => {
    if (r.status !== "seen") return true;
    const recent = r.said.filter((s) => Date.parse(s.at) >= cutoff);
    if (recent.length !== r.said.length || !recent.length) changed = true;
    r.said = recent;
    return r.said.length > 0;
  });
  for (const item of items) {
    // When the user gave two different answers in this message, do not guess which one was meant.
    if (items.some((other) => conflicts(item, other))) continue;
    let r = p.rules.find((x) => matchesRule(x, item));
    // A correction in the same conversation replaces that conversation's vote for a different style.
    if (item.field) {
      for (const x of p.rules) {
        if (!["seen", "proposed"].includes(x.status) || !conflicts(x, item)) continue;
        if (!x.said.some((s) => s.session === session)) continue;
        changed = true;
        x.said = x.said.filter((s) => s.session !== session);
        if (x.said.length < 2) {
          x.status = "seen";
          delete x.told;
        }
      }
      p.rules = p.rules.filter((x) => x.status !== "seen" || x.said.length);
    }
    if (r?.status === "rejected" || (r?.status === "accepted" && !r.contradictedBy)) continue;
    if (r?.contradictedBy) {
      // The user returned to an old style. Gather fresh evidence and ask before restoring it.
      releaseReplaced(p, r);
      r.said = [];
      r.status = "seen";
      delete r.source;
      delete r.acceptedAt;
      delete r.contradictedBy;
      delete r.told;
    }
    if (r?.said.some((s) => s.session === session)) continue;
    if (!r) {
      if (p.rules.filter((x) => x.status === "seen" || x.status === "proposed").length >= 60) {
        const first = p.rules.findIndex((x) => x.status === "seen");
        if (first < 0) continue;
        p.rules.splice(first, 1);
      }
      p.rules.push((r = { id: p.nextId++, ...item, learned: true, status: "seen", said: [] }));
    }
    r.said = [...r.said, { at, session, ...(folder && !item.field && !item.personal && !item.scope ? { folder } : {}) }].slice(-20);
    if (r.status === "seen") r.text = item.text;
    if (sessions(r) >= 2) {
      const auto = p.mode === "auto" && r.field && label(r) === item.text && !previousRule(p, r);
      if (!auto) r.status = "proposed";
      else if (sessions(r) >= (p.after ?? 2)) {
        r.text = item.text;
        acceptRule(p, r, at, true);
        delete r.told;
      }
    }
    changed = true;
  }
  return changed;
}
