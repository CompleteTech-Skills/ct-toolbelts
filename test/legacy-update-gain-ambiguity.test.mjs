import assert from "node:assert/strict";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  reconcileUpdateOffers,
  updateOfferRefreshView,
} from "../packages/picker/src/update-offer-refresh-reconciliation.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function entry(items, version = "1.0.0") {
  const belt = {
    format_version: 1,
    name: "sample-belt",
    version,
    items,
  };
  return {
    id: "entry-1",
    name: belt.name,
    version,
    origin: "imported",
    text: JSON.stringify(belt),
  };
}

function offer({ baseItems, items, gained, gainedItems, version = "1.0.0" }) {
  return {
    entry: entry(baseItems, version),
    items,
    gained,
    ...(gainedItems === undefined ? {} : { gainedItems }),
    conflicts: [],
    nextVersion: "1.1.0",
    choices: ["update", "save-as-new", "not-now"],
  };
}

test("legacy duplicate-name gains report ambiguity without attributing either folder", () => {
  const original = skill(
    "check",
    "github.com/base/repo",
    "skills/check",
    COMMIT_A,
  );
  const first = skill("check", "github.com/one/repo", "skills/check", COMMIT_B);
  const second = skill(
    "check",
    "github.com/two/repo",
    "skills/check",
    COMMIT_C,
  );
  const rejected = offer({
    baseItems: [original],
    items: [original, first, second],
    gained: ["check"],
  });
  const fresh = offer({
    baseItems: [original],
    items: [original, second, first],
    gained: ["check"],
    version: "1.1.0",
  });

  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.alreadyIncorporated, []);
  assert.deepEqual(reconciliation.stillOutstanding, [
    "check (ambiguous legacy gain identity)",
  ]);
  assert.deepEqual(reconciliation.newConflicts, [
    "check (ambiguous legacy gain identity)",
  ]);
  assert.match(
    renderPage(updateOfferRefreshView(reconciliation, fresh)),
    /ambiguous legacy gain identity/,
  );
});

test("modern exact gains survive reordering and identify a changed commit in the right folder", () => {
  const original = skill(
    "check",
    "github.com/base/repo",
    "skills/check",
    COMMIT_A,
  );
  const changed = skill(
    "check",
    "github.com/one/repo",
    "skills/check",
    COMMIT_B,
  );
  const removed = skill(
    "check",
    "github.com/two/repo",
    "skills/check",
    COMMIT_C,
  );
  const rejected = offer({
    baseItems: [original],
    items: [original, changed, removed],
    gained: ["check"],
    gainedItems: [changed, removed],
  });
  const latestChanged = { ...changed, commit: "d".repeat(40) };
  const fresh = offer({
    baseItems: [original],
    items: [removed, latestChanged, original],
    gained: ["check"],
    gainedItems: [removed],
    version: "1.1.0",
  });

  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.stillOutstanding, [
    `check (github.com/one/repo/skills/check) (commit ${COMMIT_B} → ${latestChanged.commit})`,
    "check (github.com/two/repo/skills/check)",
  ]);
  assert.deepEqual(reconciliation.newConflicts, []);
  assert.deepEqual(reconciliation.alreadyIncorporated, []);
  assert.deepEqual(reconciliation.newlyProposedGains, []);
});

test("fully identified modern offers reconcile one incorporated and one removed gain", () => {
  const original = skill(
    "check",
    "github.com/base/repo",
    "skills/check",
    COMMIT_A,
  );
  const incorporated = skill(
    "check",
    "github.com/one/repo",
    "skills/check",
    COMMIT_B,
  );
  const removed = skill(
    "check",
    "github.com/two/repo",
    "skills/check",
    COMMIT_C,
  );
  const rejected = offer({
    baseItems: [original],
    items: [original, incorporated, removed],
    gained: ["check"],
    gainedItems: [incorporated, removed],
  });
  const fresh = offer({
    baseItems: [incorporated, original],
    items: [removed, original, incorporated],
    gained: ["check"],
    gainedItems: [removed],
    version: "1.1.0",
  });

  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.alreadyIncorporated, [
    "check (github.com/one/repo/skills/check)",
  ]);
  assert.deepEqual(reconciliation.stillOutstanding, [
    "check (github.com/two/repo/skills/check)",
  ]);
  assert.deepEqual(reconciliation.newConflicts, []);
});
