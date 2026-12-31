import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  serverOfferAddresslessReview,
  serverOfferAddresslessReviewView,
  summarizeServerOfferAddresslessReview,
} from "../packages/picker/src/server-offer-addressless-review.ts";
import {
  readServerOfferChoices,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";

function belt(items) {
  return {
    format_version: 1,
    name: "synthetic-review",
    version: "1.0.0",
    items,
  };
}

function toolServer(server, tools, address = {}) {
  return {
    kind: "tool",
    server,
    ...address,
    tools: tools.map((name) => ({
      name,
      fingerprint: `sha256:${"a".repeat(64)}`,
    })),
  };
}

test("explains present, addable, and local-only servers beside unchanged offers", () => {
  const reviewed = belt([
    toolServer("present", ["present_tool"], { package: "npm:present@1.0.0" }),
    toolServer("package-server", ["shared", "package_tool"], {
      package: "npm:package-server@2.3.4",
    }),
    toolServer("url-server", ["url_tool"], {
      url: "https://tools.example.test/mcp",
    }),
    toolServer("local-only", ["local_tool"]),
  ]);
  const inventory = [{ server: "present", package: "npm:present@1.0.0" }];
  const summary = summarizeServerOfferAddresslessReview(reviewed, inventory);

  assert.deepEqual(
    summary.present.map(({ server }) => server),
    ["present"],
  );
  assert.deepEqual(
    summary.addable.map(({ server }) => server),
    ["package-server", "url-server"],
  );
  assert.deepEqual(
    summary.localOnly.map(({ server }) => server),
    ["local-only"],
  );

  const plan = planServerOffers(
    reviewed.items.map(({ server, package: pkg, url, tools }) => ({
      server,
      package: pkg,
      url,
      tools,
    })),
    inventory,
  );
  const choices = readServerOfferChoices(
    { action: ["review-server-offers"], [serverOfferFieldName(0)]: ["refuse"] },
    plan,
  );
  assert.equal(choices.status, "proposed");
  assert.deepEqual(
    choices.choices.map(({ index, decision }) => [index, decision]),
    [
      [0, "refuse"],
      [1, "unanswered"],
    ],
  );

  const html = renderPage(
    serverOfferAddresslessReviewView(reviewed, inventory, {
      choices: choices.choices,
    }),
  );
  assert.match(html, /Servers already present/);
  assert.match(html, /Absent servers with an address/);
  assert.match(html, /npm:package-server@2\.3\.4/);
  assert.match(html, /https:\/\/tools\.example\.test\/mcp/);
  assert.match(html, /Absent local-only servers/);
  assert.match(html, /cannot be added from it/);
  assert.match(html, /local_tool/);
  assert.match(html, /name="offer-0"/);
  assert.match(html, /name="offer-1"/);
  assert.match(html, /Current proposed choice: Do not add/);
});

test("reports an entirely local-only belt without inventing setup choices", () => {
  const reviewed = belt([
    toolServer("local-a", ["a"]),
    toolServer("local-b", ["b"]),
  ]);
  const summary = summarizeServerOfferAddresslessReview(reviewed, []);
  assert.deepEqual(summary.present, []);
  assert.deepEqual(summary.addable, []);
  assert.deepEqual(
    summary.localOnly.map(({ server }) => server),
    ["local-a", "local-b"],
  );

  const html = renderPage({
    title: "Review",
    body: [serverOfferAddresslessReview(reviewed, [])],
    announcement: null,
  });
  assert.match(html, /cannot be added from it/);
  assert.match(html, /local-a/);
  assert.match(html, /local-b/);
  assert.doesNotMatch(html, /Propose adding/);
});

test("keeps same tool names attached to their own servers", () => {
  const reviewed = belt([
    toolServer("local", ["lookup"]),
    toolServer("addressed", ["lookup"], { package: "npm:addressed@1.0.0" }),
  ]);
  const summary = summarizeServerOfferAddresslessReview(reviewed, []);
  assert.deepEqual(summary.localOnly, [{ server: "local", tools: ["lookup"] }]);
  assert.deepEqual(summary.addable, [
    { server: "addressed", tools: ["lookup"], address: "npm:addressed@1.0.0" },
  ]);
});

test("reclassifies a local-only server when the supplied inventory refresh finds it", () => {
  const reviewed = belt([toolServer("local", ["local_tool"])]);
  const before = summarizeServerOfferAddresslessReview(reviewed, []);
  const after = summarizeServerOfferAddresslessReview(reviewed, [
    { server: "local" },
  ]);
  assert.deepEqual(
    before.localOnly.map(({ server }) => server),
    ["local"],
  );
  assert.deepEqual(after.localOnly, []);
  assert.deepEqual(
    after.present.map(({ server }) => server),
    ["local"],
  );
});
