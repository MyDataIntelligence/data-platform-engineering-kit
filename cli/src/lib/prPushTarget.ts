import { isAbsolute } from "node:path";
import { parseRemote, type AdoRemote } from "./ado.js";
import { DpekError } from "./errors.js";
import { spawnSync } from "./proc.js";

export interface PrPushTarget {
  push: string;
  local: boolean;
}

function originTransport(root: string, push: boolean, env?: Record<string, string>): string | undefined {
  const args = ["remote", "get-url", ...(push ? ["--push", "--all"] : []), "origin"];
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: env && { ...process.env, ...env } });
  if (result.status !== 0 || !result.stdout.endsWith("\n")) return undefined;
  const url = result.stdout.slice(0, process.platform === "win32" && result.stdout.endsWith("\r\n") ? -2 : -1);
  // One complete record. Do not silently drop a second pushurl or trim a path.
  return url && !/[\x00-\x1f\x7f]/.test(url) ? url : undefined;
}

function azureTransportPath(url: string): string | undefined {
  if (/[\s\\?#]/.test(url)) return undefined;
  if (url.startsWith("https://")) {
    const parsed = new URL(url);
    if (parsed.password || parsed.port || parsed.pathname !== url.slice(url.indexOf("/", "https://".length)))
      return undefined;
    return parsed.pathname;
  }
  // Accept the ordinary Azure SCP and ssh:// forms. The account name may
  // vary, but it may not alter the host, separator or repository path.
  return /^(?:(?:ssh:\/\/[\w.-]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)\/)|(?:[\w.-]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):))(v3\/[^/]+\/[^/]+\/[^/]+\/?)$/.exec(url)?.[1];
}

function sameAzureRepository(url: string, expected: AdoRemote): boolean {
  try {
    const path = azureTransportPath(url);
    if (!path || path.split("/").some(part => /^(?:\.{1,2})$|[\x00-\x1f\x7f/\\]/.test(decodeURIComponent(part)))) return false;
    const actual = parseRemote(url);
    return (["org", "project", "repo"] as const).every(key => actual[key].toLowerCase() === expected[key].toLowerCase());
  } catch {
    // The parser's diagnostic may include the URL.
    return false;
  }
}

export function bindPrPushTarget(root: string, remote: AdoRemote): PrPushTarget {
  const push = originTransport(root, true);
  const local = !!push && (/^file:\/\/\/(?![\\/])/.test(push) || (isAbsolute(push) && !/^[\\/]{2}/.test(push)));
  if (!push || (local ? push !== originTransport(root, false) : !sameAzureRepository(push, remote)))
    throw new DpekError("cannot verify one origin push destination for this PR repository. Check the Git remote settings before retrying. Nothing pushed or changed on the PR.");
  return { push, local };
}

export function checkPrPushTarget(root: string, target: PrPushTarget, env?: Record<string, string>): void {
  if (originTransport(root, true, env) !== target.push || (target.local && originTransport(root, false, env) !== target.push))
    throw new DpekError("origin's destination changed while preparing this publication. Check the Git remote settings before retrying. Nothing pushed or changed on the PR.");
}
