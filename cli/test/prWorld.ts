import type { Call } from "./helpers.js";

/**
 * A fake Azure DevOps that remembers what the PR commands write: pull requests, their threads and properties. A description
 * over 4000 characters is refused like the real service; `fail` may answer a call first (a 503 on one endpoint).
 */
export interface PrWorld {
  fn: typeof fetch;
  calls: Call[];
  prs: Map<number, any>;
  threads: Map<number, any[]>;
  workItems: Map<number, any>;
  fail?: (c: Call) => { status: number; message: string } | undefined;
}

export function prWorld(): PrWorld {
  const w: PrWorld = { fn: undefined as unknown as typeof fetch, calls: [], prs: new Map(), threads: new Map(), workItems: new Map() };
  const props = new Map<number, Record<string, string>>();
  let nextId = 100;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const tooLong = (b: any) => typeof b?.description === "string" && b.description.length > 4000;
  const refused = () => json(400, { message: "Invalid argument value.\r\nParameter name: The description must not be longer than 4000 characters." });
  w.fn = (async (input: any, init: any = {}) => {
    const u = new URL(String(input));
    const method: string = init.method ?? "GET";
    let body: any;
    try {
      body = init.body ? JSON.parse(init.body) : undefined;
    } catch {
      body = init.body;
    }
    const call: Call = { method, url: String(input), body, headers: init.headers ?? {} };
    w.calls.push(call);
    const failed = w.fail?.(call);
    if (failed) return json(failed.status, { message: failed.message });
    const p = decodeURIComponent(u.pathname);
    let m: RegExpExecArray | null;
    if ((m = /_apis\/wit\/workitems\/(\d+)$/i.exec(p))) {
      const wi = w.workItems.get(Number(m[1]));
      return wi ? json(200, wi) : json(404, { message: `work item ${m[1]} does not exist` });
    }
    if ((m = /pullrequests\/(\d+)\/properties$/i.exec(p))) {
      const cur = props.get(Number(m[1])) ?? {};
      props.set(Number(m[1]), cur);
      if (method === "PATCH") for (const o of body ?? []) o.op === "remove" ? delete cur[String(o.path).slice(1)] : (cur[String(o.path).slice(1)] = String(o.value));
      return json(200, { value: Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, { $type: "System.String", $value: v }])) });
    }
    if ((m = /pullrequests\/(\d+)\/attachments\/(.+)$/i.exec(p))) return json(200, { url: `https://dev.azure.com/ferron-org/_apis/attachments/${m[2]}` });
    if ((m = /pullrequests\/(\d+)\/threads(?:\/(\d+)(?:\/comments(?:\/(\d+))?)?)?$/i.exec(p))) {
      const list = w.threads.get(Number(m[1])) ?? [];
      w.threads.set(Number(m[1]), list);
      if (!m[2] && method === "GET") return json(200, { value: list });
      if (!m[2]) {
        const t = { id: list.length + 1, status: body.status ?? "active", comments: (body.comments ?? []).map((c: any, i: number) => ({ id: i + 1, content: c.content, commentType: "text", author: { displayName: "Me" } })) };
        list.push(t);
        return json(200, t);
      }
      const t = list.find((x) => x.id === Number(m![2]));
      if (!t) return json(404, { message: "thread not found" });
      if (m[3]) {
        const c = t.comments.find((x: any) => x.id === Number(m![3]));
        if (c && method === "PATCH") c.content = body.content;
        if (c && method === "DELETE") {
          c.isDeleted = true;
          delete c.content;
        }
        return json(200, c ?? {});
      }
      if (method === "POST") t.comments.push({ id: t.comments.length + 1, content: body.content, author: { displayName: "Me" } });
      else if (method === "PATCH") Object.assign(t, body);
      return json(200, t);
    }
    if ((m = /pullrequests\/(\d+)\/workitems$/i.exec(p))) return json(200, { value: (w.prs.get(Number(m[1]))?.workItemRefs ?? []).map((r: any) => ({ id: String(r.id) })) });
    if (/pullrequests\/\d+\/(commits|statuses|iterations|labels|reviewers)$/i.test(p)) return json(200, { value: [] });
    if ((m = /pullrequests\/(\d+)$/i.exec(p))) {
      const pr = w.prs.get(Number(m[1]));
      if (!pr) return json(404, { message: "TF401180: The requested pull request was not found." });
      if (method === "PATCH") {
        if (tooLong(body)) return refused();
        Object.assign(pr, body);
      }
      return json(200, pr);
    }
    if (/\/pullrequests$/i.test(p)) {
      if (method === "GET") {
        const src = u.searchParams.get("searchCriteria.sourceRefName");
        // the list gives only the first 400 characters of a description, like the real service
        return json(200, { value: [...w.prs.values()].filter((x) => (!src || x.sourceRefName === src) && x.status === "active").map((x) => ({ ...x, description: (x.description ?? "").slice(0, 400) })) });
      }
      if (tooLong(body)) return refused();
      const pr = { pullRequestId: nextId++, status: "active", ...body, repository: { id: "repo-guid", name: "test-repo", project: { id: "proj-guid", name: "test-project" } } };
      w.prs.set(pr.pullRequestId, pr);
      return json(200, pr);
    }
    if (/_apis\/policy\/(evaluations|configurations)/i.test(p)) return json(200, { value: [] });
    if (/_apis\/git\/repositories\/[^/]+$/i.test(p)) return json(200, { id: "repo-guid", name: "test-repo", defaultBranch: "refs/heads/main", project: { id: "proj-guid", name: "test-project" } });
    return json(404, { message: `no fake route ${method} ${p}` });
  }) as unknown as typeof fetch;
  return w;
}

/** The overflow comment of a pull request in the world ("" when there is none) and the number of threads that are one. */
export function overflowOf(w: PrWorld, id: number): { text: string; count: number } {
  const own = (w.threads.get(id) ?? []).filter((t) => /^\*\*(Volledige beschrijving|Full description)\*\*/.test(t.comments[0]?.content ?? ""));
  return { text: own[0]?.comments[0].content ?? "", count: own.length };
}
