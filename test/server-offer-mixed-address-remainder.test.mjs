import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferAddressComparison } from "../packages/picker/src/server-offer-address-comparison.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const fingerprint = `sha256:${"b".repeat(64)}`;
const commit = "0123456789abcdef0123456789abcdef01234567";

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit,
    found_on: ["catalog"],
  };
}

function packageServer(server, pkg, toolNames) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: toolNames.map((name) => ({ name, fingerprint })),
  };
}

function urlServer(server, url, toolNames) {
  return {
    kind: "tool",
    server,
    url,
    tools: toolNames.map((name) => ({ name, fingerprint })),
  };
}

function formValues(entries) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  for (const [index, choice] of entries) {
    values[serverOfferFieldName(index)] = [choice];
  }
  return values;
}

function comparisonHtml(plan, requested, known, choices = []) {
  return renderPage({
    title: "Server address comparison",
    body: [serverOfferAddressComparison(plan, requested, known, choices)],
    announcement: null,
  });
}

function comparisonRowsByServer(html) {
  const rows = new Map();
  const rowPattern = /<li><dl><h3>([^<]+)<\/h3>([\s\S]*?)<\/dl><\/li>/g;
  for (const match of html.matchAll(rowPattern)) {
    rows.set(match[1], match[0]);
  }
  return rows;
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<section><h2>${escaped}<\\/h2>([\\s\\S]*?)<\\/section>`,
  );
  const match = html.match(pattern);
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[1];
}

function comparisonDefinitions(row) {
  const pairs = /<dt>([^<]+)<\/dt><dd>([\s\S]*?)<\/dd>/g;
  return Array.from(row.matchAll(pairs), ([, label, value]) => [
    label,
    value.replace(/<[^>]+>/g, ""),
  ]);
}

function previewToolRows(section) {
  return Array.from(section.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, row]) => ({
    server: row.match(/<strong>([^<]+)<\/strong>/)?.[1],
    tools: Array.from(
      row.matchAll(/<code>([^<]+)<\/code>/g),
      (match) => match[1],
    ),
  }));
}

function assertOfferRadios(html, decisions) {
  const section = sectionHtml(html, "Missing servers");
  const form = section.match(/<form\b[^>]*>([\s\S]*?)<\/form>/);
  assert.ok(form, "expected the server offer form");
  const radios = form[1].match(/<input\b[^>]*\stype="radio"[^>]*>/g) ?? [];
  assert.equal(radios.length, decisions.length * 2);
  decisions.forEach((decision, index) => {
    const name = serverOfferFieldName(index);
    for (const value of ["add", "refuse"]) {
      const input = radios.find(
        (tag) =>
          tag.includes(` name="${name}"`) && tag.includes(` value="${value}"`),
      );
      assert.ok(input, `missing ${name} ${value} radio`);
      assert.equal(
        /\schecked(?=[\s=>])/.test(input),
        decision === value,
        `${name} ${value} checked`,
      );
    }
  });
}

function mixedImportFixture() {
  const belt = {
    format_version: 1,
    name: "mixed-address-remainder",
    version: "1.0.0",
    description: "Mixed import comparing known and requested server addresses",
    tasks: ["reconcile server addresses and proposed remainder"],
    items: [
      skill("unrelated-check"),
      packageServer("exact-match", "npm:@example-org/exact@1.0.0", [
        "read_exact",
      ]),
      packageServer("version-drift", "npm:@example-org/versioned@2.0.0", [
        "run_v2",
        "inspect_v2",
      ]),
      urlServer("url-drift", "https://new.example.test/v2/mcp", [
        "fetch_remote",
      ]),
      packageServer("absent-refused", "npm:@example-org/declined@1.0.0", [
        "write_note",
        "delete_note",
      ]),
      urlServer("absent-pending", "https://pending.example.test/mcp", [
        "check_status",
      ]),
      packageServer("absent-setup", "npm:@example-org/setup@3.1.0", [
        "build_report",
      ]),
      skill("unrelated-notes"),
    ],
  };

  const known = [
    { server: "exact-match", package: "npm:@example-org/exact@1.0.0" },
    { server: "version-drift", package: "npm:@example-org/versioned@1.0.0" },
    { server: "url-drift", url: "https://old.example.test/mcp" },
  ];

  return { belt, known };
}

test("reconciles address comparison rows with available, excluded, pending, and setup remainder groups", () => {
  const { belt, known } = mixedImportFixture();
  const originalBelt = structuredClone(belt);
  const originalKnown = structuredClone(known);
  const toolItems = belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, known);

  assert.deepEqual(plan.present, ["exact-match"]);
  assert.deepEqual(plan.blocked, [
    { server: "version-drift", reason: "name-in-use" },
    { server: "url-drift", reason: "name-in-use" },
  ]);
  assert.deepEqual(
    plan.offers.map((offer) => offer.server),
    ["absent-refused", "absent-pending", "absent-setup"],
  );

  // Explicit refusal for offer 0, unanswered (omitted) for offer 1, proposed add for offer 2.
  const values = formValues([
    [0, "refuse"],
    [2, "add"],
  ]);
  const originalValues = structuredClone(values);

  const choiceResult = readServerOfferChoices(values, plan);
  assert.equal(choiceResult.status, "proposed");
  assert.equal(choiceResult.proposedOnly, true);
  assert.equal(choiceResult.hasRefused, true);
  assert.equal(choiceResult.hasUnanswered, true);
  assert.deepEqual(
    choiceResult.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "absent-refused", decision: "refuse" },
      { server: "absent-pending", decision: "unanswered" },
      { server: "absent-setup", decision: "add" },
    ],
  );

  const comparison = comparisonHtml(
    plan,
    toolItems,
    known,
    choiceResult.choices,
  );
  const rows = comparisonRowsByServer(comparison);
  assert.equal(rows.size, 6);

  const preview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(preview.status, "proposed");
  assert.equal(preview.proposedOnly, true);
  assert.equal(preview.emptyRemainder, false);

  // Exact match: comparison row matches available group.
  const exactRow = rows.get("exact-match");
  assert.match(exactRow, /Exact address match; already present\./);
  assert.deepEqual(comparisonDefinitions(exactRow), [
    ["Known package", "npm:@example-org/exact"],
    ["Known version", "1.0.0"],
    ["Requested package", "npm:@example-org/exact"],
    ["Requested version", "1.0.0"],
    ["Affected tools", "read_exact"],
  ]);
  assert.deepEqual(preview.available, [
    { itemIndex: 1, server: "exact-match", tool: "read_exact" },
  ]);

  // Different package version: blocked name-in-use and excluded with both tools.
  const versionRow = rows.get("version-drift");
  assert.match(
    versionRow,
    /Blocked: a server with this name is already present at a different address\./,
  );
  assert.deepEqual(comparisonDefinitions(versionRow), [
    ["Known package", "npm:@example-org/versioned"],
    ["Known version", "1.0.0"],
    ["Requested package", "npm:@example-org/versioned"],
    ["Requested version", "2.0.0"],
    ["Affected tools", "run_v2, inspect_v2"],
  ]);

  // Different HTTPS address: blocked name-in-use and excluded with affected tool.
  const urlRow = rows.get("url-drift");
  assert.match(
    urlRow,
    /Blocked: a server with this name is already present at a different address\./,
  );
  assert.deepEqual(comparisonDefinitions(urlRow), [
    ["Known HTTPS address", "https://old.example.test/mcp"],
    ["Requested HTTPS address", "https://new.example.test/v2/mcp"],
    ["Affected tools", "fetch_remote"],
  ]);

  // Absent refused server: annotated as Do not add and placed in excluded group.
  const refusedRow = rows.get("absent-refused");
  assert.match(
    refusedRow,
    /No known server with this name; this server is offered separately\./,
  );
  assert.deepEqual(comparisonDefinitions(refusedRow), [
    ["Known server", "No local server with this name."],
    ["Requested package", "npm:@example-org/declined"],
    ["Requested version", "1.0.0"],
    ["Affected tools", "write_note, delete_note"],
  ]);
  assert.match(refusedRow, /Current proposed choice: Do not add\./);

  assert.deepEqual(
    preview.excluded.map(({ itemIndex, server, reason, tools }) => ({
      itemIndex,
      server,
      reason,
      tools,
    })),
    [
      {
        itemIndex: 2,
        server: "version-drift",
        reason: "name-in-use",
        tools: ["run_v2", "inspect_v2"],
      },
      {
        itemIndex: 3,
        server: "url-drift",
        reason: "name-in-use",
        tools: ["fetch_remote"],
      },
      {
        itemIndex: 4,
        server: "absent-refused",
        reason: "refused",
        tools: ["write_note", "delete_note"],
      },
    ],
  );

  // Absent unanswered server: stays unanswered beside refusal and appears in pending group.
  const pendingRow = rows.get("absent-pending");
  assert.match(
    pendingRow,
    /No known server with this name; this server is offered separately\./,
  );
  assert.deepEqual(comparisonDefinitions(pendingRow), [
    ["Known server", "No local server with this name."],
    ["Requested HTTPS address", "https://pending.example.test/mcp"],
    ["Affected tools", "check_status"],
  ]);
  assert.match(pendingRow, /Current proposed choice: Unanswered\./);

  assert.equal(preview.pending.length, 1);
  assert.equal(preview.pending[0].itemIndex, 5);
  assert.equal(preview.pending[0].server, "absent-pending");
  assert.equal(preview.pending[0].status, "unanswered");
  assert.deepEqual(preview.pending[0].tools, ["check_status"]);
  assert.equal(preview.pending[0].offer.kind, "contacts-address");
  assert.equal(
    preview.pending[0].offer.url,
    "https://pending.example.test/mcp",
  );

  // Absent proposed-add server: marked needs-setup and never treated as installed.
  const setupRow = rows.get("absent-setup");
  assert.match(
    setupRow,
    /No known server with this name; this server is offered separately\./,
  );
  assert.deepEqual(comparisonDefinitions(setupRow), [
    ["Known server", "No local server with this name."],
    ["Requested package", "npm:@example-org/setup"],
    ["Requested version", "3.1.0"],
    ["Affected tools", "build_report"],
  ]);
  assert.match(setupRow, /Current proposed choice: Propose adding\./);

  assert.equal(preview.needsSetup.length, 1);
  assert.equal(preview.needsSetup[0].itemIndex, 6);
  assert.equal(preview.needsSetup[0].server, "absent-setup");
  assert.equal(preview.needsSetup[0].status, "needs-setup");
  assert.equal(preview.needsSetup[0].installed, false);
  assert.deepEqual(preview.needsSetup[0].tools, ["build_report"]);
  assert.equal(preview.needsSetup[0].offer.kind, "runs-program");
  assert.equal(preview.needsSetup[0].offer.package, "@example-org/setup");
  assert.equal(preview.needsSetup[0].offer.version, "3.1.0");
  assert.match(
    preview.needsSetup[0].message,
    /needs separate setup and is not installed yet/i,
  );

  // Proposed setup never appears in available tools or remainder belt items.
  assert.deepEqual(
    preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["skill:unrelated-check", "server:exact-match", "skill:unrelated-notes"],
  );
  assert.deepEqual(
    preview.skills.map(({ itemIndex, name, repo, path, commit: rev }) => ({
      itemIndex,
      name,
      repo,
      path,
      commit: rev,
    })),
    [
      {
        itemIndex: 0,
        name: "unrelated-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/unrelated-check",
        commit,
      },
      {
        itemIndex: 7,
        name: "unrelated-notes",
        repo: "github.com/example-org/sample-skills",
        path: "skills/unrelated-notes",
        commit,
      },
    ],
  );

  // Verify rendered preview groups list the matching servers and affected tools.
  const previewHtml = renderPage(preview.view);
  assertOfferRadios(previewHtml, ["refuse", "unanswered", "add"]);
  const skillsHtml = sectionHtml(previewHtml, "Skills remaining");
  assert.deepEqual(
    Array.from(
      skillsHtml.matchAll(/<strong>([^<]+)<\/strong>/g),
      (match) => match[1],
    ),
    ["unrelated-check", "unrelated-notes"],
  );

  const availableHtml = sectionHtml(previewHtml, "Available tools");
  assert.deepEqual(previewToolRows(availableHtml), [
    { server: "exact-match", tools: ["read_exact"] },
  ]);
  assert.doesNotMatch(availableHtml, /absent-setup|build_report/);

  const excludedHtml = sectionHtml(previewHtml, "Excluded tools");
  assert.deepEqual(previewToolRows(excludedHtml), [
    { server: "version-drift", tools: ["run_v2", "inspect_v2"] },
    { server: "url-drift", tools: ["fetch_remote"] },
    { server: "absent-refused", tools: ["write_note", "delete_note"] },
  ]);

  const pendingHtml = sectionHtml(previewHtml, "Waiting for an answer");
  assert.deepEqual(previewToolRows(pendingHtml), [
    { server: "absent-pending", tools: ["check_status"] },
  ]);

  const setupHtml = sectionHtml(previewHtml, "Needs setup");
  assert.deepEqual(previewToolRows(setupHtml), [
    { server: "absent-setup", tools: ["build_report"] },
  ]);
  assert.match(setupHtml, /not installed yet/i);

  // Read-only guarantee: inputs are unchanged.
  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(known, originalKnown);
  assert.deepEqual(values, originalValues);
});

test("invalid choice in partial submission never implies adding a server or drops comparison rows", () => {
  const { belt, known } = mixedImportFixture();
  const toolItems = belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, known);

  const values = formValues([
    [0, "refuse"],
    [2, "approve-now"],
  ]);

  const preview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(preview.status, "invalid");
  assert.equal(preview.proposedOnly, true);
  assert.deepEqual(
    preview.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "absent-refused", decision: "refuse" },
      { server: "absent-pending", decision: "unanswered" },
      { server: "absent-setup", decision: "unanswered" },
    ],
  );
  assert.match(preview.message, /No invalid choice was treated as adding/i);

  assertOfferRadios(renderPage(preview.view), [
    "refuse",
    "unanswered",
    "unanswered",
  ]);

  const comparison = comparisonHtml(plan, toolItems, known, preview.choices);
  const rows = comparisonRowsByServer(comparison);
  assert.equal(rows.size, 6);
  assert.match(
    rows.get("absent-refused"),
    /Current proposed choice: Do not add\./,
  );
  assert.match(
    rows.get("absent-pending"),
    /Current proposed choice: Unanswered\./,
  );
  assert.match(
    rows.get("absent-setup"),
    /Current proposed choice: Unanswered\./,
  );
  assert.doesNotMatch(comparison, /Propose adding/);
});
