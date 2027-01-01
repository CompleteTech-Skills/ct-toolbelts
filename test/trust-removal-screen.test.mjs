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
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  createTrustRemovalScreen,
  TRUST_CANCEL_ACTION,
  TRUST_INSPECT_ACTION,
  TRUST_INSPECT_CANCEL_ACTION,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const approval = (overrides = {}) => ({
  valid: true,
  scope: "skill",
  scopeId: "skill:alpha",
  setting: "one-time",
  operations: ["load"],
  itemId: "skill:alpha",
  approvedVersion: "v1",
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

async function withTempStore(initial, fn) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-trust-screen-"));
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
    if (initial !== undefined) {
      await store.update(() => checkTrustState(initial));
    }
    await fn({ store, open, path, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("renders all four groups including marked organizations and empty groups", async () => {
  const initial = {
    grants: [
      saved(approval({ scope: "skill", scopeId: "skill:alpha" }), "Alpha"),
      saved(
        approval({
          scope: "provider",
          scopeId: "provider:zed",
          setting: "never-ask",
          operations: ["search", "download"],
        }),
        "Zed",
      ),
      saved(
        approval({
          scope: "source",
          scopeId: "source:registry",
          setting: "one-time-plus-updates",
          operations: ["search"],
        }),
        "Registry",
      ),
      saved(
        approval({
          scope: "organization",
          scopeId: "solo-org",
          setting: "one-time",
        }),
        "Solo Org",
      ),
    ],
    organizations: [{ login: "marked-org", membership: "confirmed" }],
  };

  await withTempStore(initial, async ({ store }) => {
    const screen = createTrustRemovalScreen(store);
    const html = await screen.page();
    assert.match(html, /Saved approvals/);
    assert.match(html, /Trusted providers/);
    assert.match(html, /Trusted sources/);
    assert.match(html, /Marked organizations/);
    assert.match(html, /Alpha/);
    assert.match(html, /Zed/);
    assert.match(html, /Registry/);
    assert.match(html, /Solo Org/);
    assert.match(html, /marked-org/);
    assert.match(html, /confirmed/);
    assert.equal(
      (html.match(/name="action" value="trust-remove"/g) ?? []).length,
      5,
    );
    assert.doesNotMatch(html, /agent-remove|value="agent"/);
  });

  await withTempStore(undefined, async ({ store }) => {
    const screen = createTrustRemovalScreen(store);
    const html = await screen.page();
    assert.match(html, /Saved approvals/);
    assert.match(html, /Trusted providers/);
    assert.match(html, /Trusted sources/);
    assert.match(html, /Marked organizations/);
    assert.equal(
      (html.match(/name="action" value="trust-remove"/g) ?? []).length,
      0,
    );
  });
});

test("renders duplicate labels with distinct versions and operations and removes only the exact row key", async () => {
  const v1Load = approval({
    approvedVersion: "v1",
    operations: ["load"],
  });
  const v2Load = approval({
    approvedVersion: "v2",
    operations: ["load"],
  });
  const v1Download = approval({
    approvedVersion: "v1",
    operations: ["download"],
  });
  const invalidGrant = approval({
    approvedVersion: "v1",
    operations: ["unload"],
    valid: false,
  });
  const initial = {
    grants: [
      saved(v1Load, "Same Label"),
      saved(v2Load, "Same Label"),
      saved(v1Download, "Same Label"),
      saved(invalidGrant, "Same Label"),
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
    assert.match(html, /v1/);
    assert.match(html, /v2/);
    assert.match(html, /load/);
    assert.match(html, /download/);
    assert.match(html, /unload/);
    assert.match(html, /invalid/i);

    const rows = listTrust(await store.read());
    const target = rows.find((row) => row.version === "v2");
    assert.ok(target);

    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [target.key],
    });
    assert.match(result.announcement ?? "", /Removed/);

    const reopened = await open().read();
    assert.equal(reopened.grants.length, 3);
    assert.ok(
      !reopened.grants.some(({ grant }) => grant.approvedVersion === "v2"),
    );
    assert.ok(
      reopened.grants.some(
        ({ grant }) =>
          grant.approvedVersion === "v1" &&
          grant.operations.includes("load") &&
          grant.valid,
      ),
    );
    assert.ok(
      reopened.grants.some(
        ({ grant }) =>
          grant.approvedVersion === "v1" &&
          grant.operations.includes("download"),
      ),
    );
  });
});

test("escapes hostile labels and rejects missing or malformed removal requests without writing", async () => {
  const initial = {
    grants: [saved(approval(), "hostile<&\"'")],
    organizations: [],
  };
  let updates = 0;
  const store = {
    async read() {
      return checkTrustState(initial);
    },
    async update() {
      updates += 1;
      throw new Error("should not be called");
    },
  };
  const screen = createTrustRemovalScreen(store);
  const html = await screen.page();
  assert.match(html, /hostile&lt;&amp;&quot;&#39;/);
  assert.doesNotMatch(html, /hostile<&/);

  const missingKey = await screen.actions[TRUST_REMOVE_ACTION]({});
  assert.match(missingKey.main, /Choose one saved entry/);
  assert.equal(updates, 0);

  const duplicateKeys = await screen.actions[TRUST_REMOVE_ACTION]({
    key: ["a", "b"],
  });
  assert.match(duplicateKeys.main, /Choose one saved entry/);
  assert.equal(updates, 0);
});

test("handles missing row by refreshing without writing to the store file", async () => {
  const initial = {
    grants: [saved(approval({ scopeId: "skill:keep" }), "Keep")],
    organizations: [],
  };
  let replaces = 0;
  const realFiles = nodeSettingsFiles();
  const rawDir = await mkdtemp(join(tmpdir(), "ct-trust-missing-"));
  const dir = await realpath(rawDir);
  const path = join(dir, "trust-settings.json");
  try {
    const seed = openSettingsFile({
      path,
      files: realFiles,
      check: checkTrustState,
      empty: emptyTrustState,
    });
    await seed.update(() => checkTrustState(initial));

    const trackedStore = openSettingsFile({
      path,
      files: {
        read: (target) => realFiles.read(target),
        withLock: (target, action) => realFiles.withLock(target, action),
        async replace(target, text) {
          replaces += 1;
          await realFiles.replace(target, text);
        },
      },
      check: checkTrustState,
      empty: emptyTrustState,
    });

    const screen = createTrustRemovalScreen(trackedStore);
    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: ["missing-key"],
    });
    assert.equal(replaces, 0);
    assert.match(result.announcement ?? "", /no longer present/i);
    assert.match(result.main, /Keep/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shows scope IDs for same-label grants with otherwise identical details", async () => {
  const initial = {
    grants: [
      saved(approval({ scopeId: "skill:one" }), "Helper"),
      saved(approval({ scopeId: "skill:two" }), "Helper"),
    ],
    organizations: [],
  };

  await withTempStore(initial, async ({ store }) => {
    const html = await createTrustRemovalScreen(store).page();
    assert.match(html, /scope: skill \(skill:one\)/);
    assert.match(html, /scope: skill \(skill:two\)/);
    assert.match(
      html,
      /aria-label="Remove Helper — scope: skill \(skill:one\)/,
    );
    assert.match(
      html,
      /aria-label="Remove Helper — scope: skill \(skill:two\)/,
    );
  });
});

test("rechecks against current state so a concurrent unrelated change is preserved", async () => {
  const first = saved(approval({ scopeId: "skill:one" }), "One");
  const second = saved(approval({ scopeId: "skill:two" }), "Two");
  const initial = {
    grants: [first],
    organizations: [],
  };

  await withTempStore(initial, async ({ store, open }) => {
    const screen = createTrustRemovalScreen(store);
    const rowsBefore = listTrust(await store.read());
    const targetKey = rowsBefore[0].key;

    // Concurrent unrelated addition happens before the user submits removal.
    const other = open();
    await other.update((current) => ({
      ...current,
      grants: [...current.grants, second],
    }));

    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [targetKey],
    });
    assert.match(result.announcement ?? "", /Removed/);
    assert.match(result.main, /Two/);
    assert.doesNotMatch(result.main, /aria-label="Remove One /);
    assert.match(result.main, /<span>Two — scope: skill \(skill:two\)/);
    assert.doesNotMatch(result.main, /<span>Two — scope: skill \(skill:one\)/);

    const reopened = await open().read();
    assert.deepEqual(
      reopened.grants.map(({ label }) => label),
      ["Two"],
    );
  });
});

test("shows persistence errors without claiming success", async () => {
  const initial = {
    grants: [saved(approval(), "Alpha")],
    organizations: [],
  };
  const key = listTrust(initial)[0].key;
  const failingStore = {
    async read() {
      return checkTrustState(initial);
    },
    async update() {
      throw new Error("disk full");
    },
  };
  const screen = createTrustRemovalScreen(failingStore);
  const result = await screen.actions[TRUST_REMOVE_ACTION]({ key: [key] });
  assert.match(result.main, /Could not save/i);
  assert.doesNotMatch(result.announcement ?? "", /Removed/i);
  assert.doesNotMatch(result.main, /Removed Alpha/i);
  assert.match(result.main, /Alpha/);
});

test("keeps the failed-save message when the follow-up read also fails", async () => {
  const key = listTrust({
    grants: [saved(approval(), "Alpha")],
    organizations: [],
  })[0].key;
  const store = {
    async read() {
      throw new Error("read failed");
    },
    async update() {
      throw new Error("write failed");
    },
  };
  const result = await createTrustRemovalScreen(store).actions[
    TRUST_REMOVE_ACTION
  ]({ key: [key] });
  assert.match(
    result.main,
    /Could not save the change\. No changes were saved\./,
  );
  assert.match(
    result.main,
    /Current settings could not be read\. Refresh to try again\./,
  );
});

test("keeps the missing-key prompt when settings cannot be read", async () => {
  const store = {
    async read() {
      throw new Error("read failed");
    },
    async update() {
      throw new Error("must not write");
    },
  };
  const result = await createTrustRemovalScreen(store).actions[
    TRUST_REMOVE_ACTION
  ]({});
  assert.match(result.main, /Choose one saved entry to remove\./);
  assert.match(
    result.main,
    /Current settings could not be read\. Refresh to try again\./,
  );
});

test("cancel and refresh leave the store untouched", async () => {
  const initial = {
    grants: [saved(approval(), "Alpha")],
    organizations: [{ login: "acme", membership: "unchecked" }],
  };
  await withTempStore(initial, async ({ store, open }) => {
    const screen = createTrustRemovalScreen(store);
    const refreshed = await screen.actions[TRUST_REFRESH_ACTION]({});
    assert.match(refreshed.main, /Alpha/);
    assert.match(refreshed.main, /acme/);

    const cancelled = await screen.actions[TRUST_CANCEL_ACTION]({});
    assert.equal(cancelled.announcement, "No changes made.");

    const reopened = await open().read();
    assert.equal(reopened.grants.length, 1);
    assert.equal(reopened.organizations.length, 1);
  });
});

test("removing a grant via the screen makes it absent when reopened for the next pure decision", async () => {
  const grant = approval({
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["load"],
    itemId: "skill:alpha",
    approvedVersion: "v1",
  });
  const initial = { grants: [saved(grant, "Alpha")], organizations: [] };

  await withTempStore(initial, async ({ store, open }) => {
    const screen = createTrustRemovalScreen(store);
    const [row] = listTrust(await store.read());

    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [row.key],
    });
    assert.match(result.announcement ?? "", /Removed/);

    const reopened = await open().read();
    assert.equal(reopened.grants.length, 0);
    const decision = decideApproval({
      operation: "load",
      scope: "skill",
      scopeId: "skill:alpha",
      setting: "one-time",
      itemId: "skill:alpha",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
      evidence: reopened.grants[0]?.grant,
    });
    assert.equal(decision.outcome, "approval-required");
  });
});

test("removing a marked organization removes its saved grants and leaves other entries intact", async () => {
  const orgGrant = approval({
    scope: "organization",
    scopeId: "Acme",
    setting: "never-ask",
  });
  const otherGrant = approval({
    scope: "provider",
    scopeId: "provider:keep",
    setting: "never-ask",
  });
  const initial = {
    grants: [saved(orgGrant, "Acme Grant"), saved(otherGrant, "Keep Provider")],
    organizations: [{ login: "acme", membership: "confirmed" }],
  };

  await withTempStore(initial, async ({ store, open }) => {
    const screen = createTrustRemovalScreen(store);
    const rows = listTrust(await store.read());
    const membershipRow = rows.find((row) => row.membership === "confirmed");
    assert.ok(membershipRow);

    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [membershipRow.key],
    });
    assert.match(result.announcement ?? "", /Removed/);

    const reopened = await open().read();
    assert.deepEqual(reopened.organizations, []);
    assert.deepEqual(
      reopened.grants.map(({ label }) => label),
      ["Keep Provider"],
    );
  });
});

test("ignores any actor value in form data and exposes no agent action", async () => {
  const initial = {
    grants: [saved(approval(), "Alpha")],
    organizations: [],
  };
  await withTempStore(initial, async ({ store }) => {
    const screen = createTrustRemovalScreen(store);
    assert.deepEqual(Object.keys(screen.actions).sort(), [
      TRUST_CANCEL_ACTION,
      TRUST_INSPECT_ACTION,
      TRUST_INSPECT_CANCEL_ACTION,
      TRUST_REFRESH_ACTION,
      TRUST_REMOVE_ACTION,
    ]);
    assert.throws(() => createTrustRemovalScreen(null), TypeError);
  });
});
