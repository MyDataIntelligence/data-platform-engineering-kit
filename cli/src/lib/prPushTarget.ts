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

interface GitHubRepository {
  owner: string;
  repository: string;
}

function parseGitHubRepository(url: string): GitHubRepository | undefined {
  let owner = "", repository = "";
  if (url.startsWith("https://") || url.startsWith("ssh://")) {
    try {
      const parsed = new URL(url);
      const allowedUser = parsed.protocol === "https:" ? !parsed.username && !parsed.password : parsed.protocol === "ssh:" && parsed.username === "git" && !parsed.password;
      if (!allowedUser || parsed.hostname.toLowerCase() !== "github.com" || parsed.port || parsed.search || parsed.hash || /%|\\/.test(parsed.pathname)) return undefined;
      const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/.exec(parsed.pathname);
      if (!match) return undefined;
      [, owner, repository] = match;
    } catch { return undefined; }
  } else {
    const match = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/.exec(url);
    if (!match) return undefined;
    [, owner, repository] = match;
  }
  repository = repository.replace(/\.git$/i, "");
  if (!owner || !repository || /^(?:\.{1,2})$/.test(owner) || /^(?:\.{1,2})$/.test(repository)) return undefined;
  return { owner, repository };
}

function matchesGitHubRepository(url: string, expected: GitHubRepository): boolean {
  const actual = parseGitHubRepository(url);
  return !!actual && actual.owner.toLowerCase() === expected.owner.toLowerCase() && actual.repository.toLowerCase() === expected.repository.toLowerCase();
}

export function bindPrPushTarget(root: string, remote: AdoRemote): PrPushTarget {
  return bindOrigin(root, remote);
}

/** For a selected commit there is no PR client. Bind both directions to the same repository. */
export function bindOrigin(root: string, remote?: AdoRemote): PrPushTarget {
  const push = originTransport(root, true);
  const local = !!push && (/^file:\/\/\/(?![\\/])/.test(push) || (isAbsolute(push) && !/^[\\/]{2}/.test(push)));
  const fetch = local || !remote ? originTransport(root, false) : undefined;
  let github: GitHubRepository | undefined;
  if (!remote && fetch && !local) {
    // URL rewrites must not silently publish to another Azure project.
    const raw = spawnSync("git", ["config", "--get-all", "remote.origin.url"], { cwd: root, encoding: "utf8", env: process.env });
    const configured = raw.status === 0 ? raw.stdout.replace(/\r?\n$/, "") : "";
    try { if (configured && !/[\x00-\x1f\x7f]/.test(configured)) remote = parseRemote(configured); } catch { /* never expose the URL */ }
    if (remote) {
      if (!sameAzureRepository(fetch, remote)) throw new DpekError("Cannot verify the origin repository. Nothing pushed.");
    } else {
      github = configured ? parseGitHubRepository(configured) : undefined;
      if (!github || !matchesGitHubRepository(fetch, github) || !matchesGitHubRepository(push ?? "", github))
        throw new DpekError("Cannot verify the origin repository. Nothing pushed.");
    }
  }
  if (!push || (local ? push !== fetch : remote ? !sameAzureRepository(push, remote) : !github || !matchesGitHubRepository(push, github)))
    throw new DpekError("cannot verify one origin push destination for this PR repository. Check the Git remote settings before retrying. Nothing pushed or changed on the PR.");
  return { push, local };
}

export function checkPrPushTarget(root: string, target: PrPushTarget, env?: Record<string, string>): void {
  if (originTransport(root, true, env) !== target.push || (target.local && originTransport(root, false, env) !== target.push))
    throw new DpekError("origin's destination changed while preparing this publication. Check the Git remote settings before retrying. Nothing pushed or changed on the PR.");
}
