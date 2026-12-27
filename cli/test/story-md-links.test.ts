import { describe, expect, it } from "vitest";
import { htmlToMd, mdToHtml } from "../src/lib/story.js";

// "New Story from This File…" (PyCharm Git) puts a link to the file under the description; it must arrive as a link, not as text
const URL_ = "https://dev.azure.com/ferron-test/test-project/_git/test-consumer?path=%2Fconsumer%2Freport.py&version=GBmain&line=6&lineEnd=8";

describe("markdown links in work item text", () => {
  it("reads quote entities in story examples once, in prose, inline code and blocks", () => {
    expect(htmlToMd("<p>Use &#39;ABC&#x27; or &apos;DEF&#X0027;.</p>")).toBe("Use 'ABC' or 'DEF'.");
    expect(htmlToMd("<code>{&#x22;count&#34;: 1}</code>")).toBe('`{"count": 1}`');
    expect(htmlToMd("<pre><code>status = &#x27;ok&#039;</code></pre>")).toBe("```\nstatus = 'ok'\n```");
    const literal = "&amp;#x27; &amp;#39; &#x1b; &#0; &amp;lt;";
    expect(htmlToMd(literal)).toBe("&#x27; &#39; &#x1b; &#0; &lt;");
    expect(htmlToMd(`<pre>${literal}</pre>`)).toBe("```\n&#x27; &#39; &#x1b; &#0; &lt;\n```");
  });

  it("a [text](https://...) link becomes an <a>, in a paragraph and in a list; the text and the address are escaped", () => {
    expect(mdToHtml(`The label needs a review.\n\n[test-consumer · main · consumer/report.py:6-8](${URL_})`)).toBe(
      `<p>The label needs a review.</p><p><a href="${URL_.replace(/&/g, "&amp;")}">test-consumer · main · consumer/report.py:6-8</a></p>`,
    );
    expect(mdToHtml("- see [the <run>](https://x.example/a?b=1&c=2) now")).toBe('<ul><li>see <a href="https://x.example/a?b=1&amp;c=2">the &lt;run&gt;</a> now</li></ul>');
  });

  it("only http(s) addresses become links; other brackets stay text", () => {
    expect(mdToHtml("[x](javascript:alert(1)) and [y](file:///c) and [z]")).toBe("<p>[x](javascript:alert(1)) and [y](file:///c) and [z]</p>");
  });

  it("reading the field back gives the same markdown link", () => {
    const md = `Text.\n\n[report.py:6-8](${URL_})`;
    // (paragraphs come back one line apart, as before; the link itself is the same)
    expect(htmlToMd(mdToHtml(md))).toBe(`Text.\n[report.py:6-8](${URL_})`);
  });
});
