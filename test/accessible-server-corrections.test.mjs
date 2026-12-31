import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";

function elements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    elements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function assertAccessibleOfferView(view, expectedServers, step) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: accessibility helper`,
  );

  const fieldsets = elements(view.body, (node) => node.tag === "fieldset");
  assert.deepEqual(
    fieldsets.map((fieldset) => {
      const legend = elements(
        fieldset.children,
        (node) => node.tag === "legend",
      )[0];
      return textOf(legend);
    }),
    expectedServers.map((server, index) => `Offer ${index + 1}: ${server}`),
    `${step}: each server has a distinct named group`,
  );

  const radios = elements(
    view.body,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.deepEqual(
    radios.map((radio) => radio.attrs.name),
    expectedServers.flatMap((_, index) => [
      serverOfferFieldName(index),
      serverOfferFieldName(index),
    ]),
    `${step}: native radio controls follow offer order`,
  );
  assert.equal(
    new Set(radios.map((radio) => radio.attrs.id)).size,
    radios.length,
  );
  for (const radio of radios) {
    const label = elements(
      view.body,
      (node) => node.tag === "label" && node.attrs.for === radio.attrs.id,
    )[0];
    assert.ok(label, `${step}: ${radio.attrs.id} has a matching label`);
    assert.ok(textOf(label), `${step}: ${radio.attrs.id} label is named`);
  }

  const page = renderPage(view);
  const inputOrder = [
    ...page.matchAll(/<input type="radio" id="([^"]+)"/g),
  ].map((match) => match[1]);
  assert.deepEqual(
    inputOrder,
    radios.map((radio) => radio.attrs.id),
    `${step}: rendered keyboard order follows the view order`,
  );
  for (const radio of radios) {
    assert.match(
      page,
      new RegExp(`<label for="${radio.attrs.id}">[^<]+</label>`),
      `${step}: rendered label reference resolves for ${radio.attrs.id}`,
    );
  }

  return page;
}

test("missing server offers stay accessible through invalid and corrected choices", () => {
  const plan = planServerOffers(
    [
      {
        server: "blocked-local",
        tools: [{ name: "local_tool" }],
      },
      {
        server: "alpha-package",
        package: "npm:@example-org/alpha@1.2.3",
        tools: [{ name: "alpha_tool" }],
      },
      {
        server: "beta-remote",
        url: "https://beta.example.test/mcp",
        tools: [{ name: "beta_tool" }],
      },
    ],
    [],
  );
  const expectedServers = ["alpha-package", "beta-remote"];
  assert.deepEqual(
    plan.blocked.map((entry) => entry.server),
    ["blocked-local"],
  );
  assert.deepEqual(
    plan.offers.map((entry) => entry.server),
    expectedServers,
  );

  const initial = serverOfferDetailsView(plan);
  const initialPage = assertAccessibleOfferView(
    initial,
    expectedServers,
    "initial view",
  );
  assert.match(initialPage, /Blocked servers/);
  assert.match(initialPage, /blocked-local/);
  assert.match(
    renderUpdate(initial).announcement,
    /2 missing servers to review; 1 blocked/,
  );

  const invalid = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["maybe"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(invalid.invalidFields, [serverOfferFieldName(0)]);
  const invalidPage = assertAccessibleOfferView(
    invalid.view,
    expectedServers,
    "invalid correction view",
  );
  assert.ok(
    invalidPage.includes(invalid.message),
    "visible error explanation is rendered",
  );
  const invalidUpdate = renderUpdate(invalid.view);
  assert.ok(invalidUpdate.main.includes(invalid.message));
  assert.match(
    invalidUpdate.announcement,
    /2 missing servers to review; 1 blocked/,
  );
  assert.match(renderPage(invalid.view), /aria-live="polite"/);

  const corrected = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  assert.equal(corrected.status, "proposed");
  assert.deepEqual(
    corrected.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "alpha-package", decision: "add" },
      { server: "beta-remote", decision: "refuse" },
    ],
  );
  const correctedPage = assertAccessibleOfferView(
    corrected.view,
    expectedServers,
    "corrected view",
  );
  assert.match(correctedPage, /Current proposed choice: Propose adding/);
  assert.match(correctedPage, /Current proposed choice: Do not add/);
  assert.match(
    renderUpdate(corrected.view).announcement,
    /2 missing servers to review; 1 blocked/,
  );
});
