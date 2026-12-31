import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPOSITORY = "example-org/recovery";
const BRANCH = "main";
const AFFECTED_COMMIT = "a".repeat(40);
const INDEPENDENT_COMMIT = "b".repeat(40);
const TIP_ONE = "1".repeat(40);
const TIP_TWO = "2".repeat(40);
const DIVERGE_BASE = "3".repeat(40);
const TIP_MAX_AGE_MS = 60_000;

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

function parseRequest(url) {
  const repoPrefix = `${API}/repos/`;
  assert.ok(url.startsWith(repoPrefix), `Unexpected API origin: ${url}`);
  const rest = url.slice(repoPrefix.length);

  const compareMatch =
    /^([^/]+\/[^/]+)\/compare\/([^.]+)\.\.\.([^?]+)\?per_page=1$/.exec(rest);
  if (compareMatch) {
    return {
      kind: "compare",
      repo: compareMatch[1],
      commit: compareMatch[2],
      tip: compareMatch[3],
    };
  }

  const branchMatch = /^([^/]+\/[^/]+)\/branches\/(.+)$/.exec(rest);
  if (branchMatch) {
    return {
      kind: "branch",
      repo: branchMatch[1],
      branch: decodeURIComponent(branchMatch[2]),
    };
  }

  return {
    kind: "repo",
    repo: rest,
  };
}

function aheadResponse(commit) {
  return jsonResponse(200, {
    status: "ahead",
    ahead_by: 1,
    behind_by: 0,
    merge_base_commit: { sha: commit },
  });
}

function divergedResponse() {
  return jsonResponse(200, {
    status: "diverged",
    ahead_by: 1,
    behind_by: 1,
    merge_base_commit: { sha: DIVERGE_BASE },
  });
}

function qualifiedNames(evidence) {
  return evidence.skills
    .filter((entry) => isTrustedCommit(entry.membership))
    .map((entry) => entry.name);
}

function skillByName(evidence, name) {
  const entry = evidence.skills.find((item) => item.name === name);
  assert.ok(entry, `Missing skill ${name}`);
  return entry;
}

function createRecordedFetch(handler) {
  const records = [];

  async function fetch(url, options = {}) {
    const href = String(url);
    assert.equal(options.redirect, "manual");
    assert.equal(
      Object.keys(options.headers ?? {}).some(
        (header) => header.toLowerCase() === "authorization",
      ),
      false,
    );
    const parsed = parseRequest(href);
    records.push(parsed);
    return handler(parsed);
  }

  return { fetch, records };
}

test("mixed batch retries rate-limited comparison on a fresh tip and re-evaluates on an expired new head", async () => {
  let now = 10_000;
  let activeTip = TIP_ONE;
  const compareQueues = new Map();

  function key(repo, tip, commit) {
    return `${repo}@${tip}:${commit}`;
  }

  function enqueue(repo, tip, commit, ...responses) {
    const k = key(repo, tip, commit);
    const queue = compareQueues.get(k) ?? [];
    queue.push(...responses);
    compareQueues.set(k, queue);
  }

  const recorder = createRecordedFetch((req) => {
    if (req.kind === "repo") {
      assert.equal(req.repo, REPOSITORY);
      return jsonResponse(200, {
        full_name: REPOSITORY,
        default_branch: BRANCH,
      });
    }
    if (req.kind === "branch") {
      assert.equal(req.repo, REPOSITORY);
      assert.equal(req.branch, BRANCH);
      return jsonResponse(200, { commit: { sha: activeTip } });
    }
    const queue = compareQueues.get(key(req.repo, req.tip, req.commit));
    assert.ok(
      queue && queue.length > 0,
      `No injected response for ${key(req.repo, req.tip, req.commit)}`,
    );
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next();
  });

  const check = createMembershipCheck({
    fetch: recorder.fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });

  const items = [
    tool("helper"),
    skill(
      "affected-a",
      `github.com/${REPOSITORY}`,
      "skills/affected-a",
      AFFECTED_COMMIT,
    ),
    skill(
      "independent",
      `github.com/${REPOSITORY}`,
      "skills/independent",
      INDEPENDENT_COMMIT,
    ),
    skill(
      "affected-b",
      "GITHUB.COM/Example-Org/Recovery",
      "skills/affected-b",
      AFFECTED_COMMIT.toUpperCase(),
    ),
    skill("tip-pin", `github.com/${REPOSITORY}`, "skills/tip-pin", TIP_ONE),
  ];

  // Phase 1: Tip lookup succeeds (TIP_ONE), affected comparison is temporarily
  // rate-limited, independent revision succeeds, tip-pin matches TIP_ONE.
  enqueue(REPOSITORY, TIP_ONE, AFFECTED_COMMIT, () =>
    jsonResponse(429, {}, { "retry-after": "30" }),
  );
  enqueue(REPOSITORY, TIP_ONE, INDEPENDENT_COMMIT, () =>
    aheadResponse(INDEPENDENT_COMMIT),
  );

  const first = await collectBeltCommitEvidence(items, check);

  assert.equal(first.status, "unknown");
  assert.equal(first.checkedGroups, 3);
  assert.equal(first.memberCount, 2);
  assert.equal(first.notMemberCount, 0);
  assert.equal(first.unknownCount, 2);

  for (const name of ["affected-a", "affected-b"]) {
    const entry = skillByName(first, name);
    assert.deepEqual(entry.membership, {
      status: "unknown",
      reason: "rate-limited",
      retryAt: 40_000,
    });
    assert.equal(isTrustedCommit(entry.membership), false);
  }
  assert.deepEqual(skillByName(first, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
  assert.deepEqual(skillByName(first, "tip-pin").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
  assert.deepEqual(qualifiedNames(first), ["independent", "tip-pin"]);

  assert.deepEqual(recorder.records, [
    { kind: "repo", repo: REPOSITORY },
    { kind: "branch", repo: REPOSITORY, branch: BRANCH },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: AFFECTED_COMMIT,
      tip: TIP_ONE,
    },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: INDEPENDENT_COMMIT,
      tip: TIP_ONE,
    },
  ]);

  // Phase 2: Repeat within tipMaxAgeMs using the same fresh tip (TIP_ONE).
  // No repo or branch lookup occurs; unknown evidence is retried and recovers.
  const afterFirst = recorder.records.length;
  now = 40_000;
  enqueue(REPOSITORY, TIP_ONE, AFFECTED_COMMIT, () =>
    aheadResponse(AFFECTED_COMMIT),
  );
  enqueue(REPOSITORY, TIP_ONE, INDEPENDENT_COMMIT, () =>
    aheadResponse(INDEPENDENT_COMMIT),
  );

  const second = await collectBeltCommitEvidence(items, check);

  assert.equal(second.status, "all-members");
  assert.equal(second.checkedGroups, 3);
  assert.equal(second.memberCount, 4);
  assert.equal(second.notMemberCount, 0);
  assert.equal(second.unknownCount, 0);

  for (const name of ["affected-a", "affected-b", "independent", "tip-pin"]) {
    assert.deepEqual(skillByName(second, name).membership, {
      status: "member",
      branch: BRANCH,
      tip: TIP_ONE,
    });
  }
  assert.deepEqual(qualifiedNames(second), [
    "affected-a",
    "independent",
    "affected-b",
    "tip-pin",
  ]);

  assert.deepEqual(recorder.records.slice(afterFirst), [
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: AFFECTED_COMMIT,
      tip: TIP_ONE,
    },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: INDEPENDENT_COMMIT,
      tip: TIP_ONE,
    },
  ]);

  // Phase 3: Expire the cached tip and advance the remote head to TIP_TWO.
  // The affected revision is no longer on TIP_TWO, while independent and TIP_ONE remain members.
  const afterSecond = recorder.records.length;
  now = 10_000 + TIP_MAX_AGE_MS + 1;
  activeTip = TIP_TWO;
  enqueue(
    REPOSITORY,
    TIP_TWO,
    AFFECTED_COMMIT,
    divergedResponse,
    divergedResponse,
  );
  enqueue(REPOSITORY, TIP_TWO, INDEPENDENT_COMMIT, () =>
    aheadResponse(INDEPENDENT_COMMIT),
  );
  enqueue(REPOSITORY, TIP_TWO, TIP_ONE, () => aheadResponse(TIP_ONE));

  const third = await collectBeltCommitEvidence(items, check);

  assert.equal(third.status, "has-not-member");
  assert.equal(third.checkedGroups, 3);
  assert.equal(third.memberCount, 2);
  assert.equal(third.notMemberCount, 2);
  assert.equal(third.unknownCount, 0);

  for (const name of ["affected-a", "affected-b"]) {
    const entry = skillByName(third, name);
    assert.deepEqual(entry.membership, {
      status: "not-member",
      branch: BRANCH,
      tip: TIP_TWO,
    });
    assert.equal(isTrustedCommit(entry.membership), false);
  }
  assert.deepEqual(skillByName(third, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_TWO,
  });
  assert.deepEqual(skillByName(third, "tip-pin").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_TWO,
  });
  assert.deepEqual(qualifiedNames(third), ["independent", "tip-pin"]);

  assert.deepEqual(recorder.records.slice(afterSecond), [
    { kind: "repo", repo: REPOSITORY },
    { kind: "branch", repo: REPOSITORY, branch: BRANCH },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: AFFECTED_COMMIT,
      tip: TIP_TWO,
    },
    { kind: "repo", repo: REPOSITORY },
    { kind: "branch", repo: REPOSITORY, branch: BRANCH },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: AFFECTED_COMMIT,
      tip: TIP_TWO,
    },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: INDEPENDENT_COMMIT,
      tip: TIP_TWO,
    },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: TIP_ONE,
      tip: TIP_TWO,
    },
  ]);

  // Earlier evidence snapshots remain specific to their own tip.
  assert.equal(first.status, "unknown");
  assert.deepEqual(skillByName(first, "affected-a").membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: 40_000,
  });
  assert.deepEqual(skillByName(first, "affected-b").membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: 40_000,
  });
  assert.deepEqual(skillByName(first, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
  assert.equal(second.status, "all-members");
  assert.deepEqual(skillByName(second, "affected-a").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
  assert.deepEqual(skillByName(second, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
});

test("offline comparison error is retried on the same tip and flips cleanly against an expired new head", async () => {
  let now = 5_000;
  let activeTip = TIP_ONE;
  const compareQueues = new Map();

  function key(repo, tip, commit) {
    return `${repo}@${tip}:${commit}`;
  }

  function enqueue(repo, tip, commit, ...responses) {
    const k = key(repo, tip, commit);
    const queue = compareQueues.get(k) ?? [];
    queue.push(...responses);
    compareQueues.set(k, queue);
  }

  const recorder = createRecordedFetch((req) => {
    if (req.kind === "repo") {
      return jsonResponse(200, {
        full_name: REPOSITORY,
        default_branch: BRANCH,
      });
    }
    if (req.kind === "branch") {
      return jsonResponse(200, { commit: { sha: activeTip } });
    }
    const queue = compareQueues.get(key(req.repo, req.tip, req.commit));
    assert.ok(
      queue && queue.length > 0,
      `No injected response for ${key(req.repo, req.tip, req.commit)}`,
    );
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next();
  });

  const check = createMembershipCheck({
    fetch: recorder.fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });

  const items = [
    skill("affected-one", REPOSITORY, "skills/affected-one", AFFECTED_COMMIT),
    skill(
      "affected-two",
      `github.com/${REPOSITORY}`,
      "skills/affected-two",
      AFFECTED_COMMIT,
    ),
    skill("independent", REPOSITORY, "skills/independent", INDEPENDENT_COMMIT),
  ];

  // Phase 1: Affected comparison fails with an offline network error; independent succeeds.
  enqueue(
    REPOSITORY,
    TIP_ONE,
    AFFECTED_COMMIT,
    new TypeError("temporary disconnect"),
  );
  enqueue(REPOSITORY, TIP_ONE, INDEPENDENT_COMMIT, () =>
    aheadResponse(INDEPENDENT_COMMIT),
  );

  const first = await collectBeltCommitEvidence(items, check);
  assert.equal(first.status, "unknown");
  assert.deepEqual(qualifiedNames(first), ["independent"]);
  for (const name of ["affected-one", "affected-two"]) {
    assert.deepEqual(skillByName(first, name).membership, {
      status: "unknown",
      reason: "offline",
    });
  }
  assert.deepEqual(skillByName(first, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });

  // Phase 2: Fresh tip reused; affected comparison returns 503 (still unknown).
  const afterFirst = recorder.records.length;
  now = 25_000;
  enqueue(REPOSITORY, TIP_ONE, AFFECTED_COMMIT, () => jsonResponse(503, {}));
  enqueue(REPOSITORY, TIP_ONE, INDEPENDENT_COMMIT, () =>
    aheadResponse(INDEPENDENT_COMMIT),
  );

  const second = await collectBeltCommitEvidence(items, check);
  assert.equal(second.status, "unknown");
  assert.deepEqual(qualifiedNames(second), ["independent"]);
  for (const name of ["affected-one", "affected-two"]) {
    assert.deepEqual(skillByName(second, name).membership, {
      status: "unknown",
      reason: "invalid-response",
    });
  }
  assert.deepEqual(recorder.records.slice(afterFirst), [
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: AFFECTED_COMMIT,
      tip: TIP_ONE,
    },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: INDEPENDENT_COMMIT,
      tip: TIP_ONE,
    },
  ]);

  // Phase 3: Tip expires and moves to TIP_TWO, where affected qualifies and independent diverges.
  const afterSecond = recorder.records.length;
  now = 5_000 + TIP_MAX_AGE_MS + 1;
  activeTip = TIP_TWO;
  enqueue(REPOSITORY, TIP_TWO, AFFECTED_COMMIT, () =>
    aheadResponse(AFFECTED_COMMIT),
  );
  enqueue(
    REPOSITORY,
    TIP_TWO,
    INDEPENDENT_COMMIT,
    divergedResponse,
    divergedResponse,
  );

  const third = await collectBeltCommitEvidence(items, check);
  assert.equal(third.status, "has-not-member");
  assert.equal(third.memberCount, 2);
  assert.equal(third.notMemberCount, 1);
  assert.equal(third.unknownCount, 0);
  assert.deepEqual(qualifiedNames(third), ["affected-one", "affected-two"]);
  for (const name of ["affected-one", "affected-two"]) {
    assert.deepEqual(skillByName(third, name).membership, {
      status: "member",
      branch: BRANCH,
      tip: TIP_TWO,
    });
  }
  assert.deepEqual(skillByName(third, "independent").membership, {
    status: "not-member",
    branch: BRANCH,
    tip: TIP_TWO,
  });

  // First and second snapshots remain anchored to TIP_ONE.
  assert.deepEqual(skillByName(first, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
  assert.deepEqual(skillByName(second, "independent").membership, {
    status: "member",
    branch: BRANCH,
    tip: TIP_ONE,
  });
  assert.deepEqual(recorder.records.slice(afterSecond), [
    { kind: "repo", repo: REPOSITORY },
    { kind: "branch", repo: REPOSITORY, branch: BRANCH },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: AFFECTED_COMMIT,
      tip: TIP_TWO,
    },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: INDEPENDENT_COMMIT,
      tip: TIP_TWO,
    },
    { kind: "repo", repo: REPOSITORY },
    { kind: "branch", repo: REPOSITORY, branch: BRANCH },
    {
      kind: "compare",
      repo: REPOSITORY,
      commit: INDEPENDENT_COMMIT,
      tip: TIP_TWO,
    },
  ]);
});
