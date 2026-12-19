// The user's rule: nothing dpek writes for him (a story, a comment, a pull request, a commit) says that an AI or an agent
// wrote it. Models like to sign their text ("Written by AI", "🤖 Generated with ...", a Co-Authored-By trailer); those
// closing lines are taken off before the text leaves the PC. Only whole lines at the END of a text, never inside it and
// never in a code block: a story ABOUT generated text keeps its sentences.

const TOOL = "(?:an? )?(?:ai\\b|a\\.i\\.|artificial intelligence|llm\\b|agent\\b|ai agent\\b|ai assistant\\b|assistant\\b|dpek\\b|github copilot\\b|copilot\\b|claude\\b|chatgpt\\b|gpt\\b|codex\\b|opencode\\b|gemini\\b)";
const TOOL_NL = "(?:een )?(?:ai\\b|kunstmatige intelligentie|agent\\b|ai-agent\\b|ai-assistent\\b|assistent\\b|dpek\\b|github copilot\\b|copilot\\b|claude\\b|chatgpt\\b|codex\\b|opencode\\b)";
const SIGNATURES = [
  new RegExp(`^(?:this (?:text|story|comment|pull request|pr|description|message) (?:was|is) )?(?:written|generated|created|drafted|authored|produced|composed|refined) (?:by|with|using) ${TOOL}`, "i"),
  new RegExp(`^(?:deze? (?:tekst|story|comment|opmerking|pull request|pr|beschrijving) is )?(?:geschreven|gegenereerd|gemaakt|opgesteld|verfijnd) (?:door|met) ${TOOL_NL}`, "i"),
  /^ai[- ](?:generated|gegenereerd|assisted|written|geschreven)\b/i,
  /^co-authored-by: ?(?:claude|github copilot|copilot|chatgpt|codex|opencode|dpek|ai\b|cursor|gemini)/i,
  /^\u{1F916}/u,
];
const MAX_LINE = 200;

/** The line without the marks a signature is usually wrapped in (a quote, a rule, emphasis, sub or small tags, brackets). */
function bare(line: string): string {
  let s = line.trim();
  if (s.length > MAX_LINE) return "";
  s = s.replace(/<\/?(?:sub|sup|small|em|i)>/gi, "");
  let a = 0;
  let b = s.length;
  const wrap = " \t>*_~-–—([";
  const close = " \t*_~.)]";
  while (a < b && wrap.includes(s[a])) a++;
  while (b > a && close.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

export const isSignature = (line: string): boolean => {
  const s = bare(line);
  return s.length > 0 && SIGNATURES.some((re) => re.test(s));
};

/** The text without the closing lines that sign it as written by an AI or an agent; anything else stays byte for byte. */
export function stripSignature(text: string): string {
  if (!text) return text;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  // a text that ends inside a code block is left alone
  if (lines.filter((l) => /^\s*(```|~~~)/.test(l)).length % 2 === 1) return text;
  let end = lines.length;
  let cut = false;
  for (;;) {
    let i = end - 1;
    while (i >= 0 && !lines[i].trim()) i--;
    if (i < 0) break;
    // a rule that only separated the signature from the text goes with it
    if (cut && /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])) {
      end = i;
      continue;
    }
    if (/^\s*(```|~~~)/.test(lines[i]) || !isSignature(lines[i])) break;
    end = i;
    cut = true;
  }
  if (!cut) return text;
  const kept = lines.slice(0, end);
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  const tail = /\r?\n$/.test(text) && kept.length ? nl : "";
  return kept.join(nl) + tail;
}
