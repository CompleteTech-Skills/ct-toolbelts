import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPOSITORY = "example-org/rewind";
const BRANCH = "main";
const FIRST_TIP = "1".repeat(40);
const REWOUND_TIP = "2".repeat(40);
const RECOVERED_TIP = "3".repeat(40);
const STILL_REACHABLE = "a".repeat(40);
const REMOVED_FROM_BRANCH = "b".repeat(40);
const TIP_MAX_AGE_MS = 5 * 60 * 1000;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status });
}

function skill(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: `github.com/${REPOSITORY}`,
    path,
    commit,
  };
}

function compareBody({ status, aheadBy, behindBy, mergeBase }) {
  return {
    status,
    ahead_by: aheadBy,
    behind_by: behindBy,
    merge_base_commit: { sha: mergeBase },
  };
}

test("rewound default branch keeps pin evidence distinct through uncertainty and recovery", async () => {
  let now = 1_000;
  const calls = [];
  const responses = new Map();

  function enqueue(url, ...entries) {
    const queue = responses.get(url) ?? [];
    queue.push(...entries);
    responses.set(url, queue);
  }

  async function fetch(url, options) {
    const href = String(url);
    calls.push(href);
    assert.equal(options.redirect, "manual");
    assert.equal(options.signal instanceof AbortSignal, true);
    const queue = responses.get(href);
    assert.ok(queue?.length, `Unexpected or exhausted fixture URL: ${href}`);
    const response = queue.shift();
    if (response instanceof Error) throw response;
    return response;
  }

  const repoUrl = `${API}/repos/${REPOSITORY}`;
  const branchUrl = `${repoUrl}/branches/${BRANCH}`;
  const compareUrl = (commit, tip) =>
    `${API}/repos/${REPOSITORY}/compare/${commit}...${tip}?per_page=1`;
  const tipResponse = (tip) => jsonResponse(200, { commit: { sha: tip } });
  const reachableResponse = (commit) =>
    jsonResponse(
      200,
      compareBody({
        status: "ahead",
        aheadBy: 1,
        behindBy: 0,
        mergeBase: commit,
      }),
    );
  const removedResponse = (tip) =>
    jsonResponse(
      200,
      compareBody({
        status: "behind",
        aheadBy: 0,
        behindBy: 1,
        mergeBase: tip,
      }),
    );

  enqueue(
    repoUrl,
    jsonResponse(200, { full_name: REPOSITORY, default_branch: BRANCH }),
    jsonResponse(200, { full_name: REPOSITORY, default_branch: BRANCH }),
    jsonResponse(200, { full_name: REPOSITORY, default_branch: BRANCH }),
    jsonResponse(200, { full_name: REPOSITORY, default_branch: BRANCH }),
    jsonResponse(200, { full_name: REPOSITORY, default_branch: BRANCH }),
  );
  enqueue(
    branchUrl,
    tipResponse(FIRST_TIP),
    tipResponse(REWOUND_TIP),
    tipResponse(REWOUND_TIP),
    tipResponse(REWOUND_TIP),
    tipResponse(RECOVERED_TIP),
  );
  enqueue(
    compareUrl(STILL_REACHABLE, FIRST_TIP),
    reachableResponse(STILL_REACHABLE),
  );
  enqueue(
    compareUrl(REMOVED_FROM_BRANCH, FIRST_TIP),
    reachableResponse(REMOVED_FROM_BRANCH),
  );
  enqueue(
    compareUrl(STILL_REACHABLE, REWOUND_TIP),
    reachableResponse(STILL_REACHABLE),
    reachableResponse(STILL_REACHABLE),
  );
  enqueue(
    compareUrl(REMOVED_FROM_BRANCH, REWOUND_TIP),
    removedResponse(REWOUND_TIP),
    removedResponse(REWOUND_TIP),
    jsonResponse(503, {}),
  );
  enqueue(
    compareUrl(STILL_REACHABLE, RECOVERED_TIP),
    reachableResponse(STILL_REACHABLE),
  );
  enqueue(
    compareUrl(REMOVED_FROM_BRANCH, RECOVERED_TIP),
    reachableResponse(REMOVED_FROM_BRANCH),
  );

  const check = createMembershipCheck({
    fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });
  const pins = [
    skill("still-reachable-pin", "skills/still-reachable", STILL_REACHABLE),
    skill("rewound-away-pin", "skills/rewound-away", REMOVED_FROM_BRANCH),
  ];

  const confirmed = await collectBeltCommitEvidence(pins, check);
  assert.equal(confirmed.status, "all-members");
  assert.deepEqual(
    confirmed.skills.map(({ membership }) => membership),
    [
      { status: "member", branch: BRANCH, tip: FIRST_TIP },
      { status: "member", branch: BRANCH, tip: FIRST_TIP },
    ],
  );

  now += TIP_MAX_AGE_MS + 1;
  const rewound = await collectBeltCommitEvidence(pins, check);
  assert.equal(rewound.status, "has-not-member");
  assert.deepEqual(
    rewound.skills.map(({ path, membership }) => ({ path, membership })),
    [
      {
        path: "skills/still-reachable",
        membership: { status: "member", branch: BRANCH, tip: REWOUND_TIP },
      },
      {
        path: "skills/rewound-away",
        membership: { status: "not-member", branch: BRANCH, tip: REWOUND_TIP },
      },
    ],
  );
  assert.equal(rewound.memberCount, 1);
  assert.equal(rewound.notMemberCount, 1);
  assert.equal(rewound.unknownCount, 0);
  assert.equal(isTrustedCommit(rewound.skills[0].membership), true);
  assert.equal(isTrustedCommit(rewound.skills[1].membership), false);

  now += TIP_MAX_AGE_MS + 1;
  const uncertain = await collectBeltCommitEvidence(pins, check);
  assert.equal(uncertain.status, "unknown");
  assert.deepEqual(
    uncertain.skills.map(({ membership }) => membership),
    [
      { status: "member", branch: BRANCH, tip: REWOUND_TIP },
      { status: "unknown", reason: "invalid-response" },
    ],
  );
  assert.equal(uncertain.memberCount, 1);
  assert.equal(uncertain.notMemberCount, 0);
  assert.equal(uncertain.unknownCount, 1);
  assert.equal(isTrustedCommit(uncertain.skills[1].membership), false);

  now += TIP_MAX_AGE_MS + 1;
  const recovered = await collectBeltCommitEvidence(pins, check);
  assert.equal(recovered.status, "all-members");
  assert.deepEqual(
    recovered.skills.map(({ membership }) => membership),
    [
      { status: "member", branch: BRANCH, tip: RECOVERED_TIP },
      { status: "member", branch: BRANCH, tip: RECOVERED_TIP },
    ],
  );
  assert.equal(recovered.memberCount, 2);
  assert.equal(recovered.notMemberCount, 0);
  assert.equal(recovered.unknownCount, 0);

  assert.ok(
    calls.every(
      (url) => url === repoUrl || url.startsWith(`${API}/repos/${REPOSITORY}/`),
    ),
  );
  assert.equal(calls.filter((url) => url === repoUrl).length, 5);
  assert.equal(calls.filter((url) => url === branchUrl).length, 5);
  for (const queue of responses.values()) assert.equal(queue.length, 0);
});
