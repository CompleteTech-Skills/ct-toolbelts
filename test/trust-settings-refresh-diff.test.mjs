import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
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
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  diffTrustSnapshots,
  renderTrustSettingsRefreshDiffPage,
  renderTrustSettingsRefreshDiffUpdate,
  renderTrustSettingsRefreshDiffView,
} from "../packages/picker/src/trust-settings-refresh-diff.ts";

const makeGrant = (overrides = {}) => ({
  valid: true,
  scope: "skill",
  scopeId: "skill:alpha",
  setting: "one-time",
  operations: ["load"],
  itemId: "skill:alpha",
  approvedVersion: "1.0.0",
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
  const rawDir = await mkdtemp(join(tmpdir(), "ct-trust-diff-"));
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

test("reports no changes when snapshots have identical content in a different order", () => {
  const grantA = makeGrant({
    scope: "skill",
    scopeId: "skill:alpha",
    operations: ["load", "download"],
    observedVersions: [
      { itemId: "item:b", version: "2" },
      { itemId: "item:a", version: "1" },
    ],
  });
  const grantB = makeGrant({
    scope: "provider",
    scopeId: "provider:zed",
    itemId: "provider:zed",
    setting: "never-ask",
    operations: ["search", "download"],
    approvedVersion: "3.0.0",
  });
  const before = checkTrustState({
    grants: [saved(grantA, "Alpha"), saved(grantB, "Zed")],
    organizations: [
      { login: "org-two", membership: "unchecked" },
      { login: "org-one", membership: "confirmed" },
    ],
  });
  const after = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "provider",
          scopeId: "provider:zed",
          itemId: "provider:zed",
          setting: "never-ask",
          operations: ["download", "search"],
          approvedVersion: "3.0.0",
        }),
        "Zed",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:alpha",
          operations: ["download", "load"],
          observedVersions: [
            { itemId: "item:a", version: "1" },
            { itemId: "item:b", version: "2" },
          ],
        }),
        "Alpha",
      ),
    ],
    organizations: [
      { login: "org-one", membership: "confirmed" },
      { login: "org-two", membership: "unchecked" },
    ],
  });

  const diff = diffTrustSnapshots(before, after);
  assert.equal(diff.status, "unchanged");
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.beforeCount, 4);
  assert.equal(diff.afterCount, 4);
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.changed, []);
  assert.equal(diff.unchanged.length, 4);

  const html = renderTrustSettingsRefreshDiffPage(before, after);
  assert.match(html, /No changes between reads/);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("detects a return to empty settings and handles empty-to-empty", () => {
  const emptyDiff = diffTrustSnapshots(emptyTrustState, emptyTrustState);
  assert.equal(emptyDiff.status, "unchanged");
  assert.equal(emptyDiff.hasChanges, false);
  assert.equal(emptyDiff.beforeCount, 0);
  assert.equal(emptyDiff.afterCount, 0);

  const populated = checkTrustState({
    grants: [
      saved(makeGrant({ scope: "skill", scopeId: "skill:alpha" }), "Alpha"),
      saved(
        makeGrant({
          scope: "source",
          scopeId: "source:registry",
          itemId: "source:registry",
          setting: "one-time-plus-updates",
          operations: ["search"],
        }),
        "Registry",
      ),
    ],
    organizations: [{ login: "acme-org", membership: "confirmed" }],
  });

  const cleared = diffTrustSnapshots(populated, emptyTrustState);
  assert.equal(cleared.status, "cleared");
  assert.equal(cleared.hasChanges, true);
  assert.equal(cleared.beforeCount, 3);
  assert.equal(cleared.afterCount, 0);
  assert.equal(cleared.removed.length, 3);
  assert.deepEqual(cleared.added, []);
  assert.deepEqual(cleared.changed, []);
  assert.deepEqual(cleared.unchanged, []);
  assert.match(cleared.summary, /empty/i);

  const html = renderTrustSettingsRefreshDiffPage(populated, emptyTrustState);
  assert.match(html, /now empty/i);
  assert.match(html, /Alpha/);
  assert.match(html, /Registry/);
  assert.match(html, /acme-org/);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("shows a row removed by a second reader without writing to the store", async () => {
  const initial = {
    grants: [
      saved(makeGrant({ scope: "skill", scopeId: "skill:alpha" }), "Alpha"),
      saved(
        makeGrant({
          scope: "provider",
          scopeId: "provider:zed",
          itemId: "provider:zed",
          setting: "never-ask",
          operations: ["search"],
        }),
        "Zed",
      ),
    ],
    organizations: [{ login: "my-org", membership: "confirmed" }],
  };

  await withTempStore(initial, async ({ open, path }) => {
    const readerA = open();
    const readerB = open();

    const firstSnapshot = await readerA.read();
    const target = listTrust(firstSnapshot).find(
      (row) => row.scopeId === "skill:alpha",
    );
    assert.ok(target);

    await readerB.update((current) => {
      const result = removeTrust(current, target.key, "user");
      assert.equal(result.status, "removed");
      return result.state;
    });

    const rawBeforeDiff = await readFile(path, "utf8");
    const refreshedSnapshot = await readerA.read();

    const diff = diffTrustSnapshots(firstSnapshot, refreshedSnapshot);
    const update = renderTrustSettingsRefreshDiffUpdate(
      firstSnapshot,
      refreshedSnapshot,
    );
    const rawAfterDiff = await readFile(path, "utf8");

    assert.equal(rawAfterDiff, rawBeforeDiff);
    assert.equal(diff.status, "changed");
    assert.equal(diff.hasChanges, true);
    assert.equal(diff.removed.length, 1);
    assert.equal(diff.removed[0].row.key, target.key);
    assert.equal(diff.removed[0].identity.group, "approval");
    assert.equal(diff.removed[0].identity.scope, "skill");
    assert.equal(diff.removed[0].identity.scopeId, "skill:alpha");
    assert.deepEqual(diff.added, []);
    assert.deepEqual(diff.changed, []);
    assert.equal(diff.unchanged.length, 2);
    assert.match(update.main, /Alpha/);
    assert.match(update.main, /skill:alpha/);
    assert.doesNotMatch(update.main, /<form|<button/i);
  });
});

test("renders grant details for removed and added rows", () => {
  const before = checkTrustState({
    grants: [saved(makeGrant({ setting: "one-time" }), "Alpha")],
    organizations: [],
  });
  const after = checkTrustState({
    grants: [saved(makeGrant({ setting: "never-ask" }), "Alpha")],
    organizations: [],
  });

  const diff = diffTrustSnapshots(before, after);
  const html = renderTrustSettingsRefreshDiffPage(before, after);

  assert.equal(diff.removed.length, 1);
  assert.equal(diff.added.length, 1);
  assert.match(html, /Removed entries[\s\S]*setting: one-time/);
  assert.match(html, /Added entries[\s\S]*setting: never-ask/);

  const operationsChanged = diffTrustSnapshots(
    checkTrustState({
      grants: [saved(makeGrant({ operations: ["load"] }), "Alpha")],
      organizations: [],
    }),
    checkTrustState({
      grants: [saved(makeGrant({ operations: ["load", "download"] }), "Alpha")],
      organizations: [],
    }),
  );
  const operationsHtml = renderTrustSettingsRefreshDiffPage(
    checkTrustState({
      grants: [saved(makeGrant({ operations: ["load"] }), "Alpha")],
      organizations: [],
    }),
    checkTrustState({
      grants: [saved(makeGrant({ operations: ["load", "download"] }), "Alpha")],
      organizations: [],
    }),
  );
  assert.equal(operationsChanged.removed.length, 1);
  assert.equal(operationsChanged.added.length, 1);
  assert.match(operationsHtml, /Removed entries[\s\S]*operations: load/);
  assert.match(
    operationsHtml,
    /Added entries[\s\S]*operations: download, load/,
  );

  const validityHtml = renderTrustSettingsRefreshDiffPage(
    checkTrustState({
      grants: [saved(makeGrant({ valid: true }), "Alpha")],
      organizations: [],
    }),
    checkTrustState({
      grants: [saved(makeGrant({ valid: false }), "Alpha")],
      organizations: [],
    }),
  );
  assert.match(validityHtml, /Removed entries[\s\S]*valid: true/);
  assert.match(validityHtml, /Added entries[\s\S]*valid: false/);

  const observedVersionsHtml = renderTrustSettingsRefreshDiffPage(
    checkTrustState({
      grants: [
        saved(
          makeGrant({
            scope: "belt",
            scopeId: "belt:launch",
            itemId: "belt:launch",
            setting: "never-ask",
            approvedVersion: "1.0.0",
            observedVersions: [{ itemId: "skill:alpha", version: "1.0.0" }],
          }),
          "Launch",
        ),
      ],
      organizations: [],
    }),
    checkTrustState({
      grants: [
        saved(
          makeGrant({
            scope: "belt",
            scopeId: "belt:launch",
            itemId: "belt:launch",
            setting: "never-ask",
            approvedVersion: "1.0.0",
            observedVersions: [{ itemId: "skill:alpha", version: "2.0.0" }],
          }),
        ),
        saved(
          makeGrant({
            scope: "belt",
            scopeId: "belt:launch",
            itemId: "belt:launch",
            setting: "never-ask",
            approvedVersion: "1.0.0",
            observedVersions: [{ itemId: "tool:beta", version: "1.0.0" }],
          }),
        ),
      ],
      organizations: [],
    }),
  );
  assert.match(
    observedVersionsHtml,
    /Removed entries[\s\S]*observed versions: skill:alpha 1\.0\.0/,
  );
  assert.match(
    observedVersionsHtml,
    /Added entries[\s\S]*observed versions: tool:beta 1\.0\.0/,
  );
});

test("reports organization membership changes and stable-key detail changes", () => {
  const before = checkTrustState({
    grants: [
      saved(
        makeGrant({ scope: "provider", scopeId: "provider:one" }),
        "Old Name",
        "2026-12-01T00:00:00Z",
      ),
    ],
    organizations: [
      { login: "acme-org", membership: "unchecked" },
      { login: "beta-org", membership: "confirmed" },
    ],
  });
  const after = checkTrustState({
    grants: [
      saved(
        makeGrant({ scope: "provider", scopeId: "provider:one" }),
        "New Name",
        "2026-12-15T12:30:00Z",
      ),
    ],
    organizations: [
      { login: "acme-org", membership: "confirmed" },
      { login: "beta-org", membership: "unchecked" },
    ],
  });

  const diff = diffTrustSnapshots(before, after);
  assert.equal(diff.status, "changed");
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.equal(diff.changed.length, 3);

  const acme = diff.changed.find(
    (entry) => entry.identity.scopeId === "acme-org",
  );
  assert.ok(acme);
  assert.equal(acme.match, "same-key");
  assert.deepEqual(acme.changes, [
    { field: "membership", before: "unchecked", after: "confirmed" },
  ]);

  const beta = diff.changed.find(
    (entry) => entry.identity.scopeId === "beta-org",
  );
  assert.ok(beta);
  assert.equal(beta.match, "same-key");
  assert.deepEqual(beta.changes, [
    { field: "membership", before: "confirmed", after: "unchecked" },
  ]);

  const provider = diff.changed.find(
    (entry) => entry.identity.scopeId === "provider:one",
  );
  assert.ok(provider);
  assert.equal(provider.match, "same-key");
  assert.deepEqual(provider.changes, [
    { field: "label", before: "Old Name", after: "New Name" },
    {
      field: "savedAt",
      before: "2026-12-01T00:00:00Z",
      after: "2026-12-15T12:30:00Z",
    },
  ]);

  const html = renderTrustSettingsRefreshDiffPage(before, after);
  assert.match(html, /membership: unchecked .* confirmed/);
  assert.match(html, /membership: confirmed .* unchecked/);
  assert.match(html, /label: Old Name .* New Name/);
});

test("reports unambiguous approval version changes and preserves both keys", () => {
  const before = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          approvedVersion: "1.0.0",
        }),
        "Alpha",
        "2026-12-01T00:00:00Z",
      ),
      saved(
        makeGrant({
          scope: "belt",
          scopeId: "belt:web-check",
          itemId: "belt:web-check",
          approvedVersion: "2.1.0",
        }),
        "Web Check",
        "2026-12-01T00:00:00Z",
      ),
    ],
    organizations: [],
  });
  const after = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          approvedVersion: "1.1.0",
        }),
        "Alpha",
        "2026-12-01T00:00:00Z",
      ),
      saved(
        makeGrant({
          scope: "belt",
          scopeId: "belt:web-check",
          itemId: "belt:web-check",
          approvedVersion: "2.2.0",
        }),
        "Web Check",
        "2026-12-20T00:00:00Z",
      ),
    ],
    organizations: [],
  });

  const diff = diffTrustSnapshots(before, after);
  assert.equal(diff.status, "changed");
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.equal(diff.changed.length, 2);

  const skill = diff.changed.find(
    (entry) => entry.identity.scopeId === "skill:alpha",
  );
  assert.ok(skill);
  assert.equal(skill.match, "approval-version");
  assert.notEqual(skill.before.key, skill.after.key);
  assert.deepEqual(skill.changes, [
    { field: "version", before: "1.0.0", after: "1.1.0" },
  ]);

  const belt = diff.changed.find(
    (entry) => entry.identity.scopeId === "belt:web-check",
  );
  assert.ok(belt);
  assert.equal(belt.match, "approval-version");
  assert.deepEqual(belt.changes, [
    { field: "version", before: "2.1.0", after: "2.2.0" },
    {
      field: "savedAt",
      before: "2026-12-01T00:00:00Z",
      after: "2026-12-20T00:00:00Z",
    },
  ]);

  const html = renderTrustSettingsRefreshDiffPage(before, after);
  assert.match(html, /version: 1\.0\.0 .* 1\.1\.0/);
  assert.match(html, /version: 2\.1\.0 .* 2\.2\.0/);
});

test("pairs never-ask observed version changes and renders the item version", () => {
  const snapshot = (version) => {
    const grant = makeGrant({
      scope: "belt",
      scopeId: "belt:launch-website",
      itemId: "belt:launch-website",
      setting: "never-ask",
      observedVersions: [{ itemId: "skill:example", version }],
    });
    delete grant.approvedVersion;
    return checkTrustState({
      grants: [saved(grant, "Launch Website")],
      organizations: [],
    });
  };

  const before = snapshot("1.0.0");
  const after = snapshot("1.1.0");
  const diff = diffTrustSnapshots(before, after);
  const html = renderTrustSettingsRefreshDiffPage(before, after);

  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].match, "approval-version");
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.changed[0].changes, [
    {
      field: "version",
      before: "skill:example 1.0.0",
      after: "skill:example 1.1.0",
    },
  ]);
  assert.match(html, /version: skill:example 1\.0\.0 .* skill:example 1\.1\.0/);
});

test("does not guess edits for unrelated or ambiguous rows", () => {
  const before = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:first",
          approvedVersion: "1.0.0",
        }),
        "Shared",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:mode",
          setting: "one-time",
          approvedVersion: "1.0.0",
        }),
        "Mode",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:ops",
          operations: ["load"],
          approvedVersion: "1.0.0",
        }),
        "Ops",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:ambig",
          approvedVersion: "1.0.0",
        }),
        "Ambig 1",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:ambig",
          approvedVersion: "2.0.0",
        }),
        "Ambig 2",
      ),
      saved(
        makeGrant({
          scope: "provider",
          scopeId: "provider:p1",
          itemId: "provider:p1",
          approvedVersion: "1.0.0",
        }),
        "Provider 1",
      ),
    ],
    organizations: [],
  });
  const after = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:second",
          approvedVersion: "2.0.0",
        }),
        "Shared",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:mode",
          setting: "never-ask",
          approvedVersion: "2.0.0",
        }),
        "Mode",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:ops",
          operations: ["download", "load"],
          approvedVersion: "2.0.0",
        }),
        "Ops",
      ),
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:ambig",
          approvedVersion: "3.0.0",
        }),
        "Ambig 3",
      ),
      saved(
        makeGrant({
          scope: "provider",
          scopeId: "provider:p1",
          itemId: "provider:p1",
          approvedVersion: "2.0.0",
        }),
        "Provider 1",
      ),
    ],
    organizations: [],
  });

  const diff = diffTrustSnapshots(before, after);
  assert.deepEqual(diff.changed, []);
  assert.equal(diff.removed.length, 6);
  assert.equal(diff.added.length, 5);
});

test("does not pair a version change when an unchanged sibling shares its identity", () => {
  const grant = (approvedVersion) =>
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:shared",
        setting: "one-time",
        operations: ["load"],
        itemId: "skill:shared",
        approvedVersion,
      }),
      "Shared",
    );
  const before = checkTrustState({
    grants: [grant("1.0.0"), grant("2.0.0")],
    organizations: [],
  });
  const after = checkTrustState({
    grants: [grant("1.0.0"), grant("3.0.0")],
    organizations: [],
  });

  const diff = diffTrustSnapshots(before, after);
  assert.equal(diff.changed.length, 0);
  assert.deepEqual(
    diff.removed.map(({ row }) => row.version),
    ["2.0.0"],
  );
  assert.deepEqual(
    diff.added.map(({ row }) => row.version),
    ["3.0.0"],
  );
});

test("keeps group and scope identity visible beside duplicate labels", () => {
  const before = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
        }),
        "Alpha",
      ),
      saved(
        makeGrant({
          scope: "provider",
          scopeId: "provider:alpha",
          itemId: "provider:alpha",
          setting: "never-ask",
          operations: ["search"],
        }),
        "Alpha",
      ),
    ],
    organizations: [],
  });
  const after = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "provider",
          scopeId: "provider:alpha",
          itemId: "provider:alpha",
          setting: "never-ask",
          operations: ["search"],
        }),
        "Alpha",
      ),
      saved(
        makeGrant({
          scope: "source",
          scopeId: "source:alpha",
          itemId: "source:alpha",
          setting: "one-time-plus-updates",
          operations: ["search"],
        }),
        "Alpha",
      ),
    ],
    organizations: [],
  });

  const diff = diffTrustSnapshots(before, after);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.unchanged.length, 1);

  assert.equal(diff.removed[0].identity.duplicateLabel, true);
  assert.equal(diff.added[0].identity.duplicateLabel, true);
  assert.equal(diff.unchanged[0].identity.duplicateLabel, true);
  assert.match(diff.removed[0].identity.displayText, /approval/);
  assert.match(diff.removed[0].identity.displayText, /skill:alpha/);
  assert.match(diff.added[0].identity.displayText, /source/);
  assert.match(diff.added[0].identity.displayText, /source:alpha/);

  const html = renderTrustSettingsRefreshDiffPage(before, after);
  assert.match(html, /Alpha \[approval · skill:alpha\]/);
  assert.match(html, /Alpha \[source · source:alpha\]/);
});

test("strips control characters, escapes HTML, and rejects malformed inputs", () => {
  const before = checkTrustState({
    grants: [
      saved(
        makeGrant({
          scope: "skill",
          scopeId: "skill:<x>\u202e",
          itemId: "skill:<x>\u202e",
        }),
        "Bad\u0007<b>Label</b>",
      ),
    ],
    organizations: [],
  });

  const diff = diffTrustSnapshots(before, emptyTrustState);
  const view = renderTrustSettingsRefreshDiffView(diff);
  assert.equal(view.title, "Trust settings changes");
  const html = renderTrustSettingsRefreshDiffPage(before, emptyTrustState);
  const update = renderTrustSettingsRefreshDiffUpdate(before, emptyTrustState);
  assert.doesNotMatch(html, /\u0007|\u202e|<b>/);
  assert.match(html, /&lt;b&gt;Label&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<form|<button|<a\b|trust-remove/i);
  assert.doesNotMatch(update.main, /<form|<button|href=|trust-remove/i);

  assert.throws(() => diffTrustSnapshots(null, emptyTrustState), TypeError);
  assert.throws(() => diffTrustSnapshots(emptyTrustState, {}), TypeError);
});
