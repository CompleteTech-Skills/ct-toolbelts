import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { buildApprovalQuestionReturnHistory } from "../packages/core/src/approval-question-return-history.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:chain-test";
const V1 = "0123456789abcdef0123456789abcdef01234567";
const V2 = "1123456789abcdef0123456789abcdef01234567";
const V3 = "2123456789abcdef0123456789abcdef01234567";
const F1 = `sha256:${"a".repeat(64)}`;
const F2 = `sha256:${"b".repeat(64)}`;

function revision({ skills = [], tools = [], omitSettings = [], paused = [] }) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    if (omitSettings.includes(setting)) continue;
    columns[setting] = {
      evidence: {
        valid: true,
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        operations: ["load"],
        ...(setting === "never-ask"
          ? {
              observedVersions: [
                ...skills.map(({ path, version }) => ({
                  itemId: `github.com/acme/skills/${path}`,
                  version: version ?? V1,
                })),
                ...tools.map(({ server, name, version }) => ({
                  itemId: `${server}/${name}`,
                  version: version ?? F1,
                })),
              ],
            }
          : {}),
      },
      skillFacts: skills.map(({ path, version, approved = V1 }) => ({
        repo: "github.com/acme/skills",
        path,
        commit: version,
        isNewItem: false,
        scan: paused.includes(path) ? "failed" : "passed",
        evidence: {
          valid: true,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          operations: ["load"],
          itemId: `github.com/acme/skills/${path}`,
          approvedVersion: approved,
        },
      })),
      toolFacts: tools.map(({ server, name, version, approved = F1 }) => ({
        server,
        name,
        fingerprint: version,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          operations: ["load"],
          itemId: `${server}/${name}`,
          approvedVersion: approved,
        },
      })),
    };
  }
  return compareApprovalVersionTransitions({
    belt: {
      items: [
        ...skills.map(({ path, version }) => ({
          kind: "skill",
          repo: "github.com/acme/skills",
          path,
          name: path,
          commit: version,
        })),
        ...tools.map(({ server, name, version }) => ({
          kind: "tool",
          server,
          tools: [{ name, fingerprint: version }],
        })),
      ],
    },
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns,
  });
}

function diff(before, after) {
  return compareApprovalRevisionQuestions({ before, after });
}

function member(history, itemId) {
  const found = history.members.find((item) => item.itemId === itemId);
  assert.ok(found, `expected ${itemId}`);
  return found;
}

test("breaks a skipped skill revision while preserving a valid tool history", () => {
  const revisions = [
    revision({
      skills: [{ path: "gap", version: V2 }],
      tools: [{ server: "srv", name: "steady", version: F2 }],
    }),
    revision({ skills: [{ path: "gap", version: V1 }] }),
    revision({ skills: [{ path: "gap", version: V3 }] }),
    revision({
      skills: [{ path: "gap", version: V2 }],
      tools: [{ server: "srv", name: "steady", version: F2 }],
    }),
  ];
  // The skill's second diff starts at V3 although the first ended at V1.
  // The tool is removed, remains absent, then returns across matching joins.
  const history = buildApprovalQuestionReturnHistory({
    diffs: [diff(revisions[0], revisions[1]), diff(revisions[2], revisions[3])],
  });
  const gap = member(history, "github.com/acme/skills/gap").settings[
    "one-time"
  ];
  const steady = member(history, "srv/steady").settings["one-time"];
  assert.equal(gap.returnedAfterRemoval, false);
  assert.equal(gap.classification, "disappeared");
  assert.equal(steady.classification, "returned-after-removal");
  assert.equal(steady.returnEvents[0].gapSteps, 1);
});

test("keeps rollback, row reorder, missing settings, and paused outcomes visible", () => {
  const rev1 = revision({
    skills: [
      { path: "rollback", version: V2 },
      { path: "paused", version: V2, approved: V2 },
    ],
    tools: [{ server: "srv", name: "tool", version: F2 }],
    paused: ["paused"],
  });
  const rev2 = revision({
    skills: [{ path: "rollback", version: V1 }],
    tools: [{ server: "srv", name: "tool", version: F1 }],
  });
  const rev3 = revision({
    skills: [
      { path: "paused", version: V2, approved: V2 },
      { path: "rollback", version: V2 },
    ],
    tools: [{ server: "srv", name: "tool", version: F2 }],
    paused: ["paused"],
  });
  const rev4 = revision({
    skills: [{ path: "rollback", version: V2 }],
    tools: [{ server: "srv", name: "tool", version: F2 }],
  });
  const history = buildApprovalQuestionReturnHistory({
    diffs: [diff(rev1, rev2), diff(rev2, rev3), diff(rev3, rev4)],
  });

  const rollback = member(history, "github.com/acme/skills/rollback").settings[
    "one-time"
  ];
  assert.equal(rollback.returnedAfterRemoval, true);
  assert.equal(rollback.returnEvents.length, 1);
  assert.equal(
    member(history, "github.com/acme/skills/paused").settings["one-time"]
      .everPaused,
    true,
  );
  assert.equal(history.summary.anyPausedOutcome, true);
  const tool = member(history, "srv/tool").settings["one-time"];
  assert.equal(tool.returnedAfterRemoval, true);
  assert.equal(tool.hasUnavailableStep, false);
  assert.equal(history.members.length, 3);
});

test("a missing setting in the gap prevents an invented return", () => {
  const before = revision({ skills: [{ path: "missing", version: V2 }] });
  const absent = revision({ skills: [], omitSettings: ["one-time"] });
  const after = revision({ skills: [{ path: "missing", version: V2 }] });
  const history = buildApprovalQuestionReturnHistory({
    diffs: [diff(before, absent), diff(absent, after)],
  });
  const result = member(history, "github.com/acme/skills/missing").settings[
    "one-time"
  ];
  assert.equal(result.returnedAfterRemoval, false);
  assert.deepEqual(result.returnEvents, []);
  assert.equal(result.blockedReturnByUnavailable, true);
});
