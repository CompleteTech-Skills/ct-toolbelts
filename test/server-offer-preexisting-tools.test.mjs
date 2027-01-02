import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";
import { serverOfferPreexistingTools } from "../packages/picker/src/server-offer-preexisting-tools.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const fingerprint = `sha256:${"b".repeat(64)}`;
const server = (name, tools, origin = {}) => ({
  kind: "tool",
  server: name,
  ...origin,
  tools: tools.map((tool) => ({ name: tool, fingerprint })),
});
const belt = {
  format_version: 1,
  name: "fixture",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/skills",
      path: "skills/site-check",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
    server("local", ["lookup", "status", "search"], {
      package: "npm:@example-org/local@1.4.2",
    }),
    server("pending", ["lookup"], { url: "https://pending.example.test/mcp" }),
    server("refused", ["remove"], {
      package: "npm:@example-org/refused@2.0.0",
    }),
    server("addressless", ["inspect"]),
    server("add-later", ["publish"], { url: "https://add.example.test/mcp" }),
  ],
};

function review(known, decisions) {
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    if (decisions[offer.server] !== undefined) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  });
  const preview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(preview.status, "proposed");
  return serverOfferPreexistingTools(plan, preview);
}

test("names existing tools separately from pending, refused, addressless, and proposed servers", () => {
  const result = review(
    [{ server: "local", package: "npm:@example-org/local@1.4.2" }],
    { refused: "refuse", "add-later": "add" },
  );
  assert.deepEqual(result.existing, [
    {
      server: "local",
      tools: ["lookup", "status", "search"],
      source: "Package npm:@example-org/local@1.4.2",
      reason:
        "already configured with a matching source; no new server setup question is needed.",
    },
  ]);
  assert.deepEqual(
    result.pending.map(({ server, tools, source }) => ({
      server,
      tools,
      source,
    })),
    [
      {
        server: "pending",
        tools: ["lookup"],
        source: "HTTPS address https://pending.example.test/mcp",
      },
    ],
  );
  assert.deepEqual(
    result.refused.map(({ server, tools }) => ({ server, tools })),
    [{ server: "refused", tools: ["remove"] }],
  );
  assert.deepEqual(
    result.addressless.map(({ server, tools }) => ({ server, tools })),
    [{ server: "addressless", tools: ["inspect"] }],
  );
  assert.deepEqual(
    result.proposedAdditions.map(({ server, tools, source }) => ({
      server,
      tools,
      source,
    })),
    [
      {
        server: "add-later",
        tools: ["publish"],
        source: "HTTPS address https://add.example.test/mcp",
      },
    ],
  );
  const html = renderPage(result.view);
  assert.match(html, /matching source; no new server setup question is needed/);
  assert.match(html, /npm:@example-org\/local@1\.4\.2/);
  assert.match(html, /https:\/\/pending\.example\.test\/mcp/);
  assert.match(html, /the offer is unanswered and remains pending/);
  assert.match(html, /the offer was refused/);
  assert.match(html, /no package or HTTPS address was supplied/);
  assert.match(html, /adding was proposed; separate setup is still required/);
});

test("rebuilds groups from changed inventory before a second review", () => {
  const first = review([], { pending: "add", "add-later": "refuse" });
  assert.equal(first.existing.length, 0);
  assert.deepEqual(
    first.proposedAdditions.map(({ server }) => server),
    ["pending"],
  );
  const second = review(
    [
      { server: "local", package: "npm:@example-org/local@1.4.2" },
      { server: "pending", url: "https://pending.example.test/mcp" },
    ],
    { "add-later": "refuse", refused: "refuse" },
  );
  assert.deepEqual(
    second.existing.map(({ server, tools }) => ({ server, tools })),
    [
      { server: "local", tools: ["lookup", "status", "search"] },
      { server: "pending", tools: ["lookup"] },
    ],
  );
  assert.deepEqual(second.pending, []);
  assert.deepEqual(second.proposedAdditions, []);
  assert.deepEqual(
    second.refused.map(({ server }) => server),
    ["refused", "add-later"],
  );
});

test("does not claim a source match when an existing belt server has no address", () => {
  const result = review(
    [{ server: "addressless", package: "npm:@example-org/local@1.4.2" }],
    { refused: "refuse", "add-later": "add" },
  );

  assert.deepEqual(result.existing, [
    {
      server: "addressless",
      tools: ["inspect"],
      source: null,
      reason:
        "already configured under this name; the belt gives no address, so the source was not compared.",
    },
  ]);
  const html = renderPage(result.view);
  assert.match(
    html,
    /already configured under this name; the belt gives no address, so the source was not compared\./,
  );
  assert.doesNotMatch(html, /already configured with a matching source/);
});
