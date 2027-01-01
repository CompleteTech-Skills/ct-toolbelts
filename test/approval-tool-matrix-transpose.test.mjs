import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const SERVERS = Object.freeze(["alpha", "beta"]);
const NAMES = Object.freeze(["alpha", "beta"]);
const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const SCOPE_ID = "belt:transpose-grid";
const fp = (tag) => `sha256:${tag.repeat(64)}`;

const CELLS = Object.freeze(
  SERVERS.flatMap((server, row) =>
    NAMES.map((name, column) => {
      const itemId = `${server}/${name}`;
      const tag = String.fromCharCode(97 + row * NAMES.length + column);
      return Object.freeze({
        server,
        name,
        itemId,
        currentVersion: fp(tag),
        approvedVersion: fp(tag.toUpperCase()),
        // The diagonal and its transpose have different, independently tracked histories.
        isNewItem: row === 0 && column === 1,
      });
    }),
  ),
);

function evidenceFor(setting, cell) {
  return Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: OPERATIONS,
    ...(setting === "never-ask"
      ? {
          observedVersions: Object.freeze(
            CELLS.map((observed) =>
              Object.freeze({
                itemId: observed.itemId,
                version: observed.approvedVersion,
              }),
            ),
          ),
        }
      : {
          itemId: cell.itemId,
          approvedVersion: cell.approvedVersion,
        }),
  });
}

function matrixInput({ operation, setting, missingIndex, failedIndex }) {
  const toolFacts = CELLS.flatMap((cell, index) => {
    if (index === missingIndex) return [];
    return [
      Object.freeze({
        server: cell.server,
        name: cell.name,
        isNewItem: cell.isNewItem,
        scan: index === failedIndex ? "failed" : "passed",
        evidence: evidenceFor(setting, cell),
      }),
    ];
  });
  return {
    belt: {
      items: SERVERS.map((server) => ({
        kind: "tool",
        server,
        tools: NAMES.map((name) => {
          const cell = CELLS.find(
            (candidate) =>
              candidate.server === server && candidate.name === name,
          );
          return { name, fingerprint: cell.currentVersion };
        }),
      })),
    },
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    toolFacts,
  };
}

function independentDecision({ operation, setting, cell, missing, failed }) {
  const evidence = evidenceFor(setting, cell);
  if (missing && operation !== "search") {
    return {
      outcome: "unverified",
      requiresHumanApproval: true,
    };
  }
  const facts = {
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    itemId: cell.itemId,
    currentVersion: cell.currentVersion,
    ...(operation === "search"
      ? {}
      : { isNewItem: cell.isNewItem, scan: failed ? "failed" : "passed" }),
    ...(!missing ? { evidence } : {}),
  };
  return decideApproval(facts);
}

function assertGridMatches({ operation, setting, missingIndex, failedIndex }) {
  const decisions = decideNamedTools(
    matrixInput({ operation, setting, missingIndex, failedIndex }),
  );
  assert.equal(decisions.length, CELLS.length);
  const byOrderedPair = new Map(
    decisions.map((decision) => [
      JSON.stringify([decision.server, decision.name]),
      decision,
    ]),
  );
  assert.equal(byOrderedPair.size, CELLS.length);

  for (let index = 0; index < CELLS.length; index += 1) {
    const cell = CELLS[index];
    const decision = byOrderedPair.get(
      JSON.stringify([cell.server, cell.name]),
    );
    assert.ok(decision, `missing ordered pair ${cell.server}/${cell.name}`);
    assert.equal(decision.itemId, cell.itemId);
    assert.equal(decision.fingerprint, cell.currentVersion);
    const expected = independentDecision({
      operation,
      setting,
      cell,
      missing: index === missingIndex,
      failed: index === failedIndex,
    });
    assert.equal(decision.outcome, expected.outcome, cell.itemId);
    assert.equal(
      decision.requiresHumanApproval,
      expected.requiresHumanApproval,
      cell.itemId,
    );
  }
}

test("named tool decisions preserve ordered identities and single-item outcomes across a transposed grid", async (t) => {
  assert.equal(CELLS.length, 4);
  assert.notEqual("alpha/beta", "beta/alpha");
  assert.notEqual(
    CELLS.find((cell) => cell.itemId === "alpha/beta").approvedVersion,
    CELLS.find((cell) => cell.itemId === "beta/alpha").approvedVersion,
  );

  for (const setting of SETTINGS) {
    await t.test(`${setting}: complete grid`, async (st) => {
      for (const operation of OPERATIONS) {
        await st.test(operation, () => {
          assertGridMatches({ operation, setting });
        });
      }
    });

    await t.test(`${setting}: rotate missing facts`, async (st) => {
      for (
        let missingIndex = 0;
        missingIndex < CELLS.length;
        missingIndex += 1
      ) {
        await st.test(CELLS[missingIndex].itemId, async (mt) => {
          for (const operation of OPERATIONS) {
            await mt.test(operation, () => {
              assertGridMatches({ operation, setting, missingIndex });
            });
          }
        });
      }
    });

    for (const operation of ["download", "load"]) {
      await t.test(
        `${setting}: ${operation} pauses each rotated failed status`,
        async (st) => {
          for (
            let failedIndex = 0;
            failedIndex < CELLS.length;
            failedIndex += 1
          ) {
            await st.test(CELLS[failedIndex].itemId, () => {
              assertGridMatches({ operation, setting, failedIndex });
              const failed = decideNamedTools(
                matrixInput({ operation, setting, failedIndex }),
              ).find(
                (decision) => decision.itemId === CELLS[failedIndex].itemId,
              );
              assert.equal(failed.outcome, "paused");
              assert.equal(failed.requiresHumanApproval, true);
            });
          }
        },
      );
    }
  }

  const update = CELLS.find((cell) => !cell.isNewItem);
  const addition = CELLS.find((cell) => cell.isNewItem);
  for (const setting of SETTINGS) {
    const outcomes = [update, addition].map(
      (cell) =>
        decideNamedTools(matrixInput({ operation: "load", setting })).find(
          (decision) => decision.itemId === cell.itemId,
        ).outcome,
    );
    assert.deepEqual(
      outcomes,
      setting === "one-time"
        ? ["approval-required", "approval-required"]
        : setting === "one-time-plus-updates"
          ? ["soft-warning", "approval-required"]
          : ["soft-warning", "allowed"],
      `${setting} distinguishes updates from additions`,
    );
  }
});
