import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "./proc.js";

/**
 * What a Windows toast of dpek looks like, and how Windows learns who "dpek" is. Three levels, so what really needs the
 * user is seen also with Do Not Disturb on, and the rest does not pull at him:
 * - 1 "nu": an agent waits, my own build is red, a run I follow failed. Scenario urgent (Windows 11 lets it through Do Not
 *   Disturb when the user allows it; an older Windows gets the reminder scenario), a sound, stays until handled.
 * - 2 "vandaag": a normal banner with a soft sound; bundled to at most one per 2 minutes (notifyPolicy.ts).
 * - 3 "info": no banner (SuppressPopup), only the action centre and the editor's chip.
 * A toast carries a tag and group per thing (a run, a PR, a chat): a new state replaces the old toast instead of stacking.
 */
export type Level = 1 | 2 | 3;
export const LEVELS: Level[] = [1, 2, 3];

/** The kinds of things dpek tells, with their default level (watch.json `levels` overrides one). */
export const KIND_LEVEL: Record<string, Level> = {
  agent: 1,
  build: 1,
  "run-failed": 1,
  review: 2,
  mention: 2,
  "workitem-mention": 2,
  reply: 2,
  policy: 2,
  "run-ok": 2,
  ready: 2,
  unread: 2,
  followed: 2,
  confirm: 2,
  teams: 2,
  thread: 3,
  vote: 3,
  pr: 3,
  info: 3,
};

/** The first words of a toast's title per kind: what it is, before what and where. */
export const KIND_TITLE: Record<string, string> = {
  agent: "Agent wacht",
  build: "Pipeline rood",
  "run-failed": "Run mislukt",
  review: "Review gevraagd",
  mention: "Vermelding",
  "workitem-mention": "Vermelding",
  reply: "Antwoord op je comment",
  policy: "Policy faalt",
  "run-ok": "Run groen",
  ready: "PR klaar",
  unread: "Watcher leest niet",
  followed: "Gevolgd",
  confirm: "dpek",
  teams: "Teams-kanaal",
  thread: "Comment",
  vote: "Stem",
  pr: "PR",
  info: "dpek",
};

/** One button: a dpek://act link with its code, or an https link (a PR, a run) that opens in the browser. */
export interface ToastButton {
  label: string;
  url: string;
}

export interface ToastSpec {
  level: Level;
  title: string;
  what: string;
  where?: string;
  /** body click */
  launch?: string;
  buttons: ToastButton[];
  /** right-click menu ("Stil 1 uur", "Later") */
  menu: ToastButton[];
  tag?: string;
  group?: string;
  /** minutes until Windows removes it from the action centre */
  expiresMin?: number;
}

/** Hours a toast stays in the action centre per level; the codes of its buttons are valid 24 hours. */
const EXPIRES_MIN: Record<Level, number> = { 1: 24 * 60, 2: 24 * 60, 3: 8 * 60 };
export const expiryOf = (level: Level): number => EXPIRES_MIN[level];

/** A toast's text: one line, at most `n` characters (a toast shows little, and every text from Azure DevOps is a stranger's). */
export const line = (s: string | undefined, n: number): string => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Tag and group of a thing: Windows keeps at most 16 characters in older versions, so a short hash of the key. */
export const tagOf = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 16);

/** XML escaping of every text and attribute value: texts come from Azure DevOps and may hold <, & or quotes. */
export const xe = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // PowerShell also ends a '...' literal at the curly single quotes U+2018..U+201B: as entities they never reach the script
    .replace(/[\u2018-\u201b]/g, (c) => `&#x${c.charCodeAt(0).toString(16)};`);

/** Only these links may be behind a button: dpek's own act link (checked again when clicked) or a web page. */
export const safeButtonUrl = (url: string): boolean => /^dpek:\/\/act\?event=[A-Za-z0-9_-]+&do=[a-z0-9]+&n=[0-9a-f]{32}$/.test(url) || /^https:\/\/[^\s"<>]+$/.test(url);

const SOUND: Record<Level, string> = {
  1: '<audio src="ms-winsoundevent:Notification.Reminder"/>',
  2: '<audio src="ms-winsoundevent:Notification.Default"/>',
  3: '<audio silent="true"/>',
};

/** The toast XML. Level 1 asks for scenario `urgent` (or `reminder`, the fallback for a Windows that does not know urgent). */
export function toastXml(t: ToastSpec, scenario: "urgent" | "reminder" = "urgent"): string {
  const buttons = t.buttons.filter((b) => safeButtonUrl(b.url)).slice(0, 5);
  const menu = t.menu.filter((b) => safeButtonUrl(b.url)).slice(0, 5);
  const launch = t.launch && safeButtonUrl(t.launch) ? ` launch="${xe(t.launch)}" activationType="protocol"` : "";
  // a reminder or urgent toast without a button is dismissed like any other: level 1 always has one
  const scen = t.level === 1 && buttons.length ? ` scenario="${scenario}"` : "";
  const texts = [line(t.title, 60), line(t.what, 140), ...(t.where ? [line(t.where, 80)] : [])].map((x) => `<text>${xe(x)}</text>`).join("");
  const act = (b: ToastButton, ctx: boolean) => `<action content="${xe(line(b.label, 30))}" arguments="${xe(b.url)}" activationType="protocol"${ctx ? ' placement="contextMenu"' : ""}/>`;
  const actions = buttons.length || menu.length ? `<actions>${buttons.map((b) => act(b, false)).join("")}${menu.map((b) => act(b, true)).join("")}</actions>` : "";
  return `<toast${launch}${scen}><visual><binding template="ToastGeneric">${texts}</binding></visual>${actions}${SOUND[t.level]}</toast>`;
}

/**
 * A PowerShell single-quoted literal. PowerShell treats ' and the curly quotes U+2018..U+201B all as the single quote, so
 * every one of them is doubled: a ’ in a comment from Azure DevOps must not end the literal and run what follows.
 */
export const psQuote = (s: string): string => `'${s.replace(/['\u2018-\u201b]/g, "$&$&")}'`;

/** The dpek identity Windows shows a toast under (registered per user by ensureAumid; no admin rights). */
export const AUMID = "dpek";

/** The first Windows build that knows scenario="urgent" (Windows 11; "Important notifications"). */
export const URGENT_BUILD = 22546;

/**
 * The PowerShell that shows the toast under the dpek identity with its tag, group and expiry. Level 1: urgent on a Windows that knows
 * it (build >= URGENT_BUILD), else reminder; reminder also when urgent is refused; level 3 never pops up. Exit 0 only when Windows took it.
 */
export function toastScript(t: ToastSpec): string {
  // urgent is known from Windows 11 build 22546; an older Windows does not refuse it but ignores it (a banner that goes away),
  // so the build decides, and a refusal of urgent still falls back to reminder
  const list = t.level === 1 ? `$(if([Environment]::OSVersion.Version.Build -ge ${URGENT_BUILD}){@(${psQuote(toastXml(t, "urgent"))},${psQuote(toastXml(t, "reminder"))})}else{@(${psQuote(toastXml(t, "reminder"))})})` : `@(${psQuote(toastXml(t))})`;
  const props = [
    t.tag ? `$t.Tag=${psQuote(t.tag.slice(0, 16))};` : "",
    t.group ? `$t.Group=${psQuote(t.group.slice(0, 16))};` : "",
    `$t.ExpirationTime=[DateTimeOffset]::Now.AddMinutes(${Math.max(1, Math.round(t.expiresMin ?? expiryOf(t.level)))});`,
    t.level === 3 ? "$t.SuppressPopup=$true;" : "",
  ].join("");
  return (
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;" +
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;" +
    `$n=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${psQuote(AUMID)});` +
    `foreach($s in ${list}){try{$x=[Windows.Data.Xml.Dom.XmlDocument]::new();$x.LoadXml($s);` +
    `$t=[Windows.UI.Notifications.ToastNotification]::new($x);${props}$n.Show($t);exit 0}catch{}};exit 1`
  );
}

/** The PowerShell that takes dpek's toast of one thing (tag + group) off the screen and out of the action centre. */
export function clearScript(tag: string, group: string): string {
  return (
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;" +
    `try{[Windows.UI.Notifications.ToastNotificationManager]::History.Remove(${psQuote(tag.slice(0, 16))},${psQuote(group.slice(0, 16))},${psQuote(AUMID)});exit 0}catch{exit 1}`
  );
}

// ---- the dpek identity (AppUserModelID), per user ----------------------------------------------------

export const AUMID_KEY = `HKCU\\Software\\Classes\\AppUserModelId\\${AUMID}`;

/** The reg.exe calls that register the identity: the name in the toast, an icon, and a row in Settings > Notifications. */
export function aumidCommands(icon?: string): string[][] {
  return [
    ["add", AUMID_KEY, "/v", "DisplayName", "/t", "REG_SZ", "/d", "dpek", "/f"],
    ...(icon ? [["add", AUMID_KEY, "/v", "IconUri", "/t", "REG_SZ", "/d", icon, "/f"]] : []),
    ["add", AUMID_KEY, "/v", "ShowInSettings", "/t", "REG_DWORD", "/d", "1", "/f"],
  ];
}

export type RegRun = (args: string[]) => { status: number | null; stdout?: string };
const defaultReg: RegRun = (args) => spawnSync("reg", args, { encoding: "utf8" }) as { status: number | null; stdout?: string };

/** The icon the package ships (pack/dpek.png when installed, the extension's icon in a checkout); undefined when there is none. */
export function dpekIcon(root: string): string | undefined {
  return [join(root, "dpek.png"), join(root, "vscode", "resources", "icon.png")].find((p) => existsSync(p));
}

/**
 * Registers the identity under HKCU (Windows only): without it a toast of an unknown program may not show, and the user
 * cannot put dpek on the Do Not Disturb priority list. A registration that is there already is left alone.
 */
export function ensureAumid(platform: NodeJS.Platform = process.platform, reg: RegRun = defaultReg, icon?: string): boolean {
  if (platform !== "win32") return false;
  const cur = reg(["query", AUMID_KEY, "/v", "DisplayName"]);
  if (cur.status === 0 && (!icon || reg(["query", AUMID_KEY, "/v", "IconUri"]).stdout?.includes(icon))) return true;
  return aumidCommands(icon).every((a) => reg(a).status === 0);
}

/** One PowerShell call: whether Windows lets dpek's toasts through (ToastNotifier.Setting) and the language mode (Constrained blocks the toast). */
export const notifierCheckScript = (): string =>
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;" +
  `$s='unknown';try{$s=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${psQuote(AUMID)}).Setting}catch{};` +
  "Write-Output (\"setting=\" + $s + \";mode=\" + $ExecutionContext.SessionState.LanguageMode)";

/** "setting=Enabled;mode=FullLanguage" read back; undefined parts when PowerShell said nothing. */
export function parseNotifierCheck(out: string | undefined): { setting?: string; mode?: string } {
  const m = /setting=([A-Za-z]+);mode=([A-Za-z]+)/.exec(out ?? "");
  return m ? { setting: m[1], mode: m[2] } : {};
}
