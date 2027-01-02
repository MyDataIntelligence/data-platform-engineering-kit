// Shared by the OpenCode tool event and dpek hook watch. Match simple shell invocations, never run or
// forward any of the command text. A tool-called event does not tell us whether the push succeeded.
function intent(words, nested) {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) ||
    /^(?:if|then|elif|else|do|!|command|exec|env|time|sudo|npx|--no-install|--yes)$/.test(words[i]))) i++;
  const name = (words[i++] || "").split(/[\\/]/).pop().toLowerCase();
  // The event describes the session directory, not the directory or branch selected inside a shell.
  // Stop following the command list after a context switch. Never run shell text to resolve a target.
  if (/^(?:cd|chdir|pushd|popd|set-location|push-location|pop-location)$/.test(name) ||
      (/^git(?:\.exe)?$/.test(name) && /^(?:checkout|switch|worktree)$/.test(words[i]))) return null;
  if (!nested && /^(?:sh|bash|dash|zsh|pwsh|powershell|cmd)(?:\.exe)?$/.test(name)) {
    const option = words.findIndex((v, j) => j >= i && /^(?:-[a-z]*c|-command|\/c)$/i.test(v));
    return option < 0 ? undefined : scan(words[option + 1] || "", true);
  }
  if (!/^dpek(?:\.exe|\.cmd|\.ps1)?$/.test(name)) return;
  const args = words.slice(i);
  if (args.some(arg => ["-h", "--help", "--version", "--dry-run", "--preview"].includes(arg))) return;
  // These actions can affect other worktrees, branches, projects or specific runs. Follow those
  // explicitly by PR or run ID. A successful build of this chat's branch would not prove success.
  if (words.some(arg => /^(?:GIT_DIR|GIT_WORK_TREE)=/.test(arg)) ||
      args.some(arg => /^--(?:branch|repo-dir|all-repos|project|org|run)(?:=|$)/.test(arg))) return;
  while (["--verbose", "--json", "--fresh"].includes(words[i])) i++;
  if (words[i] === "pr" && words[i + 1] === "create") return "dpek pr create";
  if (words[i] === "pipeline" && words[i + 1] === "run" && args.filter(arg => /^--name(?:=|$)/.test(arg)).length <= 1)
    return "dpek pipeline run";
  if (words[i] === "commit") {
    // A deployment push already has its own worker, pinned to a commit and definition.
    let push = false;
    for (let j = i + 1; j < words.length && words[j] !== "--"; j++) {
      if (/^--deploy(?:=|$)/.test(words[j])) return;
      if (words[j] === "--push") push = true;
      if (/^--(?:subject|type|scope|story|skip-hooks|summary-text|target|body-file|body-dir)$/.test(words[j])) j++;
    }
    if (push) return "dpek commit --push";
  }
}

function scan(text, nested) {
  let words = [], word = "", quote = "", started = false, here = "";
  const endWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = text[i + 1];
    if (quote !== "'" && (c === "\\" || c === "`") && next !== undefined) {
      if (next === "\n") { i++; continue; }
      if (/[\s"'\\;&|#]/.test(next)) { word += next; started = true; i++; continue; }
    }
    if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === "#" && !started) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === "<" && next === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") {
      // Skip a literal here-document, e.g. a PR body containing a command example.
      const delimiter = /^<<-?[ \t]*['"]?([A-Za-z_]\w*)['"]?/.exec(text.slice(i));
      if (delimiter) { here = delimiter[1]; i += delimiter[0].length - 1; }
    } else if (/[;&|()\n]/.test(c)) {
      endWord();
      const kind = intent(words, nested);
      if (kind !== undefined) return kind;
      words = [];
      if (c === "\n" && here) {
        while (i < text.length) {
          const start = ++i;
          while (i < text.length && text[i] !== "\n") i++;
          if (text.slice(start, i).trim() === here) break;
        }
        here = "";
      }
    } else if (/\s/.test(c)) endWord();
    else { word += c; started = true; }
  }
  if (quote) return;
  endWord();
  return intent(words, nested);
}

export function watched(command) {
  if (typeof command === "string" && /dpek/i.test(command)) return scan(command, false) ?? undefined;
}
