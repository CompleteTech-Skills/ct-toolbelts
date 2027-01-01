import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";

const servers = {
  packageOne: {
    server: "package-one",
    package: "npm:@example-tools/one@1.2.3",
    tools: [{ name: "one_tool" }],
  },
  packageTwo: {
    server: "package-two",
    package: "npm:@example-tools/two@4.5.6",
    tools: [{ name: "two_tool" }],
  },
  addressOne: {
    server: "address-one",
    url: "https://shared.example.test/first/mcp",
    tools: [{ name: "first_remote_tool" }],
  },
  addressTwo: {
    server: "address-two",
    url: "https://shared.example.test/second/mcp",
    tools: [{ name: "second_remote_tool" }],
  },
  conflict: {
    server: "occupied-name",
    package: "npm:@example-tools/requested@2.0.0",
    tools: [{ name: "blocked_tool" }],
  },
  present: {
    server: "already-here",
    package: "npm:@example-tools/present@1.0.0",
    tools: [{ name: "present_tool" }],
  },
};

const inventory = [
  { server: "already-here", package: "npm:@example-tools/present@1.0.0" },
  { server: "occupied-name", package: "npm:@example-tools/installed@9.0.0" },
  { server: "unrelated", url: "https://inventory.example.test/mcp" },
];

const orderings = [
  [
    "packageOne",
    "packageTwo",
    "addressOne",
    "addressTwo",
    "conflict",
    "present",
  ],
  [
    "conflict",
    "addressTwo",
    "packageTwo",
    "present",
    "addressOne",
    "packageOne",
  ],
  [
    "addressOne",
    "conflict",
    "packageOne",
    "addressTwo",
    "present",
    "packageTwo",
  ],
  [
    "present",
    "packageTwo",
    "conflict",
    "addressTwo",
    "packageOne",
    "addressOne",
  ],
];

function expectedOrigin(item) {
  if (item.package) return { kind: "package", value: item.package };
  return { kind: "url", value: new URL(item.url).href };
}

function offerOrigin(offer) {
  if (offer.kind === "runs-program") {
    return {
      kind: "package",
      value: `npm:${offer.package}@${offer.version}`,
    };
  }
  return { kind: "url", value: offer.url };
}

function valuesFor(plan, decisions) {
  const values = { action: ["review-server-offers"] };
  for (const [index, offer] of plan.offers.entries()) {
    const decision = decisions[offer.server];
    if (decision !== undefined) {
      values[serverOfferFieldName(index)] = [decision];
    }
  }
  return values;
}

test("offer choices stay bound to exact servers and origins across import and inventory orderings", async (t) => {
  for (const [caseIndex, keys] of orderings.entries()) {
    await t.test(`import ordering ${caseIndex + 1}`, () => {
      const imported = keys.map((key) => servers[key]);
      const known = caseIndex % 2 === 0 ? inventory : [...inventory].reverse();
      const plan = planServerOffers(imported, known);

      assert.deepEqual(plan.present, ["already-here"]);
      assert.deepEqual(plan.blocked, [
        { server: "occupied-name", reason: "name-in-use" },
      ]);
      assert.equal(plan.offers.length, 4);
      assert.deepEqual(
        plan.offers.map((offer) => ({
          server: offer.server,
          origin: offerOrigin(offer),
        })),
        keys
          .filter((key) => key !== "conflict" && key !== "present")
          .map((key) => ({
            server: servers[key].server,
            origin: expectedOrigin(servers[key]),
          })),
      );

      const decisions = Object.fromEntries(
        plan.offers.map((offer, index) => [
          offer.server,
          index === 1 ? "refuse" : index === 2 ? undefined : "add",
        ]),
      );
      const submitted = valuesFor(plan, decisions);
      const result = readServerOfferChoices(submitted, plan);
      assert.equal(result.status, "proposed");
      assert.deepEqual(
        result.choices.map(({ server, source, decision }) => ({
          server,
          origin: offerOrigin(
            plan.offers.find((offer) => offer.server === server),
          ),
          source,
          decision,
        })),
        plan.offers.map((offer, index) => ({
          server: offer.server,
          origin: offerOrigin(offer),
          source: serverOfferSourceIdentity(offer),
          decision: index === 1 ? "refuse" : index === 2 ? "unanswered" : "add",
        })),
      );

      const rendered = renderPage(
        serverOfferDetailsView(plan, { choices: result.choices }),
      );
      const fieldsets = [
        ...rendered.matchAll(/<fieldset>[\s\S]*?<\/fieldset>/g),
      ].map(([fieldset]) => fieldset);
      assert.equal(fieldsets.length, plan.offers.length);
      for (const [index, offer] of plan.offers.entries()) {
        const fieldset = fieldsets[index];
        assert.ok(fieldset, `missing displayed offer for ${offer.server}`);
        assert.match(
          fieldset,
          new RegExp(`<legend>Offer ${index + 1}: ${offer.server}</legend>`),
        );
        assert.match(fieldset, new RegExp(`name="offer-${index}"`));
        const expectedDecision =
          index === 1 ? "refuse" : index === 2 ? "unanswered" : "add";
        if (expectedDecision === "unanswered") {
          assert.doesNotMatch(fieldset, /checked/);
        } else {
          assert.match(
            fieldset,
            new RegExp(`value="${expectedDecision}" checked`),
          );
        }
      }
      assert.match(rendered, /occupied-name/);
      assert.match(rendered, /already-here/);
    });
  }
});
