import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  createTrustRemovalScreen,
  trustRemovalView,
  TRUST_CANCEL_ACTION,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const grant = (scopeId) => ({
  valid: true,
  scope: scopeId.split(":", 1)[0],
  scopeId,
  setting: "one-time",
  operations: ["load"],
  itemId: scopeId,
  approvedVersion: "v1",
});

const initial = {
  grants: [
    { grant: grant("skill:alpha"), label: "Helper", savedAt: "2026-12-30" },
    { grant: grant("provider:alpha"), label: "Helper", savedAt: "2026-12-30" },
  ],
  organizations: [],
};

function elements(nodes, result = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    result.push(node);
    elements(node.children, result);
  }
  return result;
}

test("trust removal remains keyboard reachable and announces each outcome", async () => {
  let state = checkTrustState(initial);
  let failWrite = false;
  const store = {
    async read() {
      return state;
    },
    async update(change) {
      if (failWrite) throw new Error("synthetic write failure");
      state = checkTrustState(change(state));
      return state;
    },
  };
  const screen = createTrustRemovalScreen(store);
  const firstView = trustRemovalView(listTrust(state));
  assert.deepEqual(accessibilityProblems(firstView), []);

  const controls = elements(firstView.body).filter(
    (node) => node.tag === "button",
  );
  const removeControls = controls.filter((node) =>
    String(node.attrs["aria-label"] ?? "").startsWith("Remove Helper —"),
  );
  assert.equal(removeControls.length, 2);
  assert.notEqual(
    removeControls[0].attrs["aria-label"],
    removeControls[1].attrs["aria-label"],
  );
  for (const control of removeControls) {
    assert.equal(control.children.join(""), "Remove");
    assert.match(
      String(control.attrs["aria-label"]),
      /scope: (skill|provider)/,
    );
  }

  const refreshed = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.equal(refreshed.announcement, "List refreshed.");
  assert.match(refreshed.main, /Helper — scope: skill/);
  assert.deepEqual(
    accessibilityProblems(
      trustRemovalView(listTrust(state), "List refreshed."),
    ),
    [],
  );

  const cancelled = await screen.actions[TRUST_CANCEL_ACTION]({});
  assert.equal(cancelled.announcement, "No changes made.");
  assert.match(cancelled.main, /No changes made\./);

  failWrite = true;
  const failed = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [listTrust(state)[0].key],
  });
  assert.match(failed.announcement, /Could not save the change/);
  assert.match(failed.main, /Helper — scope: skill/);
  assert.deepEqual(
    accessibilityProblems(
      trustRemovalView(listTrust(state), failed.announcement, true),
    ),
    [],
  );

  failWrite = false;
  const [row] = listTrust(state);
  const removed = await screen.actions[TRUST_REMOVE_ACTION]({ key: [row.key] });
  assert.match(removed.announcement ?? "", /Removed Helper — scope: skill/);
  assert.match(removed.main, /Helper — scope: provider/);
  assert.equal(
    (removed.main.match(/aria-label="Remove Helper/g) ?? []).length,
    1,
  );
  assert.match(removed.main, /aria-label="Remove Helper — scope: provider/);
  assert.deepEqual(
    accessibilityProblems(
      trustRemovalView(listTrust(state), removed.announcement),
    ),
    [],
  );

  const remaining = listTrust(state)[0];
  const finalRemoval = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [remaining.key],
  });
  assert.match(
    finalRemoval.announcement ?? "",
    /Removed Helper — scope: provider/,
  );
  assert.match(finalRemoval.main, /No saved approvals\./);
  assert.match(finalRemoval.main, /name="action" value="trust-refresh"/);
  assert.match(finalRemoval.main, /name="action" value="trust-cancel"/);
  assert.deepEqual(
    accessibilityProblems(
      trustRemovalView(listTrust(state), finalRemoval.announcement),
    ),
    [],
  );
  assert.equal(listTrust(state).length, 0);
});

test("refresh and cancel do not modify synthetic settings", async () => {
  let updates = 0;
  const screen = createTrustRemovalScreen({
    async read() {
      return checkTrustState(initial);
    },
    async update(change) {
      updates += 1;
      return change(emptyTrustState());
    },
  });
  await screen.actions[TRUST_REFRESH_ACTION]({});
  await screen.actions[TRUST_CANCEL_ACTION]({});
  assert.equal(updates, 0);
});
