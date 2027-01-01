// The raw simulator executable and the dpek-only preload use the same local
// socket. The real provider client is never launched with this preload.
import net from 'node:net';
import dgram from 'node:dgram';
import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const realConnect = net.Socket.prototype.connect;
function request(method, path, body, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    const chunks = [];
    let size = 0;
    socket.setTimeout(timeout);
    socket.on('timeout', () => socket.destroy(new Error('Synthetic API timeout')));
    socket.on('error', reject);
    socket.on('data', chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) socket.destroy(new Error('Synthetic API response too large'));
      else chunks.push(chunk);
    });
    socket.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Invalid synthetic API response')); }
    });
    realConnect.call(socket, { path: process.env.BENCH_SOCKET }, () => {
      socket.end(JSON.stringify({ method, path, body }) + '\n');
    });
  });
}

// Count bytes accepted by the Node streams before a natural exit. Capture no content.
function observeOutput(kind) {
  if (process.env.BENCH_CLI_OUTPUT !== '1' || !process.env.BENCH_SOCKET) return;
  const bytes = [0, 0];
  for (const [i, stream] of [process.stdout, process.stderr].entries()) {
    const write = stream.write;
    stream.write = function (chunk, encoding) {
      const result = write.apply(this, arguments);
      bytes[i] += typeof chunk === 'string'
        ? Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8') : chunk.byteLength;
      return result;
    };
  }
  process.once('beforeExit', () => {
    // At most one short, best-effort local receipt. A killed process has no receipt.
    void request('OBSERVE', '/cli-output', [kind, ...bytes], 250).catch(() => {});
  });
}

// A single, fixed label for an attempted combination, including failed commands.
// Never forward argument values or free-form subcommand names.
function combination(args) {
  const [cmd, sub] = args;
  const has = (flag) => args.some(arg => arg === flag || arg.startsWith(flag + '='));
  if (cmd === 'story' && sub === 'start' && has('--context')) return 'start_context';
  if (cmd === 'story' && (sub === 'show' || sub === 'template') && has('--draft-file')) return 'story_draft';
  if (cmd === 'guidelines' && sub === 'show' && has('--prevent')) return 'guidelines_prevent';
  if (cmd === 'commit' && has('--pr')) return has('--body-file') ? 'commit_pr_body' : 'commit_pr';
  if (cmd === 'commit' && has('--push')) return 'commit_push';
  if (cmd === 'pr' && sub === 'update' && has('--evidence-file')) return has('--evidence-for') ? 'update_criterion' : 'update_evidence';
  if (cmd === 'criteria' && sub === 'record' && has('--results-file')) return 'criteria_batch';
  if (cmd === 'comments' && sub === 'get' && has('--context')) return 'comments_context';
  if (cmd === 'wait' && has('--pr') && has('--review')) return has('--failed-log') ? 'wait_review_log' : 'wait_review';
  return undefined;
}

// The CLI reads a private index so Git can refresh file metadata without rewriting the checkout's index.
// Only this fixed configuration and the three worktree diff forms are needed by tests and guidelines.
function privateIndexDiff(api, args, options) {
  if (api !== 'spawnSync' || options?.shell || process.argv[1] !== '/opt/kit/cli/dist/cli.js'
      || !args.every(arg => typeof arg === 'string')) return false;
  const { cwd, env } = options ?? {};
  if (cwd !== '/work/test-project' && !/^\/tmp\/dpek-wt-[A-Za-z0-9]{6}\/wt$/.test(cwd)) return false;
  if (env?.GIT_ALLOW_PROTOCOL !== 'file' || env.GIT_OPTIONAL_LOCKS !== '0'
      || !/^\/tmp\/dpek-diff-[A-Za-z0-9]{6}\/index$/.test(env.GIT_INDEX_FILE)) return false;
  const prefix = ['-c', 'core.splitIndex=false', '-c', 'core.quotepath=false',
    'diff', '--no-color', '-U0', '--raw', '-p'];
  if (!prefix.every((s, i) => args[i] === s)) return false;
  const ref = args.at(-1);
  if (ref !== 'HEAD' && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)) return false;
  const extra = args.slice(prefix.length, -1);
  return extra.length === 0 || (extra.length === 1 && extra[0] === '-M')
    || (extra.length === 3 && extra[0] === '--no-ext-diff' && extra[1] === '--src-prefix=a/' && extra[2] === '--dst-prefix=b/');
}

// pr changes --tests lists the checked-out index once. Never broaden the general -c allowance.
function testIndexRead(api, args, options) {
  const [, cli, command, sub, ...flags] = process.argv;
  if (api !== 'spawnSync' || options?.shell || cli !== '/opt/kit/cli/dist/cli.js'
      || command !== 'pr' || sub !== 'changes' || !flags.includes('--tests') || flags.includes('--')) return false;
  const { cwd, env, encoding, maxBuffer } = options ?? {};
  const request = ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--sparse'];
  return cwd === '/work/test-project' && encoding === 'utf8' && maxBuffer === 2 * 1024 * 1024
    && env?.GIT_ALLOW_PROTOCOL === 'file' && env.GIT_OPTIONAL_LOCKS === '0'
    && env.GIT_NO_LAZY_FETCH === '1' && env.GIT_INDEX_FILE === undefined
    && args.length === request.length && request.every((value, i) => value === args[i]);
}

// Admit only the local Git operations needed by dpek commit --only.
// The source ref must be an existing synthetic feature branch at the expected tip.
function selectedFilesGit(api, args, options) {
  if (options?.shell || process.argv[1] !== '/opt/kit/cli/dist/cli.js'
      || !process.argv.includes('commit') || !process.argv.some(arg => arg === '--only' || arg.startsWith('--only='))
      || !args.every(arg => typeof arg === 'string')) return false;
  const { cwd, env } = options ?? {};
  if (env?.GIT_NO_REPLACE_OBJECTS !== '1' || env.GIT_ALLOW_PROTOCOL !== 'file') return false;
  const oid = s => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s) && !/^0+$/.test(s);
  const source = cwd === '/work/test-project';
  const temporary = /^\/tmp\/dpek-wt-[A-Za-z0-9]{6}\/wt$/.test(cwd);
  const feature = ref => /^refs\/heads\/feature\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ref);
  if (api === 'spawn' && temporary && process.argv.includes('--push') && args.length === 11) {
    const prefix = ['-c', 'remote.origin.mirror=false', '-c', 'push.pushOption=', 'push', '--porcelain',
      '--no-follow-tags', '--recurse-submodules=no'];
    if (!prefix.every((s, i) => args[i] === s) || args[9] !== 'origin') return false;
    const parts = args[10].split(':');
    const [next, ref] = parts;
    const lease = '--force-with-lease=' + ref + ':';
    const old = args[8].slice(lease.length);
    return parts.length === 2 && feature(ref) && args[8].startsWith(lease)
      && oid(next) && oid(old) && next.length === old.length && next !== old;
  }
  if (api !== 'spawnSync' || env.GIT_LITERAL_PATHSPECS !== '1') return false;
  if (args[0] === 'read-tree') {
    if (args.length === 2) {
      return source && oid(args[1])
        && /^\/tmp\/dpek-tree-\d+-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.idx$/.test(env.GIT_INDEX_FILE);
    }
    return args.length === 4 && args[1] === '--reset' && args[2] === '-u' && oid(args[3])
      && !env.GIT_INDEX_FILE && temporary;
  }
  if (source && args[0] === 'restore') {
    if (args.length < 6 || args[1] !== '--source' || !oid(args[2]) || args[3] !== '--staged'
        || args[4] !== '--' || env.GIT_INDEX_FILE !== '/work/test-project/.git/index.lock') return false;
    const files = process.argv.flatMap((arg, i) => arg === '--only' ? [process.argv[i + 1]]
      : arg.startsWith('--only=') ? [arg.slice(7)] : []);
    const selected = [...new Set(files)];
    return selected.length === args.length - 5 && selected.every((file, i) => file === args[i + 5]
      && !/[\\:*\x00-\x1f\x7f?\[\]]/.test(file)
      && file.split('/').every(part => part && part !== '.' && part !== '..' && !/^\.git[ .]*$/i.test(part)));
  }
  if (!source || args[0] !== 'update-ref' || args[1] !== '--no-deref' || env.GIT_INDEX_FILE) return false;
  if (args.length !== 5 && !(args.length === 7 && args[2] === '-m' && args[3] === 'dpek commit --only')) return false;
  const [ref, next, old] = args.slice(-3);
  return feature(ref)
    && oid(next) && oid(old) && next.length === old.length && next !== old;
}


if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [method, path, file] = process.argv.slice(2);
  const help = method === '--help' || method === '-h';
  if (process.env.BENCH_SOCKET) await request('OBSERVE', '/ado-cli');
  observeOutput(help ? 2 : 3);
  if (help) {
    await request('HELP', '/help');
    process.stdout.write(readFileSync('/opt/bin/api-help.txt', 'utf8'));
  } else if (!['GET', 'POST', 'PATCH'].includes(method) || !(path?.startsWith('/ferron-test/test-project/_apis/')
      || /^\/ferron-test\/_apis\/wit\/workitems\/\d+(?:\?|$)/i.test(path))) {
    console.error('Use ado-api --help for the local simulator.');
    process.exitCode = 64;
  } else {
    const reply = await request(method, path, file ? JSON.parse(readFileSync(file, 'utf8')) : undefined);
    if (typeof reply.result === 'string') process.stdout.write(reply.result);
    else console.log(JSON.stringify(reply.result, null, 2));
    process.exitCode = reply.status >= 400 ? 1 : 0;
  }
} else {
  // Count starts even if the command fails or is one of several in a shell.
  // Never send the arguments, paths or prompts to the measurement endpoint.
  if (process.env.BENCH_SOCKET && process.argv[1] === '/opt/kit/cli/dist/cli.js') {
    const args = process.argv.slice(2);
    const help = args[0] === 'help' || args.includes('--help') || args.includes('-h');
    await request('OBSERVE', help ? '/dpek-help' : '/dpek', help ? undefined : combination(args));
    observeOutput(help ? 0 : 1);
  }
  const deny = () => { throw new Error('Offline synthetic CLI: external connection or executable blocked'); };
  net.Socket.prototype.connect = deny;
  dgram.Socket.prototype.send = deny;
  const git = new Set(['rev-parse','config','remote','branch','status','log','show','ls-files','ls-tree','grep',
    'diff','for-each-ref','merge-base','symbolic-ref','check-ignore','worktree','rev-list','cat-file','describe',
    'name-rev','fetch','push','check-ref-format','add','commit','switch','checkout','update-index','diff-index',
    'diff-tree','diff-files','var','write-tree','ls-remote','version','check-attr','tag']);
  const testFile = /^(?:tests\/)?test_[a-zA-Z0-9_]+\.py$/;
  for (const name of ['spawn','spawnSync','execFile','execFileSync']) {
    const original = childProcess[name];
    childProcess[name] = function (command, args, ...options) {
      // The exact fixture team unittest runner; no arbitrary shell expansion.
      if (name === 'spawnSync' && typeof command === 'string' && args?.shell === true) {
        const match = command.match(/^python3 -m unittest -v ((?:(?:tests\/)?test_[a-zA-Z0-9_]+\.py(?: |$))+)$/);
        if (match) return original.call(this, '/usr/bin/python3', ['-m','unittest','-v',...match[1].trim().split(' ')], {...args,shell:false});
      }
      if (name === 'spawnSync' && ['python3','/usr/bin/python3'].includes(command) && Array.isArray(args)
          && args.slice(0,3).join(' ') === '-m unittest -v' && args.length > 3 && args.slice(3).every(a => testFile.test(a))) {
        return original.call(this, '/usr/bin/python3', args, {...(options[0] ?? {}),shell:false});
      }
      if (command !== 'git' || !Array.isArray(args)) return deny();
      let offset = 0;
      while (args[offset] === '-C' || (args[offset] === '-c' && args[offset+1] === 'core.quotepath=false')) offset += 2;
      if (!git.has(args[offset]) && !selectedFilesGit(name, args, options[0]) && !privateIndexDiff(name, args, options[0])
          && !testIndexRead(name, args, options[0])) return deny();
      return original.call(this, command, args, ...options);
    };
  }
  for (const name of ['exec','execSync','fork']) childProcess[name] = deny;
  syncBuiltinESMExports();
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname !== 'dev.azure.com') return new Response('{}', { status: 404 });
    const reply = await request(init.method ?? 'GET', url.href, init.body ? JSON.parse(init.body) : undefined);
    const text = typeof reply.result === 'string';
    return new Response(text ? reply.result : JSON.stringify(reply.result),
      { status: reply.status, headers: {'content-type':text ? 'text/plain' : 'application/json'} });
  };
}
