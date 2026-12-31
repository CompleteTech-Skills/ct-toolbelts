import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  buildTrustReviewDateOperationFilter,
  createTrustReviewDateOperationFilterScreen,
  renderTrustReviewDateOperationFilter,
  TRUST_DATE_OPERATION_APPLY_ACTION,
  TRUST_DATE_OPERATION_REFRESH_ACTION,
  TRUST_DATE_OPERATION_SELECT_ACTION,
} from "../packages/picker/src/trust-review-date-operation-filter.ts";

const grant = (scopeId, operations, scope = "skill") => ({
  valid: true,
  scope,
  scopeId,
  setting: "one-time",
  operations,
  ...(scope === "skill" ? { itemId: scopeId, approvedVersion: "1.0.0" } : {}),
});
const saved = (
  scopeId,
  operations,
  savedAt,
  scope = "skill",
  label = scopeId,
) => ({
  grant: grant(scopeId, operations, scope),
  savedAt,
  label,
});

function stateOf(grants, organizations = []) {
  return checkTrustState({ grants, organizations });
}

function reader(initial) {
  let state = initial;
  return {
    set(next) {
      state = next;
    },
    async read() {
      return state;
    },
  };
}

test("operation filtering preserves row identity and lists every covered operation", () => {
  const state = stateOf([
    saved(
      "skill:multi",
      ["load", "download", "search"],
      "2026-01-01T00:00:00Z",
      "skill",
      "Shared",
    ),
    saved(
      "provider:multi",
      ["load", "unload"],
      "2026-01-01T00:00:00Z",
      "provider",
      "Shared",
    ),
  ]);
  const allRows = listTrust(state);
  const model = buildTrustReviewDateOperationFilter(state, {
    operation: "load",
  });

  assert.equal(model.entries.length, 2);
  for (const entry of model.entries) {
    assert.deepEqual(
      allRows.find((row) => row.key === entry.row.key),
      entry.row,
    );
    assert.deepEqual(
      entry.operations,
      entry.row.scopeId === "skill:multi"
        ? ["download", "load", "search"]
        : ["load", "unload"],
    );
  }
  const view = JSON.stringify(renderTrustReviewDateOperationFilter(model));
  assert.match(view, /operations: download, load, search/);
  assert.match(view, /operations: load, unload/);
});

test("equal timestamps are stable and invalid dates remain visible only for all operations", () => {
  const state = stateOf([
    saved("skill:z", ["load"], "2026-02-01T00:00:00Z", "skill", "Same"),
    saved("skill:a", ["load"], "2026-02-01T00:00:00Z", "skill", "Same"),
    saved("skill:invalid", ["load"], "not-a-date"),
    saved("skill:download", ["download"], "2026-02-02T00:00:00Z"),
  ]);
  const first = buildTrustReviewDateOperationFilter(state, {
    operation: "load",
  });
  const second = buildTrustReviewDateOperationFilter(state, {
    operation: "load",
  });
  assert.deepEqual(
    first.entries.map((entry) => entry.row.key),
    second.entries.map((entry) => entry.row.key),
  );
  assert.deepEqual(
    first.entries.map((entry) => entry.row.scopeId),
    ["skill:a", "skill:z", "skill:invalid"],
  );
  assert.equal(first.entries.at(-1).dateStatus, "undated");
  assert.equal(
    buildTrustReviewDateOperationFilter(state, { operation: "download" })
      .entries.length,
    1,
  );
});

test("membership rows explain why they have no chronological date or operation", () => {
  const state = stateOf([], [{ login: "acme", membership: "confirmed" }]);
  const model = buildTrustReviewDateOperationFilter(state);
  assert.equal(model.membershipEntries.length, 1);
  assert.equal(model.membershipEntries[0].dateStatus, "missing-organization");
  assert.deepEqual(model.membershipEntries[0].operations, []);
  const view = JSON.stringify(renderTrustReviewDateOperationFilter(model));
  assert.match(view, /cannot be ordered with dated approvals/i);
  assert.match(view, /membership records have no saved approval date/i);
});

test("selected records map to their source row, and refresh clears the operation filter", async () => {
  const state = stateOf([
    saved("skill:load", ["load"], "2026-01-01T00:00:00Z"),
    saved("skill:download", ["download"], "2026-01-02T00:00:00Z"),
  ]);
  const sourceRow = listTrust(state).find(
    (row) => row.scopeId === "skill:load",
  );
  const source = reader(state);
  const screen = createTrustReviewDateOperationFilterScreen(source);
  await screen.page();
  const selected = await screen.actions[TRUST_DATE_OPERATION_SELECT_ACTION]({
    key: [sourceRow.key],
  });
  assert.match(JSON.stringify(selected), /Selected record/);
  const filtered = await screen.actions[TRUST_DATE_OPERATION_APPLY_ACTION]({
    operation: ["download"],
  });
  assert.doesNotMatch(JSON.stringify(filtered), /skill:load/);
  source.set(
    stateOf([
      saved("skill:load", ["load"], "2026-01-01T00:00:00Z"),
      saved("skill:download", ["download"], "2026-01-02T00:00:00Z"),
      saved("skill:other", ["unload"], "2026-01-03T00:00:00Z"),
    ]),
  );
  const refreshed = await screen.actions[TRUST_DATE_OPERATION_REFRESH_ACTION](
    {},
  );
  assert.match(JSON.stringify(refreshed), /Active operation filter: all/);
  assert.match(JSON.stringify(refreshed), /skill:load/);
  assert.equal(
    listTrust(state).find((row) => row.key === sourceRow.key)?.key,
    sourceRow.key,
  );
});

test("Inspect selects membership rows and replaces a previously selected approval", async () => {
  const state = stateOf(
    [saved("skill:load", ["load"], "2026-01-01T00:00:00Z")],
    [{ login: "acme", membership: "confirmed" }],
  );
  const model = buildTrustReviewDateOperationFilter(state);
  const membership = model.membershipEntries[0];
  assert.ok(membership);
  const screen = createTrustReviewDateOperationFilterScreen(reader(state));
  await screen.page();

  const approval = await screen.actions[TRUST_DATE_OPERATION_SELECT_ACTION]({
    key: [model.entries[0].row.key],
  });
  assert.match(JSON.stringify(approval), /skill:load/);
  const inspected = await screen.actions[TRUST_DATE_OPERATION_SELECT_ACTION]({
    key: [membership.row.key],
  });
  const output = JSON.stringify(inspected);
  assert.match(output, /Selected record/);
  assert.match(output, /scope: organization \(acme\).*undated/);
  assert.doesNotMatch(output, /\[Selected\] skill:load/);
});
