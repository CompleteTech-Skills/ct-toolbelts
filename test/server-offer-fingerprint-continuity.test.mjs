import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { serverOfferSourceIdentity } from "../packages/picker/src/server-offer-details.ts";
import { serverOfferFingerprintContinuity } from "../packages/picker/src/server-offer-fingerprint-continuity.ts";

const fp = (ch) => `sha256:${ch.repeat(64)}`;

test("reports no offers while announcing a blocked missing server", () => {
  const result = serverOfferFingerprintContinuity({
    previousServers: [],
    currentServers: [
      { server: "docs", tools: [{ name: "read", fingerprint: fp("a") }] },
    ],
    known: [],
  });

  assert.deepEqual(result.rows, []);
  const { main, announcement } = renderUpdate(result.view);
  assert.match(main, /There are no server offers to compare\./);
  assert.match(main, /docs<\/strong>: Blocked: no package or HTTPS address/);
  assert.match(announcement, /There are no server offers to compare\./);
  assert.match(announcement, /1 server is currently blocked\./);
});

test("counts only current blocks when servers move between blocked and offered", () => {
  const tools = [{ name: "read", fingerprint: fp("a") }];
  const docs = { server: "docs", tools };
  const news = { server: "news", tools };
  const { view } = serverOfferFingerprintContinuity({
    previousServers: [{ ...docs, package: "npm:@example/docs@1.2.3" }, news],
    currentServers: [
      docs,
      { ...news, url: "https://news.example.test/mcp" },
      { server: "archive", tools },
    ],
  });

  const { main, announcement } = renderUpdate(view);
  assert.match(announcement, /2 servers are currently blocked\./);
  assert.match(main, /Removed server offer/);
  assert.match(main, /Added server offer/);
});

test("shows previous and current fingerprints for changed tools at same address and distinguishes added, removed, and unchanged tools", () => {
  const previousServers = [
    {
      server: "docs",
      package: "npm:@example/docs@1.2.3",
      tools: [
        { name: "search", fingerprint: fp("a") },
        { name: "read", fingerprint: fp("b") },
        { name: "legacy", fingerprint: fp("c") },
      ],
    },
  ];
  const currentServers = [
    {
      server: "docs",
      package: "npm:@example/docs@1.2.3",
      tools: [
        { name: "search", fingerprint: fp("d") },
        { name: "read", fingerprint: fp("b") },
        { name: "export", fingerprint: fp("e") },
      ],
    },
  ];

  const result = serverOfferFingerprintContinuity({
    previousServers,
    currentServers,
  });

  assert.equal(result.readOnly, true);
  assert.equal(result.carryForwardAnswers, false);
  assert.equal(result.hasChanges, true);
  assert.equal(result.rows.length, 1);

  const row = result.rows[0];
  assert.equal(row.server, "docs");
  assert.equal(row.status, "tools-changed");
  assert.equal(row.sameAddress, true);
  assert.equal(row.requiresFreshReview, true);
  assert.deepEqual(row.counts, {
    changed: 1,
    added: 1,
    removed: 1,
    unchanged: 1,
  });

  const byName = new Map(row.tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.get("search"), {
    name: "search",
    status: "changed",
    previousFingerprint: fp("a"),
    currentFingerprint: fp("d"),
  });
  assert.deepEqual(byName.get("export"), {
    name: "export",
    status: "added",
    previousFingerprint: null,
    currentFingerprint: fp("e"),
  });
  assert.deepEqual(byName.get("legacy"), {
    name: "legacy",
    status: "removed",
    previousFingerprint: fp("c"),
    currentFingerprint: null,
  });
  assert.deepEqual(byName.get("read"), {
    name: "read",
    status: "unchanged",
    previousFingerprint: fp("b"),
    currentFingerprint: fp("b"),
  });

  const html = renderPage(result.view);
  assert.match(html, /Tools changed at same address/);
  assert.match(html, /Changed definition/);
  assert.match(html, /Previous fingerprint/);
  assert.match(html, /Current fingerprint/);
  assert.match(html, new RegExp(fp("a")));
  assert.match(html, new RegExp(fp("d")));
  assert.match(html, /Added tool/);
  assert.match(html, new RegExp(fp("e")));
  assert.match(html, /Removed tool/);
  assert.match(html, new RegExp(fp("c")));
  assert.match(html, /Unchanged tool/);
  assert.match(html, new RegExp(fp("b")));

  // Existing details view keeps current package and execution explanation visible.
  const detailsHtml = renderPage(result.detailsView);
  assert.match(detailsHtml, /Runs a program on this computer/);
  assert.match(detailsHtml, /@example\/docs/);
  assert.match(detailsHtml, /1\.2\.3/);
  assert.match(detailsHtml, /npx/);
  assert.match(html, /Runs a program on this computer/);
  assert.match(html, /Current server offer details/);
});

test("keeps identical tool names isolated across different servers", () => {
  const previousServers = [
    {
      server: "alpha",
      package: "npm:@example/alpha@1.0.0",
      tools: [{ name: "query", fingerprint: fp("1") }],
    },
    {
      server: "beta",
      url: "https://beta.example.test/mcp",
      tools: [{ name: "query", fingerprint: fp("2") }],
    },
  ];
  const currentServers = [
    {
      server: "alpha",
      package: "npm:@example/alpha@1.0.0",
      tools: [{ name: "query", fingerprint: fp("9") }],
    },
    {
      server: "beta",
      url: "https://beta.example.test/mcp",
      tools: [{ name: "query", fingerprint: fp("2") }],
    },
  ];

  const result = serverOfferFingerprintContinuity({
    previousServers,
    currentServers,
  });

  const byServer = new Map(result.rows.map((row) => [row.server, row]));
  const alpha = byServer.get("alpha");
  const beta = byServer.get("beta");

  assert.equal(alpha.status, "tools-changed");
  assert.equal(alpha.tools[0].status, "changed");
  assert.equal(alpha.tools[0].previousFingerprint, fp("1"));
  assert.equal(alpha.tools[0].currentFingerprint, fp("9"));

  assert.equal(beta.status, "unchanged");
  assert.equal(beta.tools[0].status, "unchanged");
  assert.equal(beta.tools[0].previousFingerprint, fp("2"));
  assert.equal(beta.tools[0].currentFingerprint, fp("2"));
  assert.equal(beta.requiresFreshReview, false);

  const html = renderPage(result.view);
  assert.match(html, /Contacts an HTTPS address/);
  assert.match(html, /https:\/\/beta\.example\.test\/mcp/);
});

test("treats tool reordering as unchanged without losing exact name matching", () => {
  const previousServers = [
    {
      server: "reordered",
      url: "https://reordered.example.test/mcp",
      tools: [
        { name: "alpha", fingerprint: fp("a") },
        { name: "beta", fingerprint: fp("b") },
        { name: "Beta", fingerprint: fp("c") },
      ],
    },
  ];
  const currentServers = [
    {
      server: "reordered",
      url: "https://reordered.example.test/mcp",
      tools: [
        { name: "Beta", fingerprint: fp("c") },
        { name: "alpha", fingerprint: fp("a") },
        { name: "beta", fingerprint: fp("b") },
      ],
    },
  ];

  const result = serverOfferFingerprintContinuity({
    previousServers,
    currentServers,
  });

  assert.equal(result.hasChanges, false);
  assert.equal(result.rows[0].status, "unchanged");
  assert.deepEqual(result.rows[0].counts, {
    changed: 0,
    added: 0,
    removed: 0,
    unchanged: 3,
  });
  assert.equal(result.rows[0].requiresFreshReview, false);
});

test("reports a removed server with its previous address and tool fingerprints", () => {
  const previousServers = [
    {
      server: "kept",
      url: "https://kept.example.test/mcp",
      tools: [{ name: "ping", fingerprint: fp("1") }],
    },
    {
      server: "removed-one",
      package: "npm:@example/removed@2.0.0",
      tools: [{ name: "cleanup", fingerprint: fp("2") }],
    },
  ];
  const currentServers = [
    {
      server: "kept",
      url: "https://kept.example.test/mcp",
      tools: [{ name: "ping", fingerprint: fp("1") }],
    },
  ];

  const result = serverOfferFingerprintContinuity({
    previousServers,
    currentServers,
  });

  assert.equal(result.hasChanges, true);
  assert.deepEqual(
    result.rows.map((row) => row.server),
    ["kept", "removed-one"],
  );

  const removed = result.rows[1];
  assert.equal(removed.status, "removed");
  assert.equal(removed.currentOffer, null);
  assert.equal(removed.previousAddress, "npm:@example/removed@2.0.0");
  assert.equal(removed.currentAddress, null);
  assert.equal(removed.requiresFreshReview, true);
  assert.deepEqual(removed.counts, {
    changed: 0,
    added: 0,
    removed: 1,
    unchanged: 0,
  });
  assert.deepEqual(removed.tools[0], {
    name: "cleanup",
    status: "removed",
    previousFingerprint: fp("2"),
    currentFingerprint: null,
  });

  const html = renderPage(result.view);
  assert.match(html, /Removed server/);
  assert.match(html, /npm:@example\/removed@2\.0\.0/);
  assert.match(html, new RegExp(fp("2")));
  assert.match(html, /no longer applies/i);
});

test("does not copy earlier choices including a declined unrelated server into new controls", () => {
  const previousServers = [
    {
      server: "changed-server",
      package: "npm:@example/changed@1.0.0",
      tools: [{ name: "inspect", fingerprint: fp("a") }],
    },
    {
      server: "declined-unrelated",
      url: "https://unrelated.example.test/mcp",
      tools: [{ name: "status", fingerprint: fp("b") }],
    },
  ];
  const currentServers = [
    {
      server: "changed-server",
      package: "npm:@example/changed@1.0.0",
      tools: [{ name: "inspect", fingerprint: fp("z") }],
    },
    {
      server: "declined-unrelated",
      url: "https://unrelated.example.test/mcp",
      tools: [{ name: "status", fingerprint: fp("b") }],
    },
  ];

  const previousPlan = planServerOffers(previousServers, []);
  const previousChoices = previousPlan.offers.map((offer, index) => ({
    index,
    server: offer.server,
    kind: offer.kind,
    source: serverOfferSourceIdentity(offer),
    decision: offer.server === "changed-server" ? "add" : "refuse",
  }));

  const result = serverOfferFingerprintContinuity({
    previousServers,
    currentServers,
    previousChoices,
  });

  const byServer = new Map(result.rows.map((row) => [row.server, row]));
  assert.equal(byServer.get("changed-server").status, "tools-changed");
  assert.equal(byServer.get("declined-unrelated").status, "unchanged");

  const detailsHtml = renderPage(result.detailsView);
  const fullHtml = renderPage(result.view);

  assert.doesNotMatch(detailsHtml, /\bchecked\b/i);
  assert.doesNotMatch(fullHtml, /\bchecked\b/i);
  assert.match(detailsHtml, /not copied into these controls/i);
  assert.match(fullHtml, /Earlier choices were not copied/i);
  assert.match(detailsHtml, /https:\/\/unrelated\.example\.test\/mcp/);
  assert.match(detailsHtml, /@example\/changed/);
});

test("strips unsafe control and bidi characters and does not mutate inputs", () => {
  const previousServers = [
    {
      server: "safe\u0000\u202ename",
      url: "https://safe.example.test/mcp",
      tools: [{ name: "run\u202e", fingerprint: fp("a") }],
    },
  ];
  const currentServers = [
    {
      server: "safe\u0000\u202ename",
      url: "https://safe.example.test/mcp",
      tools: [{ name: "run\u202e", fingerprint: fp("b") }],
    },
  ];
  const snapshot = JSON.stringify({ previousServers, currentServers });

  const result = serverOfferFingerprintContinuity({
    previousServers,
    currentServers,
  });

  assert.equal(JSON.stringify({ previousServers, currentServers }), snapshot);
  const html = renderPage(result.view);
  assert.ok(!html.includes("\u0000"));
  assert.ok(!html.includes("\u202e"));
  assert.match(html, /safename/);
});
