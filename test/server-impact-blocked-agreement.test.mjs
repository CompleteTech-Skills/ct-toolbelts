import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  readServerOfferChoicesWithBlockedTools,
  serverOfferBlockedToolsView,
  summarizeBlockedServerTools,
} from "../packages/picker/src/server-offer-blocked-tools.ts";
import {
  SERVER_OFFER_RETURN_ACTION,
  readServerOfferReturn,
  summarizeServerOfferToolImpact,
} from "../packages/picker/src/server-offer-tool-impact.ts";

const fp = (hex) => `sha256:${hex.repeat(64)}`;

function makeFixture() {
  const skill = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
  const belt = {
    format_version: 1,
    name: "server-impact-agreement",
    version: "1.0.0",
    description:
      "Synthetic belt with shared tool names, an addressless server, an already available server, and a skill.",
    license: "CC-BY-4.0",
    tasks: ["review server offer agreement"],
    category: "testing-and-quality",
    items: [
      skill,
      {
        kind: "tool",
        server: "alpha-pkg",
        package: "npm:@example-org/alpha-tools@1.2.3",
        tools: [
          { name: "shared_lookup", fingerprint: fp("1") },
          { name: "alpha_only", fingerprint: fp("2") },
        ],
      },
      {
        kind: "tool",
        server: "beta-url",
        url: "https://beta.example.test/mcp",
        tools: [
          { name: "shared_lookup", fingerprint: fp("3") },
          { name: "beta_only", fingerprint: fp("4") },
        ],
      },
      {
        kind: "tool",
        server: "addressless-gamma",
        tools: [
          { name: "shared_lookup", fingerprint: fp("5") },
          { name: "gamma_only", fingerprint: fp("6") },
        ],
      },
      {
        kind: "tool",
        server: "existing-delta",
        package: "npm:@example-org/delta-tools@2.0.0",
        tools: [{ name: "delta_ready", fingerprint: fp("7") }],
      },
    ],
  };
  const known = [
    {
      server: "existing-delta",
      package: "npm:@example-org/delta-tools@2.0.0",
    },
  ];
  const toolItems = belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, known);
  return { skill, belt, known, plan };
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

function toReturnValues(hiddenFields) {
  const values = { action: [SERVER_OFFER_RETURN_ACTION] };
  for (const [key, value] of Object.entries(hiddenFields)) {
    values[key] = [value];
  }
  return values;
}

test("unanswered offers agree across impact summary, blocked-tool summary, and offer details", () => {
  const { skill, belt, known, plan } = makeFixture();
  const beltBefore = structuredClone(belt);
  const knownBefore = structuredClone(known);
  const planBefore = structuredClone(plan);

  const omittedValues = { action: [SERVER_OFFER_REVIEW_ACTION] };
  const detailsChoices = readServerOfferChoices(omittedValues, plan);
  const blockedChoices = readServerOfferChoicesWithBlockedTools(
    omittedValues,
    plan,
    belt,
    known,
  );

  assert.equal(detailsChoices.status, "proposed");
  assert.equal(detailsChoices.proposedOnly, true);
  assert.equal(detailsChoices.hasUnanswered, true);
  assert.equal(detailsChoices.hasRefused, false);
  assert.equal(blockedChoices.status, "proposed");
  assert.equal(blockedChoices.proposedOnly, true);
  assert.deepEqual(blockedChoices.choices, detailsChoices.choices);

  const impact = summarizeServerOfferToolImpact(plan, detailsChoices.choices);
  const blocked = summarizeBlockedServerTools(plan, belt, known);

  assert.equal(impact.proposedOnly, true);
  assert.equal(impact.hasPendingDecisions, true);
  assert.equal(impact.staleChoiceCount, 0);
  assert.equal(blocked.matchesPlan, true);
  assert.equal(blocked.hasUnresolvedBlocked, false);
  assert.deepEqual(blocked.mismatches, []);

  // Agreement on which rows allow a choice.
  assert.deepEqual(
    impact.unanswered.map((group) => group.server),
    ["alpha-pkg", "beta-url"],
  );
  assert.deepEqual(blocked.offeredServers, ["alpha-pkg", "beta-url"]);
  assert.deepEqual(impact.declined, []);
  assert.deepEqual(impact.proposedAdditions, []);

  // Omitted choices never imply consent.
  assert.deepEqual(
    impact.choices.map((entry) => entry.decision),
    ["unanswered", "unanswered"],
  );

  // Addressless server is blocked with no setup choice in both summaries.
  assert.deepEqual(impact.missingAddress, [
    { server: "addressless-gamma", reason: "no-address" },
  ]);
  assert.deepEqual(impact.otherBlocked, []);
  assert.deepEqual(blocked.blockedGroups, [
    {
      server: "addressless-gamma",
      reason: "no-address",
      reasonSummary:
        "Address absent: no package or HTTPS address was provided, so these tools have no setup choice.",
      status: "matched",
      tools: ["shared_lookup", "gamma_only"],
      hasSetupChoice: false,
      note: "These tools have no setup choice and remain separate from any setup offers you can accept or decline.",
    },
  ]);
  assert.equal(blocked.blockedToolCount, 2);

  // Already available server and skill are excluded from offers and blocked rows.
  assert.deepEqual(plan.present, ["existing-delta"]);
  assert.ok(
    !blocked.offeredServers.includes("existing-delta") &&
      !blocked.offeredServers.includes(skill.name),
  );
  assert.ok(
    !impact.toolsNeedingDecision.some(
      (entry) =>
        entry.server === "addressless-gamma" ||
        entry.server === "existing-delta" ||
        entry.tool === "delta_ready" ||
        entry.tool === "gamma_only",
    ),
  );

  // Displayed package version, HTTPS address, and affected tool identities match the plan.
  assert.deepEqual(
    impact.toolsNeedingDecision.map((entry) => ({
      offerIndex: entry.offerIndex,
      fieldName: entry.fieldName,
      server: entry.server,
      tool: entry.tool,
      source: entry.source.display,
      decision: entry.decision,
    })),
    [
      {
        offerIndex: 0,
        fieldName: "offer-0",
        server: "alpha-pkg",
        tool: "shared_lookup",
        source: "@example-org/alpha-tools@1.2.3",
        decision: "unanswered",
      },
      {
        offerIndex: 0,
        fieldName: "offer-0",
        server: "alpha-pkg",
        tool: "alpha_only",
        source: "@example-org/alpha-tools@1.2.3",
        decision: "unanswered",
      },
      {
        offerIndex: 1,
        fieldName: "offer-1",
        server: "beta-url",
        tool: "shared_lookup",
        source: "https://beta.example.test/mcp",
        decision: "unanswered",
      },
      {
        offerIndex: 1,
        fieldName: "offer-1",
        server: "beta-url",
        tool: "beta_only",
        source: "https://beta.example.test/mcp",
        decision: "unanswered",
      },
    ],
  );

  const detailsHtml = renderPage(
    serverOfferDetailsView(plan, { choices: detailsChoices.choices }),
  );
  const blockedHtml = renderPage(
    serverOfferBlockedToolsView(
      plan,
      belt,
      { choices: blockedChoices.choices },
      known,
    ).view,
  );
  const impactHtml = renderPage(impact.view);

  const missingSection = sectionHtml(blockedHtml, "Missing servers");
  const blockedToolsSection = sectionHtml(blockedHtml, "Blocked server tools");
  const presentSection = sectionHtml(blockedHtml, "Already present");

  assert.match(missingSection, /@example-org\/alpha-tools/);
  assert.match(missingSection, /1\.2\.3/);
  assert.match(missingSection, /https:\/\/beta\.example\.test\/mcp/);
  assert.match(missingSection, /name="offer-0"/);
  assert.match(missingSection, /name="offer-1"/);
  assert.doesNotMatch(missingSection, /name="offer-2"/);
  assert.doesNotMatch(missingSection, /addressless-gamma/);
  assert.doesNotMatch(missingSection, /existing-delta/);

  assert.match(blockedToolsSection, /addressless-gamma/);
  assert.match(blockedToolsSection, /shared_lookup/);
  assert.match(blockedToolsSection, /gamma_only/);
  assert.doesNotMatch(blockedToolsSection, /<input\b/);

  assert.match(presentSection, /existing-delta/);
  assert.doesNotMatch(presentSection, /<input\b/);

  assert.match(detailsHtml, /Current proposed choice: Unanswered/);
  assert.match(impactHtml, /@example-org\/alpha-tools/);
  assert.match(impactHtml, /1\.2\.3/);
  assert.match(impactHtml, /https:\/\/beta\.example\.test\/mcp/);
  assert.match(impactHtml, /addressless-gamma/);

  // Remaining skill stays present in the belt unchanged.
  assert.ok(
    belt.items.some(
      (item) => item.kind === "skill" && item.name === skill.name,
    ),
  );
  assert.deepEqual(belt, beltBefore);
  assert.deepEqual(known, knownBefore);
  assert.deepEqual(plan, planBefore);
});

test("declining one offer leaves the other offer unanswered and unrelated items available", () => {
  const { belt, known, plan } = makeFixture();
  const values = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["refuse"],
  };

  const detailsChoices = readServerOfferChoices(values, plan);
  const blockedChoices = readServerOfferChoicesWithBlockedTools(
    values,
    plan,
    belt,
    known,
  );

  assert.equal(detailsChoices.status, "proposed");
  assert.equal(detailsChoices.hasRefused, true);
  assert.equal(detailsChoices.hasUnanswered, true);
  assert.deepEqual(blockedChoices.choices, detailsChoices.choices);

  const impact = summarizeServerOfferToolImpact(plan, detailsChoices.choices);
  const blocked = summarizeBlockedServerTools(plan, belt, known);

  assert.deepEqual(
    impact.declined.map((group) => group.server),
    ["alpha-pkg"],
  );
  assert.deepEqual(
    impact.declinedTools.map((entry) => ({
      server: entry.server,
      tool: entry.tool,
      source: entry.source.display,
    })),
    [
      {
        server: "alpha-pkg",
        tool: "shared_lookup",
        source: "@example-org/alpha-tools@1.2.3",
      },
      {
        server: "alpha-pkg",
        tool: "alpha_only",
        source: "@example-org/alpha-tools@1.2.3",
      },
    ],
  );
  assert.deepEqual(
    impact.unanswered.map((group) => group.server),
    ["beta-url"],
  );
  assert.deepEqual(
    impact.toolsNeedingDecision.map((entry) => ({
      server: entry.server,
      tool: entry.tool,
      source: entry.source.display,
    })),
    [
      {
        server: "beta-url",
        tool: "shared_lookup",
        source: "https://beta.example.test/mcp",
      },
      {
        server: "beta-url",
        tool: "beta_only",
        source: "https://beta.example.test/mcp",
      },
    ],
  );
  assert.deepEqual(impact.proposedAdditions, []);
  assert.deepEqual(blocked.offeredServers, ["alpha-pkg", "beta-url"]);
  assert.deepEqual(blocked.blockedGroups[0].tools, [
    "shared_lookup",
    "gamma_only",
  ]);
  assert.equal(blocked.blockedGroups[0].hasSetupChoice, false);

  const html = renderPage(blockedChoices.view);
  const missingSection = sectionHtml(html, "Missing servers");
  assert.match(missingSection, /offer-0-refuse[^>]*checked/);
  assert.doesNotMatch(missingSection, /offer-1-add[^>]*checked/);
  assert.doesNotMatch(missingSection, /offer-1-refuse[^>]*checked/);
  assert.match(html, /Other offers remain available after a refusal/);
  assert.match(sectionHtml(html, "Already present"), /existing-delta/);
  assert.ok(
    belt.items.some(
      (item) => item.kind === "skill" && item.name === "site-check",
    ),
  );
});

test("revising offers via return and resubmission keeps summaries aligned without auto-consent", () => {
  const { belt, known, plan } = makeFixture();
  const initialValues = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["refuse"],
  };
  const initial = readServerOfferChoices(initialValues, plan);
  const initialImpact = summarizeServerOfferToolImpact(plan, initial.choices);

  const returned = readServerOfferReturn(
    toReturnValues(initialImpact.declined[0].returnHiddenFields),
    plan,
  );
  assert.equal(returned.status, "ok");
  assert.equal(returned.proposedOnly, true);
  assert.equal(returned.targetServer, "alpha-pkg");
  assert.deepEqual(
    returned.choices.map((entry) => [entry.server, entry.decision]),
    [
      ["alpha-pkg", "refuse"],
      ["beta-url", "unanswered"],
    ],
  );

  // Revise: propose adding alpha-pkg and refuse beta-url.
  const revisedValues = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["add"],
    [serverOfferFieldName(1)]: ["refuse"],
  };
  const revisedDetails = readServerOfferChoices(revisedValues, plan);
  const revisedBlocked = readServerOfferChoicesWithBlockedTools(
    revisedValues,
    plan,
    belt,
    known,
  );

  assert.equal(revisedDetails.status, "proposed");
  assert.equal(revisedDetails.hasUnanswered, false);
  assert.equal(revisedDetails.hasRefused, true);
  assert.deepEqual(revisedBlocked.choices, revisedDetails.choices);

  const revisedImpact = summarizeServerOfferToolImpact(
    plan,
    revisedDetails.choices,
  );
  const blocked = summarizeBlockedServerTools(plan, belt, known);

  assert.equal(revisedImpact.hasPendingDecisions, false);
  assert.equal(revisedImpact.staleChoiceCount, 0);
  assert.deepEqual(
    revisedImpact.proposedAdditions.map((group) => group.server),
    ["alpha-pkg"],
  );
  assert.deepEqual(
    revisedImpact.proposedAdditionTools.map((entry) => ({
      server: entry.server,
      tool: entry.tool,
      source: entry.source.display,
    })),
    [
      {
        server: "alpha-pkg",
        tool: "shared_lookup",
        source: "@example-org/alpha-tools@1.2.3",
      },
      {
        server: "alpha-pkg",
        tool: "alpha_only",
        source: "@example-org/alpha-tools@1.2.3",
      },
    ],
  );
  assert.deepEqual(
    revisedImpact.declined.map((group) => group.server),
    ["beta-url"],
  );
  assert.deepEqual(revisedImpact.unanswered, []);
  assert.deepEqual(blocked.offeredServers, ["alpha-pkg", "beta-url"]);
  assert.equal(blocked.blockedGroups[0].hasSetupChoice, false);
  assert.match(
    renderPage(revisedImpact.view),
    /Proposed addition only \(not installed or approved\)/,
  );

  // Re-submitting with offer-0 omitted resets it to unanswered rather than carrying consent.
  const omittedAgain = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  const omittedImpact = summarizeServerOfferToolImpact(
    plan,
    omittedAgain.choices,
  );
  assert.deepEqual(
    omittedImpact.unanswered.map((group) => group.server),
    ["alpha-pkg"],
  );
  assert.deepEqual(omittedImpact.proposedAdditions, []);
  assert.deepEqual(
    omittedImpact.declined.map((group) => group.server),
    ["beta-url"],
  );
});

test("invalid choice values cannot imply consent and preserve choosable boundaries", () => {
  const { belt, known, plan } = makeFixture();
  const invalidValues = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["yes"],
    [serverOfferFieldName(1)]: ["add", "refuse"],
  };

  const detailsChoices = readServerOfferChoices(invalidValues, plan);
  const blockedChoices = readServerOfferChoicesWithBlockedTools(
    invalidValues,
    plan,
    belt,
    known,
  );

  assert.equal(detailsChoices.status, "invalid");
  assert.equal(detailsChoices.proposedOnly, true);
  assert.deepEqual(detailsChoices.invalidFields, ["offer-0", "offer-1"]);
  assert.deepEqual(blockedChoices.choices, detailsChoices.choices);

  const impact = summarizeServerOfferToolImpact(plan, detailsChoices.choices);
  const blocked = summarizeBlockedServerTools(plan, belt, known);

  assert.deepEqual(
    impact.choices.map((entry) => entry.decision),
    ["unanswered", "unanswered"],
  );
  assert.deepEqual(impact.proposedAdditions, []);
  assert.deepEqual(
    impact.unanswered.map((group) => group.server),
    blocked.offeredServers,
  );
  assert.equal(blocked.blockedGroups[0].hasSetupChoice, false);
});

test("version bump invalidates stale consent and reports plan mismatch without guessing blocked tools", () => {
  const { belt, known, plan } = makeFixture();
  const oldChoices = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  ).choices;

  const revisedItems = belt.items
    .filter((item) => item.kind === "tool")
    .map((item) =>
      item.server === "alpha-pkg"
        ? { ...item, package: "npm:@example-org/alpha-tools@1.2.4" }
        : item,
    );
  const revisedPlan = planServerOffers(revisedItems, known);

  const impact = summarizeServerOfferToolImpact(revisedPlan, oldChoices);
  assert.equal(impact.staleChoiceCount, 1);
  assert.deepEqual(impact.proposedAdditions, []);
  assert.deepEqual(
    impact.unanswered.map((group) => ({
      server: group.server,
      source: group.source.display,
    })),
    [{ server: "alpha-pkg", source: "@example-org/alpha-tools@1.2.4" }],
  );
  assert.deepEqual(
    impact.declined.map((group) => group.server),
    ["beta-url"],
  );

  const blocked = summarizeBlockedServerTools(revisedPlan, belt, known);
  assert.equal(blocked.matchesPlan, false);
  assert.deepEqual(
    blocked.mismatches.map((entry) => ({
      kind: entry.kind,
      server: entry.server,
    })),
    [{ kind: "offer-address-changed", server: "alpha-pkg" }],
  );
  assert.deepEqual(blocked.blockedGroups[0].tools, [
    "shared_lookup",
    "gamma_only",
  ]);
  assert.equal(blocked.blockedGroups[0].hasSetupChoice, false);
});
