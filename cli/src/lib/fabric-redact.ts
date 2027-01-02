import { stripVTControlCharacters } from "node:util";
import { cleanUntrusted } from "./untrusted.js";

const MARK = "<redacted>";

/** Patterns ported from the legacy Hub log redaction: group 1 stays, group 2 is replaced (group 3 stays). */
const PATTERNS: RegExp[] = [
  /(\bauthorization["']?\s*[:=]\s*)([^\r\n]+)/gi,
  /([?&](?:sig|sv|se|st|sp|sr|srt|ss|spr|skoid|sktid|skt|ske|sks|skv|sdd)=)([^&\s"'<>]+)/gi,
  /(fs\.azure\.(?:account\.key|sas)\.[\w.-]+["']?\s*[:=]\s*["']?)([^\s,;"']+)/gi,
  /(abfss?:\/\/[^:/@\s]+:)([^@\s]+)(@)/gi,
  // a credential in any URL: user:secret@host, or a token alone before the @ (a short name there is the clone URL's organisation)
  /(\b[a-z][a-z0-9+.-]*:\/\/[^:/@\s]*:)([^@/\s]+)(@)/gi,
  /(\b[a-z][a-z0-9+.-]*:\/\/)((?:gh[pousr]_|github_pat_)[\w-]+|[\w~.-]{40,})(@)/gi,
  /(client[_-]?assertion["']?\s*[:=]\s*)([^\s,;&"']+)/gi,
  /(client[_-]?secret["']?\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)/gi,
  /(client[_-]?secret\s+)("[^"\r\n]+"|'[^'\r\n]+')/gi,
  /(\b(?:password|pwd)\s*=\s*)([^;\s"']+)/gi,
  /(sharedaccesssignature\s*=\s*)([^;\s"']+)/gi,
  /(\b(?:accountkey|account_key|sastoken|access_token|refresh_token|id_token)["']?\s*[:=]\s*["']?)([^\s,;&"']+)/gi,
  /(\b(?:token|secret|api[_-]?key|passwd|password|pwd)\s*[=:]\s*["']?)([^\s,;&"']{3,})/gi,
  /(\bbearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
  /(\b[A-Z][A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|ACCESS_?KEY)[A-Z0-9_]*\s*=\s*)(\S+)/g,
];
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
/** Tokens known by their shape, wherever they stand: GitHub tokens, an Azure DevOps PAT, an Entra client secret. */
const TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4})\b|(?<![\w~.-])[\w~.-]{3}\dQ~[\w~.-]{31,}/g;
/** A reference to a variable ($(X), ${{ x }}, ${X}, $X, $env:X, %X%, {{ env_var('X') }}) says where the secret is, never what it is: a fix keeps it. */
const VARIABLE = /^["']?\s*(?:[Bb](?:earer|asic)\s+)?(?:\$\(|\$\{|\$[Ee][Nn][Vv]:|\$[A-Z_][A-Z0-9_]*(?![\w])|%[A-Za-z_][\w.]*%|\{\{\s*env_var\b)/;

/** Secrets out of a text: SAS signatures, storage keys, Authorization, client secrets, connection-string passwords, a credential in a URL, PEM, JWT, tokens by their shape. */
export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const p of PATTERNS)
    out = out.replace(p, (m: string, a: string, b: string, ...rest: unknown[]) => {
      const at = rest[rest.length - 2] as number;
      // a value redacted before keeps what follows its mark (the ")`" that ends a code span): a second pass changes nothing
      const done = b.trim().startsWith(MARK) && !/[\p{L}\p{N}]/u.test(b.trim().slice(MARK.length));
      if (done || VARIABLE.test((rest[rest.length - 1] as string).slice(at + a.length))) return m;
      return `${a}${MARK}${typeof rest[0] === "string" ? rest[0] : ""}`;
    });
  return out.replace(PEM, MARK).replace(JWT, MARK).replace(TOKEN, MARK);
}

// Task labels and build logs can contain JSON or quoted assignments. A space or escaped quote does not end a value.
const QUOTED_LOG_SECRET = /((?:\b|_)(?:(?:access|refresh|id|sas)[_-]?token|token|secret|(?:api|account|access|private)[_-]?key|passwd|password|pwd|client[_-]?(?:secret|assertion)|authorization|signature)["']?\s*[:=]\s*)(["'])(?:\\[^\r\n]|(?!\2)[^\\\r\n])*(\2)?/gi;

/** Keep whitespace for source positions. Strip terminal escapes before looking for credential keys. */
export function redactLogEvidence(text: string): string | undefined {
  const clean = cleanUntrusted(stripVTControlCharacters(text).replace(/\r(?!\n)/g, "\n"), true).text.replace(PEM, MARK);
  if (/-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY-----/i.test(clean)) return;
  let incomplete = false;
  const masked = clean.replace(QUOTED_LOG_SECRET, (_, key, quote, end) => {
    if (!end) incomplete = true;
    return key + quote + MARK + quote;
  });
  return incomplete ? undefined : redact(masked);
}
