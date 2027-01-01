import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

const belt = { scope: "belt", scopeId: "belt:writing" };
const alternatives = [
  { id: "once", setting: "one-time" },
  { id: "updates", setting: "one-time-plus-updates" },
  { id: "whole-belt", setting: "never-ask" },
];

function memberOperation(id, operation, isNewItem = false) {
  return {
    id,
    revisionId: "revision-2",
    operation,
    itemId: isNewItem ? "skill:proofread" : "skill:draft",
    currentVersion: "v2",
    isNewItem,
    scan: "passed",
  };
}

const operations = [
  memberOperation("lookup", "search"),
  memberOperation("fetch", "download"),
  memberOperation("open", "load"),
  memberOperation("remove", "unload"),
];

function matchingInput(rows, version = "v1") {
  return {
    ...belt,
    operations: rows,
    alternatives: alternatives.map(({ id, setting }) => ({
      id,
      setting,
      evidence: rows.map(
        ({ id: operationId, operation, itemId, isNewItem }) => ({
          operationId,
          evidence: {
            ...belt,
            valid: true,
            setting,
            operations: [operation],
            ...(setting === "never-ask"
              ? { observedVersions: [{ itemId: "skill:draft", version }] }
              : { itemId, ...(isNewItem ? {} : { approvedVersion: version }) }),
          },
        }),
      ),
    })),
  };
}

function snapshot(column, id) {
  return column.evidence.find((entry) => entry.operationId === id);
}

// Only the lists move. The snapshots keep their operation IDs and version facts.
function rotate(column, offset) {
  const lists = operations.map(
    ({ id }) => snapshot(column, id).evidence.operations,
  );
  for (const [index, { id }] of operations.entries()) {
    snapshot(column, id).evidence.operations =
      lists[(index + offset) % lists.length];
  }
}

function restore(input, id) {
  const { operation } = input.operations.find((row) => row.id === id);
  for (const column of input.alternatives) {
    snapshot(column, id).evidence.operations = [operation];
  }
}

// Each expected row reads across one time, one time plus updates, never ask.
const allow = "allowed";
const ask = "approval-required";
const warn = "soft-warning";
const unverified = "unverified";
const covered = [allow, allow, allow];
const questions = [ask, ask, ask];
const changed = [ask, warn, warn];
const onlyWholeBelt = [ask, ask, allow];

function checkGrid(input, phase, table) {
  const before = structuredClone(input);
  const grid = compareApprovalSettingImpact(input);
  assert.deepEqual(input, before, phase);
  assert.equal(table.length, input.operations.length, phase);
  assert.equal(grid.cells.length, alternatives.length, phase);

  const summaries = [];
  for (const [col, { id, setting }] of alternatives.entries()) {
    const cell = grid.cells[col];
    assert.equal(cell.alternativeId, id, phase);
    assert.equal(cell.setting, setting, phase);
    assert.equal(cell.results.length, table.length, phase);

    for (const [index, row] of input.operations.entries()) {
      const { id: operationId, revisionId, ...facts } = row;
      const label = `${phase} / ${id} / ${operationId}`;
      const evidence = snapshot(input.alternatives[col], operationId)?.evidence;
      const result = cell.results[index];
      assert.deepEqual(
        result,
        {
          operationId,
          revisionId,
          operation: facts.operation,
          decision: decideApproval({ ...belt, ...facts, setting, evidence }),
        },
        label,
      );
      const expected = table[index][col];
      assert.equal(result.decision.outcome, expected, label);
      assert.equal(
        result.decision.requiresHumanApproval,
        expected === ask || expected === unverified,
        label,
      );
    }

    const count = (outcome) =>
      table.filter((row) => row[col] === outcome).length;
    summaries.push({
      id,
      setting,
      questions: count(ask),
      warnings: count(warn),
      pauses: 0,
      unverified: count(unverified),
    });
  }
  assert.deepEqual(grid.summaries, summaries, phase);

  const first = table.findIndex(([a, b, c]) => a !== b || b !== c);
  if (first === -1) {
    assert.equal(grid.firstDivergence, undefined, phase);
  } else {
    const { id, revisionId, operation } = input.operations[first];
    assert.deepEqual(
      grid.firstDivergence,
      {
        operationId: id,
        revisionId,
        operation,
        outcomes: alternatives.map(({ id: alternativeId }, col) => ({
          alternativeId,
          outcome: table[first][col],
        })),
      },
      phase,
    );
  }
}

test("four operations on one revision rotate independently and recover one at a time", () => {
  const input = matchingInput(operations);
  const [once, updates, wholeBelt] = input.alternatives;
  const baseline = [covered, changed, changed, covered];
  checkGrid(input, "matching lists", baseline);

  rotate(once, 1);
  checkGrid(input, "rotate once", [
    [ask, allow, allow],
    changed,
    changed,
    [ask, allow, allow],
  ]);
  rotate(updates, 2);
  checkGrid(input, "rotate updates", [
    onlyWholeBelt,
    [ask, ask, warn],
    [ask, ask, warn],
    onlyWholeBelt,
  ]);
  // Never ask also covers download with load evidence. Rotate download to search.
  rotate(wholeBelt, 3);
  checkGrid(input, "all mismatched", [
    questions,
    questions,
    questions,
    questions,
  ]);

  restore(input, "open");
  checkGrid(input, "restore load", [questions, questions, changed, questions]);
  restore(input, "fetch");
  checkGrid(input, "restore download", [
    questions,
    changed,
    changed,
    questions,
  ]);
  restore(input, "remove");
  checkGrid(input, "restore unload", [questions, changed, changed, covered]);
  restore(input, "lookup");
  checkGrid(input, "restore search", baseline);
});

test("a single mismatch or omission blocks only that cell even at the exact version", () => {
  const input = matchingInput(operations, "v2");
  const baseline = [covered, covered, covered, covered];
  checkGrid(input, "exact versions", baseline);
  for (const [col, { id }] of alternatives.entries()) {
    for (const [row, { id: operationId }] of operations.entries()) {
      const expected = baseline.map((outcomes) => [...outcomes]);
      expected[row][col] = ask;
      const variant = structuredClone(input);
      const column = variant.alternatives[col];
      const entry = snapshot(column, operationId);
      entry.evidence.operations = [operations.at(row - 1).operation];
      checkGrid(variant, `mismatch ${id} / ${operationId}`, expected);

      delete entry.evidence;
      checkGrid(variant, `empty snapshot ${id} / ${operationId}`, expected);
      column.evidence = column.evidence.filter((other) => other !== entry);
      checkGrid(variant, `omit ${id} / ${operationId}`, expected);
    }
  }
});

test("new and changed members keep separate decisions when version history is incomplete", () => {
  const input = matchingInput([
    ...operations,
    memberOperation("new-fetch", "download", true),
    memberOperation("new-open", "load", true),
  ]);
  const [once, updates, wholeBelt] = input.alternatives;
  checkGrid(input, "changed and new members", [
    covered,
    changed,
    changed,
    covered,
    onlyWholeBelt,
    onlyWholeBelt,
  ]);

  delete snapshot(once, "fetch").evidence.approvedVersion;
  delete snapshot(updates, "open").evidence.approvedVersion;
  snapshot(wholeBelt, "open").evidence.observedVersions = [];
  const download = [unverified, warn, warn];
  const load = [ask, unverified, unverified];
  const baseline = [
    covered,
    download,
    load,
    covered,
    onlyWholeBelt,
    onlyWholeBelt,
  ];
  checkGrid(input, "incomplete history", baseline);

  for (const column of input.alternatives) {
    column.evidence.reverse();
    snapshot(column, "fetch").evidence.operations = ["unload"];
    snapshot(column, "open").evidence.operations = ["search"];
  }
  checkGrid(input, "only the new member diverges", [
    covered,
    questions,
    questions,
    covered,
    onlyWholeBelt,
    onlyWholeBelt,
  ]);
  restore(input, "open");
  checkGrid(input, "load still lacks history", [
    covered,
    questions,
    load,
    covered,
    onlyWholeBelt,
    onlyWholeBelt,
  ]);
  restore(input, "fetch");
  checkGrid(input, "download still lacks history", baseline);

  snapshot(wholeBelt, "new-open").evidence.operations = ["download"];
  checkGrid(input, "new load needs its own evidence", [
    covered,
    download,
    load,
    covered,
    onlyWholeBelt,
    questions,
  ]);
  restore(input, "new-open");
  checkGrid(input, "restore new load", baseline);
});
