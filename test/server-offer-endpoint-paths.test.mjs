import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferEndpointPaths } from "../packages/picker/src/server-offer-endpoint-paths.ts";

function page(plan) {
  return renderPage({
    title: "Server endpoint paths",
    body: [serverOfferEndpointPaths(plan)],
    announcement: null,
  });
}

function offer(server, url, tool = `${server}_tool`) {
  return { server, url, tools: [{ name: tool }] };
}

test("groups sibling paths by host and highlights only each differing path tail", () => {
  const plan = planServerOffers(
    [
      offer("alpha", "https://api.example.test/mcp/alpha"),
      offer("beta", "https://api.example.test/mcp/beta"),
    ],
    [],
  );
  const html = page(plan);

  assert.match(html, /alpha/);
  assert.match(
    html,
    /https:\/\/api\.example\.test\/mcp\/<strong>alpha<\/strong>/,
  );
  assert.match(html, /beta/);
  assert.match(
    html,
    /https:\/\/api\.example\.test\/mcp\/<strong>beta<\/strong>/,
  );
  assert.match(html, /alpha_tool/);
  assert.match(html, /beta_tool/);
});

test("highlights nested and trailing slash differences without decoding encoded paths", () => {
  const plan = planServerOffers(
    [
      offer("base", "https://api.example.test/root/mcp"),
      offer("nested", "https://api.example.test/root/mcp/child"),
      offer("slash", "https://api.example.test/root/mcp/"),
      offer("encoded", "https://api.example.test/root/mcp%2Fchild"),
    ],
    [],
  );
  const html = page(plan);

  assert.match(html, /root\/<strong>mcp<\/strong>/);
  assert.match(html, /root\/<strong>mcp\/child<\/strong>/);
  assert.match(html, /root\/<strong>mcp\/<\/strong>/);
  assert.match(html, /root\/<strong>mcp%2Fchild<\/strong>/);
});

test("keeps ports and identical addresses under different names separate", () => {
  const html = page(
    planServerOffers(
      [
        offer("first", "https://api.example.test/shared"),
        offer("second", "https://api.example.test/shared"),
        offer("other-port", "https://api.example.test:8443/shared"),
      ],
      [],
    ),
  );

  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.match(html, /<strong>first<\/strong>/);
  assert.match(html, /<strong>second<\/strong>/);
  assert.match(html, /<strong>other-port<\/strong>/);
  assert.match(html, /api\.example\.test:8443/);
});

test("refreshes from the current plan and keeps unrelated package offers in the remainder", () => {
  const requested = [
    offer("one", "https://api.example.test/one"),
    offer("two", "https://api.example.test/two"),
    {
      server: "local-package",
      package: "npm:example-tool@1.2.3",
      tools: [{ name: "local_tool" }],
    },
  ];
  const initial = page(planServerOffers(requested, []));
  assert.match(initial, /<strong>one<\/strong>/);
  assert.match(initial, /<strong>two<\/strong>/);

  const refreshedPresent = page(
    planServerOffers(requested, [
      { server: "one", url: "https://api.example.test/one" },
    ]),
  );
  assert.doesNotMatch(refreshedPresent, /one_tool/);
  assert.match(refreshedPresent, /<strong>two<\/strong>/);
  assert.match(refreshedPresent, /npm:example-tool@1\.2\.3/);
  assert.match(refreshedPresent, /local_tool/);

  const refreshedBlocked = page(
    planServerOffers(
      [requested[1], requested[2]],
      [{ server: "two", url: "https://other.example.test/changed" }],
    ),
  );
  assert.doesNotMatch(refreshedBlocked, /two_tool/);
  assert.match(refreshedBlocked, /npm:example-tool@1\.2\.3/);
  assert.match(refreshedBlocked, /local_tool/);
});
