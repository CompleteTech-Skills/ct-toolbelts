import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPOSITORY = "example-org/history";
const BRANCH = "main";
const OLD_REVISION = "a".repeat(40);
const FOLDER_REVISION = "b".repeat(40);
const FIRST_TIP = "c".repeat(40);
const ADVANCED_TIP = "d".repeat(40);
const MISSING_REVISION = "e".repeat(40);
const OTHER_HISTORY_COMMIT = "f".repeat(40);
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

function membershipSummary(evidence) {
  return evidence.skills.map(({ path, fullCommit, membership }) => ({
    path,
    fullCommit,
    membership,
    trusted: isTrustedCommit(membership),
  }));
}

test("membership evidence follows an advancing default branch and replaced history", async () => {
  let now = 1_000;
  let history = {
    tip: FIRST_TIP,
    reachable: new Set([OLD_REVISION, FOLDER_REVISION, FIRST_TIP]),
  };
  const calls = [];

  async function fetch(url, options) {
    const href = String(url);
    calls.push({ href, options });

    if (href === `${API}/repos/${REPOSITORY}`) {
      return jsonResponse(200, {
        full_name: REPOSITORY,
        default_branch: BRANCH,
      });
    }
    if (href === `${API}/repos/${REPOSITORY}/branches/${BRANCH}`) {
      return jsonResponse(200, { commit: { sha: history.tip } });
    }

    const comparePrefix = `${API}/repos/${REPOSITORY}/compare/`;
    if (href.startsWith(comparePrefix) && href.endsWith("?per_page=1")) {
      const comparison = href.slice(
        comparePrefix.length,
        -"?per_page=1".length,
      );
      const [commit, tip] = comparison.split("...");
      assert.equal(tip, history.tip);
      if (!history.reachable.has(commit)) {
        if (commit === OLD_REVISION && history.tip === ADVANCED_TIP) {
          return jsonResponse(200, {
            status: "diverged",
            ahead_by: 2,
            behind_by: 1,
            merge_base_commit: { sha: FOLDER_REVISION },
          });
        }
        return jsonResponse(404, {});
      }
      if (commit === tip) {
        throw new Error("The helper should not compare a tip with itself");
      }
      if (history.reachable.has(commit)) {
        return jsonResponse(200, {
          status: "ahead",
          ahead_by: 1,
          behind_by: 0,
          merge_base_commit: { sha: commit },
        });
      }
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  const check = createMembershipCheck({
    fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });
  const items = [
    skill("old-folder-pin", "skills/old-folder", OLD_REVISION),
    skill("separate-folder-pin", "skills/separate-folder", FOLDER_REVISION),
  ];

  const initial = await collectBeltCommitEvidence(items, check);
  assert.equal(initial.status, "all-members");
  assert.deepEqual(membershipSummary(initial), [
    {
      path: "skills/old-folder",
      fullCommit: OLD_REVISION,
      membership: { status: "member", branch: BRANCH, tip: FIRST_TIP },
      trusted: true,
    },
    {
      path: "skills/separate-folder",
      fullCommit: FOLDER_REVISION,
      membership: { status: "member", branch: BRANCH, tip: FIRST_TIP },
      trusted: true,
    },
  ]);

  now += TIP_MAX_AGE_MS + 1;
  history = {
    tip: ADVANCED_TIP,
    reachable: new Set([
      OLD_REVISION,
      FOLDER_REVISION,
      FIRST_TIP,
      ADVANCED_TIP,
    ]),
  };
  const advanced = await collectBeltCommitEvidence(items, check);
  assert.equal(advanced.status, "all-members");
  assert.deepEqual(
    membershipSummary(advanced).map(({ path, membership, trusted }) => ({
      path,
      membership,
      trusted,
    })),
    [
      {
        path: "skills/old-folder",
        membership: { status: "member", branch: BRANCH, tip: ADVANCED_TIP },
        trusted: true,
      },
      {
        path: "skills/separate-folder",
        membership: { status: "member", branch: BRANCH, tip: ADVANCED_TIP },
        trusted: true,
      },
    ],
  );

  now += TIP_MAX_AGE_MS + 1;
  history = {
    tip: ADVANCED_TIP,
    reachable: new Set([FOLDER_REVISION, ADVANCED_TIP, OTHER_HISTORY_COMMIT]),
  };
  const replacementItems = [
    ...items,
    skill("missing-history-pin", "skills/missing-history", MISSING_REVISION),
  ];
  const replaced = await collectBeltCommitEvidence(replacementItems, check);
  assert.equal(replaced.status, "has-not-member");
  assert.deepEqual(membershipSummary(replaced), [
    {
      path: "skills/old-folder",
      fullCommit: OLD_REVISION,
      membership: {
        status: "not-member",
        branch: BRANCH,
        tip: ADVANCED_TIP,
      },
      trusted: false,
    },
    {
      path: "skills/separate-folder",
      fullCommit: FOLDER_REVISION,
      membership: {
        status: "member",
        branch: BRANCH,
        tip: ADVANCED_TIP,
      },
      trusted: true,
    },
    {
      path: "skills/missing-history",
      fullCommit: MISSING_REVISION,
      membership: { status: "unknown", reason: "not-found" },
      trusted: false,
    },
  ]);
  assert.equal(replaced.unknownCount, 1);
  assert.equal(replaced.notMemberCount, 1);
  assert.ok(calls.every(({ options }) => options.redirect === "manual"));
});
