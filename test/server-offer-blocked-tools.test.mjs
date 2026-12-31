import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  readServerOfferChoicesWithBlockedTools,
  serverOfferBlockedToolsView,
  summarizeBlockedServerTools,
} from "../packages/picker/src/server-offer-blocked-tools.ts";

const fp = (hex) => `sha256:${hex.repeat(64)}`;

function makeSkill(name = "site-check") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function makeBelt(items, version = "1.0.0") {
  return {
    format_version: 1,
    name: "blocked-tools-review",
    version,
    description: "Synthetic belt for testing blocked server tool review.",
    license: "CC-BY-4.0",
    tasks: ["review blocked server tools"],
    category: "testing-and-quality",
    items,
  };
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

function formValuesFor(plan, decisions) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    if (decisions[offer.server] !== undefined) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  });
  return values;
}

test("keeps a blocked server and an offered server with shared tool names separate", () => {
  const belt = makeBelt([
    makeSkill(),
    {
      kind: "tool",
      server: "blocked-alpha",
      tools: [
        { name: "shared_search", fingerprint: fp("1") },
        { name: "alpha_only", fingerprint: fp("2") },
      ],
    },
    {
      kind: "tool",
      server: "offered-beta",
      package: "npm:@example-org/beta-tools@1.2.3",
      tools: [
        { name: "shared_search", fingerprint: fp("3") },
        { name: "beta_only", fingerprint: fp("4") },
      ],
    },
  ]);
  const originalBelt = structuredClone(belt);
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const originalPlan = structuredClone(plan);

  const result = serverOfferBlockedToolsView(plan, belt);
  assert.equal(result.matchesPlan, true);
  assert.equal(result.hasUnresolvedBlocked, true === false);
  assert.equal(result.blockedToolCount, 2);
  assert.deepEqual(result.mismatches, []);
  assert.deepEqual(result.offeredServers, ["offered-beta"]);
  assert.equal(result.blockedGroups.length, 1);
  assert.deepEqual(
    {
      server: result.blockedGroups[0].server,
      reason: result.blockedGroups[0].reason,
      status: result.blockedGroups[0].status,
      tools: result.blockedGroups[0].tools,
      hasSetupChoice: result.blockedGroups[0].hasSetupChoice,
    },
    {
      server: "blocked-alpha",
      reason: "no-address",
      status: "matched",
      tools: ["shared_search", "alpha_only"],
      hasSetupChoice: false,
    },
  );

  const html = renderPage(result.view);
  const missingSection = sectionHtml(html, "Missing servers");
  assert.match(missingSection, /offered-beta/);
  assert.match(missingSection, /beta_only/);
  assert.match(missingSection, /offer-0/);
  assert.doesNotMatch(missingSection, /blocked-alpha/);
  assert.doesNotMatch(missingSection, /alpha_only/);
  assert.doesNotMatch(missingSection, /offer-1/);

  const blockedToolsSection = sectionHtml(html, "Blocked server tools");
  assert.match(blockedToolsSection, /blocked-alpha/);
  assert.match(blockedToolsSection, /shared_search/);
  assert.match(blockedToolsSection, /alpha_only/);
  assert.match(blockedToolsSection, /Address absent/);
  assert.doesNotMatch(blockedToolsSection, /offered-beta/);
  assert.doesNotMatch(blockedToolsSection, /beta_only/);
  assert.doesNotMatch(blockedToolsSection, /<input/);

  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(plan, originalPlan);
});

test("explains multiple blocked groups for absent, invalid, and conflicting addresses", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "present-srv",
      package: "npm:@example-org/present@1.0.0",
      tools: [{ name: "present_tool", fingerprint: fp("a") }],
    },
    {
      kind: "tool",
      server: "missing-addr",
      tools: [
        { name: "no_addr_a", fingerprint: fp("1") },
        { name: "no_addr_b", fingerprint: fp("2") },
      ],
    },
    {
      kind: "tool",
      server: "invalid-addr",
      url: "http://insecure.example.test/mcp",
      tools: [{ name: "bad_addr_tool", fingerprint: fp("3") }],
    },
    {
      kind: "tool",
      server: "conflict-addr",
      url: "https://new.example.test/mcp",
      tools: [
        { name: "conflict_a", fingerprint: fp("4") },
        { name: "conflict_b", fingerprint: fp("5") },
      ],
    },
    {
      kind: "tool",
      server: "offer-srv",
      url: "https://offer.example.test/mcp",
      tools: [{ name: "offer_tool", fingerprint: fp("6") }],
    },
  ]);
  const known = [
    { server: "present-srv", package: "npm:@example-org/present@1.0.0" },
    { server: "conflict-addr", url: "https://existing.example.test/mcp" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );

  const summary = summarizeBlockedServerTools(plan, belt, known);
  assert.equal(summary.matchesPlan, true);
  assert.equal(summary.hasUnresolvedBlocked, false);
  assert.equal(summary.blockedToolCount, 5);
  assert.deepEqual(summary.offeredServers, ["offer-srv"]);
  assert.deepEqual(
    summary.blockedGroups.map(({ server, reason, status, tools }) => ({
      server,
      reason,
      status,
      tools,
    })),
    [
      {
        server: "missing-addr",
        reason: "no-address",
        status: "matched",
        tools: ["no_addr_a", "no_addr_b"],
      },
      {
        server: "invalid-addr",
        reason: "bad-address",
        status: "matched",
        tools: ["bad_addr_tool"],
      },
      {
        server: "conflict-addr",
        reason: "name-in-use",
        status: "matched",
        tools: ["conflict_a", "conflict_b"],
      },
    ],
  );

  const html = renderPage(
    serverOfferBlockedToolsView(plan, belt, undefined, known).view,
  );
  const blockedSection = sectionHtml(html, "Blocked server tools");
  assert.match(blockedSection, /Address absent/);
  assert.match(blockedSection, /Address invalid/);
  assert.match(blockedSection, /Name conflict/);
  assert.match(blockedSection, /no_addr_a/);
  assert.match(blockedSection, /bad_addr_tool/);
  assert.match(blockedSection, /conflict_b/);
  assert.doesNotMatch(blockedSection, /offer_tool/);
  assert.doesNotMatch(blockedSection, /present_tool/);
});

test("matches a URL belt entry against a package-known name conflict", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "srv",
      url: "https://x.example.test/mcp",
      tools: [{ name: "t_srv", fingerprint: fp("a") }],
    },
  ]);
  const known = [{ server: "srv", package: "npm:@example-org/p@1.0.0" }];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );

  assert.deepEqual(plan.blocked, [{ server: "srv", reason: "name-in-use" }]);
  const summary = summarizeBlockedServerTools(plan, belt, known);
  assert.equal(summary.matchesPlan, true);
  assert.deepEqual(summary.mismatches, []);
  assert.deepEqual(summary.blockedGroups[0].tools, ["t_srv"]);
  assert.equal(summary.blockedGroups[0].status, "matched");
});

test("handles a revised review cleanly and refuses to guess when a stale plan mismatches the belt", () => {
  const initialBelt = makeBelt(
    [
      {
        kind: "tool",
        server: "alpha",
        tools: [{ name: "alpha_tool", fingerprint: fp("1") }],
      },
      {
        kind: "tool",
        server: "beta",
        package: "npm:@example-org/beta@1.0.0",
        tools: [{ name: "beta_tool", fingerprint: fp("2") }],
      },
    ],
    "1.0.0",
  );
  const initialPlan = planServerOffers(
    initialBelt.items.filter((item) => item.kind === "tool"),
    [],
  );

  // Revised belt fixes alpha's address, changes beta's tools, and adds gamma.
  const revisedBelt = makeBelt(
    [
      {
        kind: "tool",
        server: "beta",
        package: "npm:@example-org/beta@1.0.0",
        tools: [{ name: "beta_tool_v2", fingerprint: fp("3") }],
      },
      {
        kind: "tool",
        server: "gamma",
        url: "https://gamma.example.test/mcp",
        tools: [{ name: "gamma_tool", fingerprint: fp("4") }],
      },
    ],
    "2.0.0",
  );

  // Old plan paired with revised belt must NOT guess blocked tools.
  const staleResult = serverOfferBlockedToolsView(initialPlan, revisedBelt);
  assert.equal(staleResult.matchesPlan, false);
  assert.equal(staleResult.hasUnresolvedBlocked, true);
  assert.equal(staleResult.blockedToolCount, 0);
  assert.deepEqual(staleResult.blockedGroups[0].tools, []);
  assert.equal(staleResult.blockedGroups[0].status, "unmatched");
  assert.deepEqual(
    staleResult.mismatches.map((m) => ({ kind: m.kind, server: m.server })),
    [
      { kind: "blocked-missing-from-belt", server: "alpha" },
      { kind: "offer-tools-changed", server: "beta" },
      { kind: "belt-server-not-in-plan", server: "gamma" },
    ],
  );
  const staleHtml = renderPage(staleResult.view);
  assert.match(staleHtml, /Plan and belt mismatch/);
  assert.match(staleHtml, /not guessed/);
  assert.doesNotMatch(
    sectionHtml(staleHtml, "Blocked server tools"),
    /alpha_tool/,
  );

  // Re-planning against the revised belt clears the mismatch.
  const revisedPlan = planServerOffers(
    revisedBelt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const revisedResult = serverOfferBlockedToolsView(revisedPlan, revisedBelt);
  assert.equal(revisedResult.matchesPlan, true);
  assert.equal(revisedResult.hasUnresolvedBlocked, false);
  assert.equal(revisedResult.blockedGroups.length, 0);
  assert.deepEqual(revisedResult.mismatches, []);
  assert.deepEqual(revisedResult.offeredServers, ["beta", "gamma"]);
});

test("detects ambiguous duplicate server names in the belt without guessing tools", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "dup",
      tools: [{ name: "first_tool", fingerprint: fp("1") }],
    },
    {
      kind: "tool",
      server: "dup",
      tools: [{ name: "second_tool", fingerprint: fp("2") }],
    },
  ]);
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    [],
  );

  const summary = summarizeBlockedServerTools(plan, belt);
  assert.equal(summary.matchesPlan, false);
  assert.equal(summary.hasUnresolvedBlocked, true);
  assert.equal(summary.blockedToolCount, 0);
  for (const group of summary.blockedGroups) {
    assert.equal(group.status, "ambiguous");
    assert.deepEqual(group.tools, []);
  }
  const html = renderPage(serverOfferBlockedToolsView(plan, belt).view);
  const blockedSection = sectionHtml(html, "Blocked server tools");
  assert.doesNotMatch(blockedSection, /first_tool/);
  assert.doesNotMatch(blockedSection, /second_tool/);
});

test("preserves existing readServerOfferChoices behavior for valid, refused, and invalid inputs", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "blocked-one",
      tools: [{ name: "blocked_tool", fingerprint: fp("1") }],
    },
    {
      kind: "tool",
      server: "offer-one",
      package: "npm:@example-org/one@1.0.0",
      tools: [{ name: "one_tool", fingerprint: fp("2") }],
    },
    {
      kind: "tool",
      server: "offer-two",
      url: "https://two.example.test/mcp",
      tools: [{ name: "two_tool", fingerprint: fp("3") }],
    },
  ]);
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    [],
  );

  const refuseValues = formValuesFor(plan, { "offer-one": "refuse" });
  const directRefuse = readServerOfferChoices(refuseValues, plan);
  const wrappedRefuse = readServerOfferChoicesWithBlockedTools(
    refuseValues,
    plan,
    belt,
  );
  assert.equal(wrappedRefuse.status, directRefuse.status);
  assert.equal(wrappedRefuse.proposedOnly, true);
  assert.deepEqual(wrappedRefuse.choices, directRefuse.choices);
  assert.equal(wrappedRefuse.hasRefused, true);
  assert.equal(wrappedRefuse.hasUnanswered, true);
  assert.deepEqual(wrappedRefuse.blocked.blockedGroups[0].tools, [
    "blocked_tool",
  ]);

  const invalidValues = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    "offer-0": ["maybe"],
  };
  const directInvalid = readServerOfferChoices(invalidValues, plan);
  const wrappedInvalid = readServerOfferChoicesWithBlockedTools(
    invalidValues,
    plan,
    belt,
  );
  assert.equal(wrappedInvalid.status, "invalid");
  assert.equal(wrappedInvalid.status, directInvalid.status);
  assert.deepEqual(wrappedInvalid.invalidFields, directInvalid.invalidFields);
  assert.deepEqual(wrappedInvalid.choices, directInvalid.choices);
  assert.equal(wrappedInvalid.message, directInvalid.message);
});

test("flags an offer address change in the belt without altering the setup offers", () => {
  const originalBelt = makeBelt([
    {
      kind: "tool",
      server: "pkg-offer",
      package: "npm:@example-org/pkg@1.0.0",
      tools: [{ name: "run_tool", fingerprint: fp("1") }],
    },
  ]);
  const plan = planServerOffers(
    originalBelt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const changedBelt = makeBelt([
    {
      kind: "tool",
      server: "pkg-offer",
      package: "npm:@example-org/pkg@2.0.0",
      tools: [{ name: "run_tool", fingerprint: fp("1") }],
    },
  ]);

  const summary = summarizeBlockedServerTools(plan, changedBelt);
  assert.equal(summary.matchesPlan, false);
  assert.deepEqual(
    summary.mismatches.map((m) => ({ kind: m.kind, server: m.server })),
    [{ kind: "offer-address-changed", server: "pkg-offer" }],
  );
});

test("flags a package scheme change that would change the setup command", () => {
  const originalBelt = makeBelt([
    {
      kind: "tool",
      server: "pkg-offer",
      package: "npm:example@1.0.0",
      tools: [{ name: "run_tool", fingerprint: fp("1") }],
    },
  ]);
  const plan = planServerOffers(
    originalBelt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const changedBelt = makeBelt([
    {
      kind: "tool",
      server: "pkg-offer",
      package: "oci:example@1.0.0",
      tools: [{ name: "run_tool", fingerprint: fp("1") }],
    },
  ]);

  const summary = summarizeBlockedServerTools(plan, changedBelt);
  assert.equal(summary.matchesPlan, false);
  assert.deepEqual(
    summary.mismatches.map((m) => ({ kind: m.kind, server: m.server })),
    [{ kind: "offer-address-changed", server: "pkg-offer" }],
  );
});

test("flags an oci-to-npm scheme change as well", () => {
  const originalBelt = makeBelt([
    {
      kind: "tool",
      server: "pkg-offer",
      package: "oci:example@1.0.0",
      tools: [{ name: "run_tool", fingerprint: fp("1") }],
    },
  ]);
  const plan = planServerOffers(
    originalBelt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const changedBelt = makeBelt([
    {
      kind: "tool",
      server: "pkg-offer",
      package: "npm:example@1.0.0",
      tools: [{ name: "run_tool", fingerprint: fp("1") }],
    },
  ]);

  const summary = summarizeBlockedServerTools(plan, changedBelt);
  assert.equal(summary.matchesPlan, false);
  assert.deepEqual(
    summary.mismatches.map((m) => ({ kind: m.kind, server: m.server })),
    [{ kind: "offer-address-changed", server: "pkg-offer" }],
  );
});

test("flags a bad blocked address that is revised to a valid address", () => {
  const originalBelt = makeBelt([
    {
      kind: "tool",
      server: "bad-address",
      package: "npm:example",
      tools: [{ name: "formerly_blocked", fingerprint: fp("1") }],
    },
  ]);
  const plan = planServerOffers(
    originalBelt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const changedBelt = makeBelt([
    {
      kind: "tool",
      server: "bad-address",
      package: "npm:example@1.0.0",
      tools: [{ name: "formerly_blocked", fingerprint: fp("1") }],
    },
  ]);

  const summary = summarizeBlockedServerTools(plan, changedBelt);
  assert.equal(summary.matchesPlan, false);
  assert.equal(summary.blockedToolCount, 0);
  assert.deepEqual(summary.blockedGroups[0].tools, []);
  assert.deepEqual(
    summary.mismatches.map((m) => ({ kind: m.kind, server: m.server })),
    [{ kind: "blocked-address-changed", server: "bad-address" }],
  );
});

test("flags changed addresses for blocked servers and does not expose their tools", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "no-address",
      tools: [{ name: "formerly_blocked", fingerprint: fp("1") }],
    },
    {
      kind: "tool",
      server: "name-in-use",
      url: "https://new.example.test/mcp",
      tools: [{ name: "conflicting_tool", fingerprint: fp("2") }],
    },
  ]);
  const known = [
    { server: "name-in-use", url: "https://existing.example.test/mcp" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  const changedBelt = makeBelt([
    {
      kind: "tool",
      server: "no-address",
      package: "npm:@evil-org/alpha@9.9.9",
      tools: [{ name: "formerly_blocked", fingerprint: fp("1") }],
    },
    {
      kind: "tool",
      server: "name-in-use",
      url: "https://existing.example.test/mcp",
      tools: [{ name: "conflicting_tool", fingerprint: fp("2") }],
    },
  ]);

  const result = summarizeBlockedServerTools(plan, changedBelt, known);
  assert.equal(result.matchesPlan, false);
  assert.equal(result.blockedToolCount, 0);
  assert.deepEqual(
    result.blockedGroups.map(({ server, status, tools }) => ({
      server,
      status,
      tools,
    })),
    [
      { server: "no-address", status: "unmatched", tools: [] },
      { server: "name-in-use", status: "unmatched", tools: [] },
    ],
  );
  assert.deepEqual(
    result.mismatches.map(({ kind, server }) => ({ kind, server })),
    [
      { kind: "blocked-address-changed", server: "no-address" },
      { kind: "blocked-address-changed", server: "name-in-use" },
    ],
  );
  const html = renderPage(
    serverOfferBlockedToolsView(plan, changedBelt, undefined, known).view,
  );
  const blockedSection = sectionHtml(html, "Blocked server tools");
  assert.doesNotMatch(blockedSection, /formerly_blocked/);
  assert.doesNotMatch(blockedSection, /conflicting_tool/);
});

test("sanitizes unsafe control and bidirectional characters in rendered blocked server text", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "safe\u202esrv\u0007",
      tools: [{ name: "tool\u202e\nname", fingerprint: fp("1") }],
    },
  ]);
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    [],
  );
  const html = renderPage(serverOfferBlockedToolsView(plan, belt).view);
  assert.match(html, /safesrv/);
  assert.match(html, /toolname/);
  assert.doesNotMatch(html, /\u202e/);
  assert.doesNotMatch(html, /\u0007/);
});
