import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferToolMatrix } from "../packages/picker/src/server-offer-tool-matrix.ts";

const tool = (name, digit) =>
  digit === undefined
    ? { name }
    : { name, fingerprint: `sha256:${digit.repeat(64)}` };

test("groups overlapping servers by exact package version or HTTPS address and marks cells in words", () => {
  const belt = [
    {
      server: "alpha",
      package: "npm:@example/shared@1.2.3",
      tools: [
        tool("search", "a"),
        tool("read", "b"),
        tool("write", "c"),
        tool("alpha_only", "d"),
      ],
    },
    {
      server: "beta",
      package: "npm:@example/shared@1.2.3",
      tools: [
        tool("search", "a"),
        tool("read", "e"),
        tool("beta_only", "f"),
        tool("write"),
      ],
    },
    {
      server: "remote-one",
      url: "https://tools.example.test/mcp",
      tools: [tool("fetch", "1")],
    },
    {
      server: "remote-two",
      url: "https://tools.example.test/mcp",
      tools: [tool("fetch", "1"), tool("ping", "2")],
    },
  ];
  const before = structuredClone(belt);
  const plan = planServerOffers(belt, []);
  const planBefore = structuredClone(plan);

  const result = serverOfferToolMatrix(plan, belt);
  assert.equal(result.groups.length, 2);
  assert.deepEqual(result.addressless, []);
  assert.deepEqual(result.otherBlocked, []);

  const pkgGroup = result.groups[0];
  assert.equal(pkgGroup.addressKind, "package");
  assert.equal(pkgGroup.ecosystem, "npm");
  assert.equal(pkgGroup.package, "@example/shared");
  assert.equal(pkgGroup.version, "1.2.3");
  assert.equal(pkgGroup.displayAddress, "npm:@example/shared@1.2.3");
  assert.deepEqual(
    pkgGroup.columns.map((c) => [c.offerIndex, c.server, c.decision]),
    [
      [0, "alpha", "unanswered"],
      [1, "beta", "unanswered"],
    ],
  );

  const byTool = new Map(pkgGroup.rows.map((row) => [row.tool, row]));
  assert.deepEqual(
    [...byTool.keys()],
    ["alpha_only", "beta_only", "read", "search", "write"],
  );

  assert.deepEqual(
    byTool.get("alpha_only").cells.map((c) => c.status),
    ["only-listed", "absent"],
  );
  assert.match(byTool.get("alpha_only").cells[0].text, /listed only here/i);
  assert.match(byTool.get("alpha_only").cells[1].text, /absent/i);

  assert.deepEqual(
    byTool.get("search").cells.map((c) => c.status),
    ["matching-fingerprint", "matching-fingerprint"],
  );
  assert.match(byTool.get("search").cells[0].text, /matching fingerprint/i);

  assert.deepEqual(
    byTool.get("read").cells.map((c) => c.status),
    ["distinct-definition", "distinct-definition"],
  );
  assert.match(byTool.get("read").cells[0].text, /distinct definition/i);
  assert.match(byTool.get("read").cells[1].text, /distinct definition/i);

  assert.deepEqual(
    byTool.get("write").cells.map((c) => c.status),
    ["comparison-unavailable", "fingerprint-unavailable"],
  );
  assert.match(byTool.get("write").cells[1].text, /fingerprint unavailable/i);
  assert.match(byTool.get("write").cells[0].text, /comparison unavailable/i);

  const urlGroup = result.groups[1];
  assert.equal(urlGroup.addressKind, "url");
  assert.equal(urlGroup.url, "https://tools.example.test/mcp");
  assert.deepEqual(
    urlGroup.columns.map((c) => c.server),
    ["remote-one", "remote-two"],
  );

  const matrixHtml = renderNodes([result.view.body[0]]);
  assert.match(matrixHtml, /<table\b/);
  assert.match(matrixHtml, /<th scope="col"/);
  assert.match(matrixHtml, /<th scope="row"/);
  assert.match(matrixHtml, /Absent \(not listed\)/);
  assert.match(matrixHtml, /Matching fingerprint/);
  assert.match(matrixHtml, /Distinct definition/);
  assert.match(matrixHtml, /Fingerprint unavailable/);
  assert.match(matrixHtml, /Unanswered/);
  // Matrix section itself is strictly read-only.
  assert.doesNotMatch(matrixHtml, /<(form|input|button|select|a)\b/i);

  // Inputs are never mutated.
  assert.deepEqual(belt, before);
  assert.deepEqual(plan, planBefore);
});

test("keeps same package name at different versions in separate groups", () => {
  const belt = [
    {
      server: "pkg-v1",
      package: "npm:@example/tool@1.0.0",
      tools: [tool("search", "a")],
    },
    {
      server: "pkg-v2",
      package: "npm:@example/tool@2.0.0",
      tools: [tool("search", "a")],
    },
    {
      server: "pkg-v1-alias",
      package: "npm:@example/tool@1.0.0",
      tools: [tool("search", "b")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const result = serverOfferToolMatrix(plan, belt);

  assert.equal(result.groups.length, 2);
  assert.equal(result.groups[0].displayAddress, "npm:@example/tool@1.0.0");
  assert.deepEqual(
    result.groups[0].columns.map((c) => c.server),
    ["pkg-v1", "pkg-v1-alias"],
  );
  assert.equal(result.groups[1].displayAddress, "npm:@example/tool@2.0.0");
  assert.deepEqual(
    result.groups[1].columns.map((c) => c.server),
    ["pkg-v2"],
  );
});

test("keeps URL normalization exact and distinguishes different paths or queries", () => {
  const belt = [
    {
      server: "root-a",
      url: "https://example.test",
      tools: [tool("ping", "1")],
    },
    {
      server: "root-b",
      url: "https://example.test/",
      tools: [tool("ping", "1")],
    },
    {
      server: "subpath",
      url: "https://example.test/v2",
      tools: [tool("ping", "1")],
    },
    {
      server: "with-query",
      url: "https://example.test/?mode=ro",
      tools: [tool("ping", "1")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const result = serverOfferToolMatrix(plan, belt);

  assert.equal(result.groups.length, 3);
  assert.equal(result.groups[0].url, "https://example.test/");
  assert.deepEqual(
    result.groups[0].columns.map((c) => c.server),
    ["root-a", "root-b"],
  );
  assert.equal(result.groups[1].url, "https://example.test/v2");
  assert.equal(result.groups[2].url, "https://example.test/?mode=ro");
});

test("keeps duplicate display labels and identical server names as distinct columns", () => {
  const belt = [
    {
      server: "shared",
      package: "npm:@example/dup@1.0.0",
      tools: [tool("search", "a")],
    },
    {
      server: "shared\u200e",
      package: "npm:@example/dup@1.0.0",
      tools: [tool("search", "b")],
    },
    {
      server: "shared",
      package: "npm:@example/dup@1.0.0",
      tools: [tool("search", "a")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const result = serverOfferToolMatrix(plan, belt);

  assert.equal(result.groups.length, 1);
  const group = result.groups[0];
  assert.equal(group.columns.length, 3);
  assert.ok(group.columns.every((c) => c.duplicateDisplayLabel));
  assert.deepEqual(
    group.columns.map((c) => c.displayLabel),
    ["shared", "shared", "shared"],
  );
  // Two identical offer entries ("shared" at offer 0 and offer 2) cannot
  // borrow unique fingerprint evidence from beltServers.
  assert.equal(group.columns[0].evidenceMatched, false);
  assert.equal(group.columns[1].evidenceMatched, true);
  assert.equal(group.columns[2].evidenceMatched, false);

  const html = renderNodes([result.view.body[0]]);
  assert.match(html, /Offer 1: shared/);
  assert.match(html, /Offer 2: shared/);
  assert.match(html, /Offer 3: shared/);
  assert.match(html, /duplicate display label/i);
  assert.doesNotMatch(html, /\u200e/);
});

test("distinguishes duplicate display labels on tool rows within one group", () => {
  const belt = [
    {
      server: "a",
      package: "npm:@example/tools@1.0.0",
      tools: [tool("read", "1"), tool("read\u200f", "2")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const result = serverOfferToolMatrix(plan, belt);
  const rows = result.groups[0].rows;
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.duplicateDisplayLabel));
  assert.deepEqual(
    rows.map((row) => row.displayLabel),
    ["read", "read"],
  );
  const html = renderNodes([result.view.body[0]]);
  assert.match(html, /exact name: read/);
  assert.match(html, /exact name: read\\u\{200F\}/);
  assert.equal((html.match(/<th scope="row"/g) ?? []).length, 2);
});

test("keeps addressless and other blocked entries separate from addressed matrices", () => {
  const belt = [
    {
      server: "addressed-a",
      package: "npm:@example/pkg@1.0.0",
      tools: [tool("search", "a")],
    },
    {
      server: "local-only",
      tools: [tool("local_tool", "b")],
    },
    {
      server: "bad-url",
      url: "http://insecure.example.test/mcp",
      tools: [tool("unsafe", "c")],
    },
    {
      server: "already-used",
      package: "npm:@example/other@2.0.0",
      tools: [tool("clash", "d")],
    },
    {
      server: "already-present",
      tools: [tool("present_tool", "e")],
    },
  ];
  const plan = planServerOffers(belt, [
    { server: "already-used", package: "npm:@example/existing@1.0.0" },
    { server: "already-present" },
  ]);
  const result = serverOfferToolMatrix(plan, belt);

  assert.equal(result.groups.length, 1);
  assert.deepEqual(
    result.groups[0].columns.map((c) => c.server),
    ["addressed-a"],
  );
  assert.deepEqual(result.addressless, [
    {
      server: "local-only",
      tools: ["local_tool"],
      evidenceMatched: true,
    },
  ]);
  assert.deepEqual(result.otherBlocked, [
    {
      server: "bad-url",
      reason: "bad-address",
      tools: ["unsafe"],
      evidenceMatched: true,
    },
    {
      server: "already-used",
      reason: "name-in-use",
      tools: ["clash"],
      evidenceMatched: true,
    },
  ]);

  const matrixHtml = renderNodes([result.view.body[0]]);
  const tableStart = matrixHtml.indexOf("<table");
  const tableEnd = matrixHtml.indexOf("</table>");
  const tableHtml = matrixHtml.slice(tableStart, tableEnd);
  assert.doesNotMatch(
    tableHtml,
    /local-only|bad-url|already-used|already-present/,
  );
  assert.match(matrixHtml, /Addressless entries/);
  assert.match(matrixHtml, /local-only/);
  assert.match(matrixHtml, /Other blocked entries/);
  assert.match(matrixHtml, /bad-url/);
  assert.match(matrixHtml, /already-used/);
});

test("shows unresolved blocked tool evidence instead of claiming the list is empty", () => {
  const belt = [
    { server: "local", tools: [tool("first", "a")] },
    { server: "local", tools: [tool("second", "b")] },
  ];
  const result = serverOfferToolMatrix(planServerOffers(belt, []), belt);

  assert.deepEqual(result.addressless, [
    { server: "local", tools: [], evidenceMatched: false },
    { server: "local", tools: [], evidenceMatched: false },
  ]);
  const html = renderNodes([result.view.body[0]]);
  assert.equal(
    (html.match(/tools unavailable \(cannot determine\)/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(html, /no tools listed/);
});

test("preserves each server's independent choice and never propagates answers between columns", () => {
  const belt = [
    {
      server: "alpha",
      package: "npm:@example/shared@1.0.0",
      tools: [tool("search", "a")],
    },
    {
      server: "beta",
      package: "npm:@example/shared@1.0.0",
      tools: [tool("search", "a")],
    },
    {
      server: "gamma",
      package: "npm:@example/shared@1.0.0",
      tools: [tool("search", "a")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const choiceResult = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      "offer-0": ["refuse"],
      "offer-1": ["add"],
    },
    plan,
  );
  assert.equal(choiceResult.status, "proposed");
  assert.equal(choiceResult.proposedOnly, true);

  const options = {
    choices: choiceResult.choices,
    previewId: "preview-1",
    notice: "Check each column separately.",
  };
  const base = serverOfferDetailsView(plan, options);
  const result = serverOfferToolMatrix(plan, belt, options);

  assert.deepEqual(
    result.groups[0].columns.map((c) => [c.offerIndex, c.server, c.decision]),
    [
      [0, "alpha", "refuse"],
      [1, "beta", "add"],
      [2, "gamma", "unanswered"],
    ],
  );

  // Underlying offer details view and announcement are preserved verbatim.
  assert.deepEqual(result.view.body.slice(1), base.body);
  assert.ok(result.view.announcement?.includes(base.announcement ?? ""));

  const fullHtml = renderPage(result.view);
  assert.match(fullHtml, /id="offer-0-refuse"[^>]* checked/);
  assert.match(fullHtml, /id="offer-1-add"[^>]* checked/);
  assert.doesNotMatch(fullHtml, /id="offer-2-add"[^>]* checked/);
  assert.doesNotMatch(fullHtml, /id="offer-2-refuse"[^>]* checked/);

  const matrixHtml = renderNodes([result.view.body[0]]);
  assert.match(matrixHtml, /Offer 1: alpha[\s\S]*?Do not add/);
  assert.match(matrixHtml, /Offer 2: beta[\s\S]*?Propose adding/);
  assert.match(matrixHtml, /Offer 3: gamma[\s\S]*?Unanswered/);
});

test("handles mixed shared and distinct fingerprints across three columns", () => {
  const belt = [
    {
      server: "one",
      package: "npm:@example/tri@1.0.0",
      tools: [tool("run", "a")],
    },
    {
      server: "two",
      package: "npm:@example/tri@1.0.0",
      tools: [tool("run", "a")],
    },
    {
      server: "three",
      package: "npm:@example/tri@1.0.0",
      tools: [tool("run", "b")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const result = serverOfferToolMatrix(plan, belt);
  const row = result.groups[0].rows[0];
  assert.deepEqual(
    row.cells.map((c) => [c.status, c.definitionNumber]),
    [
      ["shared-definition-mixed", 1],
      ["shared-definition-mixed", 1],
      ["distinct-definition", 2],
    ],
  );
  assert.match(row.cells[0].text, /matching fingerprint/i);
  assert.match(row.cells[0].text, /definition 1/i);
  assert.match(row.cells[2].text, /distinct definition/i);
  assert.match(row.cells[2].text, /definition 2/i);
});

test("marks duplicate tool names inside one server as fingerprint unavailable", () => {
  const belt = [
    {
      server: "dup-tools",
      package: "npm:@example/pkg@1.0.0",
      tools: [tool("search", "a"), tool("search", "b")],
    },
    {
      server: "clean",
      package: "npm:@example/pkg@1.0.0",
      tools: [tool("search", "a")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const result = serverOfferToolMatrix(plan, belt);
  const row = result.groups[0].rows[0];
  assert.deepEqual(
    row.cells.map((c) => c.status),
    ["fingerprint-unavailable", "comparison-unavailable"],
  );
  assert.match(row.cells[0].text, /fingerprint unavailable/i);
  assert.match(row.cells[1].text, /comparison unavailable/i);
});

test("does not borrow fingerprints from a mismatched source or stale choice", () => {
  const belt = [
    {
      server: "alpha",
      package: "npm:@example/pkg@1.0.0",
      tools: [tool("search", "a")],
    },
  ];
  const plan = planServerOffers(belt, []);
  const mismatchedEvidence = [
    {
      server: "alpha",
      package: "npm:@example/pkg@2.0.0",
      tools: [tool("search", "b")],
    },
  ];
  const staleChoice = [
    {
      index: 0,
      server: "alpha",
      kind: "runs-program",
      source: '["package","@example/pkg","9.9.9",[],["search"]]',
      decision: "add",
    },
  ];
  const result = serverOfferToolMatrix(plan, mismatchedEvidence, {
    choices: staleChoice,
  });
  const col = result.groups[0].columns[0];
  assert.equal(col.evidenceMatched, false);
  assert.equal(col.decision, "unanswered");
  assert.equal(result.groups[0].rows[0].cells[0].fingerprint, undefined);
});

test("handles empty plan cleanly with no groups or blocked entries", () => {
  const plan = planServerOffers([], []);
  const result = serverOfferToolMatrix(plan, []);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.addressless, []);
  assert.deepEqual(result.otherBlocked, []);
  const html = renderNodes([result.view.body[0]]);
  assert.match(html, /No missing servers to compare/i);
  assert.doesNotMatch(html, /<table\b/);
});
