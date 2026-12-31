import assert from "node:assert/strict";
import test from "node:test";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:question-substitution";
const SERVER_A = "alpha-tools";
const SERVER_B = "beta-tools";
const TOOL_NAME = "shared_lookup";
const ID_A = `${SERVER_A}/${TOOL_NAME}`;
const ID_B = `${SERVER_B}/${TOOL_NAME}`;
const FP_OLD = `sha256:${"a".repeat(64)}`;
const FP_CHANGED = `sha256:${"b".repeat(64)}`;
const FP_NEW = `sha256:${"c".repeat(64)}`;
const OPERATIONS = ["download", "load"];

function item(server, fingerprint) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: TOOL_NAME, fingerprint }],
  };
}

function evidence(setting, operation, itemId, approvedVersion) {
  return {
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? {
          observedVersions: [
            { itemId: ID_A, version: FP_OLD },
            { itemId: ID_B, version: FP_OLD },
          ],
        }
      : itemId === undefined
        ? {}
        : { itemId, approvedVersion }),
  };
}

function makeSide(side, setting, operation, reversed) {
  // The revision moves the changed and new member between the same two servers.
  const memberStates =
    side === "left"
      ? [
          { server: SERVER_A, state: "changed" },
          { server: SERVER_B, state: "new" },
        ]
      : [
          { server: SERVER_A, state: "new" },
          { server: SERVER_B, state: "changed" },
        ];
  const tools = memberStates.map(({ server, state }) => ({
    server,
    state,
    fingerprint: state === "changed" ? FP_CHANGED : FP_NEW,
    isNewItem: state === "new",
  }));
  const beltItems = tools.map(({ server, fingerprint }) =>
    item(server, fingerprint),
  );
  const toolFacts = tools.map(({ server, state, fingerprint, isNewItem }) => {
    const itemId = `${server}/${TOOL_NAME}`;
    const fact = {
      server,
      name: TOOL_NAME,
      fingerprint,
      isNewItem,
      scan: "passed",
    };
    if (state === "changed") {
      fact.evidence = evidence(setting, operation, itemId, FP_OLD);
    } else if (setting === "never-ask") {
      fact.evidence = evidence(setting, operation);
    }
    return fact;
  });

  if (reversed) {
    beltItems.reverse();
    toolFacts.reverse();
  }
  return {
    belt: { items: beltItems },
    evidence:
      setting === "never-ask" ? evidence(setting, operation) : undefined,
    toolFacts,
  };
}

function buildGrid(side, operation, reverse) {
  const sideInput = makeSide(side, "one-time", operation, reverse);
  const columns = Object.fromEntries(
    APPROVAL_TRANSITION_SETTINGS.map((setting) => [
      setting,
      makeSide(side, setting, operation, reverse),
    ]),
  );
  const belt = sideInput.belt;
  return {
    belt,
    columns,
    grid: compareApprovalVersionTransitions({
      belt,
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      columns,
    }),
  };
}

function questionRows(grid, setting) {
  return grid.rows
    .filter((row) => row.cells[setting].requiresHumanApproval)
    .map((row) => ({ itemId: row.itemId, name: row.name }))
    .sort((a, b) => a.itemId.localeCompare(b.itemId));
}

function assertGridMatchesDirect({ belt, columns, grid, operation }) {
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const column = columns[setting];
    const direct = decideMixedBelt({
      belt: column.belt,
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      ...(column.evidence === undefined ? {} : { evidence: column.evidence }),
      skillFacts: [],
      toolFacts: column.toolFacts,
    });
    const directById = new Map(
      direct.map((decision) => [decision.itemId, decision]),
    );
    for (const row of grid.rows) {
      const decision = directById.get(row.itemId);
      assert.ok(
        decision,
        `${setting}: direct decision exists for ${row.itemId}`,
      );
      assert.deepEqual(row.cells[setting].decision, decision);
    }
  }
  assert.equal(belt.items.length, 2);
}

test("unchanged question totals and names can hide a member substitution", async (t) => {
  for (const operation of OPERATIONS) {
    await t.test(operation, () => {
      const left = buildGrid("left", operation, false);
      const right = buildGrid("right", operation, true);

      assert.deepEqual(left.grid.missingSettings, []);
      assert.deepEqual(right.grid.missingSettings, []);
      assertGridMatchesDirect({ ...left, operation });
      assertGridMatchesDirect({ ...right, operation });

      for (const setting of APPROVAL_TRANSITION_SETTINGS) {
        const leftQuestions = questionRows(left.grid, setting);
        const rightQuestions = questionRows(right.grid, setting);
        assert.equal(leftQuestions.length, rightQuestions.length, setting);
        assert.deepEqual(
          leftQuestions.map(({ name }) => name),
          rightQuestions.map(({ name }) => name),
          `${operation}/${setting}: displayed question names remain constant`,
        );
      }

      assert.deepEqual(
        questionRows(left.grid, "one-time-plus-updates").map(
          (row) => row.itemId,
        ),
        [ID_B],
      );
      assert.deepEqual(
        questionRows(right.grid, "one-time-plus-updates").map(
          (row) => row.itemId,
        ),
        [ID_A],
      );
      assert.deepEqual(
        questionRows(left.grid, "one-time").map((row) => row.itemId),
        [ID_A, ID_B],
      );
      assert.deepEqual(questionRows(left.grid, "never-ask"), []);
    });
  }
});

test("missing or ambiguous member facts stay unresolved and failed scans pause under every setting", async (t) => {
  for (const operation of OPERATIONS) {
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      await t.test(`${operation}/${setting}`, () => {
        const belt = { items: [item(SERVER_A, FP_CHANGED)] };
        const base = {
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          skillFacts: [],
        };
        const missing = decideMixedBelt({ ...base, toolFacts: [] });
        assert.equal(missing[0].outcome, "unverified");

        const matchingFact = {
          server: SERVER_A,
          name: TOOL_NAME,
          fingerprint: FP_CHANGED,
          isNewItem: false,
          scan: "passed",
          evidence: evidence(setting, operation, ID_A, FP_OLD),
        };
        const ambiguous = decideMixedBelt({
          ...base,
          toolFacts: [matchingFact, { ...matchingFact }],
        });
        assert.equal(ambiguous[0].outcome, "unverified");

        const failed = decideMixedBelt({
          ...base,
          toolFacts: [{ ...matchingFact, scan: "failed" }],
        });
        assert.equal(failed[0].outcome, "paused");
      });
    }
  }
});
