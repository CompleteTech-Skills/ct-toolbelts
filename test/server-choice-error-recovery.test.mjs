import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";

test("recovers one malformed choice while preserving the other server proposals", () => {
  const plan = planServerOffers(
    [
      {
        server: "package-add",
        package: "npm:@example/add@1.2.3",
        tools: [{ name: "read_status" }],
      },
      {
        server: "address-corrected",
        url: "https://correct.example.test/mcp",
        tools: [{ name: "search_docs" }],
      },
      {
        server: "package-refused",
        package: "oci:registry.example/refused@2.0.0",
        tools: [{ name: "write_note" }],
      },
      {
        server: "address-unanswered",
        url: "https://pending.example.test/mcp",
        tools: [{ name: "fetch_status" }],
      },
      { server: "blocked-no-address", tools: [{ name: "blocked_tool" }] },
    ],
    [],
  );

  assert.deepEqual(plan.blocked, [
    { server: "blocked-no-address", reason: "no-address" },
  ]);
  assert.deepEqual(
    plan.offers.map(({ server }) => server),
    [
      "package-add",
      "address-corrected",
      "package-refused",
      "address-unanswered",
    ],
  );

  const malformedField = serverOfferFieldName(1);
  const submitted = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["add"],
    [malformedField]: ["add", "refuse"],
    [serverOfferFieldName(2)]: ["refuse"],
  };
  const invalid = readServerOfferChoices(submitted, plan);

  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.proposedOnly, true);
  assert.deepEqual(invalid.invalidFields, [malformedField]);
  assert.match(invalid.message, /no invalid choice was treated as adding/i);
  assert.deepEqual(invalid.choices, [
    {
      index: 0,
      server: "package-add",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[0]),
      decision: "add",
    },
    {
      index: 1,
      server: "address-corrected",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[1]),
      decision: "unanswered",
    },
    {
      index: 2,
      server: "package-refused",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[2]),
      decision: "refuse",
    },
    {
      index: 3,
      server: "address-unanswered",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[3]),
      decision: "unanswered",
    },
  ]);

  const invalidHtml = renderPage(invalid.view);
  assert.match(invalidHtml, /Current proposed choice: Propose adding/i);
  assert.match(invalidHtml, /Current proposed choice: Do not add/i);
  assert.equal(
    (invalidHtml.match(/Current proposed choice: Unanswered/g) ?? []).length,
    2,
  );
  for (let index = 0; index < plan.offers.length; index += 1) {
    assert.ok(invalidHtml.includes(`name="${serverOfferFieldName(index)}"`));
  }
  assert.equal(invalidHtml.includes("blocked-no-address"), true);
  assert.equal(
    invalidHtml.includes(`name="${serverOfferFieldName(4)}"`),
    false,
  );
  assert.match(invalidHtml, /This screen records a proposed choice only/i);
  assert.equal(invalidHtml.includes('type="password"'), false);

  const corrected = readServerOfferChoices(
    {
      ...submitted,
      [malformedField]: ["refuse"],
    },
    plan,
  );

  assert.equal(corrected.status, "proposed");
  assert.equal(corrected.proposedOnly, true);
  assert.equal(corrected.hasRefused, true);
  assert.equal(corrected.hasUnanswered, true);
  assert.deepEqual(corrected.choices, [
    {
      index: 0,
      server: "package-add",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[0]),
      decision: "add",
    },
    {
      index: 1,
      server: "address-corrected",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[1]),
      decision: "refuse",
    },
    {
      index: 2,
      server: "package-refused",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[2]),
      decision: "refuse",
    },
    {
      index: 3,
      server: "address-unanswered",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[3]),
      decision: "unanswered",
    },
  ]);

  const correctedHtml = renderPage(corrected.view);
  assert.match(correctedHtml, /Current proposed choice: Propose adding/i);
  assert.equal(
    (correctedHtml.match(/Current proposed choice: Do not add/g) ?? []).length,
    2,
  );
  assert.match(correctedHtml, /Current proposed choice: Unanswered/i);
  assert.match(correctedHtml, /still unanswered/i);
  assert.match(correctedHtml, /proposed choices recorded for review only/i);
  assert.equal(correctedHtml.includes('type="password"'), false);
  assert.equal(correctedHtml.includes("blocked-no-address"), true);
  assert.equal(
    correctedHtml.includes(`name="${serverOfferFieldName(4)}"`),
    false,
  );
  assert.deepEqual(plan, {
    present: [],
    offers: [
      {
        server: "package-add",
        tools: ["read_status"],
        kind: "runs-program",
        package: "@example/add",
        version: "1.2.3",
        command: ["npx", "--yes", "@example/add@1.2.3"],
      },
      {
        server: "address-corrected",
        tools: ["search_docs"],
        kind: "contacts-address",
        url: "https://correct.example.test/mcp",
        host: "correct.example.test",
      },
      {
        server: "package-refused",
        tools: ["write_note"],
        kind: "runs-program",
        package: "registry.example/refused",
        version: "2.0.0",
        command: [
          "docker",
          "run",
          "--rm",
          "-i",
          "registry.example/refused:2.0.0",
        ],
      },
      {
        server: "address-unanswered",
        tools: ["fetch_status"],
        kind: "contacts-address",
        url: "https://pending.example.test/mcp",
        host: "pending.example.test",
      },
    ],
    blocked: [{ server: "blocked-no-address", reason: "no-address" }],
  });
});
