import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeSettingsFiles,
  openSettingsFile,
} from "../packages/core/src/settings-file.ts";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import {
  createTrustRemovalScreen,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const primaryItem = (overrides = {}) => ({
  itemId: "skill:alpha",
  version: "v1",
  operation: "load",
  isNewItem: false,
  scan: "passed",
  source: "source:primary",
  publisher: { status: "official", providerId: "provider:acme" },
  commitOnDefaultBranch: true,
  ...overrides,
});

const otherListing = (overrides = {}) => ({
  itemId: "skill:beta",
  version: "v1",
  operation: "load",
  isNewItem: false,
  scan: "passed",
  source: "source:other",
  publisher: { status: "official", providerId: "provider:other" },
  commitOnDefaultBranch: true,
  ...overrides,
});

const saved = (
  grant,
  label = grant.scopeId,
  savedAt = "2026-12-30T00:00:00Z",
) => ({
  grant,
  label,
  savedAt,
});

function baseOverlappingState() {
  return {
    grants: [
      saved(
        {
          valid: true,
          scope: "skill",
          scopeId: "skill:alpha",
          setting: "one-time",
          operations: ["load"],
          itemId: "skill:alpha",
          approvedVersion: "v1",
        },
        "Alpha Skill",
      ),
      saved(
        {
          valid: true,
          scope: "provider",
          scopeId: "provider:acme",
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        },
        "Acme Provider",
      ),
      saved(
        {
          valid: true,
          scope: "source",
          scopeId: "source:primary",
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId: "skill:alpha",
          approvedVersion: "v1",
        },
        "Primary Source",
      ),
      saved(
        {
          valid: true,
          scope: "source",
          scopeId: "source:other",
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:beta", version: "v1" }],
        },
        "Other Source",
      ),
    ],
    organizations: [],
  };
}

function grantsOf(state) {
  return state.grants.map((entry) => entry.grant);
}

async function withTempStore(initial, fn) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-trust-overlap-"));
  const dir = await realpath(rawDir);
  const path = join(dir, "trust-settings.json");
  const open = () =>
    openSettingsFile({
      path,
      files: nodeSettingsFiles(),
      check: checkTrustState,
      empty: emptyTrustState,
    });
  try {
    const store = open();
    await store.update(() => checkTrustState(initial));
    await fn({ store, open, path, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function removeByLabel(store, open, label) {
  const screen = createTrustRemovalScreen(store);
  const pageHtml = await screen.page();
  assert.match(pageHtml, new RegExp(label));

  const rows = listTrust(await store.read());
  const target = rows.find((row) => row.label === label);
  assert.ok(target, `Expected trust row with label "${label}"`);

  const result = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [target.key],
  });
  assert.match(result.announcement ?? "", /Removed/);

  const reopened = await open().read();
  return { result, reopened, grants: grantsOf(reopened) };
}

test("removal order skill -> provider -> source keeps surviving coverage until final removal", async () => {
  await withTempStore(baseOverlappingState(), async ({ store, open }) => {
    const initialHtml = await createTrustRemovalScreen(store).page();
    assert.match(initialHtml, /Alpha Skill/);
    assert.match(initialHtml, /Acme Provider/);
    assert.match(initialHtml, /Primary Source/);
    assert.match(initialHtml, /Other Source/);
    assert.equal(
      (initialHtml.match(/name="action" value="trust-remove"/g) ?? []).length,
      4,
    );

    const initialGrants = grantsOf(await open().read());
    assert.equal(
      decideByTrust(primaryItem(), initialGrants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), initialGrants)?.outcome,
      "soft-warning",
    );
    assert.equal(
      decideByTrust(otherListing(), initialGrants)?.outcome,
      "allowed",
    );

    // 1. Remove skill approval: provider + source still cover v1 (allowed) and v2 (soft-warning).
    const afterSkill = await removeByLabel(store, open, "Alpha Skill");
    assert.match(afterSkill.result.main, /Acme Provider/);
    assert.match(afterSkill.result.main, /Primary Source/);
    assert.match(afterSkill.result.main, /Other Source/);
    assert.equal(
      decideByTrust(primaryItem(), afterSkill.grants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterSkill.grants)?.outcome,
      "soft-warning",
    );
    assert.equal(
      decideByTrust(otherListing(), afterSkill.grants)?.outcome,
      "allowed",
    );

    // 2. Remove provider trust: primary source still covers v1 (allowed) and v2 (soft-warning).
    const afterProvider = await removeByLabel(store, open, "Acme Provider");
    assert.match(afterProvider.result.main, /Primary Source/);
    assert.match(afterProvider.result.main, /Other Source/);
    assert.equal(
      decideByTrust(primaryItem(), afterProvider.grants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterProvider.grants)
        ?.outcome,
      "soft-warning",
    );
    assert.equal(
      decideByTrust(otherListing(), afterProvider.grants)?.outcome,
      "allowed",
    );

    // 3. Remove primary source: no matching trust remains for primary listing, other listing remains.
    const afterPrimarySource = await removeByLabel(
      store,
      open,
      "Primary Source",
    );
    assert.match(afterPrimarySource.result.main, /Other Source/);
    assert.equal(decideByTrust(primaryItem(), afterPrimarySource.grants), null);
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterPrimarySource.grants),
      null,
    );
    assert.equal(
      decideByTrust(otherListing(), afterPrimarySource.grants)?.outcome,
      "allowed",
    );

    // 4. Remove final unrelated source record: other listing also has no matching trust.
    const afterOtherSource = await removeByLabel(store, open, "Other Source");
    assert.equal(afterOtherSource.reopened.grants.length, 0);
    assert.equal(decideByTrust(otherListing(), afterOtherSource.grants), null);
  });
});

test("removal order provider -> source -> skill narrows version-change decision to approval-required", async () => {
  await withTempStore(baseOverlappingState(), async ({ store, open }) => {
    // 1. Remove provider: source (one-time-plus-updates) still yields soft-warning on v2.
    const afterProvider = await removeByLabel(store, open, "Acme Provider");
    assert.match(afterProvider.result.main, /Alpha Skill/);
    assert.match(afterProvider.result.main, /Primary Source/);
    assert.match(afterProvider.result.main, /Other Source/);
    assert.equal(
      decideByTrust(primaryItem(), afterProvider.grants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterProvider.grants)
        ?.outcome,
      "soft-warning",
    );

    // 2. Remove primary source: only one-time skill v1 survives, so v2 drops to approval-required.
    const afterSource = await removeByLabel(store, open, "Primary Source");
    assert.match(afterSource.result.main, /Alpha Skill/);
    assert.match(afterSource.result.main, /Other Source/);
    assert.equal(
      decideByTrust(primaryItem(), afterSource.grants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterSource.grants)
        ?.outcome,
      "approval-required",
    );
    assert.equal(
      decideByTrust(otherListing(), afterSource.grants)?.outcome,
      "allowed",
    );

    // 3. Remove skill approval: primary listing has no matching trust, other listing remains.
    const afterSkill = await removeByLabel(store, open, "Alpha Skill");
    assert.match(afterSkill.result.main, /Other Source/);
    assert.equal(decideByTrust(primaryItem(), afterSkill.grants), null);
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterSkill.grants),
      null,
    );
    assert.equal(
      decideByTrust(otherListing(), afterSkill.grants)?.outcome,
      "allowed",
    );
  });
});

test("removal order source -> skill -> provider leaves only provider-qualified trust until removed", async () => {
  await withTempStore(baseOverlappingState(), async ({ store, open }) => {
    const afterSource = await removeByLabel(store, open, "Primary Source");
    assert.match(afterSource.result.main, /Alpha Skill/);
    assert.match(afterSource.result.main, /Acme Provider/);
    assert.match(afterSource.result.main, /Other Source/);
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterSource.grants)
        ?.outcome,
      "soft-warning",
    );

    const afterSkill = await removeByLabel(store, open, "Alpha Skill");
    assert.match(afterSkill.result.main, /Acme Provider/);
    assert.match(afterSkill.result.main, /Other Source/);
    assert.equal(
      decideByTrust(primaryItem(), afterSkill.grants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterSkill.grants)?.outcome,
      "soft-warning",
    );
    // Only provider trust remains, so unofficial or off-default-branch listings get no match.
    assert.equal(
      decideByTrust(
        primaryItem({ publisher: { status: "unofficial" } }),
        afterSkill.grants,
      ),
      null,
    );
    assert.equal(
      decideByTrust(
        primaryItem({ commitOnDefaultBranch: false }),
        afterSkill.grants,
      ),
      null,
    );

    const afterProvider = await removeByLabel(store, open, "Acme Provider");
    assert.match(afterProvider.result.main, /Other Source/);
    assert.equal(decideByTrust(primaryItem(), afterProvider.grants), null);
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterProvider.grants),
      null,
    );
    assert.equal(
      decideByTrust(otherListing(), afterProvider.grants)?.outcome,
      "allowed",
    );
  });
});

test("removes one exact versioned skill entry when duplicate-label records overlap with a provider grant", async () => {
  const initial = {
    grants: [
      saved(
        {
          valid: true,
          scope: "skill",
          scopeId: "skill:alpha",
          setting: "one-time",
          operations: ["load"],
          itemId: "skill:alpha",
          approvedVersion: "v1",
        },
        "Same Alpha",
      ),
      saved(
        {
          valid: true,
          scope: "skill",
          scopeId: "skill:alpha",
          setting: "one-time",
          operations: ["load"],
          itemId: "skill:alpha",
          approvedVersion: "v2",
        },
        "Same Alpha",
      ),
      saved(
        {
          valid: true,
          scope: "provider",
          scopeId: "provider:acme",
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        },
        "Acme Provider",
      ),
      saved(
        {
          valid: true,
          scope: "source",
          scopeId: "source:other",
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:beta", version: "v1" }],
        },
        "Other Source",
      ),
    ],
    organizations: [],
  };

  await withTempStore(initial, async ({ store, open }) => {
    const screen = createTrustRemovalScreen(store);
    const html = await screen.page();
    assert.equal(
      (html.match(/name="action" value="trust-remove"/g) ?? []).length,
      4,
    );

    // Remove only the exact skill v2 row.
    const rows = listTrust(await store.read());
    const v2Row = rows.find(
      (row) => row.group === "approval" && row.version === "v2",
    );
    assert.ok(v2Row);
    const removedV2 = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [v2Row.key],
    });
    assert.match(removedV2.announcement ?? "", /Removed/);
    assert.match(removedV2.main, /Other Source/);

    // Provider never-ask (observed v1) still covers v2 with soft-warning.
    const afterV2 = grantsOf(await open().read());
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterV2)?.outcome,
      "soft-warning",
    );

    // Remove the provider grant: now only skill v1 survives, so v2 drops to approval-required.
    const afterProvider = await removeByLabel(store, open, "Acme Provider");
    assert.equal(
      decideByTrust(primaryItem(), afterProvider.grants)?.outcome,
      "allowed",
    );
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterProvider.grants)
        ?.outcome,
      "approval-required",
    );
    assert.equal(
      decideByTrust(otherListing(), afterProvider.grants)?.outcome,
      "allowed",
    );

    // Remove the remaining skill v1 grant: no matching trust left for primary listing.
    const afterV1 = await removeByLabel(store, open, "Same Alpha");
    assert.match(afterV1.result.main, /Other Source/);
    assert.equal(decideByTrust(primaryItem(), afterV1.grants), null);
    assert.equal(
      decideByTrust(primaryItem({ version: "v2" }), afterV1.grants),
      null,
    );
    assert.equal(
      decideByTrust(otherListing(), afterV1.grants)?.outcome,
      "allowed",
    );
  });
});
