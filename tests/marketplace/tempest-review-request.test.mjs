import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { maintainers, requestMaintainer } from "../../.github/scripts/request-maintainer.mjs";

const sha = "a".repeat(40);
const repository = { id: 1342175101 };
const sender = { id: 270803675 };
const event = {
  repository, sender, id: 123, sha, context: "codeownerous", state: "pending",
  target_url: "https://github.com/openai/community-plugins/pull/42#issuecomment-55",
};
const pending = { ...event, creator: sender };
const pr = {
  state: "open", draft: false, base: { repo: repository, ref: "main" },
  head: { sha }, user: { login: "A" }, requested_teams: [], requested_reviewers: [],
  labels: [], assignees: [{ login: "a" }, { login: "other" }, { login: "c" }],
};

function run({ signal = event, pull = pr, lastPull = pull, status = pending,
               lastStatus = status, reviews = [] } = {}) {
  const statuses = [status, lastStatus];
  const pulls = [pull, lastPull];
  const requests = [];
  requestMaintainer(signal, ["a", "b", "c"], (path, options) => {
    if (path === `commits/${sha}/statuses?per_page=100`) return [statuses.shift(), pending];
    if (path === "pulls/42") return pulls.shift();
    if (path === "pulls/42/reviews?per_page=100" && options.pages) return reviews;
    assert.equal(path, "pulls/42/requested_reviewers");
    requests.push(options);
  });
  return requests;
}

test("trusted root group matches the maintainers on protected paths", () => {
  const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  const owners = maintainers(read("OWNERS"));
  assert.ok(owners.length >= 2);
  for (const line of read(".github/CODEOWNERS").split("\n").filter(line => line.startsWith("/"))) {
    const names = line.split(/\s+/).slice(1);
    if (names.length) assert.deepEqual(names, owners.map(login => "@" + login));
  }
  assert.throws(() => maintainers("[block]\n/ @x @y"));
  assert.throws(() => maintainers(read("OWNERS") + "\n[review]\n/ @other"));
});

test("one eligible reviewer, preferring an existing assignee and excluding the author", () => {
  assert.deepEqual(run(), [{ reviewer: "c" }]);
  assert.deepEqual(run({ pull: { ...pr, assignees: [] } }), [{ reviewer: "b" }]);
});

test("ignore unrelated, untrusted, failed and superseded statuses", () => {
  for (const patch of [{ repository: { id: 1 } }, { sender: { id: 1 } }, { sha: "bad" },
    { state: "success" }, { state: "error" }, { context: "tests" },
    { target_url: "https://github.com/other/repo/pull/42" }]) {
    assert.deepEqual(run({ signal: { ...event, ...patch } }), []);
  }
  for (const patch of [{ creator: { id: 1 } }, { id: 999 }, { target_url: "wrong" }, { state: "success" }]) {
    assert.deepEqual(run({ lastStatus: { ...pending, ...patch } }), []);
  }
});

test("recheck current PR and avoid duplicate requests", () => {
  for (const patch of [{ draft: true }, { state: "closed" }, { head: { sha: "b".repeat(40) } },
    { base: { repo: repository, ref: "other" } }, { base: { repo: { id: 2 }, ref: "main" } },
    { requested_reviewers: [{ login: "C" }] }, { requested_teams: [{ slug: "reviewers" }] },
    { labels: [{ name: "no-auto-assign" }] }]) {
    assert.deepEqual(run({ lastPull: { ...pr, ...patch } }), []);
  }
});

test("only current owner or Tempest decisions suppress a new request", () => {
  const review = { commit_id: sha, state: "APPROVED", user: { login: "b" } };
  for (const patch of [{}, { state: "CHANGES_REQUESTED" }, { user: sender }]) {
    assert.deepEqual(run({ reviews: [{ ...review, ...patch }] }), []);
  }
  for (const patch of [{ state: "DISMISSED" }, { commit_id: "old" }, { user: { login: "other" } },
    { state: "COMMENTED" }, { user: pr.user }]) {
    assert.equal(run({ reviews: [{ ...review, ...patch }] }).length, 1);
  }
});
