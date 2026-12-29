// A second Node process with the same config directory. Hold its first PATCH until the parent accepts it.
import { once } from "node:events";
import { updatePr } from "../src/lib/pr.js";

const [cwd, config, evidenceFile, raw] = process.argv.slice(2);
const pr = JSON.parse(raw);
await updatePr({
  cwd, env: { DPEK_CONFIG_HOME: config, DPEK_ADO_PAT: "synthetic-pat" },
  out() {}, err() {},
  fetch: async (_url, init) => {
    if (init?.method === "GET") return Response.json(pr);
    if (init?.method !== "PATCH") throw new Error("unexpected request");
    const updated = { ...pr, ...JSON.parse(String(init.body)) };
    const accepted = once(process, "message");
    process.send!(updated.description);
    await accepted;
    return Response.json(updated);
  },
}, { pr: "42", evidenceFile });
