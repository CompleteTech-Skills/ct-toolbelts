import test from "node:test";
import assert from "node:assert/strict";
import { listTrust, removeTrust } from "../packages/core/src/trust-settings.ts";
import {
  buildTrustOperationDetails,
  trustOperationDetails,
} from "../packages/picker/src/trust-operation-details.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const saved = (grant, savedAt) => ({
  grant,
  label: "Same label",
  savedAt,
});

const grant = (operations, itemId, approvedVersion) => ({
  valid: true,
  scope: "skill",
  scopeId: "skill:shared",
  setting: "one-time-plus-updates",
  operations,
  itemId,
  approvedVersion,
});

test("associates identical labels by validated evidence across reorder and refresh", () => {
  const first = saved(
    grant(["load"], "skill:load", "v-load"),
    "2026-12-30T01:00:00Z",
  );
  const second = saved(
    grant(["download", "search"], "skill:download", "v-download"),
    "2026-12-30T02:00:00Z",
  );
  const organizationGrant = {
    grant: {
      valid: true,
      scope: "organization",
      scopeId: "Example-Org",
      setting: "never-ask",
      operations: ["load"],
    },
    label: "Same label",
    savedAt: "2026-12-30T03:00:00Z",
  };
  const state = {
    grants: [first, second, organizationGrant],
    organizations: [{ login: "Example-Org", membership: "confirmed" }],
  };
  const original = structuredClone(state);

  const details = buildTrustOperationDetails(state);
  const approvals = details.filter((entry) => entry.kind === "approval");
  assert.equal(approvals.length, 3);
  assert.deepEqual(
    approvals
      .map(({ operations, itemId, version, savedAt }) => ({
        operations,
        itemId,
        version,
        savedAt,
      }))
      .sort(
        (a, b) =>
          a.operations.join().localeCompare(b.operations.join()) ||
          String(a.itemId).localeCompare(String(b.itemId)),
      ),
    [
      {
        operations: ["download", "search"],
        itemId: "skill:download",
        version: "v-download",
        savedAt: "2026-12-30T02:00:00Z",
      },
      {
        operations: ["load"],
        itemId: "skill:load",
        version: "v-load",
        savedAt: "2026-12-30T01:00:00Z",
      },
      {
        operations: ["load"],
        itemId: null,
        version: null,
        savedAt: "2026-12-30T03:00:00Z",
      },
    ].sort(
      (a, b) =>
        a.operations.join().localeCompare(b.operations.join()) ||
        String(a.itemId).localeCompare(String(b.itemId)),
    ),
  );
  const mark = details.find((entry) => entry.kind === "organization-marking");
  assert.ok(mark);
  assert.equal(mark.row.label, "Example-Org");
  assert.deepEqual(mark.operations, []);
  assert.equal(mark.version, null);

  const reordered = buildTrustOperationDetails({
    grants: [second, first, organizationGrant],
    organizations: state.organizations,
  });
  const identity = (entries) =>
    entries
      .filter((entry) => entry.kind === "approval")
      .map(({ row, operations, itemId, version, savedAt }) => ({
        key: row.key,
        operations,
        itemId,
        version,
        savedAt,
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
  assert.deepEqual(identity(reordered), identity(details));

  const selected = listTrust(state).find((row) => row.version === "v-load");
  assert.ok(selected);
  const copy = structuredClone(state);
  const removed = removeTrust(copy, selected.key, "user");
  assert.equal(removed.status, "removed");
  const refreshed = buildTrustOperationDetails(removed.state);
  assert.equal(
    refreshed.some((entry) => entry.row.key === selected.key),
    false,
  );
  const retained = refreshed.find((entry) => entry.version === "v-download");
  assert.ok(retained);
  assert.deepEqual(retained.operations, ["download", "search"]);
  assert.equal(retained.itemId, "skill:download");
  assert.equal(retained.savedAt, "2026-12-30T02:00:00Z");
  assert.deepEqual(state, original);
});

test("does not guess evidence for membership marks or render permission controls", () => {
  const state = {
    grants: [],
    organizations: [{ login: "NoEvidence", membership: "unchecked" }],
  };
  const details = buildTrustOperationDetails(state);
  assert.equal(details.length, 1);
  assert.equal(details[0].kind, "organization-marking");
  assert.equal(details[0].valid, null);
  assert.equal(details[0].observedVersions, null);
  assert.deepEqual(details[0].operations, []);
  const html = renderNodes([trustOperationDetails(state)]);
  assert.match(html, /marked organization/);
  assertField(html, "Membership", '"unchecked"');
  assert.doesNotMatch(html, /<dt>Version<|<dt>Operations</);
  assert.match(html, /no approval record/);
  assert.doesNotMatch(html, /<button|<form|type="checkbox"/);
});

function providerState(...overrides) {
  return {
    grants: overrides.map((fields) =>
      saved(
        {
          valid: true,
          scope: "provider",
          scopeId: "example",
          setting: "never-ask",
          operations: ["load"],
          ...fields,
        },
        "2026-12-30T01:00:00Z",
      ),
    ),
    organizations: [],
  };
}

// Match the rendered rows to the original grants even when listTrust sorts them.
function renderedGrants(state) {
  const rows = listTrust(state);
  const details = buildTrustOperationDetails(state);
  const html = renderNodes([trustOperationDetails(state)]);
  const items = html.match(/<li>.*?<\/li>/gs) ?? [];
  assert.equal(items.length, state.grants.length);
  return state.grants.map((entry) => {
    const [row] = listTrust({ grants: [entry], organizations: [] });
    const index = rows.findIndex(({ key }) => key === row.key);
    assert.equal(details[index].row.key, row.key);
    return { detail: details[index], html: items[index] };
  });
}

function assertField(html, label, text) {
  const field = `<dt>${label}</dt><dd>${text.replaceAll('"', "&quot;")}</dd>`;
  assert.ok(html.includes(field), `Missing ${field} in ${html}`);
}

function assertObservation(html, item, version) {
  const pair = html
    .match(/<dl>.*?<\/dl>/gs)
    ?.find((group) =>
      group.includes(`<dt>Observed item</dt><dd>&quot;${item}&quot;</dd>`),
    );
  assert.ok(pair, `Missing observed item ${item}`);
  assertField(pair, "Observed version", `"${version}"`);
}

test("labels otherwise identical valid and invalid records separately", () => {
  const [valid, invalid] = renderedGrants(providerState({}, { valid: false }));
  assert.match(invalid.html, /invalid record/);
  assert.match(valid.html, /\bvalid record/);
  assert.doesNotMatch(valid.html, /invalid/);
  assert.equal(invalid.detail.valid, false);
  assert.equal(valid.detail.valid, true);
});

test("shows the observed version belonging to each scope grant", () => {
  const state = providerState(
    ...["v2", "v1"].map((version) => ({
      observedVersions: [{ itemId: "skill:a", version }],
    })),
  );
  const [second, first] = renderedGrants(state);
  assertObservation(first.html, "skill:a", "v1");
  assert.doesNotMatch(first.html, /v2/);
  assertObservation(second.html, "skill:a", "v2");
  assert.doesNotMatch(second.html, /v1/);
  assert.equal(first.detail.itemId, null);
  assert.equal(first.detail.version, null);
  assert.deepEqual(
    first.detail.observedVersions,
    state.grants[1].grant.observedVersions,
  );
});

test("keeps every observation separate from direct approval evidence", () => {
  const state = providerState({
    itemId: "skill:direct",
    approvedVersion: "v3",
    observedVersions: [
      { itemId: "skill:a", version: "v1" },
      { itemId: "skill:b", version: "v2" },
    ],
  });
  const [{ html }] = renderedGrants(state);
  assertField(html, "Item", '"skill:direct"');
  assertField(html, "Version", '"v3"');
  assertObservation(html, "skill:a", "v1");
  assertObservation(html, "skill:b", "v2");
});

test("distinguishes an empty observation list from absent history", () => {
  const [absent, empty] = renderedGrants(
    providerState({}, { observedVersions: [] }),
  );
  assertField(empty.html, "Observed versions", "none");
  assert.doesNotMatch(absent.html, /observed/i);
  assert.deepEqual(empty.detail.observedVersions, []);
  assert.equal(absent.detail.observedVersions, null);
});

test("preserves repeated operations that distinguish saved rows", () => {
  const [single, repeated] = renderedGrants(
    providerState({}, { operations: ["load", "load"] }),
  );
  assertField(repeated.html, "Operations", '"load", "load"');
  assertField(single.html, "Operations", '"load"');
});

test("an item containing a version label cannot stand in for a saved version", () => {
  const [missing, approved] = renderedGrants(
    providerState(
      { itemId: "skill:a · version: v1" },
      { itemId: "skill:a", approvedVersion: "v1" },
    ),
  );
  assert.notEqual(missing.html, approved.html);
  assertField(missing.html, "Item", '"skill:a · version: v1"');
  assertField(missing.html, "Version", "not saved");
  assertField(approved.html, "Item", '"skill:a"');
  assertField(approved.html, "Version", '"v1"');
});

test("a separator inside an observed value cannot change the item/version pairing", () => {
  const [longItem, longVersion] = renderedGrants(
    providerState(
      {
        observedVersions: [
          { itemId: "skill:a, observed version: v1", version: "v2" },
        ],
      },
      {
        observedVersions: [
          { itemId: "skill:a", version: "v1, observed version: v2" },
        ],
      },
    ),
  );
  assert.notEqual(longItem.html, longVersion.html);
  assertObservation(longItem.html, "skill:a, observed version: v1", "v2");
  assertObservation(longVersion.html, "skill:a", "v1, observed version: v2");
});

test("quotes and escapes saved text without collapsing distinct values", () => {
  const state = providerState({
    scopeId: "example  team",
    itemId: 'a"b\\c',
    approvedVersion: "not saved",
    observedVersions: [{ itemId: "one\ntwo", version: "v\t2\u202e" }],
  });
  state.grants[0].label = 'My "label"';
  state.grants[0].savedAt = "day <1> & time";
  const [{ html }] = renderedGrants(state);
  assert.ok(
    html.includes(
      String.raw`<strong>&quot;My \&quot;label\&quot;&quot;</strong>`,
    ),
  );
  assertField(html, "Scope", '"provider"');
  assertField(html, "Scope ID", String.raw`"example\u0020 team"`);
  assertField(html, "Item", String.raw`"a\"b\\c"`);
  assertField(html, "Version", '"not saved"');
  assertObservation(html, String.raw`one\ntwo`, String.raw`v\t2\u202e`);
  assertField(html, "Setting", '"never-ask"');
  assertField(html, "Saved", '"day &lt;1&gt; &amp; time"');
});

test("distinguishes an observed version with a zero-width space from plain text and a literal escape", () => {
  const state = providerState(
    ...["v1", "v1\u200b", "v1\\u200b"].map((version) => ({
      observedVersions: [{ itemId: "skill:a", version }],
    })),
  );
  const [plain, invisible, literal] = renderedGrants(state);
  assertObservation(plain.html, "skill:a", "v1");
  assertObservation(invisible.html, "skill:a", "v1\\u200b");
  assertObservation(literal.html, "skill:a", "v1\\\\u200b");
});

test("shows controls, format characters and full Unicode variation selectors in saved fields", () => {
  const [{ html }] = renderedGrants(
    providerState({
      scopeId: "example\u0085",
      itemId: "skill:\u200da",
      approvedVersion: "v1\ufe0f",
      observedVersions: [{ itemId: "skill:\u{e0100}", version: "v1\u{e0101}" }],
    }),
  );
  assertField(html, "Scope ID", '"example\\u0085"');
  assertField(html, "Item", '"skill:\\u200da"');
  assertField(html, "Version", '"v1\\ufe0f"');
  assertObservation(html, "skill:\\udb40\\udd00", "v1\\udb40\\udd01");
});

test("canonically equivalent observed item IDs stay distinct after NFC normalization", () => {
  const ids = ["skill:caf\u00e9", "skill:cafe\u0301", "skill:cafe\u0341"];
  const state = providerState(
    ...ids.map((itemId) => ({
      observedVersions: [{ itemId, version: "v1" }],
    })),
  );
  const rows = renderedGrants(state);
  const normalized = rows.map(({ html }) => html.normalize("NFC"));
  assert.equal(new Set(normalized).size, ids.length);
  assertField(rows[0].html, "Observed item", `"${ids[0]}"`);
  assert.match(rows[1].html, /U\+0065 U\+0301/);
  assert.match(rows[2].html, /U\+0065 U\+0341/);

  const removed = removeTrust(state, rows[1].detail.row.key, "user");
  assert.equal(removed.status, "removed");
  assert.deepEqual(removed.state.grants, [state.grants[0], state.grants[2]]);
});

test("shows original code points alongside readable non-NFC text in saved fields", () => {
  const value = "\u{2f800}";
  const state = providerState({
    scopeId: value,
    itemId: value,
    approvedVersion: value,
    observedVersions: [{ itemId: "skill:a", version: value }],
  });
  state.grants[0].label = value;
  state.grants[0].savedAt = value;
  const [{ html }] = renderedGrants(state);
  for (const label of [
    "Scope ID",
    "Item",
    "Version",
    "Observed version",
    "Saved",
  ]) {
    assertField(html, label, `"${value}" (U+2F800)`);
  }
  assert.ok(html.includes(`<strong>&quot;${value}&quot; (U+2F800)</strong>`));
});
