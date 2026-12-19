import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";

/**
 * One-way Teams messages: what needs the user now (level 1, and level-2 kinds switched on in watch.json `teams`) also goes
 * to a Teams chat, as an Adaptive Card through a Workflows webhook the user made once ("Send webhook alerts to a chat").
 * The webhook URL is a secret (whoever has it posts in that chat): only in `<config home>/teams.json`, only this user may
 * read it, shown masked, never in a log, an event file or a card. A card has only web links (PR, run, Fabric item), never an
 * dpek:// link: Teams runs on other devices too. At most 25 posts per 5 minutes; after 3 failures in a row Teams pauses
 * until the user sets the webhook again or a test works.
 */
export interface TeamsConfig {
  webhook?: string;
  /** failures in a row */
  failures: number;
  paused?: { at: number; reason: string };
  /** times of the posts of the last 5 minutes */
  posts: number[];
}

export const TEAMS_MAX_POSTS = 25;
export const TEAMS_WINDOW_MS = 5 * 60_000;
/** Teams refuses a card of about 28 KB and more. */
export const CARD_MAX_BYTES = 28_000;
export const PAUSE_AFTER = 3;

const teamsFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "teams.json");

export function readTeams(env: NodeJS.ProcessEnv): TeamsConfig {
  try {
    const c = JSON.parse(readFileSync(teamsFile(env), "utf8")) as Partial<TeamsConfig>;
    return { webhook: typeof c.webhook === "string" ? c.webhook : undefined, failures: Number(c.failures) || 0, paused: c.paused, posts: Array.isArray(c.posts) ? c.posts.filter((t) => typeof t === "number") : [] };
  } catch {
    return { failures: 0, posts: [] };
  }
}

function writeTeams(env: NodeJS.ProcessEnv, c: TeamsConfig): void {
  mkdirSync(configHome(env), { recursive: true });
  writeFileSync(teamsFile(env), JSON.stringify(c), { encoding: "utf8", mode: 0o600 });
}

/** The webhook as it may be shown: its host and the last 4 characters, never the signature in between. */
export function maskWebhook(url: string | undefined): string {
  if (!url) return "(none)";
  try {
    return `https://${new URL(url).host}/…${url.slice(-4)}`;
  } catch {
    return "(set)";
  }
}

/** A message never carries the webhook: an error text that quotes a URL has it cut out. */
const noUrls = (s: string): string => s.replace(/https?:\/\/\S+/g, "<url>").split("\n")[0].slice(0, 160);

export function setWebhook(env: NodeJS.ProcessEnv, url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new DpekError("--webhook needs the URL Teams Workflows gave (it starts with https://)");
  }
  if (u.protocol !== "https:") throw new DpekError("--webhook must be an https:// URL (the one Teams Workflows gave)");
  writeTeams(env, { webhook: u.toString(), failures: 0, posts: readTeams(env).posts });
  return maskWebhook(u.toString());
}

export function teamsOff(env: NodeJS.ProcessEnv): boolean {
  const had = !!readTeams(env).webhook;
  rmSync(teamsFile(env), { force: true });
  return had;
}

export interface TeamsMessage {
  title: string;
  what: string;
  where?: string;
  /** web pages only (PR, run, Fabric item) */
  links: { title: string; url: string }[];
}

const clip = (s: string | undefined, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * A TextBlock renders Markdown, and Teams makes a bare web address a link: text from Azure DevOps (a PR title, a comment)
 * could put a trusted-looking link into dpek's card. Markdown characters are escaped and an address is broken with a
 * zero-width space, so the only links in a card are its own Action.OpenUrl buttons.
 */
export const plainText = (s: string): string =>
  s
    .replace(/[\\`*_[\]]/g, "\\$&")
    .replace(/([A-Za-z][A-Za-z0-9+.-]*):\/\//g, "$1:/\u200b/")
    .replace(/\bwww\./gi, (w) => `${w.slice(0, 3)}\u200b.`);

/** The Adaptive Card of a message: title, what, where, and Action.OpenUrl buttons for https links only. */
export function teamsCard(m: TeamsMessage, whatMax = 2000): Record<string, unknown> {
  const actions = m.links.filter((l) => /^https:\/\/[^\s"<>]+$/.test(l.url)).slice(0, 5).map((l) => ({ type: "Action.OpenUrl", title: clip(l.title, 40), url: l.url }));
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "https://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", text: plainText(clip(m.title, 120)), weight: "Bolder", size: "Medium", wrap: true },
            { type: "TextBlock", text: plainText(clip(m.what, whatMax)), wrap: true },
            ...(m.where ? [{ type: "TextBlock", text: plainText(clip(m.where, 200)), isSubtle: true, wrap: true }] : []),
          ],
          ...(actions.length ? { actions } : {}),
        },
      },
    ],
  };
  // a card Teams would refuse: the text gets shorter until it fits
  if (Buffer.byteLength(JSON.stringify(card)) > CARD_MAX_BYTES && whatMax > 100) return teamsCard(m, Math.floor(whatMax / 2));
  return card;
}

export type TeamsResult = { ok: boolean; skipped?: "off" | "paused" | "rate"; error?: string; pausedNow?: string };
export type TeamsPoster = (env: NodeJS.ProcessEnv, m: TeamsMessage, now: number) => Promise<TeamsResult>;

/** Posts one card (`force`: the --test of the user, also while paused); counts failures, pauses after 3 in a row. */
export async function postTeams(env: NodeJS.ProcessEnv, m: TeamsMessage, now: number, fetchFn: typeof fetch = fetch, force = false): Promise<TeamsResult> {
  const c = readTeams(env);
  if (!c.webhook) return { ok: false, skipped: "off" };
  if (c.paused && !force) return { ok: false, skipped: "paused" };
  c.posts = c.posts.filter((t) => now - t < TEAMS_WINDOW_MS);
  if (c.posts.length >= TEAMS_MAX_POSTS) return { ok: false, skipped: "rate" };
  c.posts.push(now);
  let error: string | undefined;
  try {
    const r = await fetchFn(c.webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(teamsCard(m)), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) error = `HTTP ${r.status}`;
  } catch (e) {
    error = noUrls(String((e as Error)?.message ?? e)) || "no answer";
  }
  if (!error) {
    writeTeams(env, { ...c, failures: 0, paused: undefined });
    return { ok: true };
  }
  c.failures++;
  let pausedNow: string | undefined;
  if (c.failures >= PAUSE_AFTER && !c.paused) {
    c.paused = { at: now, reason: error };
    pausedNow = error;
  }
  writeTeams(env, c);
  return { ok: false, error, ...(pausedNow ? { pausedNow } : {}) };
}

/** One line for `dpek watch status` and `dpek status`: off, on (masked), or paused with the reason. */
export function teamsLine(env: NodeJS.ProcessEnv): string {
  const c = readTeams(env);
  if (!c.webhook) return "Teams: off (on: dpek watch teams --webhook <url>; docs/notifications.md)";
  if (c.paused) return `Teams: paused after ${c.failures} failures (${c.paused.reason}); test and resume: dpek watch teams --test`;
  return `Teams: on (${maskWebhook(c.webhook)})`;
}
