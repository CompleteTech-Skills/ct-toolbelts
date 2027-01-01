import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferHostReview } from "../packages/picker/src/server-offer-host-review.ts";

function view(plan) {
  return renderPage({
    title: "HTTPS host review",
    body: [serverOfferHostReview(plan)],
    announcement: null,
  });
}

test("lists two server aliases at one host as separate entries with affected tools", () => {
  const plan = planServerOffers(
    [
      {
        server: "alpha",
        url: "https://shared.example.test/mcp",
        tools: [{ name: "search" }],
      },
      {
        server: "beta",
        url: "https://shared.example.test/mcp",
        tools: [{ name: "search" }, { name: "read" }],
      },
    ],
    [],
  );
  const html = view(plan);

  assert.match(html, /2 missing HTTPS servers would contact this host/);
  assert.match(html, /https:\/\/shared\.example\.test\/mcp/);
  assert.match(html, /alpha/);
  assert.match(html, /beta/);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.equal((html.match(/<code>search<\/code>/g) ?? []).length, 2);
  assert.match(html, /<code>read<\/code>/);
});

test("keeps different paths and explicit ports distinct while grouping by host", () => {
  const plan = planServerOffers(
    [
      {
        server: "one",
        url: "https://shared.example.test/a",
        tools: [{ name: "same" }],
      },
      {
        server: "two",
        url: "https://shared.example.test/b",
        tools: [{ name: "same" }],
      },
      {
        server: "three",
        url: "https://shared.example.test:8443/a",
        tools: [{ name: "other" }],
      },
    ],
    [],
  );
  const html = view(plan);

  assert.match(html, /2 missing HTTPS servers would contact this host/);
  assert.match(html, /1 missing HTTPS server would contact this host/);
  assert.match(html, /https:\/\/shared\.example\.test\/a/);
  assert.match(html, /https:\/\/shared\.example\.test\/b/);
  assert.match(html, /https:\/\/shared\.example\.test:8443\/a/);
});

test("excludes packages, present servers, and blocked entries from HTTPS contact counts", () => {
  const plan = planServerOffers(
    [
      {
        server: "https",
        url: "https://shared.example.test/mcp",
        tools: [{ name: "remote" }],
      },
      {
        server: "package",
        package: "npm:example@1.0.0",
        tools: [{ name: "local" }],
      },
      {
        server: "present",
        url: "https://shared.example.test/mcp",
        tools: [{ name: "already" }],
      },
      { server: "blocked", tools: [{ name: "blocked_tool" }] },
    ],
    [{ server: "present", url: "https://shared.example.test/mcp" }],
  );
  const html = view(plan);

  assert.match(html, /1 missing HTTPS server would contact this host/);
  assert.match(html, /https/);
  assert.doesNotMatch(html, /package/);
  assert.doesNotMatch(html, /present/);
  assert.doesNotMatch(html, /blocked/);
  assert.doesNotMatch(html, /already|blocked_tool|local/);
});

test("refreshing the plan moves a server to its new host", () => {
  const before = planServerOffers(
    [
      {
        server: "moving",
        url: "https://old.example.test/mcp",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );
  const after = planServerOffers(
    [
      {
        server: "moving",
        url: "https://new.example.test/mcp",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );

  assert.match(view(before), /old\.example\.test/);
  assert.doesNotMatch(view(before), /new\.example\.test/);
  assert.match(view(after), /new\.example\.test/);
  assert.doesNotMatch(view(after), /old\.example\.test/);
});
