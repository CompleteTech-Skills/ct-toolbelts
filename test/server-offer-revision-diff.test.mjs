import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferRevisionDiff } from "../packages/picker/src/server-offer-revision-diff.ts";

test("distinguishes package revision, kind switch, tool changes, and status changes", () => {
  const previous = planServerOffers(
    [
      {
        server: "rev-pkg",
        package: "npm:@example/tool@1.0.0",
        tools: [{ name: "read_item" }],
      },
      {
        server: "switched",
        package: "npm:@example/switch@1.0.0",
        tools: [{ name: "fetch_data" }],
      },
      {
        server: "same-url",
        url: "https://tools.example.test/mcp",
        tools: [{ name: "keep" }, { name: "old_tool" }],
      },
      {
        server: "now-present",
        url: "https://present.example.test/mcp",
        tools: [{ name: "check" }],
      },
      {
        server: "now-blocked",
        package: "npm:@example/blocked@1.0.0",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );

  const current = planServerOffers(
    [
      {
        server: "rev-pkg",
        package: "npm:@example/tool@2.0.0",
        tools: [{ name: "read_item" }, { name: "write_item" }],
      },
      {
        server: "switched",
        url: "https://switch.example.test/mcp",
        tools: [{ name: "fetch_data" }],
      },
      {
        server: "same-url",
        url: "https://tools.example.test/mcp",
        tools: [{ name: "keep" }, { name: "new_tool" }],
      },
      {
        server: "now-present",
        url: "https://present.example.test/mcp",
        tools: [{ name: "check" }],
      },
      {
        server: "now-blocked",
        package: "npm:@example/blocked@2.0.0",
        tools: [{ name: "run" }],
      },
    ],
    [
      { server: "now-present", url: "https://present.example.test/mcp" },
      { server: "now-blocked", package: "npm:@example/blocked@1.0.0" },
    ],
  );

  const diff = serverOfferRevisionDiff(previous, current);
  assert.equal(diff.readOnly, true);
  assert.equal(diff.carryForwardAnswers, false);
  assert.equal(diff.hasChanges, true);

  const byServer = new Map(diff.rows.map((row) => [row.server, row]));
  assert.equal(byServer.get("rev-pkg")?.change, "package-revision");
  assert.equal(byServer.get("rev-pkg")?.commandChanged, true);
  assert.deepEqual(byServer.get("rev-pkg")?.addedTools, ["write_item"]);
  assert.deepEqual(byServer.get("rev-pkg")?.removedTools, []);
  assert.equal(byServer.get("rev-pkg")?.requiresFreshReview, true);

  assert.equal(byServer.get("switched")?.change, "kind-switch");
  assert.equal(byServer.get("switched")?.requiresFreshReview, true);

  assert.equal(byServer.get("same-url")?.change, "tools-changed");
  assert.deepEqual(byServer.get("same-url")?.addedTools, ["new_tool"]);
  assert.deepEqual(byServer.get("same-url")?.removedTools, ["old_tool"]);
  assert.equal(byServer.get("same-url")?.requiresFreshReview, true);

  assert.equal(byServer.get("now-present")?.change, "status-changed");
  assert.equal(byServer.get("now-present")?.previous.status, "offered");
  assert.equal(byServer.get("now-present")?.current.status, "present");

  assert.equal(byServer.get("now-blocked")?.change, "status-changed");
  assert.equal(byServer.get("now-blocked")?.previous.status, "offered");
  assert.equal(byServer.get("now-blocked")?.current.status, "blocked");
  assert.equal(
    byServer.get("now-blocked")?.current.blocked[0]?.reason,
    "name-in-use",
  );

  const html = renderPage(diff.view);
  assert.match(html, /Package revision/);
  assert.match(html, /Switch between package and HTTPS/);
  assert.match(html, /Tools changed at same address/);
  assert.match(html, /Status changed/);
  assert.match(html, /not carried forward/i);
  assert.match(html, /read-only/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<input\b/i);
});

test("reordered inputs preserve current offer order and do not invent changes", () => {
  const previous = planServerOffers(
    [
      {
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "a_one" }, { name: "a_two" }],
      },
      {
        server: "beta",
        url: "https://beta.example.test/mcp",
        tools: [{ name: "b_one" }],
      },
      {
        server: "gamma",
        package: "npm:@example/gamma@1.0.0",
        tools: [{ name: "g_one" }],
      },
    ],
    [],
  );

  const current = planServerOffers(
    [
      {
        server: "gamma",
        package: "npm:@example/gamma@1.0.0",
        tools: [{ name: "g_one" }],
      },
      {
        server: "beta",
        url: "https://beta.example.test/mcp",
        tools: [{ name: "b_one" }],
      },
      {
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "a_two" }, { name: "a_one" }],
      },
    ],
    [],
  );

  const diff = serverOfferRevisionDiff(previous, current);
  assert.equal(diff.hasChanges, false);
  assert.deepEqual(
    diff.rows.map((row) => row.server),
    ["gamma", "beta", "alpha"],
  );
  assert.ok(diff.rows.every((row) => row.change === "unchanged"));
  assert.ok(diff.rows.every((row) => row.requiresFreshReview === false));
});

test("two server names sharing a package are compared separately by server identity", () => {
  const previous = planServerOffers(
    [
      {
        server: "shared-one",
        package: "npm:@example/shared@1.0.0",
        tools: [{ name: "inspect" }],
      },
      {
        server: "shared-two",
        package: "npm:@example/shared@1.0.0",
        tools: [{ name: "inspect" }],
      },
    ],
    [],
  );

  const current = planServerOffers(
    [
      {
        server: "shared-two",
        package: "npm:@example/shared@1.0.0",
        tools: [{ name: "inspect" }],
      },
      {
        server: "shared-one",
        package: "npm:@example/shared@1.1.0",
        tools: [{ name: "inspect" }],
      },
    ],
    [],
  );

  const diff = serverOfferRevisionDiff(previous, current);
  assert.deepEqual(
    diff.rows.map((row) => row.server),
    ["shared-two", "shared-one"],
  );
  assert.equal(diff.rows[0]?.change, "unchanged");
  assert.equal(diff.rows[1]?.change, "package-revision");
  assert.equal(diff.rows[1]?.previous.offers[0]?.version, "1.0.0");
  assert.equal(diff.rows[1]?.current.offers[0]?.version, "1.1.0");
});

test("a formerly offered server disappearing is reported as removed with previous details", () => {
  const previous = planServerOffers(
    [
      {
        server: "kept",
        url: "https://kept.example.test/mcp",
        tools: [{ name: "keep_tool" }],
      },
      {
        server: "vanished",
        package: "npm:@example/vanished@3.0.0",
        tools: [{ name: "old_tool" }],
      },
    ],
    [],
  );

  const current = planServerOffers(
    [
      {
        server: "kept",
        url: "https://kept.example.test/mcp",
        tools: [{ name: "keep_tool" }],
      },
      {
        server: "newcomer",
        url: "https://new.example.test/mcp",
        tools: [{ name: "new_tool" }],
      },
    ],
    [],
  );

  const diff = serverOfferRevisionDiff(previous, current);
  assert.deepEqual(
    diff.rows.map((row) => row.server),
    ["kept", "newcomer", "vanished"],
  );

  const vanished = diff.rows[2];
  assert.equal(vanished?.change, "removed");
  assert.equal(vanished?.previous.status, "offered");
  assert.equal(vanished?.current.status, "absent");
  assert.equal(vanished?.requiresFreshReview, true);
  assert.match(vanished?.reviewNote ?? "", /no longer applies/i);

  const newcomer = diff.rows[1];
  assert.equal(newcomer?.change, "added");
  assert.equal(newcomer?.previous.status, "absent");
  assert.equal(newcomer?.current.status, "offered");

  const html = renderPage(diff.view);
  assert.match(html, /Removed from current plan/);
  assert.match(html, /@example\/vanished/);
  assert.match(html, /3\.0\.0/);
  assert.match(html, /old_tool/);
});

test("switches from HTTPS to package and detects blocked reason changes", () => {
  const previous = {
    present: [],
    offers: [
      {
        server: "https-to-pkg",
        kind: "contacts-address",
        url: "https://remote.example.test/mcp",
        host: "remote.example.test",
        tools: ["query"],
      },
    ],
    blocked: [{ server: "blocked-one", reason: "no-address" }],
  };

  const current = {
    present: [],
    offers: [
      {
        server: "https-to-pkg",
        kind: "runs-program",
        package: "@example/local",
        version: "1.2.3",
        command: ["npx", "--yes", "@example/local@1.2.3"],
        tools: ["query"],
      },
    ],
    blocked: [{ server: "blocked-one", reason: "bad-address" }],
  };

  const diff = serverOfferRevisionDiff(previous, current);
  assert.equal(diff.rows[0]?.change, "kind-switch");
  assert.equal(diff.rows[1]?.change, "status-changed");
  assert.equal(diff.rows[1]?.previous.blocked[0]?.reason, "no-address");
  assert.equal(diff.rows[1]?.current.blocked[0]?.reason, "bad-address");
});

test("flags different package identity or ecosystem as address-changed", () => {
  const previous = planServerOffers(
    [
      {
        server: "pkg-swap",
        package: "npm:@example/one@1.0.0",
        tools: [{ name: "run" }],
      },
      {
        server: "url-swap",
        url: "https://one.example.test/mcp",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );

  const current = planServerOffers(
    [
      {
        server: "pkg-swap",
        package: "oci:ghcr.io/example/one@1.0.0",
        tools: [{ name: "run" }],
      },
      {
        server: "url-swap",
        url: "https://two.example.test/mcp",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );

  const diff = serverOfferRevisionDiff(previous, current);
  assert.equal(diff.rows[0]?.change, "address-changed");
  assert.equal(diff.rows[1]?.change, "address-changed");
});

test("flags multiple entries sharing a server name and handles empty plans", () => {
  const empty = serverOfferRevisionDiff(
    { present: [], offers: [], blocked: [] },
    { present: [], offers: [], blocked: [] },
  );
  assert.equal(empty.hasChanges, false);
  assert.equal(empty.rows.length, 0);
  assert.match(renderPage(empty.view), /No servers appear/);

  const previous = {
    present: ["dup"],
    offers: [],
    blocked: [],
  };
  const current = {
    present: ["dup"],
    offers: [],
    blocked: [{ server: "dup", reason: "name-in-use" }],
  };
  const dupDiff = serverOfferRevisionDiff(previous, current);
  assert.equal(dupDiff.rows[0]?.change, "multiple-entries");
  assert.equal(dupDiff.rows[0]?.requiresFreshReview, true);
});

test("does not mutate input plans and strips unsafe control characters in display", () => {
  const previous = {
    present: [],
    offers: [
      {
        server: "clean\u0000\u202etest",
        kind: "runs-program",
        package: "@example/pkg",
        version: "1.0.0",
        command: ["npx", "--yes", "@example/pkg@1.0.0"],
        tools: ["b", "a"],
      },
    ],
    blocked: [],
  };
  const current = {
    present: [],
    offers: [
      {
        server: "clean\u0000\u202etest",
        kind: "runs-program",
        package: "@example/pkg",
        version: "1.0.1",
        command: ["npx", "--yes", "@example/pkg@1.0.1"],
        tools: ["b", "a"],
      },
    ],
    blocked: [],
  };
  const beforeJson = JSON.stringify({ previous, current });
  const diff = serverOfferRevisionDiff(previous, current);
  assert.equal(JSON.stringify({ previous, current }), beforeJson);

  const html = renderPage(diff.view);
  assert.ok(!html.includes("\u0000"));
  assert.ok(!html.includes("\u202e"));
  assert.match(html, /cleantest/);
});
