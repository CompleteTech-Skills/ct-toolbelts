import test from "node:test";
import assert from "node:assert/strict";
import {
  summarizeUnknownProviderOrigins,
  unknownProviderOriginsSection,
  unknownProviderOriginsView,
} from "../packages/picker/src/belt-review-unknown-provider-origins.ts";
import {
  providerGroupKey,
  readBeltApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const FALLBACK_LABEL = "Provider not known";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

function makeItem(overrides = {}) {
  return {
    id: "item-1",
    kind: "skill",
    name: "audit",
    version: "1.0.0",
    provider: null,
    trust: "Unverified trust",
    flags: [],
    decision: decision("approval-required"),
    ...overrides,
  };
}

function makeRequest(items, overrides = {}) {
  return {
    requestId: "req-unknown-origins",
    belt: "mixed-belt",
    items,
    ...overrides,
  };
}

function extractHiddenItems(html) {
  const values = [];
  const regex = /<input[^>]*name="item"[^>]*value="([^"]*)"/g;
  let match;
  while ((match = regex.exec(html)) !== null) {
    values.push(
      match[1]
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
    );
  }
  return values;
}

function assertNoApprovalControls(html) {
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<select\b/i);
}

test("separates unknown-provider items with supplied origins from those without across ask, covered, and blocked", () => {
  const request = makeRequest([
    makeItem({
      id: "known:skill:1",
      kind: "skill",
      name: "known-lint",
      version: "2.0.0",
      provider: "Acme Corp",
      trust: "Verified",
      flags: ["network"],
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/acme/skills",
        path: "skills/lint",
      },
    }),
    makeItem({
      id: "unk:ask:repo",
      kind: "skill",
      name: "repo-check",
      version: "1.1.0",
      provider: null,
      trust: "Community",
      flags: ["filesystem"],
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/example-org/checks",
        path: "skills/repo-check",
      },
    }),
    makeItem({
      id: "unk:ask:server",
      kind: "tool",
      name: "server-check",
      version: "sha256:aaaa",
      provider: null,
      trust: "Local",
      flags: ["exec", "network"],
      decision: decision("approval-required"),
      origin: { kind: "tool", server: "local-check-server" },
    }),
    makeItem({
      id: "unk:ask:missing",
      kind: "skill",
      name: "no-origin-ask",
      version: "0.3.0",
      provider: null,
      trust: "Not verified",
      flags: [],
      decision: decision("approval-required"),
      origin: undefined,
    }),
    makeItem({
      id: "unk:covered:repo",
      kind: "skill",
      name: "covered-repo",
      version: "3.0.0",
      provider: null,
      trust: "Approved locally",
      flags: ["pinned"],
      decision: decision("allowed", "Previously approved"),
      origin: {
        kind: "skill",
        repo: "github.com/example-org/covered",
        path: "skills/covered-repo",
      },
    }),
    makeItem({
      id: "unk:covered:missing",
      kind: "tool",
      name: "covered-no-origin",
      version: "sha256:bbbb",
      provider: null,
      trust: "Approved locally",
      flags: [],
      decision: decision("soft-warning", "Patch update available"),
      origin: undefined,
    }),
    makeItem({
      id: "unk:blocked:repo",
      kind: "skill",
      name: "blocked-repo",
      version: "0.9.0",
      provider: null,
      trust: "Not verified",
      flags: ["scan-alert"],
      decision: decision("paused", "Scan blocked this item"),
      origin: {
        kind: "skill",
        repo: "github.com/example-org/paused",
        path: "skills/blocked-repo",
      },
    }),
    makeItem({
      id: "unk:blocked:missing",
      kind: "tool",
      name: "blocked-no-origin",
      version: "sha256:cccc",
      provider: null,
      trust: "Not verified",
      flags: ["missing-hash"],
      decision: decision("unverified", "Item facts missing"),
      origin: { kind: "tool", server: "   " },
    }),
  ]);

  const summary = summarizeUnknownProviderOrigins(request);
  assert.equal(summary.readOnly, true);
  assert.equal(summary.requestId, "req-unknown-origins");
  assert.equal(summary.belt, "mixed-belt");
  assert.equal(summary.fallbackGroupKey, providerGroupKey(null));
  assert.equal(summary.fallbackGroupLabel, FALLBACK_LABEL);
  assert.equal(summary.unknownProvider.publisherEstablished, false);
  assert.equal(summary.unknownProvider.totalCount, 7);
  assert.equal(summary.unknownProvider.withOriginCount, 4);
  assert.equal(summary.unknownProvider.withoutOriginCount, 3);

  assert.deepEqual(
    summary.unknownProvider.sections.ask.withOrigin.map((e) => e.id),
    ["unk:ask:repo", "unk:ask:server"],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.ask.withoutOrigin.map((e) => e.id),
    ["unk:ask:missing"],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.covered.withOrigin.map((e) => e.id),
    ["unk:covered:repo"],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.covered.withoutOrigin.map((e) => e.id),
    ["unk:covered:missing"],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.blocked.withOrigin.map((e) => e.id),
    ["unk:blocked:repo"],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.blocked.withoutOrigin.map((e) => e.id),
    ["unk:blocked:missing"],
  );

  // Only ask items produce questions; covered and blocked acquire no question.
  assert.deepEqual(summary.unknownProvider.questionIds, [
    "unk:ask:missing",
    "unk:ask:repo",
    "unk:ask:server",
  ]);
  assert.deepEqual(summary.allQuestionIds, [
    "known:skill:1",
    "unk:ask:missing",
    "unk:ask:repo",
    "unk:ask:server",
  ]);

  // Named provider stays separate.
  assert.equal(summary.namedProviders.length, 1);
  assert.equal(summary.namedProviders[0].provider, "Acme Corp");
  assert.deepEqual(
    summary.namedProviders[0].ask.map((e) => e.id),
    ["known:skill:1"],
  );

  const view = unknownProviderOriginsView(request, []);
  const html = renderPage(view);

  assert.match(html, /Covered items: 2/);
  assert.match(html, /Blocked items: 2/);
  assert.match(html, /Items needing approval: 4/);
  assert.match(html, /With supplied origin/);
  assert.match(html, /Without origin details/);

  // Available origin and version appear alongside names; trust and flags preserved.
  assert.match(html, /repo-check/);
  assert.match(html, /1\.1\.0/);
  assert.match(html, /github\.com\/example-org\/checks/);
  assert.match(html, /skills\/repo-check/);
  assert.match(html, /local-check-server/);
  assert.match(html, /Community/);
  assert.match(html, /filesystem/);
  assert.match(html, /exec, network/);
  assert.match(html, /No flags/);
  assert.match(html, /Scan blocked this item/);
  assert.match(html, /Patch update available/);
  assert.match(html, /does not establish a publisher/i);

  // Hidden approval inputs cover only ask items — never covered or blocked.
  const hidden = extractHiddenItems(html);
  const approval = readBeltApproval(
    { request: [request.requestId], item: hidden },
    request,
  );
  assert.equal(approval.ok, true);
  assert.deepEqual(
    approval.approved.map((entry) => entry.id),
    ["known:skill:1", "unk:ask:missing", "unk:ask:repo", "unk:ask:server"],
  );
  assert.ok(!hidden.some((v) => v.includes("unk:covered:")));
  assert.ok(!hidden.some((v) => v.includes("unk:blocked:")));
});

test("keeps a real provider whose label resembles the fallback separate from unknown items", () => {
  const request = makeRequest([
    makeItem({
      id: "real:exact",
      name: "helper",
      provider: FALLBACK_LABEL,
      version: "1.0.0",
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/real-org/helper",
        path: "skills/helper",
      },
    }),
    makeItem({
      id: "real:case",
      name: "helper",
      provider: "provider not known",
      version: "1.1.0",
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/lower-org/helper",
        path: "skills/helper",
      },
    }),
    makeItem({
      id: "real:spaced",
      name: "helper",
      provider: " Provider not known ",
      version: "1.2.0",
      decision: decision("allowed"),
      origin: {
        kind: "skill",
        repo: "github.com/spaced-org/helper",
        path: "skills/helper",
      },
    }),
    makeItem({
      id: "unk:origin",
      name: "helper",
      provider: null,
      version: "1.3.0",
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/no-publisher/helper",
        path: "skills/helper",
      },
    }),
    makeItem({
      id: "unk:none",
      name: "helper",
      provider: null,
      version: "1.4.0",
      decision: decision("approval-required"),
      origin: undefined,
    }),
  ]);

  const summary = summarizeUnknownProviderOrigins(request);
  assert.equal(summary.hasFallbackCollision, true);
  assert.equal(summary.namedProviders.length, 3);
  assert.deepEqual(
    summary.namedProviders.map((group) => group.provider),
    [" Provider not known ", FALLBACK_LABEL, "provider not known"],
  );
  assert.notEqual(
    summary.fallbackGroupLabel,
    summary.namedProviders.find((g) => g.provider === FALLBACK_LABEL).label,
  );
  assert.equal(summary.unknownProvider.totalCount, 2);
  assert.equal(summary.unknownProvider.withOriginCount, 1);
  assert.equal(summary.unknownProvider.withoutOriginCount, 1);
  assert.deepEqual(summary.unknownProvider.questionIds, [
    "unk:none",
    "unk:origin",
  ]);
  assert.equal(summary.unknownProvider.publisherEstablished, false);

  const sectionHtml = renderNodes([unknownProviderOriginsSection(request)]);
  assertNoApprovalControls(sectionHtml);
  assert.match(sectionHtml, /unknown publisher/);
  assert.match(sectionHtml, /named provider/);
  assert.match(sectionHtml, /github\.com\/no-publisher\/helper/);
  assert.match(sectionHtml, /No origin details supplied/);
});

test("handles repeated names across kinds and preserves both items", () => {
  const request = makeRequest([
    makeItem({
      id: "unk:tool:check:1",
      kind: "tool",
      name: "check",
      version: "sha256:1111",
      provider: null,
      trust: "Community",
      flags: ["network"],
      decision: decision("approval-required"),
      origin: { kind: "tool", server: "check-mcp" },
    }),
    makeItem({
      id: "unk:skill:check:1",
      kind: "skill",
      name: "check",
      version: "2.0.0",
      provider: null,
      trust: "Not verified",
      flags: ["exec"],
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/org-a/check",
        path: "skills/check",
      },
    }),
    makeItem({
      id: "unk:skill:check:2",
      kind: "skill",
      name: "check",
      version: "2.1.0",
      provider: null,
      trust: "Not verified",
      flags: [],
      decision: decision("approval-required"),
      origin: undefined,
    }),
    makeItem({
      id: "unk:tool:check:2",
      kind: "tool",
      name: "check",
      version: "sha256:2222",
      provider: null,
      trust: "Approved",
      flags: ["pinned"],
      decision: decision("allowed"),
      origin: { kind: "tool", server: "covered-check-mcp" },
    }),
  ]);

  const summary = summarizeUnknownProviderOrigins(request);
  assert.deepEqual(
    summary.unknownProvider.sections.ask.withOrigin.map((e) => [
      e.id,
      e.kind,
      e.name,
      e.version,
    ]),
    [
      ["unk:skill:check:1", "skill", "check", "2.0.0"],
      ["unk:tool:check:1", "tool", "check", "sha256:1111"],
    ],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.ask.withoutOrigin.map((e) => [
      e.id,
      e.kind,
      e.version,
    ]),
    [["unk:skill:check:2", "skill", "2.1.0"]],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.covered.withOrigin.map((e) => e.id),
    ["unk:tool:check:2"],
  );
  assert.ok(
    !summary.unknownProvider.questionIds.includes("unk:tool:check:2"),
    "covered tool with repeated name must acquire no question",
  );
});

test("keeps unresolved items with identical labels distinct and deterministic", () => {
  const first = makeItem({
    id: "unk:unres:b",
    kind: "skill",
    name: "duplicate-label",
    version: "1.0.0",
    provider: null,
    trust: "Not verified",
    flags: ["ambiguous"],
    decision: decision("unverified", "Duplicate facts"),
    origin: undefined,
  });
  const second = makeItem({
    id: "unk:unres:a",
    kind: "skill",
    name: "duplicate-label",
    version: "1.0.0",
    provider: null,
    trust: "Not verified",
    flags: ["ambiguous"],
    decision: decision("unverified", "Duplicate facts"),
    origin: undefined,
  });

  const forward = summarizeUnknownProviderOrigins(makeRequest([first, second]));
  const reversed = summarizeUnknownProviderOrigins(
    makeRequest([second, first]),
  );

  assert.deepEqual(forward, reversed);
  assert.equal(
    forward.unknownProvider.sections.blocked.withoutOrigin.length,
    2,
  );
  assert.deepEqual(
    forward.unknownProvider.sections.blocked.withoutOrigin.map((e) => e.id),
    ["unk:unres:a", "unk:unres:b"],
  );
  assert.deepEqual(forward.unknownProvider.questionIds, []);

  const html = renderNodes([
    unknownProviderOriginsSection(makeRequest([first, second])),
  ]);
  assertNoApprovalControls(html);
  assert.match(html, /unk:unres:a/);
  assert.match(html, /unk:unres:b/);
});

test("moves one item to supplied origin on refresh without establishing a publisher", () => {
  const itemWithoutOrigin = makeItem({
    id: "unk:refresh-1",
    kind: "skill",
    name: "refresh-skill",
    version: "1.2.3",
    provider: null,
    trust: "Not verified",
    flags: ["network"],
    decision: decision("approval-required"),
    origin: undefined,
  });
  const itemStillMissing = makeItem({
    id: "unk:refresh-2",
    kind: "tool",
    name: "still-missing",
    version: "sha256:9999",
    provider: null,
    trust: "Not verified",
    flags: [],
    decision: decision("approval-required"),
    origin: undefined,
  });

  const beforeRequest = makeRequest([itemWithoutOrigin, itemStillMissing]);
  const afterRequest = makeRequest([
    {
      ...itemWithoutOrigin,
      origin: {
        kind: "skill",
        repo: "github.com/claimed-org/skills",
        path: "skills/refresh-skill",
      },
    },
    itemStillMissing,
  ]);

  const before = summarizeUnknownProviderOrigins(beforeRequest);
  const after = summarizeUnknownProviderOrigins(afterRequest);
  const beforeAgain = summarizeUnknownProviderOrigins(beforeRequest);

  assert.equal(before.unknownProvider.withOriginCount, 0);
  assert.equal(before.unknownProvider.withoutOriginCount, 2);

  assert.equal(after.unknownProvider.withOriginCount, 1);
  assert.equal(after.unknownProvider.withoutOriginCount, 1);
  assert.deepEqual(
    after.unknownProvider.sections.ask.withOrigin.map((e) => e.id),
    ["unk:refresh-1"],
  );
  assert.deepEqual(
    after.unknownProvider.sections.ask.withoutOrigin.map((e) => e.id),
    ["unk:refresh-2"],
  );
  assert.equal(after.unknownProvider.publisherEstablished, false);
  assert.equal(after.namedProviders.length, 0);
  assert.equal(after.unknownProvider.sections.ask.withOrigin[0].provider, null);

  // Origin text never leaks into provider names even if it looks like one.
  assert.deepEqual(beforeAgain, before);
});

test("origin text resembling a publisher never establishes a provider and partial/mismatched origins are explicit", () => {
  const request = makeRequest([
    makeItem({
      id: "unk:spoof-server",
      kind: "tool",
      name: "spoof-tool",
      version: "sha256:dead",
      provider: null,
      trust: "Not verified",
      flags: [],
      decision: decision("approval-required"),
      origin: { kind: "tool", server: "Official Trusted Publisher" },
    }),
    makeItem({
      id: "unk:partial-skill",
      kind: "skill",
      name: "partial-skill",
      version: "0.1.0",
      provider: null,
      trust: "Not verified",
      flags: [],
      decision: decision("approval-required"),
      origin: { kind: "skill", repo: "github.com/org/partial", path: "" },
    }),
    makeItem({
      id: "unk:mismatch-kind",
      kind: "tool",
      name: "mismatch-tool",
      version: "sha256:beef",
      provider: null,
      trust: "Not verified",
      flags: [],
      decision: decision("approval-required"),
      origin: {
        kind: "skill",
        repo: "github.com/org/wrong-kind",
        path: "skills/x",
      },
    }),
  ]);

  const summary = summarizeUnknownProviderOrigins(request);
  assert.equal(summary.namedProviders.length, 0);
  assert.equal(summary.unknownProvider.publisherEstablished, false);
  assert.deepEqual(
    summary.unknownProvider.sections.ask.withOrigin.map((e) => e.id),
    ["unk:partial-skill", "unk:spoof-server"],
  );
  assert.deepEqual(
    summary.unknownProvider.sections.ask.withoutOrigin.map((e) => e.id),
    ["unk:mismatch-kind"],
  );
  assert.match(
    summary.unknownProvider.sections.ask.withOrigin[0].origin.label,
    /folder not supplied/i,
  );
  assert.match(
    summary.unknownProvider.sections.ask.withoutOrigin[0].origin.label,
    /does not match item kind/i,
  );
});

test("does not mutate input, freezes output, and escapes HTML in rendered views", () => {
  const items = [
    makeItem({
      id: "unk:<xss>",
      kind: "tool",
      name: "tool<name>",
      version: "1.0.0",
      provider: null,
      trust: "<b>trust</b>",
      flags: ['flag"1'],
      decision: decision("approval-required"),
      origin: { kind: "tool", server: "<script>alert(1)</script>" },
    }),
  ];
  const snapshot = structuredClone(items);
  const request = makeRequest(items);

  const summary = summarizeUnknownProviderOrigins(request);
  assert.deepEqual(request.items, snapshot);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.unknownProvider), true);
  assert.equal(Object.isFrozen(summary.unknownProvider.sections.ask), true);
  assert.equal(
    Object.isFrozen(summary.unknownProvider.sections.ask.withOrigin),
    true,
  );
  assert.equal(
    Object.isFrozen(summary.unknownProvider.sections.ask.withOrigin[0]),
    true,
  );

  const html = renderPage(unknownProviderOriginsView(request, []));
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /tool&lt;name&gt;/);
  assert.match(html, /&lt;b&gt;trust&lt;\/b&gt;/);
});
