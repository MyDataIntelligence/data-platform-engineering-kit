/**
 * What a Bug holds outside the description: its repro steps and system info (own fields), and the screenshots pasted into its
 * texts. A pasted image is no "attachment" in Azure DevOps: it is an `<img>` whose address is an attachment of the work item,
 * so `workitem attachments` said "has no attachments" and `workitem get --full` showed neither the steps nor the picture.
 */

export const REPRO_FIELD = "Microsoft.VSTS.TCM.ReproSteps";
export const SYSTEM_INFO_FIELD = "Microsoft.VSTS.TCM.SystemInfo";

export const isBugType = (type: unknown): boolean => /^bug$/i.test(String(type ?? "").trim());

const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * "Repro steps" and "System info" of a Bug as sections, each only when its field has text that the sections shown already do
 * not hold (a team template may map a heading to the same field).
 */
export function bugSections(fields: Record<string, unknown> | undefined, toText: (html: string) => string, have: { heading: string; body: string }[] = [], shownFields: string[] = []): { heading: string; body: string }[] {
  if (!isBugType(fields?.["System.WorkItemType"])) return [];
  const shown = flat(have.map((s) => s.body).join("\n"));
  const out: { heading: string; body: string }[] = [];
  for (const [heading, field] of [["Repro steps", REPRO_FIELD], ["System info", SYSTEM_INFO_FIELD]] as const) {
    // the field the sections above are read from (a Bug's main text is its repro steps in most processes) is not shown twice
    if (shownFields.some((f) => f.toLowerCase() === field.toLowerCase())) continue;
    const body = toText(String(fields?.[field] ?? "")).trim();
    if (body && !shown.includes(flat(body))) out.push({ heading, body });
  }
  return out;
}

export interface InlineImage {
  /** file name for the list and the download ("image.png"; numbered when the same name is used twice) */
  name: string;
  url: string;
  /** where it sits: description, repro steps, acceptance criteria, system info, comment #N */
  in: string;
}

/** The HTML texts of a work item an image can be pasted into, with where each is; one order everywhere, so a name means one image. */
export function imageTexts(f: Record<string, unknown>): { where: string; html: string }[] {
  return [
    { where: "description", html: String(f["System.Description"] ?? "") },
    { where: "repro steps", html: String(f[REPRO_FIELD] ?? "") },
    { where: "acceptance criteria", html: String(f["Microsoft.VSTS.Common.AcceptanceCriteria"] ?? "") },
    { where: "system info", html: String(f[SYSTEM_INFO_FIELD] ?? "") },
  ];
}

const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** The `<img>` addresses in one HTML text (entities undone; a data: image is no file to fetch). */
export function imageUrls(html: string): string[] {
  const out: string[] = [];
  for (const m of String(html ?? "").matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const url = unescape(m[1] ?? m[2] ?? "").trim();
    if (/^https?:\/\//i.test(url)) out.push(url);
  }
  return out;
}

/** The inline images of a work item's texts, each once, with a file name that is unique in the list. */
export function inlineImages(texts: { where: string; html: string }[]): InlineImage[] {
  const out: InlineImage[] = [];
  const seen = new Set<string>();
  const names = new Map<string, number>();
  for (const t of texts) {
    for (const url of imageUrls(t.html)) {
      if (seen.has(url)) continue;
      seen.add(url);
      let raw = "";
      try {
        const u = new URL(url);
        raw = u.searchParams.get("fileName") ?? u.pathname.split("/").pop() ?? "";
      } catch {
        raw = "";
      }
      const base = (raw || "image").replace(/[^\w.-]/g, "_");
      const withExt = /\.[A-Za-z0-9]{2,5}$/.test(base) ? base : `${base}.png`;
      const n = names.get(withExt.toLowerCase()) ?? 0;
      names.set(withExt.toLowerCase(), n + 1);
      const name = n ? withExt.replace(/(\.[A-Za-z0-9]{2,5})$/, `-${n + 1}$1`) : withExt;
      out.push({ name, url, in: t.where });
    }
  }
  return out;
}
