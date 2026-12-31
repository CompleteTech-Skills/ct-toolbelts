import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const longVersion = `release-${"x".repeat(280)}`;

function saved(observedVersions) {
  return {
    grant: {
      valid: true,
      scope: "belt",
      scopeId: "belt:shared",
      setting: "never-ask",
      operations: ["load"],
      observedVersions,
    },
    label: "Shared belt approval",
    savedAt: "2026-12-30T00:00:00Z",
  };
}

function inMemoryStore(initial) {
  let state = checkTrustState(initial);
  return {
    async read() {
      return state;
    },
    async update(change) {
      state = checkTrustState(change(state));
      return state;
    },
  };
}

test("shows accessible observed item versions and refreshes details after exact-row removal", async () => {
  const alphaHistory = [
    { itemId: "skill:zeta", version: longVersion },
    { itemId: "skill:alpha", version: "commit-alpha" },
  ];
  const betaHistory = [
    { itemId: "skill:beta", version: "commit-beta" },
    { itemId: "skill:gamma", version: "commit-gamma" },
  ];
  const initial = {
    grants: [saved(alphaHistory), saved(betaHistory), saved([])],
    organizations: [],
  };
  const store = inMemoryStore(initial);
  const screen = createTrustRemovalScreen(store);

  const before = await screen.page();
  assert.equal(
    (before.match(/aria-label="Observed item versions/g) ?? []).length,
    3,
  );
  assert.match(before, /Observed item versions \(2\):/);
  assert.match(before, /skill:alpha — version: commit-alpha/);
  assert.ok(before.includes(`skill:zeta — version: ${longVersion}`));
  assert.match(before, /skill:beta — version: commit-beta/);
  assert.match(before, /skill:gamma — version: commit-gamma/);
  assert.match(before, /No item versions were observed\./);
  assert.match(before, /role="group" aria-label="Observed item versions/);

  const rows = listTrust(await store.read());
  assert.equal(rows.length, 3);
  const alpha = rows.find((row) => row.key.includes("skill:alpha"));
  const beta = rows.find((row) => row.key.includes("skill:beta"));
  assert.ok(alpha);
  assert.ok(beta);
  assert.notEqual(alpha.key, beta.key);

  const removed = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [alpha.key],
  });
  assert.match(removed.announcement ?? "", /Removed/);
  assert.match(removed.main, /skill:beta — version: commit-beta/);
  assert.match(removed.main, /No item versions were observed\./);
  assert.doesNotMatch(removed.main, /skill:alpha — version: commit-alpha/);
  assert.equal(
    (removed.main.match(/name="action" value="trust-remove"/g) ?? []).length,
    2,
  );

  const remaining = listTrust(await store.read());
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some((row) => row.key === beta.key));
  assert.ok(remaining.every((row) => row.key !== alpha.key));
});

test("reordered observed histories render the same readable details", async () => {
  const first = inMemoryStore({
    grants: [
      saved([
        { itemId: "skill:z", version: "v-z" },
        { itemId: "skill:a", version: "v-a" },
      ]),
    ],
    organizations: [],
  });
  const second = inMemoryStore({
    grants: [
      saved([
        { itemId: "skill:a", version: "v-a" },
        { itemId: "skill:z", version: "v-z" },
      ]),
    ],
    organizations: [],
  });
  const firstHtml = await createTrustRemovalScreen(first).page();
  const secondHtml = await createTrustRemovalScreen(second).page();
  const detailText = (html) =>
    html.match(
      /<div role="group" aria-label="Observed item versions[\s\S]*?<\/div>/,
    )?.[0];

  assert.equal(detailText(firstHtml), detailText(secondHtml));
});
