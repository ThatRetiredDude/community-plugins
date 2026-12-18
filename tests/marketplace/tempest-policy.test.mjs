import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { check, policy, route } from '../../.github/tempest/route.mjs';

const root = new URL('../../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8').replaceAll('\r\n', '\n');
const owners = read('OWNERS');
const native = read('.github/CODEOWNERS');
const head = 'a'.repeat(40), base = 'b'.repeat(40);
const repo = { id: 1342175101 };
const alice = { type: 'User', id: 10 }, bob = { type: 'User', id: 20 };
const outsider = { type: 'User', id: 30 }, bot = { type: 'Bot', id: 40 };
const ids = new Set([10, 20]);
const filename = 'plugins/example/src/local.js';
const tree = { truncated: false, tree: [filename, 'plugins/example/.codex-plugin/plugin.json']
  .map(path => ({path, mode: '100644'})) };
const rules = policy(owners, native, tree);
const approved = { state: 'APPROVED', commit_id: head, user: bob };

function fixture() {
  const event = { ref: 'refs/heads/topic', actor: alice };
  const data = {
    pr: { number: 1, state: 'open', user: alice, commits: 1, changed_files: 1,
      head: { repo, sha: head, ref: 'topic' }, base: { repo, sha: base, ref: 'main' } },
    history: [{ ...event, before: base, after: head, activity_type: 'push' },
      { ...event, before: '0'.repeat(40), after: base, activity_type: 'branch_creation' }],
    files: [{ filename, status: 'modified' }],
    commits: [{ sha: head, author: alice, committer: alice, commit: { message: 'Fix local calculation' } }],
    reviews: [], headTree: structuredClone(tree),
  };
  data.read = path => {
    if (path === 'activity?per_page=100&direction=desc&ref=refs%2Fheads%2Ftopic') return data.history;
    if (path === 'git/trees/' + head + '?recursive=1') return data.headTree;
    const name = /^pulls\/1\/(files|reviews|commits)\?per_page=100$/.exec(path)?.[1];
    assert.ok(name, path);
    return data[name];
  };
  return data;
}
const evaluate = d => route(d.pr, rules, ids, d.read);

test('an owner-authored local code change pushed by an owner can reach Tempest', () => {
  assert.equal(evaluate(fixture()), 'tempest');
});

test('GitHub web edits require a verified signature and authenticated owner push', () => {
  const d = fixture();
  d.commits[0].committer = {id: 19864447, login: 'web-flow'};
  assert.equal(evaluate(d), 'pending');
  d.commits[0].commit.verification = {verified: true};
  assert.equal(evaluate(d), 'tempest');
  d.history[0].actor = outsider;
  assert.equal(evaluate(d), 'pending');
});

test('a non-owner, bot, fork, unverified or mixed push requires a human', () => {
  for (const change of [
    d => d.pr.user = outsider, d => d.pr.user = bot,
    d => d.pr.head.repo = { id: 99 }, d => d.pr.head.repo = null,
    d => d.history[0].actor = outsider, d => d.history[1].actor = outsider,
    d => d.history[0].actor = null, d => d.history[0].after = base,
    d => d.history[0].ref = 'refs/heads/other',
    d => d.history[0].activity_type = 'force_push',
    d => d.history.pop(), d => d.commits[0].author = outsider,
    d => d.commits[0].committer = null, d => d.pr.commits++,
    d => d.commits[0].commit.message += '\nCo-authored-by: someone',
    d => d.pr.changed_files++, d => d.files[0].previous_filename = 'OWNERS',
    d => d.headTree.tree[0].mode = '120000',
  ]) {
    const d = fixture();
    change(d);
    assert.equal(evaluate(d), 'pending', String(change));
    d.reviews.push(approved);
    assert.equal(evaluate(d), 'human', String(change));
  }
});

test('one protected or ambiguous path blocks the whole owner exception', () => {
  for (const path of ['OWNERS', '.github/CODEOWNERS', 'docs/maintainer-guide.md',
    'plugins/example/OWNERS', 'plugins/example/Credentials/x', 'docs/../README.md',
    'plugins/example/package.json', 'tests/example/security/test_x.py',
    'tests/marketplace/tempest-policy.test.mjs', 'plugins/new/README.md']) {
    const d = fixture();
    d.files.push({ filename: path, status: 'added' });
    d.pr.changed_files++;
    d.headTree.tree.push({ path, mode: '100644' });
    assert.equal(evaluate(d), 'pending', path);
  }
});

test('external review rejects self, app, stale, dismissed and superseded approvals', () => {
  const d = fixture();
  d.history[0].actor = outsider;
  for (const reviews of [
    [{ ...approved, user: alice }], [{ ...approved, user: bot }],
    [{ ...approved, commit_id: base }], [{ ...approved, state: 'DISMISSED' }],
    [approved, { ...approved, state: 'CHANGES_REQUESTED' }],
  ]) {
    d.reviews = reviews;
    assert.equal(evaluate(d), 'pending');
  }
  d.reviews = [approved, { ...approved, state: 'COMMENTED' }];
  assert.equal(evaluate(d), 'human');
});

test('use the base policy only and reject changes under the check', () => {
  const d = fixture();
  let last = base, permission = 'write';
  const api = path => {
    if (path === 'pulls/1') return d.pr;
    if (path === 'git/ref/heads/main') return {object: {sha: last}};
    if (path === 'git/trees/' + base + '?recursive=1') return tree;
    if (path.startsWith('contents/')) {
      assert.ok(path.endsWith('?ref=' + base));
      const content = path.includes('CODEOWNERS') ? native : owners;
      return {type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64')};
    }
    if (path.startsWith('collaborators/')) {
      const login = path.split('/')[1];
      return {permission, user: {...alice, login, id: 10 + rules.logins.indexOf(login)}};
    }
    return d.read(path);
  };
  assert.equal(check(1, head, base, api), 'tempest');
  permission = 'read';
  assert.equal(check(1, head, base, api), 'pending');
  assert.throws(() => check(1, head, base, path => {
    const result = api(path);
    if (path.startsWith('contents/')) last = head;
    return result;
  }));
  assert.throws(() => policy(owners, native + '\n/tests/ @outsider', tree));
  assert.throws(() => policy(owners, native, {truncated: false, tree: [{path: 'docs/OWNERS'}]}));
});

test('advisory bootstrap cannot use Tempest even for owners', () => {
  const d = fixture();
  const roster = rules.logins.map(n => '@' + n).join(' ');
  const advisory = policy('[block(require-head-approval)]\n/ ' + roster +
    '\n[tempest::evaluate-only]\n/', '* ' + roster, tree);
  assert.equal(route(d.pr, advisory, ids, d.read), 'pending');
  d.reviews.push(approved);
  assert.equal(route(d.pr, advisory, ids, d.read), 'human');
});

test('pin the executable check and preserve the app and native approval requirements', () => {
  const hash = execFileSync('git', ['hash-object', '.github/tempest/route.mjs'],
    { cwd: root, encoding: 'utf8' }).trim();
  assert.ok(read('.github/workflows/tempest-route.yml').includes('ROUTE_BLOB: ' + hash));
  const plan = JSON.parse(read('.github/rulesets/tempest.json'));
  assert.equal(plan.enforcement, 'active');
  assert.deepEqual(plan.bypass_actors, []);
  assert.deepEqual(plan.conditions.ref_name, { include: ['refs/heads/main'], exclude: [] });
  assert.deepEqual(plan.conditions.repository_id.repository_ids, [repo.id]);
  const [workflow] = plan.rules.find(r => r.type === 'workflows').parameters.workflows;
  assert.equal(workflow.repository_id, repo.id);
  assert.equal(workflow.path, '.github/workflows/tempest-route.yml');
  assert.match(workflow.sha, /^[a-f0-9]{40}$/);
  const review = plan.rules.find(r => r.type === 'pull_request').parameters;
  assert.ok(review.required_approving_review_count >= 1 && review.require_code_owner_review &&
    review.dismiss_stale_reviews_on_push && review.require_last_push_approval);
  const status = plan.rules.find(r => r.type === 'required_status_checks').parameters;
  assert.equal(status.strict_required_status_checks_policy, true);
  assert.deepEqual(status.required_status_checks, [{context: 'codeownerous', integration_id: 3178515}]);
});
