import { createHash } from "node:crypto";
import { isEmptyText, isTableRow, tableCells, tableStarts } from "../templates.js";

/**
 * Acceptance criteria as the team and the agent read them: one numbered criterion with two lines under it, "how tested"
 * and "proof". Kept in the criteria field of the work item as readable text (no hidden markup):
 *
 *   1. Een export zonder orders levert een bestand met alleen de kopregel.
 *      Hoe getest: Unit-test: test_export_zonder_orders in repo-a
 *      Bewijs: Testnaam en een groen resultaat in de pipeline
 *
 * Plain bullets (`- [ ] ...`) without the two lines are read as criteria too (then without how/proof).
 */

export interface Criterion {
  n: number;
  text: string;
  how?: string;
  proof?: string;
}

export type Lang = "nl" | "en";

const LABELS = { nl: { how: "Hoe getest", proof: "Bewijs" }, en: { how: "How tested", proof: "Proof" } } as const;
const HOW_RE = /^(?:hoe getest|how tested|test(?:ed)?)\s*:\s*(.*)$/i;
const PROOF_RE = /^(?:bewijs|proof|evidence)\s*:\s*(.*)$/i;
const ITEM_RE = /^(?:\d+[.)]|[-*])\s+(?:\[[ xX]\]\s*)?(.+)$/;

// a step of a Given/When/Then on its own line belongs to the criterion above it; "When" and "Als" only between its Given
// and its Then, since they also open a criterion of their own
const STEP_RE = /^(?:then|and|but|dan|en|maar)\s/i;
const THEN_RE = /^(?:then|dan)\s/i;
const WHEN_RE = /^(?:when|wanneer|als)\s/i;
const GIVEN_RE = /^(?:given|gegeven|stel)\s/i;

/**
 * Criteria from the markdown of the criteria field (or section); `empty` is the team's empty-section text. A list item is a
 * criterion, and so is every line typed on its own (Enter in the Azure DevOps editor): three lines are three criteria, never
 * one that a single proof would prove. A line goes on in the one above only right below a list item (no blank line
 * between), when indented, or as a step.
 */
export function parseCriteria(md: string, empty?: string): Criterion[] {
  const out: Criterion[] = [];
  let skipped = false; // the last item was a placeholder: its how-tested and proof lines go with it
  let typed = false; // the last criterion is a line typed on its own, not a list item
  let given = false; // ... that opened with a Given and has no Then yet
  let brk = true; // a blank line, a heading or a placeholder came before this line: it does not go on in a list item above
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (tableStarts(raw, lines[i + 1])) {
      const rows = [tableCells(raw)];
      for (i += 2; isTableRow(lines[i]); i++) rows.push(tableCells(lines[i]));
      i--;
      for (const c of tableCriteria(rows, empty)) out.push({ ...c, n: out.length + 1 });
      skipped = typed = given = false;
      brk = true;
      continue;
    }
    const line = raw.trim().replace(/^[-*]\s+(?=(?:hoe getest|how tested|bewijs|proof|evidence)\s*:)/i, "");
    if (!line || /^#{1,6}\s/.test(line)) {
      brk = true; // a heading above the criteria is not one of them
      continue;
    }
    const after = brk;
    brk = false;
    const item = ITEM_RE.exec(line);
    // text that only says the section is empty (templates.ts isEmptyText) is never a criterion: nobody can test it
    if (isEmptyText(item ? item[1] : line, empty)) {
      skipped = brk = true;
      continue;
    }
    if (skipped && (HOW_RE.test(line) || PROOF_RE.test(line))) continue;
    skipped = false;
    const cur = out[out.length - 1];
    let m: RegExpExecArray | null;
    if (cur && (m = HOW_RE.exec(line))) cur.how = m[1].trim();
    else if (cur && (m = PROOF_RE.exec(line))) cur.proof = m[1].trim();
    else if ((m = item)) {
      out.push({ n: out.length + 1, text: m[1].trim() });
      typed = false;
      given = GIVEN_RE.test(m[1]);
    } else if (cur && !cur.how && !cur.proof && ((!typed && !after) || raw.startsWith(" ") || STEP_RE.test(line) || (given && WHEN_RE.test(line)))) {
      cur.text = `${cur.text} ${line}`; // a criterion over two lines
      if (THEN_RE.test(line)) given = false;
    } else {
      out.push({ n: out.length + 1, text: line }); // a criterion typed as a line of its own
      typed = true;
      given = GIVEN_RE.test(line);
    }
  }
  return out;
}

/**
 * The criteria of a table, a row each. A first row that names the columns (criterion, how tested, proof) is its header
 * and gives how and proof their cells; without one every row is a criterion of its cells, below the header of a table
 * with more than one column (the names of its columns, such as "Column | Type", are no criterion).
 */
function tableCriteria(rows: string[][], empty?: string): Omit<Criterion, "n">[] {
  const col = (re: RegExp) => rows[0].findIndex((h) => re.test(h.trim()));
  const how = col(/^(?:hoe getest|how tested|tests?|getest)$/i);
  const proof = col(/^(?:bewijs|proof|evidence)$/i);
  const crit = col(/criteri|acceptat/i);
  const headed = how >= 0 || proof >= 0 || crit >= 0 || (rows.length > 1 && rows[0].length > 1);
  return (headed ? rows.slice(1) : rows)
    .map((r) => ({
      text: crit >= 0 ? (r[crit] ?? "") : r.filter((c, j) => c && j !== how && j !== proof).join(" | "),
      ...(how >= 0 && r[how] && !isEmptyText(r[how]) ? { how: r[how] } : {}),
      ...(proof >= 0 && r[proof] && !isEmptyText(r[proof]) ? { proof: r[proof] } : {}),
    }))
    .filter((c) => c.text && !isEmptyText(c.text, empty));
}

/** The readable text of the criteria field. */
export function renderCriteria(list: Pick<Criterion, "text" | "how" | "proof">[], lang: Lang = "nl"): string {
  const L = LABELS[lang];
  return list
    .map((c, i) => [`${i + 1}. ${c.text.trim()}`, c.how ? `   ${L.how}: ${c.how.trim()}` : "", c.proof ? `   ${L.proof}: ${c.proof.trim()}` : ""].filter(Boolean).join("\n"))
    .join("\n\n");
}

const VAGUE = /\b(snel|sneller|goed|beter|netjes|mooi|duidelijk|gebruiksvriendelijk|robuust|fast|faster|quick|good|better|nice|clean|user[- ]friendly|robust|properly|correctly|correct|works?)\b/i;

/** Why a criterion is not testable yet, or undefined. */
export function vagueness(c: Criterion, lang: Lang = "nl"): string | undefined {
  const w = VAGUE.exec(c.text)?.[1];
  if (w && !/\d/.test(c.text)) return lang === "nl" ? `wat is "${w}"?` : `what is "${w}"?`;
  if (!c.how) return lang === "nl" ? "Hoe getest ontbreekt" : "How tested is missing";
  if (!c.proof) return lang === "nl" ? "Bewijs ontbreekt" : "Proof is missing";
  return undefined;
}

/** The key of a criterion's text: a status belongs to this text, not to its number. */
export const criterionKey = (text: string) => createHash("sha1").update(text.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12);

/** The kind of test of a "how tested" line: the words before the first colon (Data-check, Fabric-run, Unit-test, Handmatig). */
export const howKind = (how: string | undefined) => (how ? (/^([^:]{2,30}):/.exec(how)?.[1] ?? how).trim() : "");
