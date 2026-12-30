import assert from "node:assert/strict";
import test from "node:test";
import { listTrust } from "../packages/core/src/trust-settings.ts";
import { createPiTrustRemovalReview } from "../packages/adapters/pi/src/pi-trust-removal-review.ts";

const saved = (scope, scopeId, label, operations = ["load"]) => ({
  grant: {
    valid: true,
    scope,
    scopeId,
    setting: "one-time-plus-updates",
    operations,
    itemId: scopeId,
    approvedVersion: "v1",
    observedVersions: [{ itemId: scopeId, version: "v1" }],
  },
  label,
  savedAt: "2026-12-30T10:00:00.000Z",
});

function rows() {
  return listTrust({
    grants: [
      saved("skill", "skill:first", "Same label", ["load", "unload"]),
      saved("provider", "provider:first", "Same label", ["search", "download"]),
    ],
    organizations: [{ login: "marked-org", membership: "confirmed" }],
  });
}

function moveGroup(keyboard, direction = 1) {
  if (direction < 0) keyboard.handleInput("\x1b[A");
  keyboard.handleInput("\r");
}

function selectFocusedRow(keyboard, fromQuery = false) {
  if (fromQuery) keyboard.handleInput("\t");
  else {
    keyboard.handleInput("\x1b[Z");
    keyboard.handleInput("\x1b[B");
  }
  keyboard.handleInput(" ");
}

function propose(keyboard, downCount = 2) {
  keyboard.handleInput("\t");
  for (let i = 0; i < downCount; i++) keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\r");
  keyboard.handleInput("\r");
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("moves across groups, expands exact row details, and proposes only after confirmed selection", async () => {
  const proposals = [];
  const keyboard = createPiTrustRemovalReview(rows(), (proposal) =>
    proposals.push(proposal),
  );
  assert.equal(keyboard.view().group, "approval");
  assert.equal(keyboard.view().rows[0].text, "Same label");
  selectFocusedRow(keyboard, true);
  assert.match(keyboard.view().rows[0].detail, /scope: skill/);
  assert.match(keyboard.view().rows[0].detail, /operations: load, unload/);

  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\r");
  assert.equal(keyboard.view().group, "provider");
  assert.equal(keyboard.view().rows[0].text, "Same label");
  selectFocusedRow(keyboard);
  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\r");
  keyboard.handleInput("\r");
  await tick();
  assert.deepEqual(proposals, [{ type: "remove", key: rows()[1].key }]);
  assert.equal(keyboard.view().rows.length, 1);
});

test("empty groups are navigable and a refreshed snapshot clears a disappearing selection", () => {
  const proposals = [];
  const keyboard = createPiTrustRemovalReview(rows(), (proposal) =>
    proposals.push(proposal),
  );
  keyboard.handleInput("\t");
  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\r");
  assert.equal(keyboard.view().group, "provider");
  moveGroup(keyboard);
  assert.equal(keyboard.view().group, "source");
  assert.deepEqual(keyboard.view().rows, []);
  moveGroup(keyboard, -1);
  assert.equal(keyboard.view().group, "provider");
  selectFocusedRow(keyboard);
  const selected = keyboard.view().selectedKey;
  assert.equal(selected, rows()[1].key);
  keyboard.refresh(rows().filter((row) => row.key !== selected));
  assert.equal(keyboard.view().selectedKey, null);
  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\r");
  assert.equal(proposals.length, 0);
});

test("cancelled proposal and simulated caller failure leave the supplied snapshot unchanged", async () => {
  const proposals = [];
  const initial = rows();
  const keyboard = createPiTrustRemovalReview(initial, (proposal) =>
    proposals.push(proposal),
  );
  selectFocusedRow(keyboard, true);
  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput("\r");
  keyboard.handleInput("\x1b");
  assert.equal(proposals.length, 0);
  assert.equal(keyboard.view().selectedKey, initial[0].key);
  assert.equal(keyboard.view().rows.length, 1);

  keyboard.handleInput("\r");
  keyboard.handleInput("\r");
  await tick();
  assert.equal(proposals.length, 1);
  assert.equal(keyboard.view().rows.length, 1);
  assert.equal(keyboard.view().rows[0].text, "Same label");
  keyboard.refresh(initial);
  assert.equal(keyboard.view().rows.length, 1);
  assert.equal(keyboard.view().selectedKey, initial[0].key);
});
