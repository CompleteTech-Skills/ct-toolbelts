import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  nodeSettingsFiles,
  openSettingsFile,
} from "../packages/core/src/settings-file.ts";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import { sortForApproval } from "../packages/picker/src/belt-approval.ts";
import { beltReviewRequest } from "../packages/picker/src/belt-review-rows.ts";
import {
  createTrustRemovalScreen,
  TRUST_CANCEL_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const SAVED_AT = "2026-12-30T00:00:00Z";
const SHARED_LABEL = "Shared Helper";

const ALPHA_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SHARED_SKILL_COMMIT = "1111111111111111111111111111111111111111";
const SHARED_PROVIDER_COMMIT = "2222222222222222222222222222222222222222";
const PAUSED_COMMIT = "3333333333333333333333333333333333333333";

const ALPHA_ID = "skill:example-org/alpha";
const SHARED_SKILL_ID = "skill:example-org/shared-one";
const SHARED_PROVIDER_ITEM_ID = "skill:example-org/shared-two";
const SHARED_PROVIDER_ID = "provider:example-provider";
const PAUSED_ID = "skill:example-org/paused";

function makeSavedGrant(grant, label, savedAt = SAVED_AT) {
  return { grant, label, savedAt };
}

function makeInitialTrustState() {
  return {
    grants: [
      makeSavedGrant(
        {
          valid: true,
          scope: "skill",
          scopeId: ALPHA_ID,
          setting: "one-time",
          operations: ["download"],
          itemId: ALPHA_ID,
          approvedVersion: ALPHA_COMMIT,
        },
        "Alpha Skill",
      ),
      makeSavedGrant(
        {
          valid: true,
          scope: "skill",
          scopeId: ALPHA_ID,
          setting: "one-time",
          operations: ["load"],
          itemId: ALPHA_ID,
          approvedVersion: ALPHA_COMMIT,
        },
        "Alpha Skill",
      ),
      makeSavedGrant(
        {
          valid: true,
          scope: "skill",
          scopeId: SHARED_SKILL_ID,
          setting: "one-time",
          operations: ["load"],
          itemId: SHARED_SKILL_ID,
          approvedVersion: SHARED_SKILL_COMMIT,
        },
        SHARED_LABEL,
      ),
      makeSavedGrant(
        {
          valid: true,
          scope: "provider",
          scopeId: SHARED_PROVIDER_ID,
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [
            {
              itemId: SHARED_PROVIDER_ITEM_ID,
              version: SHARED_PROVIDER_COMMIT,
            },
          ],
        },
        SHARED_LABEL,
      ),
      makeSavedGrant(
        {
          valid: true,
          scope: "skill",
          scopeId: PAUSED_ID,
          setting: "one-time",
          operations: ["load"],
          itemId: PAUSED_ID,
          approvedVersion: PAUSED_COMMIT,
        },
        "Paused Skill",
      ),
    ],
    organizations: [],
  };
}

function makeFixtureBelt() {
  return {
    format_version: 1,
    name: "fixture-next-review-belt",
    version: "1.0.0",
    description: "Synthetic belt for next-review checks.",
    license: "CC-BY-4.0",
    tasks: ["verify next belt review after trust removal"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha",
        commit: ALPHA_COMMIT,
      },
      {
        kind: "skill",
        name: "shared-one",
        repo: "github.com/example-org/shared-skills",
        path: "skills/shared-one",
        commit: SHARED_SKILL_COMMIT,
      },
      {
        kind: "skill",
        name: "shared-two",
        repo: "github.com/example-org/shared-skills",
        path: "skills/shared-two",
        commit: SHARED_PROVIDER_COMMIT,
      },
      {
        kind: "skill",
        name: "paused",
        repo: "github.com/example-org/paused-skills",
        path: "skills/paused",
        commit: PAUSED_COMMIT,
      },
    ],
  };
}

const REVIEW_ENTRIES = [
  {
    key: "alpha:download",
    item: {
      itemId: ALPHA_ID,
      version: ALPHA_COMMIT,
      operation: "download",
      isNewItem: false,
      scan: "passed",
      source: null,
      publisher: { status: "unknown" },
      commitOnDefaultBranch: true,
    },
  },
  {
    key: "alpha:load",
    item: {
      itemId: ALPHA_ID,
      version: ALPHA_COMMIT,
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: null,
      publisher: { status: "unknown" },
      commitOnDefaultBranch: true,
    },
  },
  {
    key: "shared-one:load",
    item: {
      itemId: SHARED_SKILL_ID,
      version: SHARED_SKILL_COMMIT,
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: null,
      publisher: { status: "unknown" },
      commitOnDefaultBranch: true,
    },
  },
  {
    key: "shared-two:load",
    item: {
      itemId: SHARED_PROVIDER_ITEM_ID,
      version: SHARED_PROVIDER_COMMIT,
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: null,
      publisher: { status: "official", providerId: SHARED_PROVIDER_ID },
      commitOnDefaultBranch: true,
    },
  },
  {
    key: "paused:load",
    item: {
      itemId: PAUSED_ID,
      version: PAUSED_COMMIT,
      operation: "load",
      isNewItem: false,
      scan: "failed",
      source: null,
      publisher: { status: "unknown" },
      commitOnDefaultBranch: true,
    },
  },
];

function evaluateAction(item, grants) {
  const matched = decideByTrust(item, grants);
  if (matched !== null) return matched;
  return decideApproval({
    operation: item.operation,
    scope: "skill",
    scopeId: item.itemId,
    setting: "one-time",
    itemId: item.itemId,
    currentVersion: item.version,
    isNewItem: item.isNewItem,
    scan: item.scan,
  });
}

function buildReviewFromState(state) {
  const grants = state.grants.map((entry) => entry.grant);
  const actions = Object.fromEntries(
    REVIEW_ENTRIES.map(({ key, item }) => [key, evaluateAction(item, grants)]),
  );

  // Build the proposed belt review using the load decision for each belt item
  // (while also exposing per-action decisions above for multi-action items).
  const loadFacts = [
    {
      identity: {
        kind: "skill",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha",
      },
      version: ALPHA_COMMIT,
      trust: "Saved approval",
      flags: [],
      provider: null,
      decision: actions["alpha:load"],
    },
    {
      identity: {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/shared-one",
      },
      version: SHARED_SKILL_COMMIT,
      trust: "Saved approval",
      flags: [],
      provider: null,
      decision: actions["shared-one:load"],
    },
    {
      identity: {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/shared-two",
      },
      version: SHARED_PROVIDER_COMMIT,
      trust: "Trusted provider",
      flags: [],
      provider: SHARED_PROVIDER_ID,
      decision: actions["shared-two:load"],
    },
    {
      identity: {
        kind: "skill",
        repo: "github.com/example-org/paused-skills",
        path: "skills/paused",
      },
      version: PAUSED_COMMIT,
      trust: "Scan failed",
      flags: ["scan-failed"],
      provider: null,
      decision: actions["paused:load"],
    },
  ];

  const request = beltReviewRequest(
    makeFixtureBelt(),
    "req-next-review",
    loadFacts,
  );
  const sorted = sortForApproval(request.items);
  return { actions, request, sorted };
}

function outcomeMap(review) {
  return Object.fromEntries(
    Object.entries(review.actions).map(([key, decision]) => [
      key,
      decision.outcome,
    ]),
  );
}

async function withTempTrustStore(initial, fn) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-trust-next-review-"));
  const dir = await realpath(rawDir);
  const filePath = join(dir, "trust-settings.json");
  const files = nodeSettingsFiles();
  const open = () =>
    openSettingsFile({
      path: filePath,
      files,
      check: checkTrustState,
      empty: emptyTrustState,
    });
  try {
    const store = open();
    await store.update(() => checkTrustState(initial));
    await fn({ store, open, filePath, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function alphaActionRow(rows, operation) {
  const row = rows.find(
    (entry) =>
      entry.scopeId === ALPHA_ID &&
      entry.key.includes(JSON.stringify([operation])),
  );
  assert.ok(row);
  return row;
}

async function removeAndReopen(screen, open, beforeRows, key) {
  const removed = await screen.actions[TRUST_REMOVE_ACTION]({ key: [key] });
  assert.match(removed.announcement ?? "", /Removed/);

  // A failed scan pauses the review whether or not its grant is still saved.
  const reopenedState = await open().read();
  assert.deepEqual(
    listTrust(reopenedState),
    beforeRows.filter((row) => row.key !== key),
  );
  return reopenedState;
}

test("cancelled removal preserves every saved approval and the rebuilt review after reopening", async () => {
  const initial = makeInitialTrustState();
  await withTempTrustStore(initial, async ({ store, open }) => {
    const beforeState = await store.read();
    const beforeReview = buildReviewFromState(beforeState);

    assert.deepEqual(outcomeMap(beforeReview), {
      "alpha:download": "allowed",
      "alpha:load": "allowed",
      "shared-one:load": "allowed",
      "shared-two:load": "allowed",
      "paused:load": "paused",
    });
    assert.deepEqual(
      beforeReview.sorted.ask.map((item) => item.name),
      [],
    );
    assert.deepEqual(
      beforeReview.sorted.covered.map((item) => item.name).sort(),
      ["alpha", "shared-one", "shared-two"],
    );
    assert.deepEqual(
      beforeReview.sorted.blocked.map((item) => item.name),
      ["paused"],
    );

    const screen = createTrustRemovalScreen(store);
    const html = await screen.page();
    assert.equal(
      (html.match(/name="action" value="trust-remove"/g) ?? []).length,
      5,
    );
    assert.match(html, /scope: skill \(skill:example-org\/shared-one\)/);
    assert.match(html, /scope: provider \(provider:example-provider\)/);
    assert.match(html, /operations: download/);
    assert.match(html, /operations: load/);

    const cancelled = await screen.actions[TRUST_CANCEL_ACTION]({});
    assert.match(cancelled.main, /No changes made\./);
    assert.match(cancelled.announcement ?? "", /No changes made\./);

    const reopenedState = await open().read();
    assert.deepEqual(reopenedState, beforeState);

    const afterReview = buildReviewFromState(reopenedState);
    assert.deepEqual(afterReview, beforeReview);
    assert.deepEqual(
      afterReview.sorted.ask.map((item) => item.name),
      [],
    );
    assert.deepEqual(
      afterReview.sorted.blocked.map((item) => item.name),
      ["paused"],
    );
  });
});

test("removing one action for a multi-action item returns only that action question", async () => {
  const initial = makeInitialTrustState();
  await withTempTrustStore(initial, async ({ store, open }) => {
    const rows = listTrust(await store.read());
    const alphaLoadRow = alphaActionRow(rows, "load");
    const screen = createTrustRemovalScreen(store);
    const reopenedState = await removeAndReopen(
      screen,
      open,
      rows,
      alphaLoadRow.key,
    );
    const review = buildReviewFromState(reopenedState);

    assert.deepEqual(outcomeMap(review), {
      "alpha:download": "allowed",
      "alpha:load": "approval-required",
      "shared-one:load": "allowed",
      "shared-two:load": "allowed",
      "paused:load": "paused",
    });
    assert.equal(review.actions["alpha:load"].requiresHumanApproval, true);
    assert.equal(review.actions["alpha:download"].requiresHumanApproval, false);
    assert.deepEqual(
      review.sorted.ask.map((item) => item.name),
      ["alpha"],
    );
    assert.deepEqual(review.sorted.covered.map((item) => item.name).sort(), [
      "shared-one",
      "shared-two",
    ]);
    assert.deepEqual(
      review.sorted.blocked.map((item) => item.name),
      ["paused"],
    );
  });
});

test("removing one of two same-label grants with different scopes returns only the matching scope question", async () => {
  const initial = makeInitialTrustState();
  await withTempTrustStore(initial, async ({ store, open }) => {
    const initialRows = listTrust(await store.read());
    const sameLabelRows = initialRows.filter(
      (row) => row.label === SHARED_LABEL,
    );
    assert.equal(sameLabelRows.length, 2);

    const providerRow = sameLabelRows.find((row) => row.group === "provider");
    const skillRow = sameLabelRows.find((row) => row.group === "approval");
    assert.ok(providerRow);
    assert.ok(skillRow);

    const screen = createTrustRemovalScreen(store);
    const afterProvider = await removeAndReopen(
      screen,
      open,
      initialRows,
      providerRow.key,
    );
    const afterProviderRemoved = buildReviewFromState(afterProvider);
    assert.deepEqual(outcomeMap(afterProviderRemoved), {
      "alpha:download": "allowed",
      "alpha:load": "allowed",
      "shared-one:load": "allowed",
      "shared-two:load": "approval-required",
      "paused:load": "paused",
    });
    assert.deepEqual(
      afterProviderRemoved.sorted.ask.map((item) => item.name),
      ["shared-two"],
    );
    assert.deepEqual(
      afterProviderRemoved.sorted.covered.map((item) => item.name).sort(),
      ["alpha", "shared-one"],
    );
    assert.deepEqual(
      afterProviderRemoved.sorted.blocked.map((item) => item.name),
      ["paused"],
    );

    const afterSkill = await removeAndReopen(
      screen,
      open,
      listTrust(afterProvider),
      skillRow.key,
    );
    const afterBothRemoved = buildReviewFromState(afterSkill);
    assert.deepEqual(outcomeMap(afterBothRemoved), {
      "alpha:download": "allowed",
      "alpha:load": "allowed",
      "shared-one:load": "approval-required",
      "shared-two:load": "approval-required",
      "paused:load": "paused",
    });
    assert.deepEqual(
      afterBothRemoved.sorted.ask.map((item) => item.name).sort(),
      ["shared-one", "shared-two"],
    );
    assert.deepEqual(
      afterBothRemoved.sorted.covered.map((item) => item.name),
      ["alpha"],
    );
    assert.deepEqual(
      afterBothRemoved.sorted.blocked.map((item) => item.name),
      ["paused"],
    );
  });
});

test("removing a saved approval for a failed-scan item keeps that row paused without disturbing covered rows", async () => {
  const initial = makeInitialTrustState();
  await withTempTrustStore(initial, async ({ store, open }) => {
    const rows = listTrust(await store.read());
    const pausedRow = rows.find((row) => row.scopeId === PAUSED_ID);
    assert.ok(pausedRow);

    const screen = createTrustRemovalScreen(store);
    const reopenedState = await removeAndReopen(
      screen,
      open,
      rows,
      pausedRow.key,
    );
    const review = buildReviewFromState(reopenedState);
    assert.deepEqual(outcomeMap(review), {
      "alpha:download": "allowed",
      "alpha:load": "allowed",
      "shared-one:load": "allowed",
      "shared-two:load": "allowed",
      "paused:load": "paused",
    });
    assert.equal(review.actions["paused:load"].requiresHumanApproval, true);
    assert.deepEqual(
      review.sorted.ask.map((item) => item.name),
      [],
    );
    assert.deepEqual(
      review.sorted.blocked.map((item) => item.name),
      ["paused"],
    );
  });
});

test("cancelled and completed removals diverge only on the removed action after reopening both stores", async () => {
  const initial = makeInitialTrustState();
  await withTempTrustStore(initial, async (cancelledFixture) => {
    await withTempTrustStore(initial, async (completedFixture) => {
      const rows = listTrust(await completedFixture.store.read());
      const targetRow = alphaActionRow(rows, "download");

      const cancelledScreen = createTrustRemovalScreen(cancelledFixture.store);
      const completedScreen = createTrustRemovalScreen(completedFixture.store);

      const cancelResult = await cancelledScreen.actions[TRUST_CANCEL_ACTION](
        {},
      );
      assert.match(cancelResult.main, /No changes made\./);

      const completedState = await removeAndReopen(
        completedScreen,
        completedFixture.open,
        rows,
        targetRow.key,
      );
      const cancelledState = await cancelledFixture.open().read();
      assert.deepEqual(listTrust(cancelledState), rows);
      const cancelledReview = buildReviewFromState(cancelledState);
      const completedReview = buildReviewFromState(completedState);

      const cancelledOutcomes = outcomeMap(cancelledReview);
      const completedOutcomes = outcomeMap(completedReview);

      assert.equal(cancelledOutcomes["alpha:download"], "allowed");
      assert.equal(completedOutcomes["alpha:download"], "approval-required");

      for (const key of Object.keys(cancelledOutcomes)) {
        if (key === "alpha:download") continue;
        assert.equal(completedOutcomes[key], cancelledOutcomes[key]);
      }
      assert.equal(cancelledReview.actions["paused:load"].outcome, "paused");
      assert.equal(completedReview.actions["paused:load"].outcome, "paused");
    });
  });
});

async function assertReviewUnchanged(attempt) {
  await withTempTrustStore(makeInitialTrustState(), async ({ store, open }) => {
    const beforeState = await store.read();
    const beforeReview = buildReviewFromState(beforeState);

    await attempt(store, beforeState);

    const reopenedState = await open().read();
    assert.deepEqual(reopenedState, beforeState);
    assert.deepEqual(buildReviewFromState(reopenedState), beforeReview);
  });
}

test("refusing an agent removal preserves the saved approval and rebuilt review", async () => {
  await assertReviewUnchanged(async (store, beforeState) => {
    const alphaLoadRow = alphaActionRow(listTrust(beforeState), "load");
    await store.update((current) => {
      const result = removeTrust(current, alphaLoadRow.key, "agent");
      assert.equal(result.status, "refused");
      return result.state;
    });
  });
});

test("an empty removal selection leaves the reopened store and review unchanged", async () => {
  await assertReviewUnchanged(async (store) => {
    const screen = createTrustRemovalScreen(store);
    const missingSelection = await screen.actions[TRUST_REMOVE_ACTION]({});
    assert.match(missingSelection.main, /Choose one saved entry/);
  });
});

test("an unknown removal key leaves the reopened store and review unchanged", async () => {
  await assertReviewUnchanged(async (store) => {
    const screen = createTrustRemovalScreen(store);
    const unknownKey = await screen.actions[TRUST_REMOVE_ACTION]({
      key: ["non-existent-key"],
    });
    assert.match(unknownKey.announcement ?? "", /no longer present/i);
  });
});
