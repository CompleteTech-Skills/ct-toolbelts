import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { buildApprovalReturnWarningEpisodes } from "../packages/core/src/approval-return-warning-episodes.ts";

const V1 = "0123456789abcdef0123456789abcdef01234567";
const V2 = "1123456789abcdef0123456789abcdef01234567";
const V3 = "2123456789abcdef0123456789abcdef01234567";
const V4 = "3123456789abcdef0123456789abcdef01234567";
const FP1 = `sha256:${"a".repeat(64)}`;
const FP2 = `sha256:${"b".repeat(64)}`;
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const SCOPE_ID = "belt:return-warning-test";

function grid(members, { operation = "load", missing = [] } = {}) {
  const columns = {};
  for (const setting of SETTINGS) {
    if (missing.includes(setting)) continue;
    columns[setting] = {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        operations: ["download", "load", "unload", "search"],
        ...(setting === "never-ask"
          ? {
              observedVersions: members.map((member) => ({
                itemId: member.id,
                version: member.approved,
              })),
            }
          : {}),
      },
      skillFacts: members
        .filter((member) => member.kind === "skill")
        .map((member) => ({
          repo: member.repo,
          path: member.path,
          commit: member.version,
          isNewItem: member.isNew ?? false,
          scan: "passed",
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: "belt",
                  scopeId: SCOPE_ID,
                  setting,
                  operations: ["download", "load", "unload", "search"],
                  itemId: member.id,
                  approvedVersion: member.approved,
                },
              }),
        })),
      toolFacts: members
        .filter((member) => member.kind === "tool")
        .map((member) => ({
          server: member.server,
          name: member.name,
          fingerprint: member.version,
          isNewItem: member.isNew ?? false,
          scan: "passed",
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: "belt",
                  scopeId: SCOPE_ID,
                  setting,
                  operations: ["download", "load", "unload", "search"],
                  itemId: member.id,
                  approvedVersion: member.approved,
                },
              }),
        })),
    };
  }
  return compareApprovalVersionTransitions({
    belt: {
      items: members.map((member) =>
        member.kind === "skill"
          ? {
              kind: "skill",
              repo: member.repo,
              path: member.path,
              name: member.name,
              commit: member.version,
            }
          : {
              kind: "tool",
              server: member.server,
              tools: [{ name: member.name, fingerprint: member.version }],
            },
      ),
    },
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    columns,
  });
}

const skill = (version, extra = {}) => ({
  kind: "skill",
  repo: "github.com/acme/skills",
  path: "pin",
  name: "pin",
  id: "github.com/acme/skills/pin",
  version,
  approved: V1,
  ...extra,
});
const tool = (server, version) => ({
  kind: "tool",
  server,
  name: "shared_name",
  id: `${server}/shared_name`,
  version,
  approved: FP1,
});
const diff = (before, after, options) =>
  compareApprovalRevisionQuestions({
    before: grid(before, options),
    after: grid(after, options),
  });
const build = (diffs) => buildApprovalReturnWarningEpisodes({ diffs });
const warnings = (result, setting = "one-time-plus-updates") =>
  result.episodes.filter((episode) => episode.setting === setting);

test("keeps rollback and later update episodes separate even with matching endpoints", () => {
  const result = build([
    diff([skill(V1)], [skill(V2)]),
    diff([skill(V2)], [skill(V1)]),
    diff([skill(V1)], [skill(V2)]),
  ]);
  const episodes = warnings(result);
  assert.equal(episodes.length, 2);
  assert.deepEqual(
    episodes.map((episode) => episode.stepIndices),
    [[0], [2]],
  );
  assert.deepEqual(
    episodes.map((episode) => [episode.startVersion, episode.endVersion]),
    [
      [V1, V2],
      [V1, V2],
    ],
  );
  assert.equal(episodes[0].nextStep, "warning-ended");
  assert.equal(episodes[1].nextStep, "sequence-ended");
  assert.equal(Object.isFrozen(result.episodes), true);
});

test("groups consecutive warning steps and reports a following question", () => {
  const result = build([
    diff([skill(V1)], [skill(V2)]),
    diff([skill(V2)], [skill(V3)]),
    diff([skill(V3)], [skill(V4, { isNew: true })]),
  ]);
  const episode = warnings(result)[0];
  assert.ok(episode);
  assert.deepEqual(episode.stepIndices, [0, 1]);
  assert.equal(episode.nextStep, "requires-question");
  assert.equal(episode.nextStepIndex, 2);
});

test("keeps same-named tools from different servers separate", () => {
  const result = build([
    diff(
      [tool("server-a", FP1), tool("server-b", FP1)],
      [tool("server-a", FP2), tool("server-b", FP2)],
    ),
  ]);
  assert.deepEqual(
    warnings(result)
      .map((episode) => episode.itemId)
      .sort(),
    ["server-a/shared_name", "server-b/shared_name"],
  );
});

test("ends an episode when evidence becomes unavailable", () => {
  const result = build([
    diff([skill(V1)], [skill(V2)]),
    diff([skill(V2)], [skill(V2)], { missing: ["one-time-plus-updates"] }),
  ]);
  const episode = warnings(result)[0];
  assert.ok(episode);
  assert.equal(episode.nextStep, "lost-evidence");
  assert.equal(episode.nextStepIndex, 1);
});

test("ends an episode when the member is removed", () => {
  const result = build([diff([skill(V1)], [skill(V2)]), diff([skill(V2)], [])]);
  assert.equal(warnings(result)[0].nextStep, "member-removed");
});

test("rejects incompatible operations", () => {
  const first = diff([skill(V1)], [skill(V2)]);
  const second = compareApprovalRevisionQuestions({
    before: grid([skill(V2)], { operation: "unload" }),
    after: grid([skill(V1)], { operation: "unload" }),
  });
  assert.throws(() => build([first, second]), /different operations/);
});
