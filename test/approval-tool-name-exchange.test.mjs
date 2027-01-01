import assert from "node:assert/strict";
import test from "node:test";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const SCOPE_ID = "belt:tool-name-exchange";
const SERVER = "alpha-tools";
const OTHER_SERVER = "beta-tools";
const TOOL_A = "read_record";
const TOOL_B = "write_record";
const THIRD_TOOL = "read_record";
const ID_A = `${SERVER}/${TOOL_A}`;
const ID_B = `${SERVER}/${TOOL_B}`;
const ID_THIRD = `${OTHER_SERVER}/${THIRD_TOOL}`;
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const FP_NEW = `sha256:${"d".repeat(64)}`;
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["download", "load"];

function approvalEvidence(setting, operation, versions) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? {
          observedVersions: Object.entries(versions).map(
            ([itemId, version]) => ({
              itemId,
              version,
            }),
          ),
        }
      : {}),
  };
}

function makeInput({ setting, operation, reversed = false, missing = false }) {
  const beltTools = [
    { server: SERVER, name: TOOL_A, fingerprint: FP_B },
    { server: SERVER, name: TOOL_B, fingerprint: FP_A },
    { server: SERVER, name: "list_records", fingerprint: FP_C },
    { server: OTHER_SERVER, name: THIRD_TOOL, fingerprint: FP_C },
  ];
  const previousVersions = {
    [ID_A]: FP_A,
    [ID_B]: FP_B,
    [`${SERVER}/list_records`]: FP_C,
    [ID_THIRD]: FP_C,
  };
  const facts = beltTools.map((tool) => ({
    server: tool.server,
    name: tool.name,
    isNewItem: false,
    scan: "passed",
    ...(missing
      ? {}
      : {
          evidence:
            setting === "never-ask"
              ? approvalEvidence(setting, operation, previousVersions)
              : {
                  valid: true,
                  scope: "belt",
                  scopeId: SCOPE_ID,
                  setting,
                  operations: [operation],
                  itemId: `${tool.server}/${tool.name}`,
                  approvedVersion:
                    previousVersions[`${tool.server}/${tool.name}`],
                },
        }),
  }));
  if (reversed) {
    beltTools.reverse();
    facts.reverse();
  }
  return {
    belt: {
      items: beltTools.map((tool) => ({
        kind: "tool",
        server: tool.server,
        package: `npm:@example/${tool.server}@1.0.0`,
        tools: [{ name: tool.name, fingerprint: tool.fingerprint }],
      })),
    },
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    toolFacts: facts,
  };
}

function outcomes(input) {
  return Object.fromEntries(
    decideNamedTools(input).map((decision) => [
      decision.itemId,
      decision.outcome,
    ]),
  );
}

test("fingerprint exchanges follow each named tool history in either input order", async (t) => {
  for (const operation of OPERATIONS) {
    for (const setting of SETTINGS) {
      await t.test(`${operation}/${setting}`, () => {
        const expected = {
          [ID_A]: setting === "one-time" ? "approval-required" : "soft-warning",
          [ID_B]: setting === "one-time" ? "approval-required" : "soft-warning",
          [`${SERVER}/list_records`]: "allowed",
          [ID_THIRD]: "allowed",
        };
        if (setting === "never-ask") {
          expected[ID_A] = "soft-warning";
          expected[ID_B] = "soft-warning";
        }

        for (const reversed of [false, true]) {
          const input = makeInput({ setting, operation, reversed });
          assert.deepEqual(outcomes(input), expected);
          assert.notEqual(
            toolEntryId(SERVER, TOOL_A),
            toolEntryId(OTHER_SERVER, TOOL_A),
          );
        }
      });
    }
  }
});

test("never-ask covers a new named member on download and load", async (t) => {
  for (const operation of OPERATIONS) {
    await t.test(operation, () => {
      const input = makeInput({ setting: "never-ask", operation });
      input.belt.items[0].tools.push({
        name: "new_record",
        fingerprint: FP_NEW,
      });
      input.toolFacts.push({
        server: input.belt.items[0].server,
        name: "new_record",
        isNewItem: true,
        scan: "passed",
        evidence: approvalEvidence("never-ask", operation, {
          [ID_A]: FP_A,
          [ID_B]: FP_B,
          [`${SERVER}/list_records`]: FP_C,
          [ID_THIRD]: FP_C,
        }),
      });
      assert.equal(outcomes(input)[`${SERVER}/new_record`], "allowed");
      assert.deepEqual(
        outcomes({
          ...input,
          belt: { items: [...input.belt.items].reverse() },
          toolFacts: [...input.toolFacts].reverse(),
        }),
        outcomes(input),
      );
    });
  }
});

test("absent evidence and absent facts never grant permission", () => {
  for (const operation of OPERATIONS) {
    const noEvidence = makeInput({
      setting: "never-ask",
      operation,
      missing: true,
    });
    assert.equal(outcomes(noEvidence)[ID_A], "approval-required");
    const noFacts = { ...noEvidence, toolFacts: [] };
    assert.equal(outcomes(noFacts)[ID_A], "unverified");
  }
});
