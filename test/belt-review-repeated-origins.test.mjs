import test from "node:test";
import assert from "node:assert/strict";
import {
  findRepeatedOrigins,
  repeatedOriginsSection,
  UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/belt-review-repeated-origins.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

function makeItem(overrides) {
  return {
    id: "item-1",
    kind: "skill",
    name: "audit",
    version: "1.0.0",
    provider: "Example Provider",
    trust: "Verified",
    flags: [],
    decision: decision("approval-required"),
    ...overrides,
  };
}

function makeRequest(items, overrides = {}) {
  return {
    requestId: "req-1",
    belt: "review-belt",
    items,
    ...overrides,
  };
}

function assertNoApprovalControls(html) {
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<select\b/i);
}

test("groups a skill and a tool sharing a name within the same provider", () => {
  const request = makeRequest([
    makeItem({
      id: "tool:shared-id",
      kind: "tool",
      name: "link-check",
      version: "2.1.0",
      provider: "Acme",
      trust: "Community",
      flags: ["network"],
      decision: decision("allowed"),
      origin: { kind: "tool", server: "acme-links-server" },
    }),
    makeItem({
      id: "skill:shared-id",
      kind: "skill",
      name: "link-check",
      version: "1.4.0",
      provider: "Acme",
      trust: "Verified",
      flags: ["filesystem", "exec"],
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/acme/skills",
        path: "skills/link-check",
      },
    }),
    makeItem({
      id: "skill:unique",
      kind: "skill",
      name: "formatter",
      version: "0.9.0",
      provider: "Acme",
      origin: {
        kind: "skill",
        repo: "github.com/acme/skills",
        path: "skills/formatter",
      },
    }),
  ]);

  const report = findRepeatedOrigins(request);
  assert.equal(report.readOnly, true);
  assert.equal(report.requestId, "req-1");
  assert.equal(report.belt, "review-belt");
  assert.equal(report.groupCount, 1);
  assert.equal(report.repeatedItemCount, 2);

  const [group] = report.groups;
  assert.equal(group.provider, "Acme");
  assert.equal(group.providerLabel, "Acme");
  assert.equal(group.name, "link-check");
  assert.equal(group.count, 2);

  assert.deepEqual(
    group.entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      version: entry.version,
      trust: entry.trust,
      flags: entry.flags,
      bucket: entry.bucket,
      statusLabel: entry.statusLabel,
      originLabel: entry.origin.label,
    })),
    [
      {
        id: "skill:shared-id",
        kind: "skill",
        version: "1.4.0",
        trust: "Verified",
        flags: ["filesystem", "exec"],
        bucket: "ask",
        statusLabel: "Needs decision",
        originLabel:
          "Repository: github.com/acme/skills, Folder: skills/link-check",
      },
      {
        id: "tool:shared-id",
        kind: "tool",
        version: "2.1.0",
        trust: "Community",
        flags: ["network"],
        bucket: "covered",
        statusLabel: "Covered",
        originLabel: "Server: acme-links-server",
      },
    ],
  );

  const html = renderNodes([repeatedOriginsSection(request)]);
  assertNoApprovalControls(html);
  assert.match(html, /Repeated names within a provider \(1\)/);
  assert.match(html, /Acme: link-check \(2 items\)/);
  assert.match(html, /skill:shared-id/);
  assert.match(html, /tool:shared-id/);
  assert.match(html, /Repository: github\.com\/acme\/skills/);
  assert.match(html, /Folder: skills\/link-check/);
  assert.match(html, /Server: acme-links-server/);
  assert.match(html, /Needs decision/);
  assert.match(html, /Covered/);
  assert.match(html, /filesystem, exec/);
  assert.match(html, /network/);
  assert.doesNotMatch(html, /formatter/);
});

test("distinguishes two repositories with matching paths side by side", () => {
  const request = makeRequest([
    makeItem({
      id: "skill:org-b:check",
      kind: "skill",
      name: "site-check",
      version: "1.0.0",
      provider: "Shared Host",
      trust: "Community",
      flags: ["external-fetch"],
      decision: decision("paused", "Scan failed"),
      origin: {
        kind: "skill",
        repo: "github.com/org-b/toolkit",
        path: "skills/site-check",
      },
    }),
    makeItem({
      id: "skill:org-a:check",
      kind: "skill",
      name: "site-check",
      version: "1.0.0",
      provider: "Shared Host",
      trust: "Verified",
      flags: [],
      decision: decision("soft-warning", "New patch version"),
      origin: {
        kind: "skill",
        repo: "github.com/org-a/toolkit",
        path: "skills/site-check",
      },
    }),
  ]);

  const report = findRepeatedOrigins(request);
  assert.equal(report.groupCount, 1);
  assert.equal(report.repeatedItemCount, 2);

  const [group] = report.groups;
  assert.deepEqual(
    group.entries.map((entry) => ({
      id: entry.id,
      repo: entry.origin.missing ? null : entry.origin.repo,
      path: entry.origin.missing ? null : entry.origin.path,
      statusLabel: entry.statusLabel,
      bucket: entry.bucket,
    })),
    [
      {
        id: "skill:org-a:check",
        repo: "github.com/org-a/toolkit",
        path: "skills/site-check",
        statusLabel: "Covered",
        bucket: "covered",
      },
      {
        id: "skill:org-b:check",
        repo: "github.com/org-b/toolkit",
        path: "skills/site-check",
        statusLabel: "Blocked",
        bucket: "blocked",
      },
    ],
  );

  const html = renderNodes([repeatedOriginsSection(request)]);
  assertNoApprovalControls(html);
  assert.match(html, /github\.com\/org-a\/toolkit/);
  assert.match(html, /github\.com\/org-b\/toolkit/);
  assert.match(html, /skills\/site-check/);
  assert.match(html, /No flags/);
  assert.match(html, /external-fetch/);
  assert.match(html, /Covered/);
  assert.match(html, /Blocked/);
});

test("keeps unknown provider separate, sorted last, and not merged with literal label", () => {
  const request = makeRequest([
    makeItem({
      id: "unknown-1",
      name: "helper",
      provider: null,
      decision: decision("approval-required"),
      origin: { kind: "skill", repo: "github.com/x/a", path: "skills/helper" },
    }),
    makeItem({
      id: "unknown-2",
      name: "helper",
      provider: null,
      decision: decision("unverified", "Missing signature"),
      origin: { kind: "skill", repo: "github.com/x/b", path: "skills/helper" },
    }),
    makeItem({
      id: "literal-1",
      name: "helper",
      provider: UNKNOWN_PROVIDER_LABEL,
      decision: decision("allowed"),
      origin: { kind: "skill", repo: "github.com/y/a", path: "skills/helper" },
    }),
    makeItem({
      id: "literal-2",
      name: "helper",
      provider: UNKNOWN_PROVIDER_LABEL,
      decision: decision("approval-required"),
      origin: { kind: "skill", repo: "github.com/y/b", path: "skills/helper" },
    }),
  ]);

  const report = findRepeatedOrigins(request);
  assert.equal(report.groupCount, 2);
  assert.equal(report.repeatedItemCount, 4);

  assert.equal(report.groups[0].provider, UNKNOWN_PROVIDER_LABEL);
  assert.equal(report.groups[0].providerLabel, UNKNOWN_PROVIDER_LABEL);
  assert.deepEqual(
    report.groups[0].entries.map((entry) => entry.id),
    ["literal-2", "literal-1"],
  );

  assert.equal(report.groups[1].provider, null);
  assert.equal(report.groups[1].providerLabel, UNKNOWN_PROVIDER_LABEL);
  assert.deepEqual(
    report.groups[1].entries.map((entry) => [entry.id, entry.statusLabel]),
    [
      ["unknown-1", "Needs decision"],
      ["unknown-2", "Blocked"],
    ],
  );
});

test("explains missing, mismatched, and blank origin data explicitly", () => {
  const request = makeRequest([
    makeItem({
      id: "missing-all",
      kind: "skill",
      name: "scanner",
      provider: "P1",
      origin: undefined,
    }),
    makeItem({
      id: "mismatch-kind",
      kind: "tool",
      name: "scanner",
      provider: "P1",
      origin: { kind: "skill", repo: "github.com/a/b", path: "skills/scanner" },
    }),
    makeItem({
      id: "blank-skill",
      kind: "skill",
      name: "scanner",
      provider: "P1",
      origin: { kind: "skill", repo: "   ", path: "" },
    }),
    makeItem({
      id: "blank-tool",
      kind: "tool",
      name: "scanner",
      provider: "P1",
      origin: { kind: "tool", server: "  " },
    }),
  ]);

  const report = findRepeatedOrigins(request);
  assert.equal(report.groupCount, 1);

  const byId = new Map(report.groups[0].entries.map((e) => [e.id, e.origin]));
  assert.equal(byId.get("missing-all").missing, true);
  assert.match(byId.get("missing-all").reason, /missing/i);

  assert.equal(byId.get("mismatch-kind").missing, true);
  assert.match(byId.get("mismatch-kind").reason, /does not match item kind/i);

  assert.equal(byId.get("blank-skill").missing, true);
  assert.match(byId.get("blank-skill").reason, /repository and folder path/i);

  assert.equal(byId.get("blank-tool").missing, true);
  assert.match(byId.get("blank-tool").reason, /server name/i);

  const html = renderNodes([repeatedOriginsSection(request)]);
  assertNoApprovalControls(html);
  assert.match(html, /Origin data is missing for this item\./);
  assert.match(html, /does not match item kind/);
  assert.match(html, /Skill origin is missing repository and folder path\./);
  assert.match(html, /Tool origin is missing server name\./);
});

test("does not group identical names when providers differ", () => {
  const request = makeRequest([
    makeItem({
      id: "a-1",
      name: "same-name",
      provider: "Provider A",
      origin: { kind: "skill", repo: "github.com/a/r", path: "skills/s" },
    }),
    makeItem({
      id: "b-1",
      name: "same-name",
      provider: "Provider B",
      origin: { kind: "skill", repo: "github.com/b/r", path: "skills/s" },
    }),
  ]);

  const report = findRepeatedOrigins(request);
  assert.equal(report.groupCount, 0);
  assert.equal(report.repeatedItemCount, 0);
  assert.deepEqual(report.groups, []);

  const html = renderNodes([repeatedOriginsSection(request)]);
  assertNoApprovalControls(html);
  assert.match(html, /Repeated names within a provider \(0\)/);
  assert.match(html, /No repeated names found within any provider\./);
});

test("refreshed request removing a duplicate drops the group with no persisted state", () => {
  const initial = makeRequest([
    makeItem({
      id: "dup-1",
      name: "deploy",
      provider: "Ops",
      origin: { kind: "skill", repo: "github.com/ops/a", path: "skills/d" },
    }),
    makeItem({
      id: "dup-2",
      name: "deploy",
      provider: "Ops",
      origin: { kind: "skill", repo: "github.com/ops/b", path: "skills/d" },
    }),
  ]);

  const refreshed = makeRequest([initial.items[0]]);

  const firstReport = findRepeatedOrigins(initial);
  const secondReport = findRepeatedOrigins(refreshed);
  const thirdReport = findRepeatedOrigins(initial);

  assert.equal(firstReport.groupCount, 1);
  assert.equal(secondReport.groupCount, 0);
  assert.equal(secondReport.repeatedItemCount, 0);
  assert.deepEqual(thirdReport, firstReport);

  const refreshedHtml = renderNodes([repeatedOriginsSection(refreshed)]);
  assertNoApprovalControls(refreshedHtml);
  assert.match(refreshedHtml, /No repeated names found within any provider\./);
  assert.doesNotMatch(refreshedHtml, /dup-2/);
});

test("does not mutate input request, freezes output, and escapes HTML text", () => {
  const items = [
    makeItem({
      id: "id-<1>",
      name: "escape<me>",
      provider: "Prov&Co",
      trust: "<b>trust</b>",
      flags: ['flag"1'],
      origin: {
        kind: "skill",
        repo: "github.com/a/<repo>",
        path: "skills/'path'",
      },
    }),
    makeItem({
      id: "id-2",
      kind: "tool",
      name: "escape<me>",
      provider: "Prov&Co",
      origin: {
        kind: "tool",
        server: "<script>srv</script>",
      },
    }),
  ];
  const snapshot = structuredClone(items);
  const request = makeRequest(items);

  const report = findRepeatedOrigins(request);
  assert.deepEqual(request.items, snapshot);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.groups), true);
  assert.equal(Object.isFrozen(report.groups[0]), true);
  assert.equal(Object.isFrozen(report.groups[0].entries), true);
  assert.equal(Object.isFrozen(report.groups[0].entries[0]), true);
  assert.equal(Object.isFrozen(report.groups[0].entries[0].flags), true);

  const html = renderNodes([repeatedOriginsSection(request)]);
  assertNoApprovalControls(html);
  assert.doesNotMatch(html, /<script>/i);
  assert.match(html, /&lt;script&gt;srv&lt;\/script&gt;/);
  assert.match(html, /Prov&amp;Co/);
  assert.match(html, /escape&lt;me&gt;/);
  assert.match(html, /&lt;b&gt;trust&lt;\/b&gt;/);
});
