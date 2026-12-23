// OpenCode V1 (1.18.29+) uses server(); V2 uses setup().
// Both register the canonical skill, slash command, and opt-in always-on hook.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillsDir = path.resolve(__dirname, '../../skills');
const skillPath = path.join(skillsDir, 'i-have-adhd', 'SKILL.md');
const commandPath = path.join(__dirname, '..', 'command', 'i-have-adhd.md');

const SKILL_ID = 'i-have-adhd';
const FALLBACK_DESCRIPTION =
  'Shape output for a reader with ADHD: lead with the next action, number ' +
  'multi-step work, restate state across turns, suppress tangents, give ' +
  'specific time estimates, make wins visible.';

// Command frontmatter is JSON so both loaders can share metadata without a YAML parser.
async function commandDefinition() {
  const raw = await fs.promises.readFile(commandPath, 'utf8');
  const match = raw.match(/^---[^\S\r\n]*\r?\n([\s\S]*?)\r?\n---[^\S\r\n]*(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw new Error('Missing command frontmatter');
  return { ...JSON.parse(match[1]), template: match[2].trim() };
}

const flagPath = path.join(
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
  'opencode',
  '.i-have-adhd-always',
);

// Match the shared hooks' frontmatter stripping and newline handling.
function rulesetBody() {
  return fs
    .readFileSync(skillPath, 'utf8')
    .replace(/^---[^\S\r\n]*\r?\n[\s\S]*?\r?\n---[^\S\r\n]*(?:\r?\n|$)/, '')
    .replace(/(?:\r?\n)+$/, '');
}

// Compact automatic OpenCode 2 context for the reviewed full ruleset.
// If the installed skill (or an upstream update) changes, the full body takes
// precedence. Review both together before updating this fingerprint.
const RULESET_SHA256 = '6e3f778d0df218e7133b830a12423824273e2174c73a821da61d2e2aae9c48f9';
const COMPACT_RULESET = [
  'Persist across turns and topics; if unsure, keep the rules. On "stop adhd mode" or "normal mode", confirm once and resume default style.',
  'Lead with the answer or small doable action; command/path/snippet first. No preamble, recap or pleasantries.',
  'Number the fewest bounded actions; merge trivial steps. Restate state each turn, never ask the reader to remember it, and show concrete wins. If work remains, end with one reader action under two minutes.',
  'Finish the main issue first; name a separate issue in one line. Resolve mid-work questions yourself; if the reader must answer, ask once at the end.',
  'Give time estimates in concrete units. State errors matter-of-factly with cause and fix.',
  'Rank and group final lists, aim for five items per group. Retain the rest; show when asked or next. Include all relevant items when completeness matters; never limit analysis, search, tool results or candidates.',
  'Explain or walk through fully with skimmable headers. Confirm destructive actions first (rm -rf, force push, schema migration, drop table). After three consecutive still-broken turns, stop coding, name the questionable assumption and ask one diagnostic question. Ask one short question for real ambiguity.',
  'Task and harness take priority: options get 2–4 ranked choices with trade-offs and recommendation first; announce tools if required, do the work yourself and estimate for the actual executor.',
  'Before sending, strip announcements, sidebars, empty hedges (keep real uncertainty), idioms, recaps and closers. First/last lines convey action and result.',
].join('\n');

function alwaysOnInjection(compact = false) {
  try {
    if (!fs.existsSync(flagPath)) return null;
    const header =
      'ADHD MODE ACTIVE (always-on). The ruleset below applies to every ' +
      'response. "stop adhd mode" or "normal mode" turns it off for this ' +
      'session; delete ' + flagPath + ' to turn always-on off for good.';
    const body = rulesetBody();
    const canonical = compact && createHash('sha256')
      .update(body.replace(/\r\n/g, '\n'), 'utf8').digest('hex') === RULESET_SHA256;
    return header + '\n\n' + (canonical ? COMPACT_RULESET : body);
  } catch {
    return null;
  }
}

export default {
  id: SKILL_ID,

  async setup(ctx) {
    try {
      const content = rulesetBody();
      await ctx.skill.transform((editor) => {
        if (editor.get(SKILL_ID)) return;
        editor.add({
          id: SKILL_ID,
          name: SKILL_ID,
          description: FALLBACK_DESCRIPTION,
          path: skillPath,
          content,
        });
      });
    } catch {
      // Keep the command available if skill registration fails.
    }

    try {
      const command = await commandDefinition();
      await ctx.command.transform((editor) => {
        editor.add({
          name: SKILL_ID,
          description: command.description || FALLBACK_DESCRIPTION,
          execute: ({ sessionID, prompt, delivery }) =>
            ctx.session.prompt({
              ...prompt,
              sessionID,
              text: prompt.text ? `${command.template}\n\n${prompt.text}` : command.template,
              delivery,
            }),
        });
      });
    } catch {
      // Keep skill discovery available if command registration fails.
    }

    try {
      await ctx.session.hook('context', (event) => {
        const injected = alwaysOnInjection(true);
        if (!injected) return;
        event.system.push({ type: 'text', text: injected });
      });
    } catch {
      // Optional hook failures must not block plugin loading.
    }
  },

  async server() {
    return {
      config: async (config) => {
        config.skills = config.skills || {};
        config.skills.paths = config.skills.paths || [];
        if (!config.skills.paths.includes(skillsDir)) config.skills.paths.push(skillsDir);

        // Preserve a native or user-defined command with the same name.
        try {
          config.command = config.command || {};
          if (!config.command[SKILL_ID]) {
            config.command[SKILL_ID] = await commandDefinition();
          }
        } catch {
          // Keep skill discovery available if command registration fails.
        }
      },

      'experimental.chat.system.transform': async (_input, output) => {
        const injected = alwaysOnInjection();
        if (!injected) return;

        if (output.system.length > 0) {
          output.system[output.system.length - 1] += '\n\n' + injected;
        } else {
          output.system.push(injected);
        }
      },
    };
  },
};
