// Run from a reviewed revision only. Read GitHub metadata, never PR code.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = 'openai/community-plugins';
const repoId = 1342175101;
const active = ['/README.md', '/plugins/', '/tests/', '/docs/'];
const sha = /^[0-9a-f]{40}$/;
const zero = '0'.repeat(40);

function requireEvidence(condition) {
  if (!condition) throw new Error('Incomplete or inconsistent trusted GitHub evidence');
}
const rules = text => text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));

// Support one base owner group covering the whole repository. Never silently
// interpret a new ownership grammar, team, nested roster or per-path override.
export function policy(owners, native, tree) {
  requireEvidence(tree.truncated === false && Array.isArray(tree.tree));
  requireEvidence(!tree.tree.some(t => /\/OWNERS$/i.test(t.path)));
  const [block, roster, fallback, root, mode, ...paths] = rules(owners);
  requireEvidence(block === '[block(require-head-approval)]' && /^\/( @[a-z0-9-]+)+$/.test(roster));
  requireEvidence(fallback === '[tempest::evaluate-only]' && root === '/');
  const suffix = roster.slice(1);
  const [all, ...rest] = rules(native);
  requireEvidence(all === '*' + suffix);
  const logins = suffix.trim().split(' ').map(x => x.slice(1));
  const aligned = s => s.includes(' ') && s.slice(s.indexOf(' ')) === suffix;
  if (!mode) {
    // During bootstrap this check can only accept a human approval.
    requireEvidence(rest.every(aligned));
    return { logins, advisory: true };
  }
  const next = paths.indexOf('[tempest::evaluate-only]');
  requireEvidence(mode === '[tempest::active]' && next === active.length);
  requireEvidence(active.every((p, i) => paths[i] === p && rest[i] === p));
  requireEvidence(rest.slice(active.length).every(aligned));
  const deny = paths.slice(next + 1);
  requireEvidence(deny.length && deny.every(p => /^\/[a-zA-Z0-9_.*\/-]+$/.test(p)));
  return { logins, deny,
    files: new Set(tree.tree.filter(t => t.mode === '100644').map(t => t.path)) };
}

// Use only positive exclusions with Git's own path matcher. No checkout,
// PR-controlled ignore files, or paths passed as shell arguments.
function protectedPath(paths, deny) {
  const cwd = mkdtempSync(join(tmpdir(), 'tempest-route-'));
  try {
    execFileSync('git', ['init', '--quiet', '--template='], { cwd });
    writeFileSync(join(cwd, '.gitignore'), deny.join('\n').toLowerCase() + '\n');
    const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], {
      cwd, input: paths.join('\0').toLowerCase() + '\0',
    });
    requireEvidence(!result.error && [0, 1].includes(result.status));
    return result.status === 0;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function permittedFiles(files, count, base, headTree) {
  if (!count || files.length !== count || new Set(files.map(f => f.filename)).size !== count) return false;
  if (headTree.truncated !== false) return false;
  const regular = new Set(headTree.tree.filter(t => t.mode === '100644').map(t => t.path));
  for (const { filename: path, status, previous_filename } of files) {
    if (!['added', 'modified'].includes(status) || previous_filename ||
        typeof path !== 'string' || !/^[A-Za-z0-9_./-]+$/.test(path) ||
        path.split('/').some(p => !p || p.startsWith('.') && p !== '.codex-plugin')) return false;
    if (path.includes('.codex-plugin') &&
        (status !== 'modified' || !/^plugins\/[a-z0-9-]+\/\.codex-plugin\/plugin\.json$/.test(path))) return false;
    if (!active.some(p => p.endsWith('/') ? ('/' + path).startsWith(p) : '/' + path === p)) return false;
    if (!regular.has(path) || (status === 'modified' && !base.files.has(path))) return false;
    const [dir, slug] = path.split('/');
    if (dir === 'plugins' && !base.files.has('plugins/' + slug + '/.codex-plugin/plugin.json')) return false;
  }
  return !protectedPath(files.map(f => f.filename), base.deny);
}

function isOwner(user, ids) {
  return user?.type === 'User' && Number.isSafeInteger(user.id) && ids.has(user.id);
}

// GitHub lists ref activity newest first. Require an unbroken chain back to
// branch creation, including the initial push before the PR was opened.
export function ownerPushes(pr, history, ids) {
  if (pr.head.repo?.id !== repoId || !isOwner(pr.user, ids)) return false;
  let expected = pr.head.sha;
  for (const [index, event] of history.entries()) {
    if (event.ref !== 'refs/heads/' + pr.head.ref || event.after !== expected ||
        !sha.test(event.before) || !isOwner(event.actor, ids)) return false;
    if (event.activity_type === 'branch_creation') return event.before === zero &&
      !history.slice(index + 1).some(e => e.after === pr.head.sha);
    if (event.activity_type !== 'push' || event.before === zero) return false;
    expected = event.before;
  }
  return false;
}

function humanApproval(pr, reviews, ids) {
  const latest = new Map();
  for (const review of reviews) {
    if (!isOwner(review.user, ids) || review.user.id === pr.user.id ||
        ['COMMENTED', 'PENDING'].includes(review.state)) continue;
    latest.set(review.user.id, review);
  }
  return [...latest.values()].some(r => r.state === 'APPROVED' && r.commit_id === pr.head.sha);
}

// GitHub signs browser edits as web-flow. For unsigned local commits require
// the author and committer to be the authenticated PR author and last pusher.
function ownerCommit(c, pr, pusher, ids) {
  if (!isOwner(c.author, ids) || typeof c.commit.message !== 'string' ||
      /co-authored-by\s*:/i.test(c.commit.message)) return false;
  const signed = c.commit.verification?.verified === true;
  if (signed && c.committer?.id === 19864447 && c.committer.login === 'web-flow') return true;
  return isOwner(c.committer, ids) && c.author.id === c.committer.id &&
    (signed || (c.author.id === pr.user.id && pusher.id === pr.user.id));
}

export function route(pr, base, ids, read) {
  const pull = 'pulls/' + pr.number;
  if (!base.advisory && isOwner(pr.user, ids) && pr.head.repo?.id === repoId) {
    const history = read('activity?per_page=100&direction=desc&ref=' +
      encodeURIComponent('refs/heads/' + pr.head.ref));
    if (ownerPushes(pr, history, ids) &&
        permittedFiles(read(pull + '/files?per_page=100'), pr.changed_files, base,
          read('git/trees/' + pr.head.sha + '?recursive=1'))) {
      const commits = read(pull + '/commits?per_page=100');
      if (commits.length && commits.length === pr.commits &&
          commits.at(-1).sha === pr.head.sha &&
          commits.every(c => ownerCommit(c, pr, history[0].actor, ids))) {
        return 'tempest';
      }
    }
  }
  // This branch never accepts an App review, even if the App status is green.
  const reviews = read(pull + '/reviews?per_page=100', true);
  return humanApproval(pr, reviews, ids) ? 'human' : 'pending';
}

function github(path, paginate = false) {
  const args = ['api', 'repos/' + repo + '/' + path];
  if (paginate) args.push('--paginate', '--slurp');
  const data = JSON.parse(execFileSync('gh', args, {
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 24 * 1024 * 1024, timeout: 45000,
  }));
  return paginate ? data.flat() : data;
}

export function check(number, head, baseSha, read = github) {
  requireEvidence(Number.isSafeInteger(number) && number > 0 && sha.test(head) && sha.test(baseSha));
  const current = () => {
    const p = read('pulls/' + number);
    requireEvidence(p.state === 'open' && p.number === number && p.base.repo.id === repoId &&
      p.base.ref === 'main' && p.base.sha === baseSha && p.head.sha === head &&
      Number.isSafeInteger(p.user?.id) && read('git/ref/heads/main').object.sha === baseSha);
    return p;
  };
  const pr = current();
  const file = name => {
    const doc = read('contents/' + name + '?ref=' + baseSha);
    requireEvidence(doc.type === 'file' && doc.encoding === 'base64');
    return Buffer.from(doc.content, 'base64').toString('utf8');
  };
  const base = policy(file('OWNERS'), file('.github/CODEOWNERS'),
    read('git/trees/' + baseSha + '?recursive=1'));
  const ids = new Set();
  for (const login of base.logins) {
    const { user, permission } = read('collaborators/' + login + '/permission');
    if (user?.login?.toLowerCase() === login && user.type === 'User' &&
        Number.isSafeInteger(user.id) && ['write', 'admin', 'maintain'].includes(permission)) {
      ids.add(user.id);
    }
  }
  const result = route(pr, base, ids, read);
  const again = current();
  requireEvidence(again.user.id === pr.user.id && again.head.ref === pr.head.ref &&
    again.head.repo?.id === pr.head.repo?.id);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = check(Number(process.env.PR_NUMBER), process.env.PR_HEAD, process.env.PR_BASE);
    console.log({
      tempest: 'Verified owner push. The separate Tempest review is required.',
      human: 'A non-author code owner approved this revision.',
      pending: 'External review required. Rerun after a non-author code owner approves this revision.',
    }[result]);
    if (result === 'pending') process.exitCode = 1;
  } catch {
    console.error('Unable to verify current review evidence. Merge remains blocked.');
    process.exitCode = 1;
  }
}
