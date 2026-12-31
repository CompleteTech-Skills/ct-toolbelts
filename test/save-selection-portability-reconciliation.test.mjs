import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { summarizeSaveSelectionPortabilityImpact } from "../packages/picker/src/save-selection-portability-impact.ts";
import { summarizeSaveSelection } from "../packages/picker/src/save-selection-review-summary.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const FP = `sha256:${"a".repeat(64)}`;
const skillRef = { kind: "skill", id: "skill:local-audit" };
const localAuditRef = { kind: "tool", id: "tool:local/audit" };
const localLookupRef = { kind: "tool", id: "tool:local/lookup" };
const addressedAuditRef = { kind: "tool", id: "tool:addressed/audit" };

function makeQuestion() {
  const tool = (server, name, address) => ({
    kind: "tool",
    server,
    ...(address ? { package: address } : {}),
    tools: [{ name, fingerprint: FP }],
  });

  return buildSaveQuestion({
    candidates: [
      {
        ref: skillRef,
        item: {
          kind: "skill",
          name: "local/audit",
          repo: "github.com/example/skills",
          path: "skills/local-audit",
          commit: "a".repeat(40),
        },
      },
      { ref: localAuditRef, item: tool("local", "audit") },
      { ref: localLookupRef, item: tool("local", "lookup") },
      {
        ref: addressedAuditRef,
        item: tool("addressed", "audit", "npm:@example/addressed@1.0.0"),
      },
    ],
    events: [
      { type: "use", item: skillRef, time: TIME, round: 1 },
      { type: "use", item: localAuditRef, time: TIME, round: 1 },
    ],
    job: "Local audit",
    takenNames: [],
  });
}

function assertReconciled(question, selected, expected) {
  const review = summarizeSaveSelection(question, selected);
  const impact = summarizeSaveSelectionPortabilityImpact(question, selected);

  assert.equal(review.selectedCount, expected.selectedCount);
  assert.equal(review.toolCount, impact.selectedToolCount);
  assert.deepEqual(review.serverGroups, expected.serverGroups);
  assert.deepEqual(review.leftOut, expected.leftOut);
  assert.deepEqual(review.included, expected.included);
  assert.equal(impact.hasAddresslessTools, expected.localTools.length > 0);
  assert.equal(
    impact.addresslessServerCount,
    expected.localTools.length > 0 ? 1 : 0,
  );
  assert.deepEqual(
    impact.addresslessServers.map(
      ({ server, tools, toolCount, explanation }) => ({
        server,
        tools,
        toolCount,
        explanation,
      }),
    ),
    expected.localTools.length === 0
      ? []
      : [
          {
            server: "local",
            tools: expected.localTools,
            toolCount: expected.localTools.length,
            explanation:
              "A recipient may need the local server already configured because this belt has no address for it.",
          },
        ],
  );
}

test("save selection and portability summaries stay aligned after checkbox edits", () => {
  const question = makeQuestion();
  const snapshot = structuredClone(question);
  const initial = [skillRef, localAuditRef];

  assert.equal(question.items[0].label, "local/audit");
  assert.equal(question.items[1].label, "local/audit");
  assertReconciled(question, undefined, {
    selectedCount: 2,
    serverGroups: [{ server: "local", toolCount: 1, tools: ["audit"] }],
    leftOut: [],
    included: [],
    localTools: ["audit"],
  });

  const edited = [skillRef, localLookupRef, addressedAuditRef];
  assertReconciled(question, edited, {
    selectedCount: 3,
    serverGroups: [
      { server: "local", toolCount: 1, tools: ["lookup"] },
      { server: "addressed", toolCount: 1, tools: ["audit"] },
    ],
    leftOut: [{ ref: localAuditRef, label: "local/audit" }],
    included: [
      { ref: localLookupRef, label: "local/lookup" },
      { ref: addressedAuditRef, label: "addressed/audit" },
    ],
    localTools: ["lookup"],
  });

  // The addressed tool has the same name as the local tool, but cannot keep
  // the local server warning alive when the last local tool is removed.
  const withoutLocal = [skillRef, addressedAuditRef];
  assertReconciled(question, withoutLocal, {
    selectedCount: 2,
    serverGroups: [{ server: "addressed", toolCount: 1, tools: ["audit"] }],
    leftOut: [{ ref: localAuditRef, label: "local/audit" }],
    included: [{ ref: addressedAuditRef, label: "addressed/audit" }],
    localTools: [],
  });

  assertReconciled(question, initial, {
    selectedCount: 2,
    serverGroups: [{ server: "local", toolCount: 1, tools: ["audit"] }],
    leftOut: [],
    included: [],
    localTools: ["audit"],
  });

  assertReconciled(question, [], {
    selectedCount: 0,
    serverGroups: [],
    leftOut: [
      { ref: skillRef, label: "local/audit" },
      { ref: localAuditRef, label: "local/audit" },
    ],
    included: [],
    localTools: [],
  });

  assert.deepEqual(question, snapshot);
  assert.deepEqual(
    question.items.map(({ checked }) => checked),
    [true, true, false, false],
  );
});
