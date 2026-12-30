import test from "node:test";
import assert from "node:assert/strict";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const fp = (hex) => `sha256:${hex.repeat(64)}`;

const PRESENT_SERVER = {
  kind: "tool",
  server: "alpha-present",
  package: "npm:@example-org/alpha-tools@1.0.0",
  tools: [
    { name: "read_item", fingerprint: fp("1") },
    { name: "check_status", fingerprint: fp("2") },
    { name: "alpha_only", fingerprint: fp("3") },
  ],
};

const REFUSED_SERVER = {
  kind: "tool",
  server: "beta-refused",
  package: "npm:@example-org/beta-tools@2.1.0",
  tools: [
    { name: "read_item", fingerprint: fp("4") },
    { name: "check_status", fingerprint: fp("5") },
    { name: "beta_only", fingerprint: fp("6") },
  ],
};

const PENDING_SERVER = {
  kind: "tool",
  server: "gamma-pending",
  url: "https://gamma.example.test/mcp",
  tools: [
    { name: "read_item", fingerprint: fp("7") },
    { name: "check_status", fingerprint: fp("8") },
    { name: "gamma_only", fingerprint: fp("9") },
  ],
};

function makeSkill(name = "site-check") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function makeBelt() {
  return {
    format_version: 1,
    name: "shared-tool-names-review",
    version: "1.0.0",
    description: "Three servers with distinct addresses and shared tool names.",
    license: "CC-BY-4.0",
    tasks: ["review overlapping server tools"],
    category: "testing-and-quality",
    items: [makeSkill(), PRESENT_SERVER, REFUSED_SERVER, PENDING_SERVER],
  };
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

function flattenPresentServers(presentServers) {
  return presentServers.flatMap((entry) =>
    entry.tools.map((tool) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tool,
    })),
  );
}

function toolFingerprintsByServer(belt) {
  return belt.items
    .filter((item) => item.kind === "tool")
    .map((item) => ({
      server: item.server,
      address: item.package ?? item.url,
      tools: item.tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
    }));
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

test("refusal preview distinguishes overlapping tool names across three servers and matches buildServerRefusalRemainder", () => {
  const belt = makeBelt();
  const original = structuredClone(belt);
  const known = [
    { server: PRESENT_SERVER.server, package: PRESENT_SERVER.package },
  ];

  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  assert.deepEqual(plan.present, ["alpha-present"]);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(
    plan.offers.map((offer) => ({
      server: offer.server,
      kind: offer.kind,
      tools: offer.tools,
    })),
    [
      {
        server: "beta-refused",
        kind: "runs-program",
        tools: ["read_item", "check_status", "beta_only"],
      },
      {
        server: "gamma-pending",
        kind: "contacts-address",
        tools: ["read_item", "check_status", "gamma_only"],
      },
    ],
  );

  const values = formValuesFor(plan, { "beta-refused": "refuse" });
  const choiceResult = readServerOfferChoices(values, plan);
  assert.equal(choiceResult.status, "proposed");
  assert.equal(choiceResult.hasRefused, true);
  assert.equal(choiceResult.hasUnanswered, true);
  assert.deepEqual(
    choiceResult.choices.map(({ server, kind, decision }) => ({
      server,
      kind,
      decision,
    })),
    [
      { server: "beta-refused", kind: "runs-program", decision: "refuse" },
      {
        server: "gamma-pending",
        kind: "contacts-address",
        decision: "unanswered",
      },
    ],
  );

  const detailsHtml = renderPage(
    serverOfferDetailsView(plan, { choices: choiceResult.choices }),
  );
  assert.match(detailsHtml, /alpha-present/);
  assert.match(detailsHtml, /@example-org\/beta-tools/);
  assert.match(detailsHtml, /2\.1\.0/);
  assert.match(detailsHtml, /https:\/\/gamma\.example\.test\/mcp/);

  const preview = serverOfferRemainderPreview({ belt, known, values });
  const direct = buildServerRefusalRemainder({
    belt,
    known,
    answers: new Map([
      ["beta-refused", "refuse"],
      ["gamma-pending", "unanswered"],
    ]),
  });

  assert.equal(preview.status, "proposed");
  assert.equal(preview.proposedOnly, true);
  assert.equal(preview.emptyRemainder, direct.emptyRemainder);
  assert.equal(preview.emptyRemainder, false);
  assert.deepEqual(
    preview.available,
    flattenPresentServers(direct.presentServers),
  );
  assert.deepEqual(preview.excluded, direct.excluded);
  assert.deepEqual(preview.pending, direct.pendingOffers);
  assert.deepEqual(preview.needsSetup, direct.needsSetup);
  assert.deepEqual(preview.remainder, direct.remainder);

  // Verify exact server, tool name, and fingerprint preservation for alpha-present only.
  assert.deepEqual(toolFingerprintsByServer(preview.remainder), [
    {
      server: "alpha-present",
      address: PRESENT_SERVER.package,
      tools: PRESENT_SERVER.tools,
    },
  ]);
  assert.deepEqual(toolFingerprintsByServer(direct.remainder), [
    {
      server: "alpha-present",
      address: PRESENT_SERVER.package,
      tools: PRESENT_SERVER.tools,
    },
  ]);
  assert.deepEqual(direct.preservedSkills, ["site-check"]);
  assert.deepEqual(
    preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:site-check", "tool:alpha-present"],
  );

  // Verify rendered preview sections separate the three servers clearly.
  const html = renderPage(preview.view);
  const availableSection = sectionHtml(html, "Available tools");
  assert.match(availableSection, /alpha-present/);
  assert.match(availableSection, /read_item/);
  assert.match(availableSection, /check_status/);
  assert.match(availableSection, /alpha_only/);
  assert.doesNotMatch(availableSection, /beta-refused/);
  assert.doesNotMatch(availableSection, /gamma-pending/);

  const excludedSection = sectionHtml(html, "Excluded tools");
  assert.match(excludedSection, /beta-refused/);
  assert.match(excludedSection, /read_item/);
  assert.match(excludedSection, /check_status/);
  assert.match(excludedSection, /beta_only/);
  assert.doesNotMatch(excludedSection, /alpha-present/);
  assert.doesNotMatch(excludedSection, /gamma-pending/);

  const pendingSection = sectionHtml(html, "Waiting for an answer");
  assert.match(pendingSection, /gamma-pending/);
  assert.match(pendingSection, /read_item/);
  assert.match(pendingSection, /check_status/);
  assert.match(pendingSection, /gamma_only/);
  assert.doesNotMatch(pendingSection, /alpha-present/);
  assert.doesNotMatch(pendingSection, /beta-refused/);

  assert.deepEqual(belt, original);
});

test("changing the unanswered server to add keeps it in needs setup until a new synthetic inventory contains it", () => {
  const belt = makeBelt();
  const original = structuredClone(belt);
  const initialKnown = [
    { server: PRESENT_SERVER.server, package: PRESENT_SERVER.package },
  ];

  const initialPlan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    initialKnown,
  );
  const valuesBeforeInstall = formValuesFor(initialPlan, {
    "beta-refused": "refuse",
    "gamma-pending": "add",
  });

  // Still absent from known inventory: gamma-pending must stay in needsSetup.
  const previewBefore = serverOfferRemainderPreview({
    belt,
    known: initialKnown,
    values: valuesBeforeInstall,
  });
  const directBefore = buildServerRefusalRemainder({
    belt,
    known: initialKnown,
    answers: new Map([
      ["beta-refused", "refuse"],
      ["gamma-pending", "add"],
    ]),
  });

  assert.equal(previewBefore.status, "proposed");
  assert.deepEqual(previewBefore.pending, []);
  assert.deepEqual(previewBefore.needsSetup, directBefore.needsSetup);
  assert.deepEqual(previewBefore.excluded, directBefore.excluded);
  assert.deepEqual(
    previewBefore.available,
    flattenPresentServers(directBefore.presentServers),
  );
  assert.deepEqual(previewBefore.remainder, directBefore.remainder);
  assert.deepEqual(
    previewBefore.needsSetup.map(({ server, status, installed, tools }) => ({
      server,
      status,
      installed,
      tools,
    })),
    [
      {
        server: "gamma-pending",
        status: "needs-setup",
        installed: false,
        tools: ["read_item", "check_status", "gamma_only"],
      },
    ],
  );
  assert.deepEqual(toolFingerprintsByServer(previewBefore.remainder), [
    {
      server: "alpha-present",
      address: PRESENT_SERVER.package,
      tools: PRESENT_SERVER.tools,
    },
  ]);
  assert.deepEqual(
    previewBefore.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:site-check", "tool:alpha-present"],
  );

  const htmlBefore = renderPage(previewBefore.view);
  assert.match(sectionHtml(htmlBefore, "Needs setup"), /gamma-pending/);
  assert.doesNotMatch(
    sectionHtml(htmlBefore, "Available tools"),
    /gamma-pending/,
  );
  assert.deepEqual(belt, original);

  // Now simulate a new synthetic inventory that actually contains gamma-pending.
  const updatedKnown = [
    { server: PRESENT_SERVER.server, package: PRESENT_SERVER.package },
    { server: PENDING_SERVER.server, url: PENDING_SERVER.url },
  ];
  const updatedPlan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    updatedKnown,
  );
  assert.deepEqual(updatedPlan.present, ["alpha-present", "gamma-pending"]);
  assert.deepEqual(
    updatedPlan.offers.map((offer) => offer.server),
    ["beta-refused"],
  );

  const valuesAfterInstall = formValuesFor(updatedPlan, {
    "beta-refused": "refuse",
  });
  const previewAfter = serverOfferRemainderPreview({
    belt,
    known: updatedKnown,
    values: valuesAfterInstall,
  });
  const directAfter = buildServerRefusalRemainder({
    belt,
    known: updatedKnown,
    answers: new Map([["beta-refused", "refuse"]]),
  });

  assert.equal(previewAfter.status, "proposed");
  assert.deepEqual(previewAfter.needsSetup, []);
  assert.deepEqual(previewAfter.pending, []);
  assert.deepEqual(previewAfter.excluded, directAfter.excluded);
  assert.deepEqual(
    previewAfter.available,
    flattenPresentServers(directAfter.presentServers),
  );
  assert.deepEqual(previewAfter.remainder, directAfter.remainder);

  // Refused beta-refused must never remove namesake tools on alpha-present or gamma-pending, nor the skill.
  assert.deepEqual(toolFingerprintsByServer(previewAfter.remainder), [
    {
      server: "alpha-present",
      address: PRESENT_SERVER.package,
      tools: PRESENT_SERVER.tools,
    },
    {
      server: "gamma-pending",
      address: PENDING_SERVER.url,
      tools: PENDING_SERVER.tools,
    },
  ]);
  assert.deepEqual(
    previewAfter.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:site-check", "tool:alpha-present", "tool:gamma-pending"],
  );
  assert.deepEqual(
    previewAfter.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "beta-refused",
        reason: "refused",
        tools: ["read_item", "check_status", "beta_only"],
      },
    ],
  );
  assert.deepEqual(belt, original);
});
