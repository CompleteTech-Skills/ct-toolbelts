import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferDefinitionReview } from "../packages/picker/src/server-offer-definition-review.ts";

const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;

function servers() {
  return [
    {
      server: "alpha",
      package: "npm:alpha-tools@1.2.3",
      tools: [
        { name: "search", fingerprint: fingerprint("a") },
        { name: "read", fingerprint: fingerprint("b") },
      ],
    },
    {
      server: "beta",
      url: "https://beta.example.test/mcp",
      tools: [{ name: "search", fingerprint: fingerprint("c") }],
    },
  ];
}

test("shows exact tool definitions for the matching offered server and origin", () => {
  const belt = servers();
  const plan = planServerOffers(belt, []);
  const result = serverOfferDefinitionReview(plan.offers[1], belt, []);

  assert.equal(result.status, "matched");
  const html = renderPage(result.view);
  assert.match(html, /beta/);
  assert.match(html, /https:\/\/beta\.example\.test\/mcp/);
  assert.match(html, /search/);
  assert.match(html, new RegExp(fingerprint("c")));
  assert.doesNotMatch(html, new RegExp(fingerprint("a")));
  assert.match(html, /cannot attest to remote behavior/i);
  assert.doesNotMatch(html, /type="submit"|type="radio"/);
});

test("matches reordered tool entries and distinguishes repeated names by server", () => {
  const belt = servers();
  const offer = planServerOffers(belt, []).offers[0];
  offer.tools.reverse();
  const result = serverOfferDefinitionReview(offer, belt, []);

  assert.equal(result.status, "matched");
  const html = renderPage(result.view);
  assert.match(html, /alpha/);
  assert.match(html, /npm:alpha-tools/);
  assert.match(html, new RegExp(fingerprint("a")));
  assert.match(html, new RegExp(fingerprint("b")));
  assert.doesNotMatch(html, new RegExp(fingerprint("c")));
});

test("requests fresh review when the origin changed", () => {
  const belt = servers();
  const staleOffer = planServerOffers(belt, []).offers[0];
  belt[0].package = "npm:alpha-tools@9.9.9";

  const result = serverOfferDefinitionReview(staleOffer, belt, []);

  assert.equal(result.status, "refresh-required");
  assert.match(renderPage(result.view), /fresh review/i);
});

test("requests fresh review when an offered tool is missing from the reviewed belt", () => {
  const belt = servers();
  const staleOffer = planServerOffers(belt, []).offers[0];
  staleOffer.tools.push("no-longer-reviewed");

  const result = serverOfferDefinitionReview(staleOffer, belt, []);

  assert.equal(result.status, "refresh-required");
  assert.match(renderPage(result.view), /fresh review/i);
});
