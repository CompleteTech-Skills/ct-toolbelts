import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const REPO_ONE = "example-org/skills";
const REPO_ONE_BRANCH = "main";
const REPO_ONE_TIP = "1".repeat(40);
const REPO_ONE_ANCESTOR = "a".repeat(40);

const REPO_TWO = "example-org/unavailable";
const REPO_TWO_BRANCH = "main";
const REPO_TWO_TIP = "2".repeat(40);

const API = "https://api.github.com";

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

function createFixtureFetch({ repoTwoFailure = "offline" } = {}) {
  let repoTwoAvailable = false;
  const calls = [];

  async function fetch(url, options) {
    const href = String(url);
    calls.push({ url: href, options });

    if (href === `${API}/repos/${REPO_ONE}`) {
      return jsonResponse(200, {
        full_name: REPO_ONE,
        default_branch: REPO_ONE_BRANCH,
      });
    }
    if (href === `${API}/repos/${REPO_ONE}/branches/${REPO_ONE_BRANCH}`) {
      return jsonResponse(200, { commit: { sha: REPO_ONE_TIP } });
    }
    if (
      href ===
      `${API}/repos/${REPO_ONE}/compare/${REPO_ONE_ANCESTOR}...${REPO_ONE_TIP}?per_page=1`
    ) {
      return jsonResponse(200, {
        status: "ahead",
        ahead_by: 1,
        behind_by: 0,
        merge_base_commit: { sha: REPO_ONE_ANCESTOR },
      });
    }

    if (href === `${API}/repos/${REPO_TWO}`) {
      if (!repoTwoAvailable) {
        if (repoTwoFailure === "rate-limited") {
          return jsonResponse(429, {}, { "retry-after": "30" });
        }
        throw new TypeError("offline");
      }
      return jsonResponse(200, {
        full_name: REPO_TWO,
        default_branch: REPO_TWO_BRANCH,
      });
    }
    if (href === `${API}/repos/${REPO_TWO}/branches/${REPO_TWO_BRANCH}`) {
      if (!repoTwoAvailable) {
        throw new TypeError("offline");
      }
      return jsonResponse(200, { commit: { sha: REPO_TWO_TIP } });
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return {
    fetch,
    calls,
    setRepoTwoAvailable(value) {
      repoTwoAvailable = value;
    },
  };
}

test("batch composes shared tip reuse, duplicate suppression, and unavailable recovery", async () => {
  const fixture = createFixtureFetch({ repoTwoFailure: "offline" });
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => 1_000,
  });

  const items = [
    skill(
      "tip-first",
      `github.com/${REPO_ONE}`,
      "skills/tip-first",
      REPO_ONE_TIP,
    ),
    tool("helper"),
    skill(
      "ancestor-first",
      "github.com/Example-Org/Skills",
      "skills/ancestor-first",
      REPO_ONE_ANCESTOR,
    ),
    skill(
      "second-repo",
      `github.com/${REPO_TWO}`,
      "skills/second",
      REPO_TWO_TIP,
    ),
    skill(
      "tip-repeat",
      REPO_ONE,
      "skills/tip-repeat",
      REPO_ONE_TIP.toUpperCase(),
    ),
    skill(
      "ancestor-repeat",
      "GITHUB.COM/example-org/skills",
      "skills/ancestor-repeat",
      REPO_ONE_ANCESTOR.toUpperCase(),
    ),
  ];

  // First batch: repository one resolves via one tip lookup and one compare;
  // repository two is offline and must remain unknown.
  const first = await collectBeltCommitEvidence(items, check);

  assert.equal(first.status, "unknown");
  assert.equal(first.checkedGroups, 3);
  assert.equal(first.memberCount, 4);
  assert.equal(first.notMemberCount, 0);
  assert.equal(first.unknownCount, 1);

  assert.deepEqual(
    first.skills.map((entry) => ({
      index: entry.index,
      name: entry.name,
      repository: entry.repository,
      path: entry.path,
      fullCommit: entry.fullCommit,
      membership: entry.membership,
      trusted: isTrustedCommit(entry.membership),
    })),
    [
      {
        index: 0,
        name: "tip-first",
        repository: REPO_ONE,
        path: "skills/tip-first",
        fullCommit: REPO_ONE_TIP,
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
      {
        index: 2,
        name: "ancestor-first",
        repository: REPO_ONE,
        path: "skills/ancestor-first",
        fullCommit: REPO_ONE_ANCESTOR,
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
      {
        index: 3,
        name: "second-repo",
        repository: REPO_TWO,
        path: "skills/second",
        fullCommit: REPO_TWO_TIP,
        membership: { status: "unknown", reason: "offline" },
        trusted: false,
      },
      {
        index: 4,
        name: "tip-repeat",
        repository: REPO_ONE,
        path: "skills/tip-repeat",
        fullCommit: REPO_ONE_TIP,
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
      {
        index: 5,
        name: "ancestor-repeat",
        repository: REPO_ONE,
        path: "skills/ancestor-repeat",
        fullCommit: REPO_ONE_ANCESTOR,
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
    ],
  );

  assert.deepEqual(
    fixture.calls.map((call) => call.url),
    [
      `${API}/repos/${REPO_ONE}`,
      `${API}/repos/${REPO_ONE}/branches/${REPO_ONE_BRANCH}`,
      `${API}/repos/${REPO_ONE}/compare/${REPO_ONE_ANCESTOR}...${REPO_ONE_TIP}?per_page=1`,
      `${API}/repos/${REPO_TWO}`,
    ],
  );
  assert.ok(
    fixture.calls.every(({ options }) => options.redirect === "manual"),
  );
  assert.ok(
    fixture.calls.every(
      ({ options }) =>
        !Object.keys(options.headers ?? {}).some(
          (key) => key.toLowerCase() === "authorization",
        ),
    ),
  );

  // Repeat with service availability restored on the same check instance.
  // The earlier failure must not be cached as a pass or prevent re-checking.
  const callsBeforeSecond = fixture.calls.length;
  fixture.setRepoTwoAvailable(true);
  const second = await collectBeltCommitEvidence(items, check);

  assert.equal(second.status, "all-members");
  assert.equal(second.checkedGroups, 3);
  assert.equal(second.memberCount, 5);
  assert.equal(second.notMemberCount, 0);
  assert.equal(second.unknownCount, 0);

  assert.deepEqual(
    second.skills.map((entry) => ({
      index: entry.index,
      name: entry.name,
      membership: entry.membership,
      trusted: isTrustedCommit(entry.membership),
    })),
    [
      {
        index: 0,
        name: "tip-first",
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
      {
        index: 2,
        name: "ancestor-first",
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
      {
        index: 3,
        name: "second-repo",
        membership: {
          status: "member",
          branch: REPO_TWO_BRANCH,
          tip: REPO_TWO_TIP,
        },
        trusted: true,
      },
      {
        index: 4,
        name: "tip-repeat",
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
      {
        index: 5,
        name: "ancestor-repeat",
        membership: {
          status: "member",
          branch: REPO_ONE_BRANCH,
          tip: REPO_ONE_TIP,
        },
        trusted: true,
      },
    ],
  );

  // Repository one reuses its cached tip (no repo/branch calls), while its
  // ancestor is compared once; repository two is fetched fresh now that it is up.
  assert.deepEqual(
    fixture.calls.slice(callsBeforeSecond).map((call) => call.url),
    [
      `${API}/repos/${REPO_ONE}/compare/${REPO_ONE_ANCESTOR}...${REPO_ONE_TIP}?per_page=1`,
      `${API}/repos/${REPO_TWO}`,
      `${API}/repos/${REPO_TWO}/branches/${REPO_TWO_BRANCH}`,
    ],
  );

  // Earlier evidence object remains unchanged and unknown.
  assert.equal(first.status, "unknown");
  assert.deepEqual(first.skills[2].membership, {
    status: "unknown",
    reason: "offline",
  });
  assert.equal(isTrustedCommit(first.skills[2].membership), false);
});

test("rate-limited repository stays unknown until restored and preserves retryAt", async () => {
  const nowMs = 1_700_000_000_000;
  const fixture = createFixtureFetch({ repoTwoFailure: "rate-limited" });
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => nowMs,
  });

  const items = [
    skill("second-a", REPO_TWO, "skills/second-a", REPO_TWO_TIP),
    skill(
      "second-b",
      `github.com/${REPO_TWO}`,
      "skills/second-b",
      REPO_TWO_TIP,
    ),
  ];

  const first = await collectBeltCommitEvidence(items, check);
  assert.equal(first.status, "unknown");
  assert.equal(first.checkedGroups, 1);
  assert.equal(first.memberCount, 0);
  assert.equal(first.unknownCount, 2);
  assert.deepEqual(first.skills[0].membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: nowMs + 30_000,
  });
  assert.deepEqual(first.skills[1].membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: nowMs + 30_000,
  });
  assert.equal(isTrustedCommit(first.skills[0].membership), false);
  assert.deepEqual(
    fixture.calls.map((call) => call.url),
    [`${API}/repos/${REPO_TWO}`],
  );

  const callsBeforeSecond = fixture.calls.length;
  fixture.setRepoTwoAvailable(true);
  const second = await collectBeltCommitEvidence(items, check);
  assert.equal(second.status, "all-members");
  assert.equal(second.checkedGroups, 1);
  assert.equal(second.memberCount, 2);
  assert.equal(second.unknownCount, 0);
  assert.deepEqual(
    fixture.calls.slice(callsBeforeSecond).map((call) => call.url),
    [
      `${API}/repos/${REPO_TWO}`,
      `${API}/repos/${REPO_TWO}/branches/${REPO_TWO_BRANCH}`,
    ],
  );
});
