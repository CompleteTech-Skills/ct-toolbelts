import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const sha = (hex) => `sha256:${hex.repeat(64)}`;

const fixtureBelt = {
  format_version: 1,
  name: "server-version-display-fixture",
  version: "1.0.0",
  description: "Synthetic fixture for exact npm package version display.",
  license: "CC-BY-4.0",
  items: [
    {
      kind: "tool",
      server: "docs-scoped-v1",
      package: "npm:@example-org/doc-tools@1.2.3",
      tools: [
        { name: "scoped_v1_read", fingerprint: sha("1") },
        { name: "scoped_v1_index", fingerprint: sha("2") },
      ],
    },
    {
      kind: "tool",
      server: "docs-scoped-v2",
      package: "npm:@example-org/doc-tools@2.0.0-rc.1",
      tools: [
        { name: "scoped_v2_read", fingerprint: sha("3") },
        { name: "scoped_v2_search", fingerprint: sha("4") },
      ],
    },
    {
      kind: "tool",
      server: "docs-unscoped-v1230",
      package: "npm:doc-tools@1.2.30",
      tools: [{ name: "unscoped_v1230_fetch", fingerprint: sha("5") }],
    },
    {
      kind: "tool",
      server: "docs-unscoped-extra",
      package: "npm:doc-tools-extra@0.9.4+build.7",
      tools: [
        { name: "extra_lint", fingerprint: sha("6") },
        { name: "extra_diff", fingerprint: sha("7") },
      ],
    },
    {
      kind: "tool",
      server: "docs-https",
      url: "https://docs.example.test:8443/mcp/v1",
      tools: [{ name: "remote_lookup", fingerprint: sha("8") }],
    },
  ],
};

function hasValidHttpsUrls(belt) {
  return belt.items.every((item) => {
    if (item.kind !== "tool" || item.url === undefined) return true;
    const parsed = new URL(item.url);
    return (
      parsed.protocol === "https:" &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.host !== ""
    );
  });
}

function extractFieldsets(html) {
  const matches = html.matchAll(/<fieldset>([\s\S]*?)<\/fieldset>/g);
  return Array.from(matches, (match) => match[1]);
}

function extractDefinitionList(fieldsetHtml) {
  const pairs = new Map();
  const matches = fieldsetHtml.matchAll(
    /<dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g,
  );
  for (const match of matches) {
    pairs.set(match[1], match[2]);
  }
  return pairs;
}

function extractCodeItems(fragment) {
  const matches = fragment.matchAll(/<code>([\s\S]*?)<\/code>/g);
  return Array.from(matches, (match) => match[1]);
}

function extractToolList(fieldsetHtml) {
  const toolsMatch = fieldsetHtml.match(/<p>Tools:<\/p><ul>([\s\S]*?)<\/ul>/);
  assert.ok(toolsMatch, "expected a tool list inside the offer fieldset");
  return extractCodeItems(toolsMatch[1]);
}

test("fixture belt is valid against local and portable belt schemas", () => {
  assert.equal(validateLocalSchema(fixtureBelt), true);
  assert.equal(validatePortableSchema(fixtureBelt), true);
  assert.equal(hasValidHttpsUrls(fixtureBelt), true);
});

test("planServerOffers preserves exact package, version, command, and URL fields per server", () => {
  const plan = planServerOffers(fixtureBelt.items, []);

  assert.deepEqual(plan.present, []);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(plan.offers, [
    {
      server: "docs-scoped-v1",
      tools: ["scoped_v1_read", "scoped_v1_index"],
      kind: "runs-program",
      package: "@example-org/doc-tools",
      version: "1.2.3",
      command: ["npx", "--yes", "@example-org/doc-tools@1.2.3"],
    },
    {
      server: "docs-scoped-v2",
      tools: ["scoped_v2_read", "scoped_v2_search"],
      kind: "runs-program",
      package: "@example-org/doc-tools",
      version: "2.0.0-rc.1",
      command: ["npx", "--yes", "@example-org/doc-tools@2.0.0-rc.1"],
    },
    {
      server: "docs-unscoped-v1230",
      tools: ["unscoped_v1230_fetch"],
      kind: "runs-program",
      package: "doc-tools",
      version: "1.2.30",
      command: ["npx", "--yes", "doc-tools@1.2.30"],
    },
    {
      server: "docs-unscoped-extra",
      tools: ["extra_lint", "extra_diff"],
      kind: "runs-program",
      package: "doc-tools-extra",
      version: "0.9.4+build.7",
      command: ["npx", "--yes", "doc-tools-extra@0.9.4+build.7"],
    },
    {
      server: "docs-https",
      tools: ["remote_lookup"],
      kind: "contacts-address",
      url: "https://docs.example.test:8443/mcp/v1",
      host: "docs.example.test:8443",
    },
  ]);
});

test("serverOfferDetailsView maps exact packages, versions, tools, and args to each server with address-only HTTPS wording", () => {
  const plan = planServerOffers(fixtureBelt.items, []);
  const view = serverOfferDetailsView(plan);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(view.title, "Review missing servers");
  assert.match(update.announcement ?? "", /5 missing servers/);

  const fieldsets = extractFieldsets(html);
  assert.equal(fieldsets.length, 5);

  const expectedNpm = [
    {
      index: 0,
      server: "docs-scoped-v1",
      pkg: "@example-org/doc-tools",
      version: "1.2.3",
      args: ["npx", "--yes", "@example-org/doc-tools@1.2.3"],
      tools: ["scoped_v1_read", "scoped_v1_index"],
      excluded: [
        "2.0.0-rc.1",
        "1.2.30",
        "0.9.4+build.7",
        "doc-tools-extra",
        "scoped_v2_read",
        "unscoped_v1230_fetch",
        "extra_lint",
        "remote_lookup",
        "https://docs.example.test:8443/mcp/v1",
      ],
    },
    {
      index: 1,
      server: "docs-scoped-v2",
      pkg: "@example-org/doc-tools",
      version: "2.0.0-rc.1",
      args: ["npx", "--yes", "@example-org/doc-tools@2.0.0-rc.1"],
      tools: ["scoped_v2_read", "scoped_v2_search"],
      excluded: [
        "1.2.3",
        "1.2.30",
        "0.9.4+build.7",
        "doc-tools-extra",
        "scoped_v1_read",
        "unscoped_v1230_fetch",
        "extra_lint",
        "remote_lookup",
        "https://docs.example.test:8443/mcp/v1",
      ],
    },
    {
      index: 2,
      server: "docs-unscoped-v1230",
      pkg: "doc-tools",
      version: "1.2.30",
      args: ["npx", "--yes", "doc-tools@1.2.30"],
      tools: ["unscoped_v1230_fetch"],
      excluded: [
        "@example-org/doc-tools",
        "2.0.0-rc.1",
        "0.9.4+build.7",
        "doc-tools-extra",
        "scoped_v1_read",
        "scoped_v2_read",
        "extra_lint",
        "remote_lookup",
        "https://docs.example.test:8443/mcp/v1",
      ],
    },
    {
      index: 3,
      server: "docs-unscoped-extra",
      pkg: "doc-tools-extra",
      version: "0.9.4+build.7",
      args: ["npx", "--yes", "doc-tools-extra@0.9.4+build.7"],
      tools: ["extra_lint", "extra_diff"],
      excluded: [
        "@example-org/doc-tools",
        "1.2.3",
        "2.0.0-rc.1",
        "1.2.30",
        "scoped_v1_read",
        "scoped_v2_read",
        "unscoped_v1230_fetch",
        "remote_lookup",
        "https://docs.example.test:8443/mcp/v1",
      ],
    },
  ];

  for (const row of expectedNpm) {
    const fs = fieldsets[row.index];
    assert.ok(
      fs.includes(`<legend>Offer ${row.index + 1}: ${row.server}</legend>`),
    );
    assert.ok(fs.includes("Runs a program on this computer"));
    assert.equal(fs.includes("Contacts an HTTPS address"), false);

    const dl = extractDefinitionList(fs);
    assert.equal(dl.get("Server"), row.server);
    assert.equal(dl.get("Package"), `<code>${row.pkg}</code>`);
    assert.equal(dl.get("Version"), `<code>${row.version}</code>`);

    const argsDd = dl.get(
      "Command arguments (shown as inert text, not executed)",
    );
    assert.ok(argsDd);
    assert.deepEqual(extractCodeItems(argsDd), row.args);
    assert.deepEqual(extractToolList(fs), row.tools);

    for (const forbidden of row.excluded) {
      assert.equal(
        fs.includes(forbidden),
        false,
        `expected ${row.server} fieldset not to contain ${forbidden}`,
      );
    }

    assert.ok(fs.includes(`name="${serverOfferFieldName(row.index)}"`));
    assert.equal(fs.includes(" checked"), false);
  }

  // HTTPS row uses address-only wording with no package, version, or command arguments.
  const httpsFs = fieldsets[4];
  assert.ok(httpsFs.includes("<legend>Offer 5: docs-https</legend>"));
  assert.ok(httpsFs.includes("Contacts an HTTPS address"));
  assert.equal(httpsFs.includes("Runs a program on this computer"), false);

  const httpsDl = extractDefinitionList(httpsFs);
  assert.equal(httpsDl.get("Server"), "docs-https");
  assert.equal(
    httpsDl.get("HTTPS address (shown as inert text, not contacted)"),
    "<code>https://docs.example.test:8443/mcp/v1</code>",
  );
  assert.equal(httpsDl.get("Host"), "<code>docs.example.test:8443</code>");
  assert.equal(httpsDl.has("Package"), false);
  assert.equal(httpsDl.has("Version"), false);
  assert.equal(
    httpsDl.has("Command arguments (shown as inert text, not executed)"),
    false,
  );
  assert.deepEqual(extractToolList(httpsFs), ["remote_lookup"]);

  // Inert URL only, no link, no npm details leaked into HTTPS row.
  assert.equal(httpsFs.includes("href="), false);
  assert.equal(httpsFs.includes("npx"), false);
  assert.equal(httpsFs.includes("doc-tools"), false);
  assert.equal(httpsFs.includes("1.2.3"), false);
  assert.equal(httpsFs.includes("2.0.0-rc.1"), false);
  assert.equal(httpsFs.includes("0.9.4+build.7"), false);
  assert.ok(httpsFs.includes(`name="${serverOfferFieldName(4)}"`));
  assert.equal(httpsFs.includes(" checked"), false);

  // Page-level safety guarantees: no key inputs, review-only notice.
  assert.equal(html.includes('type="password"'), false);
  assert.match(html, /proposed choice only/i);
  assert.match(html, /no keys or credentials/i);
  assert.match(html, /no agent settings/i);
});

test("readServerOfferChoices records refusal and unanswered rows without mixing server details", () => {
  const plan = planServerOffers(fixtureBelt.items, []);
  const result = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
      [serverOfferFieldName(1)]: ["add"],
      [serverOfferFieldName(3)]: ["refuse"],
      // Indices 2 (unscoped npm) and 4 (HTTPS) are intentionally left unanswered.
    },
    plan,
  );

  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  assert.equal(result.hasRefused, true);
  assert.equal(result.hasUnanswered, true);
  assert.deepEqual(result.choices, [
    {
      index: 0,
      server: "docs-scoped-v1",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[0]),
      decision: "refuse",
    },
    {
      index: 1,
      server: "docs-scoped-v2",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[1]),
      decision: "add",
    },
    {
      index: 2,
      server: "docs-unscoped-v1230",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[2]),
      decision: "unanswered",
    },
    {
      index: 3,
      server: "docs-unscoped-extra",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[3]),
      decision: "refuse",
    },
    {
      index: 4,
      server: "docs-https",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[4]),
      decision: "unanswered",
    },
  ]);

  const html = renderPage(result.view);
  assert.match(html, /2 offers still unanswered/i);
  assert.match(html, /Other offers remain available after a refusal/i);

  const fieldsets = extractFieldsets(html);
  assert.equal(fieldsets.length, 5);

  assert.ok(fieldsets[0].includes("Current proposed choice: Do not add"));
  assert.ok(fieldsets[0].includes("<code>1.2.3</code>"));
  assert.ok(fieldsets[0].includes('value="refuse" checked'));

  assert.ok(fieldsets[1].includes("Current proposed choice: Propose adding"));
  assert.ok(fieldsets[1].includes("<code>2.0.0-rc.1</code>"));
  assert.ok(fieldsets[1].includes('value="add" checked'));

  assert.ok(fieldsets[2].includes("Current proposed choice: Unanswered"));
  assert.ok(fieldsets[2].includes("<code>doc-tools</code>"));
  assert.ok(fieldsets[2].includes("<code>1.2.30</code>"));
  assert.equal(fieldsets[2].includes(" checked"), false);

  assert.ok(fieldsets[3].includes("Current proposed choice: Do not add"));
  assert.ok(fieldsets[3].includes("<code>doc-tools-extra</code>"));
  assert.ok(fieldsets[3].includes("<code>0.9.4+build.7</code>"));
  assert.ok(fieldsets[3].includes('value="refuse" checked'));

  assert.ok(fieldsets[4].includes("Current proposed choice: Unanswered"));
  assert.ok(
    fieldsets[4].includes("<code>https://docs.example.test:8443/mcp/v1</code>"),
  );
  assert.equal(fieldsets[4].includes(" checked"), false);
});

test("readServerOfferChoices rejects invalid values without defaulting any row to add", () => {
  const plan = planServerOffers(fixtureBelt.items, []);
  const result = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["install"],
      [serverOfferFieldName(1)]: ["add"],
      [serverOfferFieldName(2)]: ["add", "refuse"],
    },
    plan,
  );

  assert.equal(result.status, "invalid");
  assert.equal(result.proposedOnly, true);
  assert.deepEqual(result.invalidFields, [
    serverOfferFieldName(0),
    serverOfferFieldName(2),
  ]);
  assert.deepEqual(
    result.choices.map((entry) => entry.decision),
    ["unanswered", "add", "unanswered", "unanswered", "unanswered"],
  );

  const html = renderPage(result.view);
  const fieldsets = extractFieldsets(html);
  assert.ok(fieldsets[0].includes("Current proposed choice: Unanswered"));
  assert.ok(fieldsets[0].includes("<code>@example-org/doc-tools@1.2.3</code>"));
  assert.ok(fieldsets[2].includes("Current proposed choice: Unanswered"));
  assert.ok(fieldsets[2].includes("<code>doc-tools@1.2.30</code>"));
});

test("command text is rendered as inert escaped data alongside normal offers", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "inert-check",
        tools: ["inspect"],
        kind: "runs-program",
        package: "@example-org/inert-pkg",
        version: "0.1.0",
        command: [
          "npx",
          "--yes",
          "@example-org/inert-pkg@0.1.0",
          "$(echo nope)",
          "<script>alert(1)</script>\u202e\u0007",
        ],
      },
      {
        server: "clean-https",
        tools: ["ping"],
        kind: "contacts-address",
        url: "https://clean.example.test/mcp",
        host: "clean.example.test",
      },
    ],
    blocked: [],
  };

  const html = renderPage(serverOfferDetailsView(plan));
  const fieldsets = extractFieldsets(html);
  assert.equal(fieldsets.length, 2);

  const dl = extractDefinitionList(fieldsets[0]);
  const argsDd = dl.get(
    "Command arguments (shown as inert text, not executed)",
  );
  assert.ok(argsDd);
  assert.deepEqual(extractCodeItems(argsDd), [
    "npx",
    "--yes",
    "@example-org/inert-pkg@0.1.0",
    "$(echo nope)",
    "&lt;script&gt;alert(1)&lt;/script&gt;",
  ]);
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.equal(fieldsets[1].includes("inert-pkg"), false);
});
