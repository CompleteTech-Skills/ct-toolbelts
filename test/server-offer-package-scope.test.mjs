import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  parseNpmPackageName,
  reviewServerOfferPackageScopes,
  serverOfferPackageScopeSection,
} from "../packages/picker/src/server-offer-package-scope.ts";

test("parseNpmPackageName separates scoped and unscoped npm packages and strips optional npm: prefix", () => {
  assert.deepEqual(parseNpmPackageName("@alpha/tool-box"), {
    scope: "@alpha",
    name: "tool-box",
    fullName: "@alpha/tool-box",
    scoped: true,
  });
  assert.deepEqual(parseNpmPackageName("npm:@beta/tool-box"), {
    scope: "@beta",
    name: "tool-box",
    fullName: "@beta/tool-box",
    scoped: true,
  });
  assert.deepEqual(parseNpmPackageName("tool-box"), {
    scope: null,
    name: "tool-box",
    fullName: "tool-box",
    scoped: false,
  });
  assert.deepEqual(parseNpmPackageName("npm:tool-box"), {
    scope: null,
    name: "tool-box",
    fullName: "tool-box",
    scoped: false,
  });
});

test("distinguishes identical versions under different scopes and keeps unscoped namesakes separate", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "alpha-server",
        tools: ["search", "read"],
        kind: "runs-program",
        package: "@alpha/tool-box",
        version: "1.2.3",
        command: ["npx", "--yes", "@alpha/tool-box@1.2.3"],
      },
      {
        server: "beta-server",
        tools: ["search", "write"],
        kind: "runs-program",
        package: "@beta/tool-box",
        version: "1.2.3",
        command: ["npx", "--yes", "@beta/tool-box@1.2.3"],
      },
      {
        server: "plain-server",
        tools: ["search", "list"],
        kind: "runs-program",
        package: "tool-box",
        version: "1.2.3",
        command: ["npx", "--yes", "tool-box@1.2.3"],
      },
    ],
    blocked: [],
  };

  const review = reviewServerOfferPackageScopes(plan);
  assert.equal(review.proposedOnly, true);
  assert.equal(review.groups.length, 1);

  const group = review.groups[0];
  assert.equal(group.shortName, "tool-box");
  assert.equal(group.hasMultipleScopes, true);
  assert.equal(group.hasScopedAndUnscoped, true);
  assert.equal(group.hasMultipleVersions, false);
  assert.equal(group.scopedEntries.length, 2);
  assert.equal(group.unscopedEntries.length, 1);

  const html = renderNodes([review.view]);

  // Shows scope, name, exact version, server label, and proposed command for each.
  assert.match(html, /alpha-server/);
  assert.match(html, /beta-server/);
  assert.match(html, /plain-server/);
  assert.match(html, /@alpha \(namespace only; not publisher verification\)/);
  assert.match(html, /@beta \(namespace only; not publisher verification\)/);
  assert.match(html, /Unscoped npm package \(separate from scoped namesakes\)/);
  assert.match(html, /None \(unscoped package\)/);
  assert.match(html, /<code>@alpha\/tool-box@1\.2\.3<\/code>/);
  assert.match(html, /<code>@beta\/tool-box@1\.2\.3<\/code>/);
  assert.match(html, /<code>tool-box@1\.2\.3<\/code>/);
  assert.match(html, /does not verify the publisher/i);

  // Scoped and unscoped sections are separate.
  const scopedPos = html.indexOf("Scoped npm packages");
  const unscopedPos = html.indexOf(
    "Unscoped npm package (separate from scoped namesakes)",
  );
  assert.ok(scopedPos > -1);
  assert.ok(unscopedPos > scopedPos);
  assert.ok(html.indexOf("alpha-server", scopedPos) < unscopedPos);
  assert.ok(html.indexOf("beta-server", scopedPos) < unscopedPos);
  assert.ok(html.indexOf("plain-server") > unscopedPos);

  // No interactive callbacks, forms, buttons, or inputs.
  assert.doesNotMatch(html, /<button|<form|<input/i);
});

test("keeps multiple versions separate and preserves repeated tool names with refusal and unanswered sibling", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "alpha-v1",
        tools: ["query", "query", "export"],
        kind: "runs-program",
        package: "@alpha/helper",
        version: "1.0.0",
        command: ["npx", "--yes", "@alpha/helper@1.0.0"],
      },
      {
        server: "alpha-v2",
        tools: ["query", "audit"],
        kind: "runs-program",
        package: "@alpha/helper",
        version: "2.0.0",
        command: ["npx", "--yes", "@alpha/helper@2.0.0"],
      },
    ],
    blocked: [],
  };

  const review = reviewServerOfferPackageScopes(plan, {
    decisions: ["refuse", "unanswered"],
  });
  assert.equal(review.groups.length, 1);
  const group = review.groups[0];
  assert.equal(group.hasMultipleScopes, false);
  assert.equal(group.hasMultipleVersions, true);
  assert.deepEqual(group.scopedEntries[0].repeatedToolNames, ["query"]);
  assert.equal(group.scopedEntries[0].decision, "refuse");
  assert.equal(group.scopedEntries[1].decision, "unanswered");

  const html = renderNodes([review.view]);
  assert.match(html, /Multiple versions are proposed and listed separately/);
  assert.match(html, /Declined \(this offer will not be added\)/);
  assert.match(html, /Unanswered \(waiting for a decision\)/);
  assert.match(
    html,
    /Tools affected by declining offer 1 \(alpha-v1: @alpha\/helper@1\.0\.0\) \(declined\):/,
  );
  assert.match(
    html,
    /Tools affected if you decline offer 2 \(alpha-v2: @alpha\/helper@2\.0\.0\):/,
  );
  assert.match(html, /3 listed, including repeated tool name: query/);

  // Count repeated <code>query</code> occurrences: 2 in offer 1 + 1 in offer 2.
  const queryMatches = html.match(/<code>query<\/code>/g) ?? [];
  assert.equal(queryMatches.length, 3);
});

test("lists HTTPS and blocked entries separately with no command suggested for them", () => {
  const plan = {
    present: ["already-installed"],
    offers: [
      {
        server: "scoped-cli",
        tools: ["run_check"],
        kind: "runs-program",
        package: "@example/checker",
        version: "0.5.0",
        command: ["npx", "--yes", "@example/checker@0.5.0"],
      },
      {
        server: "remote-mcp",
        tools: ["fetch_docs"],
        kind: "contacts-address",
        url: "https://mcp.example.test/v1?mode=read&v=1",
        host: "mcp.example.test",
      },
    ],
    blocked: [
      { server: "missing-addr", reason: "no-address" },
      { server: "taken-name", reason: "name-in-use" },
      { server: "invalid-addr", reason: "bad-address" },
    ],
  };

  const node = serverOfferPackageScopeSection(plan);
  assert.equal(node.tag, "section");
  const html = renderNodes([node]);

  const httpsStart = html.indexOf("HTTPS server offers (no command suggested)");
  const blockedStart = html.indexOf("Blocked servers (no command suggested)");
  assert.ok(httpsStart > -1);
  assert.ok(blockedStart > httpsStart);

  const httpsSlice = html.slice(httpsStart, blockedStart);
  const blockedSlice = html.slice(blockedStart);

  assert.match(httpsSlice, /remote-mcp/);
  assert.match(
    httpsSlice,
    /<code>https:\/\/mcp\.example\.test\/v1\?mode=read&amp;v=1<\/code>/,
  );
  assert.match(httpsSlice, /<code>fetch_docs<\/code>/);
  assert.match(httpsSlice, /No local command is suggested for HTTPS servers\./);
  assert.doesNotMatch(httpsSlice, /Executable:|Argument \d+:|npx|docker/i);

  assert.match(blockedSlice, /missing-addr/);
  assert.match(blockedSlice, /no package or HTTPS address was provided/i);
  assert.match(blockedSlice, /taken-name/);
  assert.match(blockedSlice, /already uses this name/i);
  assert.match(blockedSlice, /invalid-addr/);
  assert.match(blockedSlice, /invalid or ambiguous/i);
  assert.doesNotMatch(blockedSlice, /Executable:|Argument \d+:|npx|docker/i);
});

test("strips unsafe control and bidi characters and defaults invalid decisions to unanswered", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "srv\u202e-one",
        tools: ["tool\u0007a", "tool<script>"],
        kind: "runs-program",
        package: "@safe/pkg",
        version: "1.0.0",
        command: ["npx", "--yes", "@safe/pkg@1.0.0"],
      },
    ],
    blocked: [],
  };

  const review = reviewServerOfferPackageScopes(plan, {
    decisions: [/** @type {any} */ ("allow-all")],
  });
  assert.equal(review.groups[0].scopedEntries[0].decision, "unanswered");

  const html = renderNodes([review.view]);
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.match(html, /<code>tool&lt;script&gt;<\/code>/);
  assert.match(html, /Unanswered \(waiting for a decision\)/);
});

test("handles an empty plan and keeps non-npm program offers separate", () => {
  const emptyHtml = renderNodes([
    serverOfferPackageScopeSection({ present: [], offers: [], blocked: [] }),
  ]);
  assert.match(emptyHtml, /No npm server package offers in this plan\./);

  const ociReview = reviewServerOfferPackageScopes({
    present: [],
    offers: [
      {
        server: "container-srv",
        tools: ["inspect"],
        kind: "runs-program",
        package: "oci:ghcr.io/example/tool",
        version: "1.0.0",
        command: ["docker", "run", "--rm", "-i", "ghcr.io/example/tool:1.0.0"],
      },
    ],
    blocked: [],
  });
  assert.equal(ociReview.groups.length, 0);
  assert.equal(ociReview.otherProgramOffers.length, 1);
  const ociHtml = renderNodes([ociReview.view]);
  assert.match(ociHtml, /Other program package offers/);
  assert.match(ociHtml, /container-srv/);
});
