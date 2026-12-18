import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repository = "openai/community-plugins";
const repositoryId = 1342175101;
const tempestId = 270803675;

// Only the simple root group in the trusted default branch is supported.
// A future team or nested ownership change needs its own routing review.
export function maintainers(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith("#"));
  if (lines[0] !== "[block(require-head-approval)]" ||
      !/^\/ (?:@[a-z\d-]+ )+@[a-z\d-]+$/i.test(lines[1]) ||
      !lines[2]?.startsWith("[tempest::") ||
      lines.slice(2).some(line => line.startsWith("[") && !line.startsWith("[tempest::"))) {
    throw new Error("Unexpected owner policy. Review assignment manually.");
  }
  return [...new Set(lines[1].toLowerCase().slice(3).split(" @"))];
}

const login = user => user?.login?.toLowerCase();

// A pending status is a notification signal only. Never post a review or status.
export function requestMaintainer(event, owners, api) {
  if (event.repository?.id !== repositoryId || event.sender?.id !== tempestId ||
      event.context !== "codeownerous" || event.state !== "pending" ||
      !Number.isSafeInteger(event.id) || !/^[a-f0-9]{40}$/.test(event.sha)) return;

  const current = () => {
    // GitHub lists statuses newest first. Do nothing on an obsolete event.
    const status = api(`commits/${event.sha}/statuses?per_page=100`)
      .find(item => item.context === "codeownerous");
    return status?.id === event.id && status.creator?.id === tempestId &&
      status.state === "pending" && status.target_url === event.target_url;
  };
  const match = /^https:\/\/github\.com\/openai\/community-plugins\/pull\/([1-9]\d*)(?:#issuecomment-\d+)?$/.exec(event.target_url);
  if (!match || !Number.isSafeInteger(Number(match[1])) || !current()) return;
  const path = `pulls/${match[1]}`;
  const eligible = pr => {
    if (pr.state !== "open" || pr.draft !== false || pr.base?.repo?.id !== repositoryId ||
        pr.base.ref !== "main" || pr.head?.sha !== event.sha || !login(pr.user) ||
        pr.labels.some(label => label.name.toLowerCase() === "no-auto-assign") ||
        pr.requested_teams.length || pr.requested_reviewers.some(user => owners.includes(login(user)))) return [];
    return owners.filter(owner => owner !== login(pr.user));
  };
  const candidates = eligible(api(path));
  if (!candidates.length) return;
  const reviews = api(`${path}/reviews?per_page=100`, { pages: true });
  if (reviews.some(review => review.commit_id === event.sha &&
      (candidates.includes(login(review.user)) || review.user?.id === tempestId) &&
      ["APPROVED", "CHANGES_REQUESTED"].includes(review.state))) return;

  // The request API has no compare-and-set option. Recheck immediately before
  // posting and prefer a maintainer already selected by Tempest.
  if (!current()) return;
  const pr = api(path);
  const pool = eligible(pr);
  if (!pool.length) return;
  const reviewer = pr.assignees.map(login).find(user => pool.includes(user)) ||
    pool[Number(match[1]) % pool.length];
  api(`${path}/requested_reviewers`, { reviewer });
  return reviewer;
}

function github(path, { pages, reviewer } = {}) {
  const args = ["api", `repos/${repository}/${path}`];
  if (pages) args.push("--paginate", "--slurp");
  if (reviewer) args.push("--method", "POST", "--input", "-", "--silent");
  const response = execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    input: reviewer ? JSON.stringify({ reviewers: [reviewer] }) : undefined,
    stdio: ["pipe", "pipe", "ignore"],
  });
  if (reviewer) return;
  const data = JSON.parse(response);
  return pages ? data.flat() : data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_EVENT_NAME !== "status" || process.env.GITHUB_REF !== "refs/heads/main" ||
      process.env.GITHUB_REPOSITORY !== repository) throw new Error("Unexpected event source");
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  requestMaintainer(event, maintainers(readFileSync("OWNERS", "utf8")), github);
}
