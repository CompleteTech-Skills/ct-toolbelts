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
  assert.deepEqual(details[0].operations, []);
  const html = renderNodes([trustOperationDetails(state)]);
  assert.match(html, /marked organization/);
  assert.match(html, /no approval record/);
  assert.doesNotMatch(html, /<button|<form|type="checkbox"/);
});
