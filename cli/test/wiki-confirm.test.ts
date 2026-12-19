import { describe, expect, it } from "vitest";
import { againLine, confirmedBefore, confirmPage, namedByUser, pageUrlOf, rememberConfirmed, type PageRef } from "../src/lib/wikiConfirm.js";
import { parseWikiLink } from "../src/lib/wiki.js";
import { wikiChoice } from "../src/lib/errorsWiki.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const ORG = "https://dev.azure.com/ferron-org";
const page: PageRef = { org: "ferron-org", project: "docs-project", wiki: "docs-project.wiki", path: "/Handbook/Integration tests", url: pageUrlOf(ORG, "docs-project", "docs-project.wiki", "/Handbook/Integration tests") };

describe("did the user name the page?", () => {
  it("their own link (by path or with the same page path), the value passed, or the whole path; never the name alone", () => {
    expect(namedByUser([`pas deze aan: ${ORG}/docs-project/_wiki/wikis/docs-project.wiki?pagePath=/Handbook/Integration-tests.`], page)).toBe(true);
    expect(namedByUser(["zet het op /Handbook/Integration tests"], page)).toBe(true);
    expect(namedByUser([`${ORG}/docs-project/_wiki/wikis/docs-project.wiki/41/Integration-tests`], page, `${ORG}/docs-project/_wiki/wikis/docs-project.wiki/41/Integration-tests`)).toBe(true);
    // the case that went wrong: a page with the same name somewhere else
    expect(namedByUser(["werk de pagina Integration tests bij"], page)).toBe(false);
    expect(namedByUser([`${ORG}/other-project/_wiki/wikis/other.wiki?pagePath=/Team/Integration-tests`], page)).toBe(false);
  });

  it("the value the agent passed counts only as a link or a path: a bare name in the user's text names no page", () => {
    const runbooks: PageRef = { ...page, path: "/Runbooks", url: pageUrlOf(ORG, "docs-project", "docs-project.wiki", "/Runbooks") };
    expect(namedByUser(["werk de Runbooks pagina bij"], runbooks, "Runbooks")).toBe(false);
    expect(namedByUser(["zet het op de Home office pagina"], { ...page, path: "/Home" }, "Home")).toBe(false);
    expect(namedByUser(["werk /Runbooks bij"], runbooks, "/Runbooks")).toBe(true);
  });
});

describe("a page with % in its title", () => {
  it("'/Team/100% dekking' and a link to it are named, remembered and parsed; no 'URI malformed'", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const pct: PageRef = { ...page, path: "/Team/100% dekking", url: pageUrlOf(ORG, "docs-project", "docs-project.wiki", "/Team/100% dekking") };
    expect(namedByUser(["zet het op /Team/100% dekking"], pct)).toBe(true);
    expect(namedByUser([`${ORG}/docs-project/_wiki/wikis/docs-project.wiki/12/100%-dekking`], pct, `${ORG}/docs-project/_wiki/wikis/docs-project.wiki/12/100%-dekking`)).toBe(true);
    rememberConfirmed(ctx.env, pct);
    expect(confirmedBefore(ctx.env, pct)).toBe(true);
    expect(parseWikiLink(`${ORG}/docs-project/_wiki/wikis/docs-project.wiki/12/100%-klaar`)).toEqual({ org: "ferron-org", project: "docs-project", wiki: "docs-project.wiki", pageId: 12 });
    expect(wikiChoice(`${ORG}/docs-project/_wiki/wikis/docs-project.wiki/12/100%-klaar`).store).toMatchObject({ pageId: 12, wiki: "docs-project.wiki" });
  });
});

describe("the question", () => {
  it("exit 3 with the link and the command after the yes; a yes is remembered 12 hours, also when the user named the page", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const now = Date.parse("2026-12-08T10:00:00Z");
    const again = againLine(["wiki", "update", "--page", "/Handbook/Integration tests", "--publish", "--json"]);
    expect(again).toBe('dpek wiki update --page "/Handbook/Integration tests" --publish');
    let err: (Error & { exitCode?: number }) | undefined;
    try {
      confirmPage({ kind: "update", page, asks: [], confirmed: false, again, env: ctx.env, now });
    } catch (e) {
      err = e as Error & { exitCode?: number };
    }
    expect(err?.exitCode).toBe(3);
    expect(err?.message).toContain(`"Is dit de pagina die je bedoelt? ${page.url}"`);
    expect(err?.message).toContain(`After their yes: ${again} --confirmed`);
    confirmPage({ kind: "update", page, asks: [], confirmed: true, again, env: ctx.env, now });
    expect(confirmedBefore(ctx.env, page, now + 11 * 3_600_000)).toBe(true);
    expect(confirmedBefore(ctx.env, page, now + 13 * 3_600_000)).toBe(false);
    expect(() => confirmPage({ kind: "update", page, asks: [], confirmed: false, again, env: ctx.env, now: now + 60_000 })).not.toThrow();
    // a delete asks again, also after a yes to the same page
    expect(() => confirmPage({ kind: "delete", page, asks: [], confirmed: false, again, env: ctx.env, now: now + 60_000 })).toThrow("would be deleted");
    rememberConfirmed(ctx.env, { ...page, path: "/Other" }, now);
    expect(confirmedBefore(ctx.env, { ...page, wiki: "test-project.wiki" }, now)).toBe(false);
  });
});
