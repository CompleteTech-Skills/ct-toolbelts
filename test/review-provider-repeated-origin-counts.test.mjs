import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewProgress,
  beltReviewProgressView,
  summarizeBeltReviewRequest,
  UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  findRepeatedOrigins,
  repeatedOriginsSection,
  UNKNOWN_PROVIDER_LABEL as REPEATED_UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/belt-review-repeated-origins.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import {
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const skillId = (repo, path) => ({ kind: "skill", repo, path });
const toolId = (server, name) => ({ kind: "tool", server, name });

const commit = (ch) => ch.repeat(40);
const fingerprint = (ch) => `sha256:${ch.repeat(64)}`;

const hiddenItems = (html) =>
  [...html.matchAll(/<input type="hidden" name="item" value="([^"]+)">/g)].map(
    ([, encoded]) => JSON.parse(encoded.replaceAll("&quot;", '"')),
  );

const askHeadings = (html) =>
  [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map(([, text]) => text);

const sectionHtmlFor = (html, heading) => {
  const start = html.indexOf(`<h2>${heading}</h2>`);
  assert.ok(start >= 0, `missing section heading: ${heading}`);
  const next = html.indexOf("<h2>", start + 1);
  return next === -1 ? html.slice(start) : html.slice(start, next);
};

const assertNoApprovalControls = (html) => {
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<select\b/i);
};

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function buildScenario() {
  const sharedRepo = "github.com/example-org/shared-skills";
  const serverName = "example-tools";
  const fallbackRepo = "github.com/example-org/literal-fallback";
  const unknownRepo = "github.com/example-org/unknown-origin";

  const items = [
    // Same-named sibling skills from one repository under provider "Acme".
    {
      kind: "skill",
      name: "check",
      repo: sharedRepo,
      path: "skills/alpha/check",
      commit: commit("1"),
    },
    {
      kind: "skill",
      name: "check",
      repo: sharedRepo,
      path: "skills/beta/check",
      commit: commit("2"),
    },
    {
      kind: "skill",
      name: "check",
      repo: sharedRepo,
      path: "skills/gamma/check",
      commit: commit("3"),
    },
    // Several tools from one server under provider "Acme" (one shares "check").
    {
      kind: "tool",
      server: serverName,
      package: "npm:@example-org/example-tools@1.2.3",
      tools: [
        { name: "check", fingerprint: fingerprint("a") },
        { name: "fetch_doc", fingerprint: fingerprint("b") },
        { name: "lint_text", fingerprint: fingerprint("c") },
      ],
    },
    // Literal provider equal to the fallback label with repeated-name siblings.
    {
      kind: "skill",
      name: "helper",
      repo: fallbackRepo,
      path: "skills/one",
      commit: commit("4"),
    },
    {
      kind: "skill",
      name: "helper",
      repo: fallbackRepo,
      path: "skills/two",
      commit: commit("5"),
    },
    // Unknown provider (null) with repeated-name siblings sharing the same name.
    {
      kind: "skill",
      name: "helper",
      repo: unknownRepo,
      path: "skills/one",
      commit: commit("6"),
    },
    {
      kind: "skill",
      name: "helper",
      repo: unknownRepo,
      path: "skills/two",
      commit: commit("7"),
    },
  ];

  const facts = [
    {
      identity: skillId(sharedRepo, "skills/alpha/check"),
      version: commit("1"),
      provider: "Acme",
      trust: "Verified publisher",
      flags: ["alpha-flag"],
      decision: decision("approval-required"),
    },
    {
      identity: skillId(sharedRepo, "skills/beta/check"),
      version: commit("2"),
      provider: "Acme",
      trust: "Org curated",
      flags: [],
      decision: decision("allowed"),
    },
    {
      identity: skillId(sharedRepo, "skills/gamma/check"),
      version: commit("3"),
      provider: "Acme",
      trust: "Community",
      flags: ["paused-flag"],
      decision: decision("paused", "Security hold on gamma check."),
    },
    {
      identity: toolId(serverName, "check"),
      version: fingerprint("a"),
      provider: "Acme",
      trust: "Tool verified",
      flags: ["network-access"],
      decision: decision("approval-required"),
    },
    {
      identity: toolId(serverName, "fetch_doc"),
      version: fingerprint("b"),
      provider: "Acme",
      trust: "Tool curated",
      flags: ["soft-update"],
      decision: decision("soft-warning", "Updated minor release."),
    },
    {
      identity: toolId(serverName, "lint_text"),
      version: fingerprint("c"),
      provider: "Acme",
      trust: "Tool community",
      flags: ["exec-hint"],
      decision: decision("approval-required"),
    },
    {
      identity: skillId(fallbackRepo, "skills/one"),
      version: commit("4"),
      provider: UNKNOWN_PROVIDER_LABEL,
      trust: "Named fallback trust A",
      flags: ["named-flag-1"],
      decision: decision("approval-required"),
    },
    {
      identity: skillId(fallbackRepo, "skills/two"),
      version: commit("5"),
      provider: UNKNOWN_PROVIDER_LABEL,
      trust: "Named fallback trust B",
      flags: [],
      decision: decision("allowed"),
    },
    {
      identity: skillId(unknownRepo, "skills/one"),
      version: commit("6"),
      provider: null,
      trust: "Unverified source A",
      flags: ["unknown-flag-1"],
      decision: decision("approval-required"),
    },
    {
      identity: skillId(unknownRepo, "skills/two"),
      version: commit("7"),
      provider: null,
      trust: "Unverified source B",
      flags: ["unknown-flag-2"],
      decision: decision("paused", "Unknown publisher paused."),
    },
  ];

  const belt = {
    format_version: 1,
    name: "repeated-origin-counts-belt",
    version: "1.0.0",
    items,
  };

  return { belt, facts, sharedRepo, serverName, fallbackRepo, unknownRepo };
}

test("repeated origin explanations agree with question counts across beltReviewRequest, summary, and rendered groups", () => {
  assert.equal(UNKNOWN_PROVIDER_LABEL, REPEATED_UNKNOWN_PROVIDER_LABEL);
  const { belt, facts, sharedRepo, serverName, fallbackRepo, unknownRepo } =
    buildScenario();
  const beltSnapshot = structuredClone(belt);
  const factsSnapshot = structuredClone(facts);

  const request = beltReviewRequest(belt, "req-counts", facts);
  const progress = summarizeBeltReviewRequest(request);
  assert.deepEqual(progress, beltReviewProgress(belt, "req-counts", facts));
  const repeated = findRepeatedOrigins(request);
  const sorted = sortForApproval(request.items);

  // Per-member counts even when origins (repo or server) repeat.
  assert.equal(request.items.length, 10);
  assert.equal(progress.total, 10);
  assert.equal(progress.needsDecision, 5);
  assert.equal(progress.covered, 3);
  assert.equal(progress.paused, 2);
  assert.equal(progress.unverified, 0);
  assert.equal(progress.blocked, 2);
  assert.equal(progress.hasApprovalQuestions, true);
  assert.equal(sorted.ask.length, progress.needsDecision);
  assert.equal(sorted.covered.length, progress.covered);
  assert.equal(sorted.blocked.length, progress.blocked);

  // Provider breakdown: Acme, literal fallback provider, then null provider.
  assert.equal(progress.providers.length, 3);
  const [acme, namedFallback, unknownProvider] = progress.providers;

  assert.equal(acme.provider, "Acme");
  assert.equal(acme.label, "Acme");
  assert.equal(acme.total, 6);
  assert.equal(acme.needsDecision, 3);
  assert.equal(acme.covered, 2);
  assert.equal(acme.paused, 1);
  assert.equal(acme.blocked, 1);

  assert.equal(namedFallback.provider, UNKNOWN_PROVIDER_LABEL);
  assert.equal(
    namedFallback.label,
    `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
  );
  assert.equal(namedFallback.total, 2);
  assert.equal(namedFallback.needsDecision, 1);
  assert.equal(namedFallback.covered, 1);
  assert.equal(namedFallback.paused, 0);
  assert.equal(namedFallback.blocked, 0);

  assert.equal(unknownProvider.provider, null);
  assert.equal(
    unknownProvider.label,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  );
  assert.equal(unknownProvider.total, 2);
  assert.equal(unknownProvider.needsDecision, 1);
  assert.equal(unknownProvider.covered, 0);
  assert.equal(unknownProvider.paused, 1);
  assert.equal(unknownProvider.blocked, 1);
  assert.notEqual(namedFallback.label, unknownProvider.label);

  // Repeated origins report: 3 groups (Acme:check=4, literal:helper=2, null:helper=2).
  assert.equal(repeated.readOnly, true);
  assert.equal(repeated.requestId, "req-counts");
  assert.equal(repeated.belt, belt.name);
  assert.equal(repeated.groupCount, 3);
  assert.equal(repeated.repeatedItemCount, 8);

  const [acmeCheck, literalHelper, unknownHelper] = repeated.groups;
  assert.equal(acmeCheck.provider, "Acme");
  assert.equal(acmeCheck.providerLabel, "Acme");
  assert.equal(acmeCheck.name, "check");
  assert.equal(acmeCheck.count, 4);

  assert.equal(literalHelper.provider, UNKNOWN_PROVIDER_LABEL);
  assert.equal(literalHelper.name, "helper");
  assert.equal(literalHelper.count, 2);

  assert.equal(unknownHelper.provider, null);
  assert.equal(unknownHelper.name, "helper");
  assert.equal(unknownHelper.count, 2);

  // Document current behavior: findRepeatedOrigins separates the two providers
  // by raw provider value (literal before null), but uses the raw fallback text
  // for both providerLabel fields rather than providerDisplayLabels().
  assert.equal(literalHelper.providerLabel, UNKNOWN_PROVIDER_LABEL);
  assert.equal(unknownHelper.providerLabel, UNKNOWN_PROVIDER_LABEL);

  // Every entry's bucket and outcome match sortForApproval(request.items), and
  // per-provider repeated ask counts never exceed the provider's needsDecision.
  const bucketById = new Map();
  for (const item of sorted.ask) bucketById.set(item.id, "ask");
  for (const item of sorted.covered) bucketById.set(item.id, "covered");
  for (const item of sorted.blocked) bucketById.set(item.id, "blocked");
  const itemById = new Map(request.items.map((item) => [item.id, item]));
  const progressByProvider = new Map(
    progress.providers.map((group) => [group.provider, group]),
  );

  for (const group of repeated.groups) {
    const prov = progressByProvider.get(group.provider);
    assert.ok(prov, `missing progress group for ${String(group.provider)}`);
    const askCount = group.entries.filter((e) => e.bucket === "ask").length;
    const coveredCount = group.entries.filter(
      (e) => e.bucket === "covered",
    ).length;
    const blockedCount = group.entries.filter(
      (e) => e.bucket === "blocked",
    ).length;
    assert.ok(askCount <= prov.needsDecision);
    assert.ok(coveredCount <= prov.covered);
    assert.ok(blockedCount <= prov.blocked);
    assert.equal(askCount + coveredCount + blockedCount, group.count);

    for (const entry of group.entries) {
      const source = itemById.get(entry.id);
      assert.ok(source, `missing source item ${entry.id}`);
      assert.equal(entry.bucket, bucketById.get(entry.id));
      assert.equal(entry.outcome, source.decision.outcome);
      assert.equal(entry.version, source.version);
      assert.equal(entry.trust, source.trust);
      assert.deepEqual(entry.flags, source.flags);
      assert.equal(entry.origin.missing, false);
    }
  }

  // Render whole-belt review view and companion repeated-origins section.
  const view = beltReviewProgressView(request, []);
  const viewHtml = renderNodes(view.body);
  const repeatedHtml = renderNodes([repeatedOriginsSection(request)]);
  assertNoApprovalControls(repeatedHtml);

  assert.deepEqual(askHeadings(viewHtml), [
    "Acme",
    `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  ]);

  const hidden = hiddenItems(viewHtml);
  assert.deepEqual(
    hidden,
    sorted.ask.map(({ id, version }) => [id, version]),
  );
  assert.equal(hidden.length, progress.needsDecision);
  assert.equal(
    hidden.length,
    progress.providers.reduce((sum, g) => sum + g.needsDecision, 0),
  );

  // Covered and blocked members remain visible outside the actionable set.
  const coveredSection = sectionHtmlFor(viewHtml, "Covered items: 3");
  const blockedSection = sectionHtmlFor(viewHtml, "Blocked items: 2");
  const askSection = sectionHtmlFor(viewHtml, "Items needing approval: 5");

  for (const item of sorted.covered) {
    assert.ok(!hidden.some(([id]) => id === item.id));
    assert.match(coveredSection, new RegExp(escapeRegex(item.version)));
    assert.match(coveredSection, new RegExp(escapeRegex(item.trust)));
    const expectedFlags =
      item.flags.length === 0 ? "No flags" : item.flags.join(", ");
    assert.match(coveredSection, new RegExp(escapeRegex(expectedFlags)));
  }
  for (const item of sorted.blocked) {
    assert.ok(!hidden.some(([id]) => id === item.id));
    assert.match(blockedSection, new RegExp(escapeRegex(item.version)));
    assert.match(blockedSection, new RegExp(escapeRegex(item.trust)));
    const expectedFlags =
      item.flags.length === 0 ? "No flags" : item.flags.join(", ");
    assert.match(blockedSection, new RegExp(escapeRegex(expectedFlags)));
  }
  for (const item of sorted.ask) {
    assert.match(askSection, new RegExp(escapeRegex(item.version)));
    assert.match(askSection, new RegExp(escapeRegex(item.trust)));
    const expectedFlags =
      item.flags.length === 0 ? "No flags" : item.flags.join(", ");
    assert.match(askSection, new RegExp(escapeRegex(expectedFlags)));
  }

  // Repeated origins table keeps exact repo/path/server, version, trust, and flags attached.
  assert.match(repeatedHtml, new RegExp(escapeRegex(sharedRepo)));
  assert.match(repeatedHtml, /skills\/alpha\/check/);
  assert.match(repeatedHtml, /skills\/beta\/check/);
  assert.match(repeatedHtml, /skills\/gamma\/check/);
  assert.match(repeatedHtml, new RegExp(`Server: ${escapeRegex(serverName)}`));
  assert.match(repeatedHtml, new RegExp(escapeRegex(fallbackRepo)));
  assert.match(repeatedHtml, new RegExp(escapeRegex(unknownRepo)));
  assert.match(repeatedHtml, /alpha-flag/);
  assert.match(repeatedHtml, /paused-flag/);
  assert.match(repeatedHtml, /network-access/);
  assert.match(repeatedHtml, /named-flag-1/);
  assert.match(repeatedHtml, /unknown-flag-1/);
  assert.match(repeatedHtml, /unknown-flag-2/);
  assert.match(repeatedHtml, /No flags/);

  // Non-repeated server tools stay out of the repeated-origins table.
  assert.doesNotMatch(repeatedHtml, /fetch_doc/);
  assert.doesNotMatch(repeatedHtml, /lint_text/);

  // Refusing covered or blocked items in a submitted answer fails closed;
  // inputs are never mutated or answered by building the views.
  const coveredSkillId = beltReviewIdentityKey(
    skillId(sharedRepo, "skills/beta/check"),
  );
  const pausedSkillId = beltReviewIdentityKey(
    skillId(sharedRepo, "skills/gamma/check"),
  );
  assert.equal(
    readBeltApproval(
      {
        request: ["req-counts"],
        item: [...sorted.ask, itemById.get(coveredSkillId)].map(
          ({ id, version }) => JSON.stringify([id, version]),
        ),
      },
      request,
    ).ok,
    false,
  );
  assert.equal(
    readBeltApproval(
      {
        request: ["req-counts"],
        item: [itemById.get(pausedSkillId)].map(({ id, version }) =>
          JSON.stringify([id, version]),
        ),
      },
      request,
    ).ok,
    false,
  );

  assert.deepEqual(belt, beltSnapshot);
  assert.deepEqual(facts, factsSnapshot);
});

test("reordering items and facts produces identical repeated-origin, progress, and rendered ask groups", () => {
  const { belt, facts } = buildScenario();
  const reorderedBelt = {
    ...belt,
    items: [...belt.items]
      .reverse()
      .map((item) =>
        item.kind === "tool"
          ? { ...item, tools: [...item.tools].reverse() }
          : item,
      ),
  };
  const reorderedFacts = [...facts].reverse();

  const originalReq = beltReviewRequest(belt, "req-order", facts);
  const reorderedReq = beltReviewRequest(
    reorderedBelt,
    "req-order",
    reorderedFacts,
  );

  assert.deepEqual(
    findRepeatedOrigins(reorderedReq),
    findRepeatedOrigins(originalReq),
  );
  assert.deepEqual(
    summarizeBeltReviewRequest(reorderedReq),
    summarizeBeltReviewRequest(originalReq),
  );

  const originalHtml = renderNodes(
    beltReviewProgressView(originalReq, []).body,
  );
  const reorderedHtml = renderNodes(
    beltReviewProgressView(reorderedReq, []).body,
  );
  assert.deepEqual(askHeadings(reorderedHtml), askHeadings(originalHtml));
  assert.deepEqual(hiddenItems(reorderedHtml), hiddenItems(originalHtml));
  assert.equal(
    renderNodes([repeatedOriginsSection(reorderedReq)]),
    renderNodes([repeatedOriginsSection(originalReq)]),
  );
});

test("fail-closed request keeps repeated origins visible as blocked with zero questions", () => {
  const { belt, facts } = buildScenario();
  const incompleteFacts = facts.slice(0, -1);

  const request = beltReviewRequest(belt, "req-incomplete", incompleteFacts);
  const progress = summarizeBeltReviewRequest(request);
  const repeated = findRepeatedOrigins(request);
  const viewHtml = renderNodes(beltReviewProgressView(request, []).body);
  const repeatedHtml = renderNodes([repeatedOriginsSection(request)]);

  assert.equal(progress.total, 10);
  assert.equal(progress.needsDecision, 0);
  assert.equal(progress.covered, 0);
  assert.equal(progress.paused, 0);
  assert.equal(progress.unverified, 10);
  assert.equal(progress.blocked, 10);
  assert.equal(progress.hasApprovalQuestions, false);

  assert.equal(repeated.groupCount, 3);
  assert.equal(repeated.repeatedItemCount, 8);
  for (const group of repeated.groups) {
    for (const entry of group.entries) {
      assert.equal(entry.bucket, "blocked");
      assert.equal(entry.statusLabel, "Blocked");
      assert.equal(entry.outcome, "unverified");
    }
  }

  assert.doesNotMatch(viewHtml, /approve-belt/);
  assert.deepEqual(hiddenItems(viewHtml), []);
  assertNoApprovalControls(repeatedHtml);
});
