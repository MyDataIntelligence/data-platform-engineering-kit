// The plan reader: Terraform's plan, as a pipeline log printed it, turned into a safe summary in plain Dutch. Safe means:
// what leaves this module is computed in code (address, action, reason, attribute NAMES, and values from a short allow-list),
// never the text Terraform printed, never state, outputs or variable values. A log whose format is not recognised gives no
// summary at all, only the reason. The log went through redact() before it gets here (lib/tfPr.ts); the allow-listed
// values go through it again.
import { redact } from "./fabric-redact.js";

export type TfAction = "create" | "update" | "replace" | "delete" | "read" | "move" | "forget" | "import";

export interface PlanChange {
  address: string;
  /** the resource type (azurerm_role_assignment), "" for a module call */
  type: string;
  action: TfAction;
  /** replace only: "delete-first" (-/+) or "create-first" (+/-) */
  order?: "delete-first" | "create-first";
  /** the attributes whose change forces the replacement (Terraform's "# forces replacement") */
  forces: string[];
  /** the names of the attributes that change (never their values) */
  attributes: string[];
  /** values of allow-listed attributes only; "nog niet bekend" for a value known after apply */
  values: Record<string, string>;
  /** Terraform's own reason in words, when it gave one ("tainted", "replace requested", "moved from x") */
  reason?: string;
}

export interface PlanTotals {
  add: number;
  change: number;
  destroy: number;
  import?: number;
}

export interface ParsedPlan {
  ok: true;
  /** "text" (the human plan), "json-stream" (plan -json) or "json-show" (show -json: resource_changes only) */
  format: "text" | "json-stream" | "json-show";
  changes: PlanChange[];
  /** Terraform's own count, from its "Plan: ..." line or change_summary; undefined when the log has none */
  terraform?: PlanTotals;
  /** objects changed outside Terraform (drift): their number only */
  drift: number;
  noChanges: boolean;
}

export interface NoPlan {
  ok: false;
  /** why there is no summary, in Dutch: never a line of the log */
  reason: string;
}

export const UNKNOWN_VALUE = "nog niet bekend";

/**
 * The attributes whose value may be shown: a name, a place, a size, a role, a scope, an object id, a type. Everything else
 * is shown by name only. A sensitive value never, an unknown one as "nog niet bekend".
 */
const ALLOWED = new Set([
  "name",
  "display_name",
  "location",
  "sku",
  "sku_name",
  "role_definition_name",
  "role",
  "scope",
  "principal_id",
  "object_id",
  "member_object_id",
  "group_object_id",
  "application_object_id",
  "principal_type",
  "type",
]);
/** A name that says secret: its value never, also not when it is on the allow-list by accident. */
const SECRET_NAME = /secret|password|passwd|pwd|token|key|credential|certificate|connection_?string|sas|private|auth/i;
/** A value that is plain enough to show: no quotes, no newlines, short. */
const PLAIN_VALUE = /^[\w .:/@()[\]=,+-]{1,200}$/;

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Change header lines of the human plan: "# <address> <what>". Order matters: the longest phrase first. */
const HEADERS: { re: RegExp; action: TfAction; reason?: string }[] = [
  { re: /^(.+?) is tainted, so must be replaced$/, action: "replace", reason: "tainted: Terraform vervangt het" },
  { re: /^(.+?) will be replaced, as requested$/, action: "replace", reason: "vervanging gevraagd (-replace)" },
  { re: /^(.+?) will be replaced due to changes in replace_triggered_by$/, action: "replace", reason: "replace_triggered_by" },
  { re: /^(.+?) must be replaced$/, action: "replace" },
  { re: /^(.+?) will be created$/, action: "create" },
  { re: /^(.+?) will be destroyed$/, action: "delete" },
  { re: /^(.+?) will be updated in-place$/, action: "update" },
  { re: /^(.+?) will be read during apply$/, action: "read" },
  { re: /^(.+?) will be imported$/, action: "import" },
  { re: /^(.+?) has moved to (.+)$/, action: "move" },
  { re: /^(.+?) will no longer be managed by Terraform$/, action: "forget" },
];
/** A header Terraform prints that this reader does not know: then no summary (a new action could be anything). */
const ANY_HEADER = /^\s{0,4}# ((?:module\.|data\.)?[A-Za-z_][\w-]*\.[^\s]+.*?) (will|must|has|is) [a-z]/;
const DRIFT_HEADER = /^\s{0,4}# (.+?) has (changed|been deleted)$/;
const SYMBOL = /^\s*(-\/\+|\+\/-|<=|\+|-|~)\s+(resource|data)\s+"([^"]+)"\s+"([^"]+)"/;
const PLAN_LINE = /^\s*Plan: (?:(\d+) to import, )?(\d+) to add, (\d+) to change, (\d+) to destroy(?:, \d+ to forget)?\./;
const NO_CHANGES = /^\s*No changes\.(?: Your infrastructure matches the configuration\.| Infrastructure is up-to-date\.)?/;
const ACTIONS_START = /Terraform will perform the following actions:|Terraform planned the following actions/;
const DRIFT_START = /Objects have changed outside of Terraform|Note: Objects have changed outside of Terraform/;
const OUTPUTS_START = /^\s*Changes to Outputs:/;

/** The resource type of an address: module.a.azurerm_x.y["k"] -> azurerm_x; data.azurerm_x.y -> azurerm_x. */
export function typeOf(address: string): string {
  const parts = address.replace(/\[[^\]]*\]/g, "").split(".");
  const i = parts.findIndex((p, n) => n + 1 < parts.length && p !== "module" && parts[n - 1] !== "module" && p !== "data");
  return i >= 0 ? parts[i] : "";
}

function cleanValue(raw: string, deleting = false): string | undefined {
  const v = raw.trim().replace(/\s+# forces replacement$/, "").trim();
  if (/\(sensitive( value)?\)/.test(v)) return undefined;
  // "a" -> "b": the new value; "a" -> (known after apply): unknown; "a" -> null: gone (a delete shows what goes)
  const arrow = v.split(/\s+->\s+/);
  let last = arrow[arrow.length - 1].trim();
  if (/^\(known after apply\)$/.test(last)) return UNKNOWN_VALUE;
  if (last === "null" && deleting && arrow.length > 1) last = arrow[0].trim();
  else if (last === "null") return arrow.length > 1 ? "(weg)" : undefined;
  const m = /^"([^"]*)"$/.exec(last);
  if (!m) return undefined;
  return m[1];
}

/** A value of an allow-listed attribute, as shown: redacted again, plain, short; anything else is not shown. */
function safeValue(name: string, raw: string | undefined): string | undefined {
  if (raw === undefined || !ALLOWED.has(name) || SECRET_NAME.test(name)) return undefined;
  if (raw === UNKNOWN_VALUE || raw === "(weg)") return raw;
  const r = redact(raw);
  if (r !== raw || !PLAIN_VALUE.test(r)) return undefined;
  return r;
}

/** The human plan text (`terraform plan`), from the first "will perform" line to "Plan:". */
function parseText(lines: string[]): ParsedPlan | NoPlan | undefined {
  const start = lines.findIndex((l) => ACTIONS_START.test(l));
  const planAt = lines.findIndex((l) => PLAN_LINE.test(l));
  const noChanges = lines.some((l) => NO_CHANGES.test(l));
  if (start < 0 && planAt < 0 && !noChanges) return undefined;
  // drift: only the number of objects, before the actions
  let drift = 0;
  const driftAt = lines.findIndex((l) => DRIFT_START.test(l));
  if (driftAt >= 0) for (let i = driftAt; i < (start >= 0 ? start : lines.length); i++) if (DRIFT_HEADER.test(lines[i])) drift++;
  let terraform: PlanTotals | undefined;
  if (planAt >= 0) {
    const m = PLAN_LINE.exec(lines[planAt])!;
    terraform = { add: Number(m[2]), change: Number(m[3]), destroy: Number(m[4]), ...(m[1] ? { import: Number(m[1]) } : {}) };
  }
  if (start < 0) {
    if (terraform && terraform.add + terraform.change + terraform.destroy > 0) return { ok: false, reason: "het log heeft wel een Plan-regel maar niet de lijst met wijzigingen (onbekend formaat)" };
    return { ok: true, format: "text", changes: [], terraform: terraform ?? { add: 0, change: 0, destroy: 0 }, drift, noChanges: true };
  }
  const end = planAt > start ? planAt : lines.length;
  const changes: PlanChange[] = [];
  let cur: PlanChange | undefined;
  let attrIndent = -1;
  let depth = 0;
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    if (OUTPUTS_START.test(line)) break;
    const h = /^\s{0,4}# (.+)$/.exec(line);
    if (h && depth <= 1) {
      const text = h[1].replace(/ \(deposed object [\w-]+\)/, "").trim();
      if (/^\((.*)\)$/.test(text)) {
        // "(moved from x)", "(depends on a resource ...)", "(3 unchanged attributes hidden)"
        const moved = /^\(moved from (.+)\)$/.exec(text);
        if (moved && cur) cur.reason = cur.reason ? `${cur.reason}; verplaatst van ${moved[1]}` : `verplaatst van ${moved[1]}`;
        continue;
      }
      const known = HEADERS.map((x) => ({ x, m: x.re.exec(text) })).find((y) => y.m);
      if (!known) {
        if (ANY_HEADER.test(line)) return { ok: false, reason: "een actie in het plan die dpek niet kent; geen samenvatting (lees het plan in de pipeline zelf)" };
        continue;
      }
      const address = redact(known.m![1]);
      cur = { address, type: typeOf(address), action: known.x.action, forces: [], attributes: [], values: {}, ...(known.x.reason ? { reason: known.x.reason } : {}) };
      if (known.x.action === "move") cur.reason = `verplaatst naar ${redact(known.m![2])}`;
      changes.push(cur);
      attrIndent = -1;
      depth = 0;
      continue;
    }
    if (!cur) continue;
    const sym = SYMBOL.exec(line);
    if (sym && depth === 0) {
      if (cur.action === "replace") cur.order = sym[1] === "+/-" ? "create-first" : "delete-first";
      if (sym[1] === "<=" && cur.action !== "read") return { ok: false, reason: "een regel in het plan past niet bij zijn kop (onbekend formaat)" };
      if (!cur.type) cur.type = sym[3];
      depth = 1;
      continue;
    }
    if (depth === 0) continue;
    const trimmed = line.trim();
    // the column of the attribute name: a marked line ("~ name") starts two columns before its name
    const indent = line.length - line.trimStart().length + (/^[+~-] /.test(trimmed) ? 2 : 0);
    if (depth === 1 && trimmed && !trimmed.startsWith("#") && trimmed !== "}") {
      if (attrIndent < 0) attrIndent = indent;
      if (indent === attrIndent) {
        const a = /^(?:([+~-]|-\/\+|\+\/-)\s+)?("?[A-Za-z_][\w-]*"?)\s*(=\s*(.*)|\{|\[)?\s*$/.exec(trimmed.replace(/\s+# forces replacement$/, ""));
        if (a) {
          const name = a[2].replace(/"/g, "");
          const marked = !!a[1];
          if (marked && !cur.attributes.includes(name)) cur.attributes.push(name);
          if (/# forces replacement\s*$/.test(trimmed) && !cur.forces.includes(name)) cur.forces.push(name);
          const shown = safeValue(name, a[4] !== undefined ? cleanValue(a[4], cur.action === "delete") : undefined);
          if (shown !== undefined) cur.values[name] = shown;
        }
      } else if (/# forces replacement\s*$/.test(trimmed)) {
        // a nested attribute forces it: the top-level block that holds it is named below
        const col = (l: string) => l.length - l.trimStart().length + (/^[+~-] /.test(l.trim()) ? 2 : 0);
        const open = [...lines.slice(start, i)].reverse().find((l) => col(l) === attrIndent && /[{[]\s*$/.test(l));
        const n = open ? /^(?:[+~-]|-\/\+|\+\/-)?\s*"?([A-Za-z_][\w-]*)/.exec(open.trim())?.[1] : undefined;
        if (n && !cur.forces.includes(n)) cur.forces.push(n);
      }
    }
    for (const ch of trimmed.replace(/"(?:[^"\\]|\\.)*"/g, '""')) {
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
    }
    if (depth <= 0) depth = 0;
  }
  return { ok: true, format: "text", changes, terraform, drift, noChanges: changes.length === 0 };
}

/** The text of one step can hold several plans (terragrunt run-all, a loop over folders): one reason, never only the first. */
export const MANY_PLANS = (n: number): string =>
  `deze stap bevat ${n} verschillende plannen (bijvoorbeeld terragrunt run-all of een lus over mappen of omgevingen); dpek vat er geen samen, om er geen te missen: lees ze in de pipeline zelf`;

/** What a parsed plan says, to tell two printed plans apart (the same plan printed twice, by plan and by show, is one). */
const planSig = (p: ParsedPlan | NoPlan | undefined): string =>
  !p ? "geen" : p.ok ? JSON.stringify([p.changes.map((c) => [c.address, c.action]), p.terraform ?? null]) : `x:${p.reason}`;

/**
 * The human plan text, split at each end of a plan ("Plan: ..." or "No changes."). One plan, or the same plan printed again
 * (`terraform show tfplan` after `plan -out`), gives one summary; plans that differ give no summary, only the reason.
 */
function parseTextBlocks(lines: string[]): ParsedPlan | NoPlan | undefined {
  const ends = lines.map((l, i) => (PLAN_LINE.test(l) || NO_CHANGES.test(l) ? i : -1)).filter((i) => i >= 0);
  const starts = lines.filter((l) => ACTIONS_START.test(l)).length;
  if (ends.length <= 1 && starts <= 1) return parseText(lines);
  const blocks: string[][] = [];
  let from = 0;
  for (const e of ends) {
    blocks.push(lines.slice(from, e + 1));
    from = e + 1;
  }
  // a list of actions after the last end (a plan cut off by the log): its own block, so it is never silently dropped
  if (lines.slice(from).some((l) => ACTIONS_START.test(l))) blocks.push(lines.slice(from));
  const parsed = blocks.map(parseText);
  const distinct = new Set(parsed.map(planSig));
  if (distinct.size > 1) return { ok: false, reason: MANY_PLANS(distinct.size) };
  return parsed[0];
}

const JSON_ACTIONS: Record<string, TfAction | "noop"> = { create: "create", update: "update", delete: "delete", replace: "replace", read: "read", move: "move", remove: "forget", forget: "forget", import: "import", noop: "noop" };

/** `terraform plan -json`: one JSON object per line; planned_change, resource_drift and change_summary are read, nothing else. */
function parseStream(lines: string[]): ParsedPlan | NoPlan | undefined {
  const objs: Record<string, unknown>[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t.startsWith("{") || !t.includes('"@level"')) continue;
    try {
      objs.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      /* a line cut by the log: skipped */
    }
  }
  if (!objs.some((o) => o.type === "planned_change" || o.type === "change_summary")) return undefined;
  const changes: PlanChange[] = [];
  let drift = 0;
  let terraform: PlanTotals | undefined;
  let summaries = 0;
  for (const o of objs) {
    const change = o.change as { resource?: { addr?: string; resource_type?: string }; action?: string; reason?: string } | undefined;
    if (o.type === "resource_drift") drift++;
    else if (o.type === "planned_change" && change?.resource?.addr) {
      const action = JSON_ACTIONS[change.action ?? ""];
      if (!action) return { ok: false, reason: `een actie in het plan die dpek niet kent; geen samenvatting` };
      if (action === "noop") continue;
      const address = redact(change.resource.addr);
      changes.push({ address, type: change.resource.resource_type ?? typeOf(address), action, forces: [], attributes: [], values: {}, ...(change.reason ? { reason: reasonWords(change.reason) } : {}) });
    } else if (o.type === "change_summary") {
      const c = o.changes as { add?: number; change?: number; remove?: number; import?: number; operation?: string } | undefined;
      if (c && (c.operation ?? "plan") === "plan") {
        terraform = { add: c.add ?? 0, change: c.change ?? 0, destroy: c.remove ?? 0, ...(c.import ? { import: c.import } : {}) };
        summaries++;
      }
    }
  }
  // two plan -json runs in one step: never summed into one, never only the first
  if (summaries > 1) return { ok: false, reason: MANY_PLANS(summaries) };
  return { ok: true, format: "json-stream", changes, terraform, drift, noChanges: changes.length === 0 };
}

function reasonWords(r: string): string {
  const words: Record<string, string> = {
    replace_because_tainted: "tainted: Terraform vervangt het",
    replace_because_cannot_update: "een wijziging die niet ter plekke kan (forces replacement)",
    replace_by_request: "vervanging gevraagd (-replace)",
    replace_by_triggers: "replace_triggered_by",
    delete_because_no_resource_config: "staat niet meer in de code",
    delete_because_no_module: "de module staat niet meer in de code",
    delete_because_wrong_repetition: "count/for_each gewijzigd",
    delete_because_count_index: "count verlaagd",
    delete_because_each_key: "for_each-sleutel weg",
    read_because_config_unknown: "hangt af van iets dat nog niet bekend is",
    read_because_dependency_pending: "hangt af van een wijziging die nog komt",
  };
  return words[r] ?? r.replace(/_/g, " ");
}

/** `terraform show -json <plan>`: one document; only resource_changes and resource_drift are read, never variables, state or outputs. */
function parseShow(lines: string[]): ParsedPlan | NoPlan | undefined {
  const candidates = lines.filter((l) => /^\s*\{"format_version"/.test(l) && l.includes('"resource_changes"'));
  if (!candidates.length) return undefined;
  let doc: { resource_changes?: unknown[]; resource_drift?: unknown[] } | undefined;
  const seen = new Set<string>();
  for (const c of candidates) {
    try {
      const d = JSON.parse(c.trim()) as NonNullable<typeof doc>;
      doc ??= d;
      seen.add(JSON.stringify((d.resource_changes ?? []).map((r) => [(r as { address?: string }).address, (r as { change?: { actions?: string[] } }).change?.actions])));
    } catch {
      /* a document redact() cut open, or one cut by the log: the next one (readPlanLog adds a clean copy) */
    }
  }
  if (seen.size > 1) return { ok: false, reason: MANY_PLANS(seen.size) };
  if (!doc) return { ok: false, reason: "het plan in JSON is niet heel in het log (afgekapt?)" };
  const changes: PlanChange[] = [];
  for (const rc of (doc.resource_changes ?? []) as {
    address?: string;
    type?: string;
    action_reason?: string;
    change?: { actions?: string[]; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; after_unknown?: Record<string, unknown>; after_sensitive?: unknown; before_sensitive?: unknown; replace_paths?: unknown[][] };
  }[]) {
    if (!rc.address || !rc.change?.actions) continue;
    const a = rc.change.actions.join(",");
    const action: TfAction | "noop" | undefined =
      a === "create" ? "create" : a === "delete" ? "delete" : a === "update" ? "update" : a === "read" ? "read" : a === "no-op" ? "noop" : a === "delete,create" || a === "create,delete" ? "replace" : a === "forget" ? "forget" : undefined;
    if (!action) return { ok: false, reason: "een actie in het plan die dpek niet kent; geen samenvatting" };
    if (action === "noop") continue;
    const before = (rc.change.before ?? {}) as Record<string, unknown>;
    const after = (rc.change.after ?? {}) as Record<string, unknown>;
    const unknown = (rc.change.after_unknown ?? {}) as Record<string, unknown>;
    const sensitive = (s: unknown, k: string) => s === true || (!!s && typeof s === "object" && (s as Record<string, unknown>)[k] !== undefined && (s as Record<string, unknown>)[k] !== false);
    const names = [...new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(unknown)])];
    const attributes = action === "update" || action === "replace" ? names.filter((k) => unknown[k] === true || JSON.stringify(before[k]) !== JSON.stringify(after[k])) : action === "create" ? names.filter((k) => after[k] !== null && after[k] !== undefined) : [];
    const values: Record<string, string> = {};
    for (const k of names) {
      if (sensitive(rc.change.after_sensitive, k) || sensitive(rc.change.before_sensitive, k)) continue;
      const raw = unknown[k] === true ? UNKNOWN_VALUE : action === "delete" ? before[k] : after[k];
      const shown = safeValue(k, typeof raw === "string" ? raw : undefined);
      if (shown !== undefined) values[k] = shown;
    }
    const forces = [...new Set((rc.change.replace_paths ?? []).map((p) => String(p[0])))];
    const address = redact(rc.address);
    changes.push({ address, type: rc.type ?? typeOf(address), action, ...(action === "replace" ? { order: a === "create,delete" ? "create-first" : "delete-first" } : {}), forces, attributes, values, ...(rc.action_reason ? { reason: reasonWords(rc.action_reason) } : {}) } as PlanChange);
  }
  return { ok: true, format: "json-show", changes, drift: (doc.resource_drift ?? []).length, noChanges: changes.length === 0 };
}

/** Every string of a JSON value through redact(); keys stay. */
function redactStrings(v: unknown): unknown {
  if (typeof v === "string") return redact(v);
  if (Array.isArray(v)) return v.map(redactStrings);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactStrings(x)]));
  return v;
}

/**
 * A step log as dpek reads it: the whole log through redact() first. redact() over a `show -json` document cuts its JSON
 * open (a key named client_secret), so such a document is also taken from the log cut down to resource_changes and
 * resource_drift (never variables, prior_state, planned_values, configuration or output_changes), every string of it through
 * redact() as well, and added as one clean line. Nothing else of the unredacted log is used.
 */
export function readPlanLog(raw: string): ParsedPlan | NoPlan | undefined {
  const log = redact(raw);
  const docs: string[] = [];
  for (const line of raw.split("\n")) {
    const t = line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, "").trim();
    if (!t.startsWith('{"format_version"') || !t.includes('"resource_changes"')) continue;
    try {
      const d = JSON.parse(t) as { format_version?: string; resource_changes?: unknown; resource_drift?: unknown };
      docs.push(JSON.stringify(redactStrings({ format_version: d.format_version, resource_changes: d.resource_changes ?? [], resource_drift: d.resource_drift ?? [] })));
    } catch {
      /* cut by the log: parseShow says so */
    }
  }
  return parsePlan(docs.length ? `${docs.join("\n")}\n${log}` : log);
}

/** The plan in a step log (already redacted): the JSON forms first (they are exact), else the human text; undefined when the log holds no plan. */
export function parsePlan(log: string): ParsedPlan | NoPlan | undefined {
  const lines = log.replace(/\r\n/g, "\n").replace(ANSI, "").split("\n").map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, ""));
  const parsed = parseShow(lines) ?? parseStream(lines) ?? parseTextBlocks(lines);
  if (!parsed || !parsed.ok) return parsed;
  // the count in code must be Terraform's own count: otherwise the format was misread and there is no summary
  if (parsed.terraform) {
    const mine = totalsOf(parsed.changes);
    const t = parsed.terraform;
    if (mine.add !== t.add || mine.change !== t.change || mine.destroy !== t.destroy) return { ok: false, reason: `de telling van dpek (${mine.add} erbij, ${mine.change} gewijzigd, ${mine.destroy} weg) klopt niet met de eigen regel van Terraform; geen samenvatting` };
  }
  return parsed;
}

/** Terraform's way of counting: a replacement is one to add and one to destroy; a read, a move or a forget is none of them. */
export function totalsOf(changes: PlanChange[]): PlanTotals {
  const n = (a: TfAction) => changes.filter((c) => c.action === a).length;
  return { add: n("create") + n("replace"), change: n("update"), destroy: n("delete") + n("replace"), ...(n("import") ? { import: n("import") } : {}) };
}

export const terraformLine = (t: PlanTotals): string => `Plan: ${t.import ? `${t.import} to import, ` : ""}${t.add} to add, ${t.change} to change, ${t.destroy} to destroy.`;

// ---- the summary: LET OP first, then the rest as numbers -------------------------------------------------------------

/** The eight kinds of identity and access the summary always puts under LET OP, each with what an action means for access. */
export interface IdentityKind {
  kind: string;
  re: RegExp;
  text: Partial<Record<TfAction | "replace-delete-first" | "replace-create-first", string>>;
}

export const IDENTITY: IdentityKind[] = [
  {
    kind: "role assignment",
    re: /^(?!fabric_).*role_assignment$/,
    text: {
      create: "Krijgt een rol{role}{scope}.",
      delete: "Verliest een rol{role}{scope}.",
      update: "De roltoewijzing wijzigt ({attrs}).",
      "replace-delete-first": "Eerst weg, dan nieuw: toegang valt even weg.",
      "replace-create-first": "Eerst nieuw, dan weg: de apply kan mislukken op een dubbele toewijzing.",
      forget: "Terraform beheert deze rol niet meer; de rol blijft bestaan.",
    },
  },
  {
    kind: "group",
    re: /^azuread_group$/,
    text: {
      create: "Nieuwe groep{name}.",
      delete: "De groep verdwijnt: alle leden verliezen wat ze via deze groep hadden.",
      update: "De groep wijzigt ({attrs}).",
      "replace-delete-first": "De groep wordt vervangen (nieuw object-id): leden en rollen via de groep vallen even weg.",
      "replace-create-first": "De groep wordt vervangen (nieuw object-id): rollen op het oude id werken niet meer.",
    },
  },
  {
    kind: "group member",
    re: /^azuread_group_member$/,
    text: {
      create: "Krijgt toegang via de groep.",
      delete: "Dit lid verliest toegang via de groep.",
      "replace-delete-first": "Eerst uit de groep, dan er weer in: toegang valt even weg.",
      "replace-create-first": "Opnieuw lid gemaakt; de apply kan mislukken op een dubbel lidmaatschap.",
    },
  },
  {
    kind: "application",
    re: /^azuread_application(_registration)?$/,
    text: {
      create: "Nieuwe app-registratie{name}.",
      delete: "De app-registratie verdwijnt: inloggen met deze app stopt.",
      update: "De app-registratie wijzigt ({attrs}).",
      "replace-delete-first": "De app-registratie wordt vervangen (nieuw id): alles wat ermee inlogt moet om.",
      "replace-create-first": "De app-registratie wordt vervangen (nieuw id): alles wat ermee inlogt moet om.",
    },
  },
  {
    kind: "service principal",
    re: /^azuread_service_principal$/,
    text: {
      create: "Nieuwe service principal (identiteit in de tenant).",
      delete: "De service principal verdwijnt: alles wat ermee inlogt stopt, rollen op zijn id werken niet meer.",
      update: "De service principal wijzigt ({attrs}).",
      "replace-delete-first": "De service principal wordt vervangen (nieuw object-id): rollen op het oude id werken niet meer.",
      "replace-create-first": "De service principal wordt vervangen (nieuw object-id): rollen op het oude id werken niet meer.",
    },
  },
  {
    kind: "application password",
    re: /^azuread_(application|service_principal)_(password|certificate)$|^azuread_application_federated_identity_credential$/,
    text: {
      create: "Nieuw geheim. Waar staat het na apply? (de waarde toont dpek nooit)",
      delete: "Het geheim verdwijnt: wat het gebruikt kan niet meer inloggen.",
      update: "Het geheim wijzigt ({attrs}).",
      "replace-delete-first": "Het geheim wordt vervangen: wie het oude gebruikt, moet het nieuwe krijgen.",
      "replace-create-first": "Het geheim wordt vervangen: wie het oude gebruikt, moet het nieuwe krijgen.",
    },
  },
  {
    kind: "key vault (access)",
    re: /^azurerm_key_vault(_access_policy)?$/,
    text: {
      create: "Key vault of toegang tot een key vault erbij{name}.",
      delete: "Toegang tot de key vault (of de key vault zelf, met zijn geheimen) verdwijnt.",
      update: "De key vault wijzigt ({attrs}): kijk of toegang of netwerk verandert.",
      "replace-delete-first": "De key vault (of zijn toegang) wordt vervangen: eerst weg, dan nieuw.",
      "replace-create-first": "De key vault (of zijn toegang) wordt vervangen.",
    },
  },
  {
    kind: "Fabric workspace role",
    re: /^fabric_workspace_role_assignment$/,
    text: {
      create: "Krijgt een rol in de Fabric-workspace{role}.",
      delete: "Verliest een rol in de Fabric-workspace{role}.",
      update: "De rol in de Fabric-workspace wijzigt ({attrs}).",
      "replace-delete-first": "Eerst weg, dan nieuw: de rol in de workspace valt even weg.",
      "replace-create-first": "Eerst nieuw, dan weg: de apply kan mislukken op een dubbele rol.",
    },
  },
];

/** Changes under "Rest" when they only touch these: tags and a description. */
const HARMLESS = /^(tags|description|tags_all)$/;

export const identityOf = (type: string): IdentityKind | undefined => IDENTITY.find((k) => k.re.test(type));

/**
 * Types outside the table of eight that still give or take access or a way to sign in: every azuread_* type, federated
 * credentials (workload identity: a new way to log in), role definitions, permission grants (admin consent), API access,
 * managed identities, key vault secrets, keys and certificates, Azure DevOps service connections and permissions. Every
 * change to them goes under LET OP with the general wording.
 */
const ACCESS_RELATED = /^azuread_|federated_identity_credential$|role_definition$|permission_grant|_api_access$|^azurerm_user_assigned_identity$|^azurerm_key_vault_(secret|key|certificate|managed_hardware_security_module_role_assignment)$|^azuredevops_(serviceendpoint|service_endpoint|.*permissions|group_membership|team_members|role_assignment)|^azurerm_(pim_|management_lock$)|^fabric_.*(role_assignment|connection_role)|_iam_|_access_policy$/;

/** A change that touches access or identity: one of the eight table kinds, or a type of the wider list above. */
export const touchesAccess = (type: string): boolean => !!identityOf(type) || ACCESS_RELATED.test(type);

const SYMBOLS: Record<string, string> = { create: " + ", delete: " - ", update: " ~ ", read: "<= ", move: " > ", forget: " . ", import: " ← ", "replace-delete-first": "-/+", "replace-create-first": "+/-" };
const WORDS: Record<string, string> = { create: "nieuw", delete: "verwijderd", update: "aangepast", read: "gelezen", move: "verplaatst", forget: "vergeten", import: "geïmporteerd", "replace-delete-first": "vervangen", "replace-create-first": "vervangen" };

const keyOf = (c: PlanChange): string => (c.action === "replace" ? `replace-${c.order ?? "delete-first"}` : c.action);

export const symbolOf = (c: PlanChange): string => SYMBOLS[keyOf(c)];

/**
 * The objects whose replacement drags other lines along (they get a new object id), each with the attributes that point at
 * such an id: a line whose pointer changes to "nog niet bekend" (or forces its replacement) hangs on the replaced object.
 */
const POINTERS: { re: RegExp; attrs: RegExp }[] = [
  { re: /^azuread_group$/, attrs: /^(group_object_id|principal_id)$/ },
  { re: /^azuread_service_principal$/, attrs: /^(principal_id|object_id|member_object_id|service_principal_id|service_principal_object_id)$/ },
  { re: /^azuread_application(_registration)?$/, attrs: /^(application_id|application_object_id|client_id)$/ },
];

/** The lines of the plan that probably hang on a replaced group, service principal or application. */
export function hangingOn(c: PlanChange, all: PlanChange[]): PlanChange[] {
  const p = c.action === "replace" ? POINTERS.find((x) => x.re.test(c.type)) : undefined;
  if (!p) return [];
  return all.filter((x) => x !== c && (x.forces.some((f) => p.attrs.test(f)) || Object.entries(x.values).some(([k, v]) => p.attrs.test(k) && v === UNKNOWN_VALUE)));
}

/** What a change means, in one line of plain Dutch: the identity table first, else the general rule. Never "veilig". */
export function meaningOf(c: PlanChange, all: PlanChange[] = [c]): string {
  const kind = identityOf(c.type);
  const key = keyOf(c);
  const attrs = c.attributes.length ? c.attributes.slice(0, 6).join(", ") : "wat precies staat niet in het log";
  let text: string | undefined = kind?.text[key as keyof IdentityKind["text"]];
  if (text) {
    const role = c.values.role_definition_name ?? c.values.role;
    text = text
      .replace("{role}", role ? ` (${role})` : "")
      .replace("{scope}", c.values.scope ? ` op ${c.values.scope}` : "")
      .replace("{name}", c.values.display_name ?? c.values.name ? ` (${c.values.display_name ?? c.values.name})` : "")
      .replace("{attrs}", attrs);
  } else if (ACCESS_RELATED.test(c.type) && c.action !== "read" && c.action !== "move") {
    const what = c.action === "create" ? "Nieuw" : c.action === "delete" ? "Verdwijnt" : c.action === "replace" ? "Wordt vervangen" : c.action === "update" ? `Wijzigt (${attrs})` : "Wijzigt";
    text = `${what}: dit raakt toegang of een manier om in te loggen (${plainType(c.type)}). Het staat niet in de vaste tabel van dpek: lees na wat het toestaat, aan wie, en waarop.`;
  } else if (c.action === "delete") text = "Verdwijnt. Wat ervan afhangt, werkt daarna niet meer.";
  else if (c.action === "replace") text = c.order === "create-first" ? "Eerst nieuw, dan het oude weg." : "Eerst weg, dan opnieuw gemaakt: het is even weg en krijgt een nieuw id.";
  else if (c.action === "update") text = `Aangepast: ${attrs}.`;
  else if (c.action === "create") text = "Nieuw.";
  else if (c.action === "forget") text = "Terraform beheert dit niet meer; het blijft bestaan.";
  else if (c.action === "move") text = `Alleen een nieuwe naam in de code (${c.reason ?? "verplaatst"}); er verandert niets in Azure.`;
  else if (c.action === "import") text = "Bestaat al en komt onder Terraform.";
  else text = "Wordt gelezen tijdens de apply.";
  if (c.action === "replace" && c.forces.length) text += ` Reden: ${c.forces.join(", ")} wijzigt${c.forces.some((f) => c.values[f] === UNKNOWN_VALUE) ? ` (nieuwe waarde ${UNKNOWN_VALUE})` : ""}.`;
  const hanging = hangingOn(c, all);
  if (hanging.length) text += ` Deze ${hanging.length} regel(s) hangen er waarschijnlijk aan: ${hanging.map((h) => h.address).slice(0, 5).join(", ")}.`;
  return text;
}

/** Under LET OP: every delete, replace and forget; every change to identity and access; every update that is more than tags. */
export function needsAttention(c: PlanChange): boolean {
  if (c.action === "delete" || c.action === "replace" || c.action === "forget" || c.action === "import") return true;
  if (touchesAccess(c.type) && c.action !== "read" && c.action !== "move") return true;
  if (c.action === "update") return !c.attributes.length || c.attributes.some((a) => !HARMLESS.test(a));
  return false;
}

/** A plain word for a resource type in the Rest line: azurerm_storage_container -> storage container. */
export const plainType = (type: string): string => type.replace(/^(azurerm|azuread|azuredevops|fabric|azapi|random|null|time)_/, "").replace(/_/g, " ") || "module";

export interface Section {
  /** the stage (environment) the plan step ran in */
  env: string;
  step: string;
  plan: ParsedPlan;
}

/** The rows of a summary, also kept for `dpek tf explain`. */
export interface SafeRow {
  address: string;
  type: string;
  action: TfAction;
  order?: "delete-first" | "create-first";
  symbol: string;
  attention: boolean;
  meaning: string;
  forces: string[];
  attributes: string[];
  values: Record<string, string>;
  reason?: string;
}

export const safeRows = (plan: ParsedPlan): SafeRow[] =>
  plan.changes.map((c) => ({ address: c.address, type: c.type, action: c.action, ...(c.order ? { order: c.order } : {}), symbol: symbolOf(c), attention: needsAttention(c), meaning: meaningOf(c, plan.changes), forces: c.forces, attributes: c.attributes, values: c.values, ...(c.reason ? { reason: c.reason } : {}) }));

/** The Dutch totals line: Nieuw · Aangepast · Vervangen · Verwijderd (and the rest when there is any). */
export function dutchTotals(changes: PlanChange[]): string {
  const n = (a: TfAction) => changes.filter((c) => c.action === a).length;
  const extra = [n("read") ? `Gelezen ${n("read")}` : "", n("move") ? `Verplaatst ${n("move")}` : "", n("forget") ? `Vergeten ${n("forget")}` : "", n("import") ? `Geïmporteerd ${n("import")}` : ""].filter(Boolean);
  return [`Nieuw ${n("create")}`, `Aangepast ${n("update")}`, `Vervangen ${n("replace")}`, `Verwijderd ${n("delete")}`, ...extra].join(" · ");
}

/** One section of the summary: totals, Terraform's own line, LET OP, the rest as numbers. */
export function formatSection(plan: ParsedPlan): string[] {
  const l: string[] = [];
  l.push(dutchTotals(plan.changes));
  l.push(`Terraform zelf: ${plan.terraform ? terraformLine(plan.terraform) : `(geen eigen regel in het log; geteld door dpek: ${terraformLine(totalsOf(plan.changes))})`}`);
  if (plan.drift) l.push(`Buiten Terraform gewijzigd (drift): ${plan.drift} object(en); de apply zet ze terug naar de code.`);
  const rows = safeRows(plan);
  const attention = rows.filter((r) => r.attention);
  // the order: what disappears or is replaced first, then identity and access, then the other changes
  const rank = (r: SafeRow) => (r.action === "delete" || r.action === "replace" ? 0 : touchesAccess(r.type) ? 1 : 2);
  attention.sort((a, b) => rank(a) - rank(b));
  if (attention.length) {
    l.push("", "LET OP");
    const width = Math.min(48, Math.max(...attention.map((r) => r.address.length)));
    for (const r of attention) {
      l.push(`${r.symbol} ${r.address.padEnd(width)}  ${WORDS[keyOf(r as PlanChange)]}`);
      l.push(`    ${r.meaning}`);
    }
  } else if (plan.changes.length) l.push("", "LET OP: niets weg, niets vervangen, en geen type dat dpek kent als toegang of identiteit (een type dat dpek niet kent, kan nog steeds toegang geven).");
  const rest = rows.filter((r) => !r.attention);
  if (rest.length) {
    const groups = new Map<string, Map<string, number>>();
    for (const r of rest) {
      const w = WORDS[keyOf(r as PlanChange)];
      const g = groups.get(w) ?? new Map<string, number>();
      g.set(plainType(r.type), (g.get(plainType(r.type)) ?? 0) + 1);
      groups.set(w, g);
    }
    const parts = [...groups].map(([w, g]) => `${[...g.values()].reduce((a, b) => a + b, 0)} ${w} (${[...g].map(([t, n]) => (n > 1 ? `${n}x ${t}` : t)).join(", ")})`);
    l.push("", `Rest: ${parts.join("; ")}`);
  }
  if (!plan.changes.length) l.push("", "Geen wijzigingen: de infrastructuur komt overeen met de code.");
  return l;
}

// ---- tf explain: one line of the last summary ------------------------------------------------------------------------

const SYMBOL_WORDS: Record<string, string> = {
  "+": "+ = nieuw: wordt gemaakt.",
  "-": "- = verwijderd: verdwijnt.",
  "~": "~ = ter plekke aangepast: het object blijft, een paar attributen wijzigen.",
  "-/+": "-/+ = eerst weg, dan opnieuw gemaakt.",
  "+/-": "+/- = eerst nieuw gemaakt, dan het oude weg.",
  "<=": "<= = alleen gelezen (data source), er verandert niets.",
  ">": "> = verplaatst in de code (moved), in Azure verandert niets.",
  ".": ". = vergeten: Terraform beheert het niet meer, het blijft bestaan.",
  "←": "← = geïmporteerd: bestaat al en komt onder Terraform.",
};

/** The one question for the review, per kind of change. */
function reviewQuestion(r: SafeRow): string {
  const kind = identityOf(r.type)?.kind;
  if (kind === "application password") return "Waar staat het nieuwe geheim na apply, en wie kan het lezen?";
  if (!kind && ACCESS_RELATED.test(r.type) && r.action !== "read" && r.action !== "move") return "Wat staat dit toe, aan wie, en op welke scope? Is dat de kleinste die werkt?";
  if (r.action === "replace" && r.order !== "create-first" && kind) return "Wie merkt het als dit 10 minuten weg is?";
  if (r.action === "replace" && r.order === "create-first") return "Kan het nieuwe naast het oude bestaan, of botst de naam of de toewijzing?";
  if (kind && r.action === "create") return "Krijgt een groep de toegang (geen persoon), op de kleinste scope, met de kleinste rol?";
  if (kind && r.action === "delete") return "Wie verliest hiermee toegang, en weet die het?";
  if (r.action === "delete") return "Is dit echt weg uit de code, of is de naam of de key veranderd (dan hoort het een moved-blok te zijn)?";
  if (r.action === "update") return `Is elke wijziging (${r.attributes.join(", ") || "?"}) bedoeld, ook in de omgevingen na deze?`;
  return "Hoort deze wijziging bij wat de PR zegt?";
}

export function explainRow(r: SafeRow): string {
  const sym = r.symbol.trim();
  const why = r.action === "replace" && r.forces.length ? `${r.forces.join(", ")} wijzigt${r.forces.some((f) => r.values[f] === UNKNOWN_VALUE) ? ` (nieuwe waarde ${UNKNOWN_VALUE})` : ""}; zo'n attribuut kan niet ter plekke veranderen` : r.reason ?? (r.attributes.length ? `${r.attributes.join(", ")} wijzigt in de code` : "de code zegt het zo (de reden staat niet in het log)");
  const shown = Object.entries(r.values).map(([k, v]) => `${k} = ${v}`);
  return [
    `${r.address}`,
    SYMBOL_WORDS[sym] ?? `${sym}: onbekend teken`,
    `Waarom: ${why}.`,
    `Gevolg: ${r.meaning}`,
    ...(shown.length ? [`Waarden (alleen een korte lijst): ${shown.join(", ")}`] : []),
    `Vraag voor de review: ${reviewQuestion(r)}`,
  ].join("\n");
}

// ---- /leer and /check: how a Terraform change is explained and checked ----------------------------------------------

/** The fixed order of every explanation of a Terraform plan. */
export const LESSON_ORDER = [
  "1. wat verdwijnt of wordt vervangen (-, -/+, +/-), met de reden (forces replacement)",
  "2. toegang en identiteit: rollen, groepen, groepsleden, app-registraties, service principals, geheimen, key vault, Fabric-rollen",
  "3. de rest als aantallen (nieuw, aangepast, gelezen)",
];

/** The fixed questions of /check for a pull request that touches identity or access. */
export const IDENTITY_QUESTIONS = [
  "Wie krijgt toegang (een groep, geen persoon)?",
  "Waartoe: is dit de kleinste scope?",
  "Welke rol, en is het de kleinste die werkt?",
  "Wie verliest toegang, al is het een minuut?",
  "Komt er een nieuw geheim, en waar staat het na apply?",
  "Welke omgeving (dev, acc, prd)?",
];

const TF_PATH = /\.(tf|tf\.json|tfvars|tfbackend)$|(^|\/)\.terraform\.lock\.hcl$/i;
const IDENTITY_TEXT = /azuread_|role_assignment|role_definition|key_vault_access_policy|fabric_workspace_role_assignment|application_password|federated_identity|permission_grant|_api_access|user_assigned_identity|serviceendpoint/;

export interface TerraformLesson {
  /** the command that gives the plan, the only source for what the plan does */
  plan: string;
  order: string[];
  /** the change touches identity or access: /check asks the fixed questions */
  identity: boolean;
  checkQuestions: string[];
  note: string;
}

/** For /leer and /check: a change with Terraform files gets the plan command, the fixed order and, for identity, the fixed questions. */
export function terraformLesson(paths: string[], addedText: string, pr?: number): TerraformLesson | undefined {
  if (!paths.some((p) => TF_PATH.test(p))) return undefined;
  const identity = IDENTITY_TEXT.test(addedText) || paths.some((p) => /identity|iam|rbac|roles?|groups?|access/i.test(p) && TF_PATH.test(p));
  return {
    plan: pr ? `dpek tf plan --pr ${pr}` : "dpek tf plan --pr <id> (zodra er een PR met een build is)",
    order: LESSON_ORDER,
    identity,
    checkQuestions: identity ? IDENTITY_QUESTIONS : ["Wat verdwijnt of wordt vervangen, en waarom?", "Welke omgeving raakt dit?"],
    note: "Leg het plan uit vanuit de samenvatting van dpek tf plan, in de vaste volgorde; nooit uit ruwe plan-tekst of state, en nooit een waarde die dpek niet toonde. De code (*.tf) zegt wat er bedoeld is, het plan wat er echt gebeurt.",
  };
}
