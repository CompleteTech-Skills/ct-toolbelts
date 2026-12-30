import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferAddressComparison } from "../packages/picker/src/server-offer-address-comparison.ts";

function html(requested, known, choices = []) {
  const plan = planServerOffers(requested, known);
  return renderPage({
    title: "Server address comparison",
    body: [serverOfferAddressComparison(plan, requested, known, choices)],
    announcement: null,
  });
}

test("compares changed package versions and keeps package and URL origins distinct", () => {
  const result = html(
    [
      {
        server: "shared",
        package: "npm:@sample/server@2.0.0",
        tools: [{ name: "new_tool" }],
      },
      {
        server: "shared-url",
        url: "https://new.example.test/mcp",
        tools: [{ name: "url_tool" }],
      },
    ],
    [
      { server: "shared", package: "npm:@sample/server@1.0.0" },
      { server: "shared-url", url: "https://old.example.test/mcp" },
    ],
  );

  assert.match(result, /Known package/);
  assert.match(result, /Requested package/);
  assert.match(result, /@sample\/server/);
  assert.match(result, /1\.0\.0/);
  assert.match(result, /2\.0\.0/);
  assert.match(result, /Known HTTPS address/);
  assert.match(result, /Requested HTTPS address/);
  assert.match(result, /old\.example\.test/);
  assert.match(result, /new\.example\.test/);
  assert.match(result, /new_tool/);
  assert.match(result, /url_tool/);
});

test("shows exact matches, absent servers, and addressless local entries distinctly", () => {
  const result = html(
    [
      {
        server: "exact",
        package: "npm:exact@1.2.3",
        tools: [{ name: "same_tool" }],
      },
      {
        server: "addressless",
        tools: [{ name: "local_tool" }],
      },
      {
        server: "absent",
        url: "https://absent.example.test/mcp",
        tools: [{ name: "absent_tool" }],
      },
    ],
    [
      { server: "exact", package: "npm:exact@1.2.3" },
      { server: "addressless" },
    ],
  );

  assert.match(result, /Exact address match/);
  assert.match(result, /Addressless local server/);
  assert.match(result, /No known server with this name/);
  assert.match(result, /same_tool/);
  assert.match(result, /local_tool/);
  assert.match(result, /absent_tool/);
});

test("a refusal leaves the other planned offer visible and available", () => {
  const requested = [
    {
      server: "declined",
      package: "npm:declined@1.0.0",
      tools: [{ name: "declined_tool" }],
    },
    {
      server: "available",
      url: "https://available.example.test/mcp",
      tools: [{ name: "available_tool" }],
    },
  ];
  const plan = planServerOffers(requested, []);
  const result = renderPage({
    title: "Server address comparison",
    body: [
      serverOfferAddressComparison(
        plan,
        requested,
        [],
        [
          {
            index: 0,
            server: "declined",
            kind: "runs-program",
            decision: "refuse",
          },
        ],
      ),
    ],
    announcement: null,
  });

  assert.match(result, /declined_tool/);
  assert.match(result, /Do not add/);
  assert.match(result, /available_tool/);
  assert.match(result, /Unanswered/);
  assert.match(result, /https:\/\/available\.example\.test/);
});

test("shows invalid addresses and the planner's specific rejection reason", () => {
  const requested = [
    { server: "http", url: "http://example.test/mcp", tools: [] },
    { server: "scheme", package: "git:tool@1.0.0", tools: [] },
    {
      server: "both",
      package: "npm:tool@1.0.0",
      url: "https://example.test",
      tools: [],
    },
    { server: "none", tools: [] },
  ];
  const result = html(requested, []);

  assert.equal(
    (result.match(/Invalid package or HTTPS address\./g) ?? []).length,
    3,
  );
  assert.equal(
    (
      result.match(
        /Blocked: the supplied package or HTTPS address is invalid\./g,
      ) ?? []
    ).length,
    3,
  );
  assert.match(result, /Blocked: no package or HTTPS address was supplied\./);
  assert.equal((result.match(/Addressless local server/g) ?? []).length, 1);
});

test("preserves package ecosystems and HTTPS paths in blocked comparisons", () => {
  const result = html(
    [
      { server: "pkg", package: "oci:tool@1.2.3", tools: [] },
      {
        server: "url",
        url: "https://a.example.test/v2/mcp?token=secret",
        tools: [],
      },
    ],
    [
      { server: "pkg", package: "npm:tool@1.2.3" },
      { server: "url", url: "https://a.example.test/mcp" },
    ],
  );

  assert.match(result, /npm:tool/);
  assert.match(result, /oci:tool/);
  assert.match(result, /https:\/\/a\.example\.test\/mcp/);
  assert.match(result, /https:\/\/a\.example\.test\/v2\/mcp/);
  assert.doesNotMatch(result, /token=secret/);
  assert.equal(
    (
      result.match(
        /Blocked: a server with this name is already present at a different address\./g,
      ) ?? []
    ).length,
    2,
  );
});

test("ignores a previous choice whose kind does not match the current offer", () => {
  const requested = [
    { server: "x", url: "https://x.example.test/mcp", tools: [] },
  ];
  const result = html(
    requested,
    [],
    [{ index: 0, server: "x", kind: "runs-program", decision: "add" }],
  );

  assert.match(result, /Current proposed choice: Unanswered\./);
  assert.doesNotMatch(result, /Propose adding/);
});
