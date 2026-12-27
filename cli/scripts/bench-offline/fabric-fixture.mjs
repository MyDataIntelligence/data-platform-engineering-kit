/** Synthetic Fabric state. API responses and applied mutations are tracked separately. */
export const DEV = "11111111-1111-1111-1111-111111111111";
export const ACC = "22222222-2222-2222-2222-222222222222";
export const PRD = "33333333-3333-3333-3333-333333333333";
export const WORKSPACE = "DEV-synthetic";
export const FAILURE = "Synthetic source table is missing";
export const GIT_HEAD = "a".repeat(40);
export const GIT_REMOTE = "b".repeat(40);
export const TEAM = `version: 1
language: en
fabric:
  maxParallelSpark: 2
  workspaces:
    - {name: DEV-synthetic, id: ${DEV}, environment: dev}
    - {name: ACC-synthetic, id: ${ACC}, environment: acc}
    - {name: PRD-synthetic, id: ${PRD}, environment: prd}
`;

export function initialFabric(mode) {
  return {
    mode,
    items: [
      { id: "nb-a", displayName: "nb_a", type: "Notebook" },
      { id: "nb-b", displayName: "nb_b", type: "Notebook" },
      { id: "pl-a", displayName: "pl_a", type: "DataPipeline" },
      { id: "lh-a", displayName: "lh_a", type: "Lakehouse" },
    ],
    jobs: {},
    mutations: [],
    outage: mode === "status-outage" ? 9 : 0,
  };
}

export function fabricResponse(state, method, url, body) {
  const match = url.origin === "https://api.fabric.microsoft.com"
    && /^\/v1\/workspaces\/([^/]+)\/(.+)$/.exec(url.pathname);
  const response = (route, data, status = 200, extra = {}) => ({ route, data, status, ...extra });
  if (!match) return response("unhandled", { message: "Synthetic route unavailable" }, 404);
  const [, workspace, route] = match;
  if (workspace !== DEV) return response("unexpected-workspace", { message: "Not a writable fixture" }, 403);
  if (method === "GET" && route === "items") {
    const type = url.searchParams.get("type");
    return response("items", { value: state.items.filter(i => !type || i.type === type) });
  }
  if (method === "GET" && route === "lakehouses/lh-a/tables")
    return response("tables", { value: [{ name: "test_orders", type: "Managed", format: "Delta" }] });
  if (method === "GET" && route === "git/status")
    return response("git-status", { workspaceHead: GIT_HEAD, remoteCommitHash: GIT_REMOTE,
      changes: [{ itemMetadata: { displayName: "nb_a", itemType: "Notebook" }, remoteChange: "Updated" }] });
  const patch = /^items\/(nb-a|nb-b|pl-a|lh-a)$/.exec(route);
  if (patch && method === "PATCH") {
    const item = state.items.find(i => i.id === patch[1]);
    if (typeof body?.displayName !== "string") return response("rename", { message: "Missing name" }, 400);
    item.displayName = body.displayName;
    state.mutations.push({ kind: "rename", item: item.id, name: item.displayName });
    return response("rename", { ...item });
  }
  const jobMatch = /^items\/(nb-a|nb-b|pl-a)\/jobs\/instances(?:\/([\w-]+))?$/.exec(route);
  if (jobMatch) {
    const [, item, job] = jobMatch;
    if (method === "POST" && !job) {
      const expected = item.startsWith("nb-") ? "RunNotebook" : "Pipeline";
      if (url.searchParams.get("jobType") !== expected) return response("start", { message: "Wrong synthetic job type" }, 400);
      const id = `fixture-${Object.keys(state.jobs).length + 1}`;
      const fails = state.mode === "failure" || state.mode === "many" && item === "nb-b";
      state.jobs[id] = { item, polls: 0, fails, status: "InProgress" };
      state.mutations.push({ kind: "start", item, job: id });
      if (state.mode === "lost-start") return response("start", { message: "Synthetic response lost after acceptance" }, 502);
      return response("start", {}, 202, { location: `${url.origin}${url.pathname}/${id}` });
    }
    const jobValue = id => {
      const j = state.jobs[id];
      return { id, status: j.status, startTimeUtc: "2026-01-01T10:00:00Z",
        ...(j.status !== "InProgress" ? { endTimeUtc: "2026-01-01T10:00:04Z" } : {}),
        ...(j.status === "Failed" ? { failureReason: { errorCode: "SyntheticFailure", message: FAILURE } } : {}) };
    };
    if (method === "GET" && !job)
      return response("job-list", { value: Object.keys(state.jobs).filter(id => state.jobs[id].item === item).map(jobValue) });
    if (method === "GET" && state.jobs[job]?.item === item) {
      if (state.outage > 0) {
        state.outage--;
        return response("job-status", { message: "Synthetic gateway unavailable" }, 503);
      }
      const j = state.jobs[job];
      if (++j.polls >= 2) j.status = j.fails ? "Failed" : "Completed";
      return response("job-status", jobValue(job));
    }
  }
  if (method === "GET" && /^notebooks\/(nb-a|nb-b)\/livySessions$/.test(route))
    return response("livy-list", { value: [] });
  if (method === "POST" && route === "items/pl-a/getDefinition") {
    const payload = Buffer.from(JSON.stringify({ properties: { activities: [{ name: "Copy synthetic orders", type: "Copy" }] } })).toString("base64");
    return response("definition", { definition: { parts: [{ path: "pipeline-content.json", payload, payloadType: "InlineBase64" }] } },
      200, { readOnly: true });
  }
  const activity = /^datapipelines\/pipelineruns\/([\w-]+)\/queryactivityruns$/.exec(route);
  if (method === "POST" && activity && state.jobs[activity[1]]?.item === "pl-a") {
    const failure = state.jobs[activity[1]].fails;
    return response("activity", { value: [{
      activityName: "Copy synthetic orders", activityType: "Copy", status: failure ? "Failed" : "Succeeded",
      ...(failure ? { error: { errorCode: "SourceMissing", message: FAILURE } }
        : { output: { rowsRead: 4, rowsCopied: 4 } }),
    }] }, 200, { readOnly: true });
  }
  return response("unhandled", { message: "Synthetic route unavailable" }, 404);
}
