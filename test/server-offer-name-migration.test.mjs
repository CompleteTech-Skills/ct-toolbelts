import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";

const packageV1 = "npm:@example-org/search-tools@1.2.3";
const packageV2 = "npm:@example-org/search-tools@2.0.0";
const httpsAddress = "https://tools.example.test/mcp";

function requestedServers(packageName = packageV1) {
  return [
    {
      server: "search-v2",
      package: packageName,
      tools: [{ name: "find_pages" }, { name: "read_page" }],
    },
    {
      server: "docs-v2",
      url: httpsAddress,
      tools: [{ name: "search_docs" }],
    },
    { server: "machine-only", tools: [{ name: "local_index" }] },
  ];
}

const recipientServers = [
  { server: "search-v1", package: packageV1 },
  { server: "docs-v1", url: httpsAddress },
  { server: "machine-only" },
];

function assertMigrationPlan(plan, expectedPackage) {
  assert.deepEqual(plan.present, ["machine-only"]);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(
    plan.offers.map((offer) => ({
      server: offer.server,
      tools: offer.tools,
      kind: offer.kind,
      package: offer.package,
      version: offer.version,
      command: offer.command,
      url: offer.url,
      host: offer.host,
    })),
    [
      {
        server: "search-v2",
        tools: ["find_pages", "read_page"],
        kind: "runs-program",
        package: expectedPackage.slice(
          "npm:".length,
          expectedPackage.lastIndexOf("@"),
        ),
        version: expectedPackage.slice(expectedPackage.lastIndexOf("@") + 1),
        command: ["npx", "--yes", expectedPackage.slice("npm:".length)],
        url: undefined,
        host: undefined,
      },
      {
        server: "docs-v2",
        tools: ["search_docs"],
        kind: "contacts-address",
        package: undefined,
        version: undefined,
        command: undefined,
        url: httpsAddress,
        host: "tools.example.test",
      },
    ],
  );
}

test("repeated renamed previews remain offers and describe their current package", () => {
  const firstPreview = planServerOffers(requestedServers(), recipientServers);
  assertMigrationPlan(firstPreview, packageV1);

  // A previous display is not recipient state: replaying the same preview
  // against the same known names must still plan the renamed servers.
  const repeatedPreview = planServerOffers(
    requestedServers(),
    recipientServers,
  );
  assertMigrationPlan(repeatedPreview, packageV1);

  const updatedPackagePreview = planServerOffers(
    requestedServers(packageV2),
    recipientServers,
  );
  assertMigrationPlan(updatedPackagePreview, packageV2);
});

test("reusing an old name for another address is blocked by name", () => {
  const plan = planServerOffers(
    [
      {
        server: "search-v1",
        package: "npm:@example-org/unrelated-tool@1.0.0",
        tools: [{ name: "unrelated_action" }],
      },
      {
        server: "docs-v1",
        url: "https://other.example.test/mcp",
        tools: [{ name: "other_search" }],
      },
      { server: "machine-only", tools: [{ name: "local_index" }] },
      {
        server: "fresh-name",
        package: "npm:@example-org/fresh-tool@3.4.5",
        tools: [{ name: "fresh_action" }],
      },
    ],
    recipientServers,
  );

  assert.deepEqual(plan.present, ["machine-only"]);
  assert.deepEqual(plan.offers, [
    {
      server: "fresh-name",
      tools: ["fresh_action"],
      kind: "runs-program",
      package: "@example-org/fresh-tool",
      version: "3.4.5",
      command: ["npx", "--yes", "@example-org/fresh-tool@3.4.5"],
    },
  ]);
  assert.deepEqual(plan.blocked, [
    { server: "search-v1", reason: "name-in-use" },
    { server: "docs-v1", reason: "name-in-use" },
  ]);
});
