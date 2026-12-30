import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";

const SHARED_COMMIT = "c".repeat(40);
const MERGE_BASE = "b".repeat(40);

const REPO_MEMBER = "example-org/default-history";
const REPO_MEMBER_BRANCH = "main";
const REPO_MEMBER_TIP = "1".repeat(40);

const REPO_NOT_MEMBER = "example-org/diverged-history";
const REPO_NOT_MEMBER_BRANCH = "trunk";
const REPO_NOT_MEMBER_TIP = "2".repeat(40);

const REPO_UNAVAILABLE = "example-org/offline-history";

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function tool(server) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

function createFixtureFetch() {
  const calls = [];

  async function fetch(url, options) {
    const href = String(url);
    calls.push({ url: href, options });

    if (href === `${API}/repos/${REPO_MEMBER}`) {
      return jsonResponse(200, {
        full_name: REPO_MEMBER,
        default_branch: REPO_MEMBER_BRANCH,
      });
    }
    if (href === `${API}/repos/${REPO_MEMBER}/branches/${REPO_MEMBER_BRANCH}`) {
      return jsonResponse(200, { commit: { sha: REPO_MEMBER_TIP } });
    }
    if (
      href ===
      `${API}/repos/${REPO_MEMBER}/compare/${SHARED_COMMIT}...${REPO_MEMBER_TIP}?per_page=1`
    ) {
      return jsonResponse(200, {
        status: "ahead",
        ahead_by: 2,
        behind_by: 0,
        merge_base_commit: { sha: SHARED_COMMIT },
      });
    }

    if (href === `${API}/repos/${REPO_NOT_MEMBER}`) {
      return jsonResponse(200, {
        full_name: REPO_NOT_MEMBER,
        default_branch: REPO_NOT_MEMBER_BRANCH,
      });
    }
    if (
      href ===
      `${API}/repos/${REPO_NOT_MEMBER}/branches/${REPO_NOT_MEMBER_BRANCH}`
    ) {
      return jsonResponse(200, { commit: { sha: REPO_NOT_MEMBER_TIP } });
    }
    if (
      href ===
      `${API}/repos/${REPO_NOT_MEMBER}/compare/${SHARED_COMMIT}...${REPO_NOT_MEMBER_TIP}?per_page=1`
    ) {
      return jsonResponse(200, {
        status: "diverged",
        ahead_by: 3,
        behind_by: 1,
        merge_base_commit: { sha: MERGE_BASE },
      });
    }

    if (href === `${API}/repos/${REPO_UNAVAILABLE}`) {
      throw new TypeError("offline");
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return { fetch, calls };
}

function expectedMembershipFor(repository) {
  if (repository === REPO_MEMBER) {
    return {
      status: "member",
      branch: REPO_MEMBER_BRANCH,
      tip: REPO_MEMBER_TIP,
    };
  }
  if (repository === REPO_NOT_MEMBER) {
    return {
      status: "not-member",
      branch: REPO_NOT_MEMBER_BRANCH,
      tip: REPO_NOT_MEMBER_TIP,
    };
  }
  if (repository === REPO_UNAVAILABLE) {
    return { status: "unknown", reason: "offline" };
  }
  throw new Error(`Unexpected repository: ${repository}`);
}

function expectedSkills(items) {
  const result = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (item.kind !== "skill") continue;
    const repository = item.repo.replace(/^github\.com\//i, "").toLowerCase();
    const membership = expectedMembershipFor(repository);
    result.push({
      index,
      name: item.name,
      repo: item.repo,
      repository,
      path: item.path,
      commit: item.commit,
      fullCommit: SHARED_COMMIT,
      membership,
      trusted: isTrustedCommit(membership),
    });
  }
  return result;
}

function skillSummary(evidence) {
  return evidence.skills.map((entry) => ({
    index: entry.index,
    name: entry.name,
    repo: entry.repo,
    repository: entry.repository,
    path: entry.path,
    commit: entry.commit,
    fullCommit: entry.fullCommit,
    membership: entry.membership,
    trusted: isTrustedCommit(entry.membership),
  }));
}

function assertOnlyAnonymousManualRequests(calls) {
  assert.ok(calls.every(({ options }) => options.redirect === "manual"));
  assert.ok(
    calls.every(
      ({ options }) =>
        !Object.keys(options.headers ?? {}).some(
          (key) => key.toLowerCase() === "authorization",
        ),
    ),
  );
}

test("same commit across repositories keeps distinct outcomes in forward and reversed order", async () => {
  const fixture = createFixtureFetch();
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => 1_000,
  });

  const items = [
    skill(
      "member-alpha",
      `github.com/${REPO_MEMBER}`,
      "skills/alpha",
      SHARED_COMMIT,
    ),
    tool("helper"),
    skill(
      "not-member-alpha",
      `github.com/${REPO_NOT_MEMBER}`,
      "skills/alpha",
      SHARED_COMMIT,
    ),
    skill(
      "unavailable-alpha",
      `github.com/${REPO_UNAVAILABLE}`,
      "skills/alpha",
      SHARED_COMMIT,
    ),
    skill(
      "member-beta",
      "github.com/Example-Org/Default-History",
      "skills/beta",
      SHARED_COMMIT.toUpperCase(),
    ),
    skill("not-member-beta", REPO_NOT_MEMBER, "skills/beta", SHARED_COMMIT),
    skill(
      "unavailable-beta",
      "GITHUB.COM/example-org/offline-history",
      "skills/beta",
      SHARED_COMMIT.toUpperCase(),
    ),
  ];

  const first = await collectBeltCommitEvidence(items, check);

  assert.equal(first.status, "has-not-member");
  assert.equal(first.checkedGroups, 3);
  assert.equal(first.memberCount, 2);
  assert.equal(first.notMemberCount, 2);
  assert.equal(first.unknownCount, 2);
  assert.deepEqual(skillSummary(first), expectedSkills(items));
  assert.deepEqual(first.groups, [
    {
      repository: REPO_MEMBER,
      commit: SHARED_COMMIT,
      membership: expectedMembershipFor(REPO_MEMBER),
      skillCount: 2,
    },
    {
      repository: REPO_NOT_MEMBER,
      commit: SHARED_COMMIT,
      membership: expectedMembershipFor(REPO_NOT_MEMBER),
      skillCount: 2,
    },
    {
      repository: REPO_UNAVAILABLE,
      commit: SHARED_COMMIT,
      membership: expectedMembershipFor(REPO_UNAVAILABLE),
      skillCount: 2,
    },
  ]);

  assert.deepEqual(
    fixture.calls.map((call) => call.url),
    [
      `${API}/repos/${REPO_MEMBER}`,
      `${API}/repos/${REPO_MEMBER}/branches/${REPO_MEMBER_BRANCH}`,
      `${API}/repos/${REPO_MEMBER}/compare/${SHARED_COMMIT}...${REPO_MEMBER_TIP}?per_page=1`,
      `${API}/repos/${REPO_NOT_MEMBER}`,
      `${API}/repos/${REPO_NOT_MEMBER}/branches/${REPO_NOT_MEMBER_BRANCH}`,
      `${API}/repos/${REPO_NOT_MEMBER}/compare/${SHARED_COMMIT}...${REPO_NOT_MEMBER_TIP}?per_page=1`,
      `${API}/repos/${REPO_NOT_MEMBER}`,
      `${API}/repos/${REPO_NOT_MEMBER}/branches/${REPO_NOT_MEMBER_BRANCH}`,
      `${API}/repos/${REPO_NOT_MEMBER}/compare/${SHARED_COMMIT}...${REPO_NOT_MEMBER_TIP}?per_page=1`,
      `${API}/repos/${REPO_UNAVAILABLE}`,
    ],
  );
  assertOnlyAnonymousManualRequests(fixture.calls);

  const callsBeforeReverse = fixture.calls.length;
  const reversedItems = [...items].reverse();
  const second = await collectBeltCommitEvidence(reversedItems, check);

  assert.equal(second.status, "has-not-member");
  assert.equal(second.checkedGroups, 3);
  assert.equal(second.memberCount, 2);
  assert.equal(second.notMemberCount, 2);
  assert.equal(second.unknownCount, 2);
  assert.deepEqual(skillSummary(second), expectedSkills(reversedItems));
  assert.deepEqual(second.groups, [
    {
      repository: REPO_UNAVAILABLE,
      commit: SHARED_COMMIT,
      membership: expectedMembershipFor(REPO_UNAVAILABLE),
      skillCount: 2,
    },
    {
      repository: REPO_NOT_MEMBER,
      commit: SHARED_COMMIT,
      membership: expectedMembershipFor(REPO_NOT_MEMBER),
      skillCount: 2,
    },
    {
      repository: REPO_MEMBER,
      commit: SHARED_COMMIT,
      membership: expectedMembershipFor(REPO_MEMBER),
      skillCount: 2,
    },
  ]);

  const reverseCalls = fixture.calls.slice(callsBeforeReverse);
  assert.deepEqual(
    reverseCalls.map((call) => call.url),
    [
      `${API}/repos/${REPO_UNAVAILABLE}`,
      `${API}/repos/${REPO_NOT_MEMBER}/compare/${SHARED_COMMIT}...${REPO_NOT_MEMBER_TIP}?per_page=1`,
      `${API}/repos/${REPO_NOT_MEMBER}`,
      `${API}/repos/${REPO_NOT_MEMBER}/branches/${REPO_NOT_MEMBER_BRANCH}`,
      `${API}/repos/${REPO_NOT_MEMBER}/compare/${SHARED_COMMIT}...${REPO_NOT_MEMBER_TIP}?per_page=1`,
      `${API}/repos/${REPO_MEMBER}/compare/${SHARED_COMMIT}...${REPO_MEMBER_TIP}?per_page=1`,
    ],
  );
  assertOnlyAnonymousManualRequests(reverseCalls);

  // Earlier evidence stays unchanged and repository-attributed.
  assert.deepEqual(skillSummary(first), expectedSkills(items));
});

test("member evidence in one repository never infers membership for an unavailable repository", async () => {
  const fixture = createFixtureFetch();
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => 2_000,
  });

  const items = [
    skill(
      "member-one",
      `github.com/${REPO_MEMBER}`,
      "skills/one",
      SHARED_COMMIT,
    ),
    skill(
      "unavailable-one",
      `github.com/${REPO_UNAVAILABLE}`,
      "skills/one",
      SHARED_COMMIT,
    ),
    skill(
      "member-two",
      `github.com/${REPO_MEMBER}`,
      "skills/two",
      SHARED_COMMIT,
    ),
    skill(
      "unavailable-two",
      `github.com/${REPO_UNAVAILABLE}`,
      "skills/two",
      SHARED_COMMIT,
    ),
  ];

  const first = await collectBeltCommitEvidence(items, check);
  assert.equal(first.status, "unknown");
  assert.equal(first.checkedGroups, 2);
  assert.equal(first.memberCount, 2);
  assert.equal(first.notMemberCount, 0);
  assert.equal(first.unknownCount, 2);
  assert.deepEqual(skillSummary(first), expectedSkills(items));

  const reversedItems = [...items].reverse();
  const second = await collectBeltCommitEvidence(reversedItems, check);
  assert.equal(second.status, "unknown");
  assert.equal(second.checkedGroups, 2);
  assert.equal(second.memberCount, 2);
  assert.equal(second.notMemberCount, 0);
  assert.equal(second.unknownCount, 2);
  assert.deepEqual(skillSummary(second), expectedSkills(reversedItems));

  assertOnlyAnonymousManualRequests(fixture.calls);
});
