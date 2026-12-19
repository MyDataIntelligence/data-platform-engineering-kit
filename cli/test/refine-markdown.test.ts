import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { htmlToMd, mdToHtml } from "../src/lib/story.js";
import { fillPlaceholders, unknownPlaceholders } from "../src/lib/refineExtras.js";
import { asHtml, looksLikeHtml } from "../src/lib/workitemAdmin.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const NL = String.fromCharCode(10);

describe("markdown as the html Azure DevOps shows", () => {
  it("a fenced code block keeps its lines and indentation; `code`, bold, italic and links inline", () => {
    const html = mdToHtml(["Use `fetch_all()` for **every** call, *not* the old one: [docs](https://example.test/d).", "", "```python", "def f():", "    return 1 < 2", "```"].join(NL));
    expect(html).toBe(`<p>Use <code>fetch_all()</code> for <strong>every</strong> call, <em>not</em> the old one: <a href="https://example.test/d">docs</a>.</p><pre><code class="language-python">def f():${NL}    return 1 &lt; 2</code></pre>`);
    // nothing inside code is formatted, and a snake_case name is no italic
    expect(mdToHtml("`a_b *c*` and snake_case_name")).toBe("<p><code>a_b *c*</code> and snake_case_name</p>");
  });

  it("numbered, bulleted and nested lists; a quote and a rule", () => {
    expect(mdToHtml(["1. one", "2. two", "   - two a", "   - two b", "3. three"].join(NL))).toBe("<ol><li>one</li><li>two<ul><li>two a</li><li>two b</li></ul></li><li>three</li></ol>");
    expect(mdToHtml(["- a", "", "- b"].join(NL))).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(mdToHtml(["> note", "> more", "", "---"].join(NL))).toBe("<blockquote><p>note<br>more</p></blockquote><hr>");
  });

  it("back to markdown: a code block, `code`, bold and a numbered list survive the round trip; a heading typed in bold stays a heading", () => {
    const md = ["## Technical", "", "Call `run()` **once**.", "", "```sql", "select *", "  from t", "```", "", "1. first", "2. second"].join(NL);
    expect(htmlToMd(mdToHtml(md))).toBe(md);
    expect(htmlToMd("<div><b>## Technical notes</b></div><div>text</div>")).toBe(`## Technical notes${NL}text`);
  });

  it("html is sent as it is; anything else is markdown", () => {
    expect(looksLikeHtml("<div>done</div>")).toBe(true);
    expect(looksLikeHtml("a < b and c > d")).toBe(false);
    expect(asHtml("**bold**")).toBe("<p><strong>bold</strong></p>");
    expect(asHtml("**bold**", true)).toBe("**bold**");
  });
});

describe("dpek workitem comment and comment-update", () => {
  it("a comment prints its id and link; comment-update replaces that comment", async () => {
    const { dir } = makeRepo();
    const sent: { method: string; url: string; body: unknown }[] = [];
    const r: Route[] = [
      { method: "POST", match: /wit\/workItems\/12\/comments\?/, respond: (c) => (sent.push({ method: "POST", url: c.url, body: c.body }), { body: { id: 501 } }) },
      { method: "PATCH", match: /wit\/workItems\/12\/comments\/501\?/, respond: (c) => (sent.push({ method: "PATCH", url: c.url, body: c.body }), { body: { id: 501 } }) },
    ];
    const f = join(dir, "inventory.md");
    writeFileSync(f, "## Endpoints\n\n- `GET /items`");
    const a = ctxFor(dir, fakeFetch(r).fn);
    expect(await main(["workitem", "comment", "--id", "12", "--text-file", f], a.ctx)).toBe(0);
    expect(sent[0].body).toEqual({ text: "<h2>Endpoints</h2><ul><li><code>GET /items</code></li></ul>" });
    expect(a.lines.join(NL)).toMatch(/commented on AB#12: comment 501 \(https:\/\/dev\.azure\.com\/.+\/_workitems\/edit\/12\); update it: dpek workitem comment-update --id 12 --comment-id 501/);
    const b = ctxFor(dir, fakeFetch(r).fn);
    expect(await main(["workitem", "comment-update", "--id", "12", "--comment-id", "501", "--text", "updated **list**"], b.ctx)).toBe(0);
    expect(sent[1]).toMatchObject({ method: "PATCH", body: { text: "<p>updated <strong>list</strong></p>" } });
    expect(b.lines.join(NL)).toContain("updated comment 501 on AB#12");
  });
});

describe("dpek story refine with a title, attachments and comments", () => {
  it("every placeholder must name a given file; the addresses replace them", () => {
    const x = { attachments: ["docs/technical-design.md"], commentFiles: ["out/inventory.md"] };
    expect(unknownPlaceholders(["see {{attachment:technical-design.md}} and {{comment:inventory}}"], x)).toEqual([]);
    expect(unknownPlaceholders(["see {{attachment:other.md}}"], x)).toEqual(["{{attachment:other.md}}"]);
    const links = { attachments: new Map([["technical-design.md", "https://a.test/1"]]), comments: new Map([["inventory", "https://w.test/12"]]) };
    expect(fillPlaceholders("[design]({{attachment:technical-design.md}}) [inv]({{ comment:inventory }})", links)).toBe("[design](https://a.test/1) [inv](https://w.test/12)");
  });

  it("uploads, comments, fills the links in, sets the title and checks what is stored", async () => {
    const { dir } = makeRepo();
    const design = join(dir, "technical-design.md");
    const inventory = join(dir, "inventory.md");
    const body = join(dir, "story.md");
    writeFileSync(design, "# design");
    writeFileSync(inventory, "- one endpoint");
    writeFileSync(body, "## Description\n\nSee [the design]({{attachment:technical-design.md}}) and [the inventory]({{comment:inventory}}).\n\n```python\nx = 1\n```\n");
    const patches: unknown[][] = [];
    let stored: Record<string, unknown> = { "System.Id": 12, "System.WorkItemType": "User Story", "System.Title": "Old", "System.Description": "" };
    const r: Route[] = [
      { method: "POST", match: /wit\/attachments\?/, respond: () => ({ body: { url: "https://dev.azure.com/ferron-test/_apis/wit/attachments/abc?fileName=technical-design.md" } }) },
      { method: "POST", match: /wit\/workItems\/12\/comments\?/, respond: () => ({ body: { id: 77 } }) },
      {
        method: "PATCH",
        match: /wit\/workitems\/12\?/,
        respond: (c) => {
          const ops = c.body as { path: string; value: unknown }[];
          patches.push(ops);
          for (const o of ops) if (o.path.startsWith("/fields/")) stored = { ...stored, [o.path.slice(8)]: o.value };
          return { body: { id: 12, fields: stored } };
        },
      },
      { match: /wit\/workitems\/12\?.*expand=relations/i, respond: () => ({ body: { id: 12, fields: stored, relations: [{ rel: "AttachedFile", url: "https://x", attributes: { name: "technical-design.md" } }] } }) },
    ];
    const { ctx, lines } = ctxFor(dir, fakeFetch(r).fn);
    // the section refine itself is the existing one: here only what the extras give it
    const { refineWithExtras } = await import("../src/lib/refineExtras.js");
    const { devopsClient } = await import("../src/lib/devops.js");
    const { client } = devopsClient(ctx, {} as never);
    let given = "";
    const out = await refineWithExtras(client, 12, { title: "Centralize Fabric REST API request handling", attachments: [design], commentFiles: [inventory] }, body, async (f) => {
      given = (await import("node:fs")).readFileSync(f!, "utf8");
      await client.jsonPatch("PATCH", "wit/workitems/12", [{ op: "add", path: "/fields/System.Description", value: mdToHtml(given) }]);
      return "User Story 12 refined: (Description)";
    });
    lines.push(out);
    expect(given).toContain("[the design](https://dev.azure.com/ferron-test/_apis/wit/attachments/abc?fileName=technical-design.md)");
    expect(given).toMatch(/\[the inventory\]\(https:\/\/dev\.azure\.com\/.+\/_workitems\/edit\/12\)/);
    expect(stored["System.Title"]).toBe("Centralize Fabric REST API request handling");
    expect(out).toContain("attachment technical-design.md: https://dev.azure.com/ferron-test/_apis/wit/attachments/abc");
    expect(out).toContain("comment inventory: 77");
    for (const check of ["✓ title updated", "✓ 1 code block(s) kept", "✓ no raw markdown left", "✓ 1 attachment(s) attached", "✓ 1 comment(s) published", "✓ all placeholders resolved"]) expect(out).toContain(check);
  });

  it("a placeholder without its file writes nothing", async () => {
    const { dir } = makeRepo();
    const body = join(dir, "story.md");
    writeFileSync(body, "## Description\n\nSee {{attachment:missing.md}}.\n");
    let calls = 0;
    const { ctx } = ctxFor(dir, fakeFetch([{ match: /./, respond: () => (calls++, { body: {} }) }]).fn);
    expect(await main(["story", "refine", "--id", "12", "--body-file", body, "--title", "New"], ctx)).not.toBe(0);
    expect(calls).toBe(0);
  });
});
