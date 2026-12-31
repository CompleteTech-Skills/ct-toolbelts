import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const FIXTURE = `
format_version: 1
name: shared-server-addresses
version: 1.0.0
description: Portable fixture with distinct server names sharing addresses.
license: CC-BY-4.0
tasks: [review shared server addresses]
category: testing-and-quality
items:
  - kind: skill
    name: unrelated-skill
    repo: github.com/example-org/skills
    path: skills/unrelated-skill
    commit: 0123456789abcdef0123456789abcdef01234567
  - kind: tool
    server: available-server
    package: npm:@example-org/available@1.0.0
    tools:
      - { name: lookup, fingerprint: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa }
      - { name: available_only, fingerprint: sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb }
  - kind: tool
    server: package-first
    package: npm:@example-org/shared@2.3.4
    tools:
      - { name: lookup, fingerprint: sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc }
      - { name: package_first_only, fingerprint: sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd }
  - kind: tool
    server: package-second
    package: npm:@example-org/shared@2.3.4
    tools:
      - { name: lookup, fingerprint: sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee }
      - { name: package_second_only, fingerprint: sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff }
  - kind: tool
    server: https-first
    url: https://shared.example.test/mcp
    tools:
      - { name: lookup, fingerprint: sha256:1111111111111111111111111111111111111111111111111111111111111111 }
      - { name: https_first_only, fingerprint: sha256:2222222222222222222222222222222222222222222222222222222222222222 }
  - kind: tool
    server: https-second
    url: https://shared.example.test/mcp
    tools:
      - { name: lookup, fingerprint: sha256:3333333333333333333333333333333333333333333333333333333333333333 }
      - { name: https_second_only, fingerprint: sha256:4444444444444444444444444444444444444444444444444444444444444444 }
`;

const known = [
  { server: "available-server", package: "npm:@example-org/available@1.0.0" },
];

function setup() {
  const belt = parse(FIXTURE);
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  return { belt, plan };
}

function formValues(plan, decisions = {}) {
  const values = { action: ["review-server-offers"] };
  for (const [index, offer] of plan.offers.entries()) {
    if (Object.hasOwn(decisions, offer.server)) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  }
  return values;
}

function runPreview(belt, plan, decisions = {}) {
  const values = formValues(plan, decisions);
  const choices = readServerOfferChoices(values, plan);
  const preview = serverOfferRemainderPreview({ belt, known, values });
  const direct = buildServerRefusalRemainder({
    belt,
    known,
    answers: new Map(
      choices.choices.map(({ server, decision }) => [server, decision]),
    ),
  });
  assert.equal(choices.status, "proposed");
  assert.equal(preview.status, "proposed");
  assert.deepEqual(preview.remainder, direct.remainder);
  return { values, choices, preview, direct };
}

test("shared exact addresses keep distinct offer choices and refuse only their named belt members", () => {
  const { belt, plan } = setup();
  const original = structuredClone(belt);
  const missingNames = [
    "package-first",
    "package-second",
    "https-first",
    "https-second",
  ];

  assert.deepEqual(plan.present, ["available-server"]);
  assert.deepEqual(
    plan.offers.map(({ server }) => server),
    missingNames,
  );
  assert.deepEqual(
    plan.offers.map(({ server, kind, package: packageName, version, url }) => ({
      server,
      kind,
      package: packageName,
      version,
      url,
    })),
    [
      {
        server: "package-first",
        kind: "runs-program",
        package: "@example-org/shared",
        version: "2.3.4",
        url: undefined,
      },
      {
        server: "package-second",
        kind: "runs-program",
        package: "@example-org/shared",
        version: "2.3.4",
        url: undefined,
      },
      {
        server: "https-first",
        kind: "contacts-address",
        package: undefined,
        version: undefined,
        url: "https://shared.example.test/mcp",
      },
      {
        server: "https-second",
        kind: "contacts-address",
        package: undefined,
        version: undefined,
        url: "https://shared.example.test/mcp",
      },
    ],
  );

  const details = renderPage(serverOfferDetailsView(plan));
  const renderedOffers = [
    ...details.matchAll(/<fieldset>[\s\S]*?<\/fieldset>/g),
  ].map(([fieldset]) => fieldset);
  assert.equal(renderedOffers.length, missingNames.length);
  for (const [index, server] of missingNames.entries()) {
    assert.match(
      renderedOffers[index],
      new RegExp(`<legend>Offer ${index + 1}: ${server}</legend>`),
    );
    assert.match(renderedOffers[index], new RegExp(`name="offer-${index}"`));
    assert.match(renderedOffers[index], /lookup/);
  }
  for (const fieldset of renderedOffers.slice(0, 2)) {
    assert.match(fieldset, /@example-org\/shared/);
    assert.match(fieldset, /2\.3\.4/);
  }
  for (const fieldset of renderedOffers.slice(2)) {
    assert.match(fieldset, /https:\/\/shared\.example\.test\/mcp/);
  }
  assert.match(renderedOffers[0], /package_first_only/);
  assert.match(renderedOffers[1], /package_second_only/);
  assert.match(renderedOffers[2], /https_first_only/);
  assert.match(renderedOffers[3], /https_second_only/);

  const oneRefused = runPreview(belt, plan, { "package-first": "refuse" });
  assert.deepEqual(
    oneRefused.choices.choices.map(({ server, decision }) => [
      server,
      decision,
    ]),
    [
      ["package-first", "refuse"],
      ["package-second", "unanswered"],
      ["https-first", "unanswered"],
      ["https-second", "unanswered"],
    ],
  );
  assert.deepEqual(
    oneRefused.preview.excluded.map(({ server, tools }) => [server, tools]),
    [["package-first", ["lookup", "package_first_only"]]],
  );
  assert.deepEqual(
    oneRefused.preview.pending.map(({ server }) => server),
    ["package-second", "https-first", "https-second"],
  );
  assert.deepEqual(
    oneRefused.preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:unrelated-skill", "tool:available-server"],
  );
  assert.deepEqual(
    oneRefused.preview.remainder.items[1].tools.map(({ name }) => name),
    ["lookup", "available_only"],
  );

  const allRefused = runPreview(
    belt,
    plan,
    Object.fromEntries(missingNames.map((server) => [server, "refuse"])),
  );
  assert.deepEqual(
    allRefused.preview.excluded.map(({ server }) => server),
    missingNames,
  );
  assert.deepEqual(allRefused.preview.pending, []);
  assert.deepEqual(
    allRefused.preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:unrelated-skill", "tool:available-server"],
  );

  const unanswered = runPreview(belt, plan);
  assert.equal(unanswered.choices.hasUnanswered, true);
  assert.equal(unanswered.choices.hasRefused, false);
  assert.deepEqual(unanswered.preview.excluded, []);
  assert.deepEqual(
    unanswered.preview.pending.map(({ server }) => server),
    missingNames,
  );
  assert.deepEqual(
    unanswered.preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:unrelated-skill", "tool:available-server"],
  );
  assert.deepEqual(belt, original);
});
