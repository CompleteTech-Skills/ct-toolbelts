import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const PKG_ALPHA = "npm:@example-org/package-alpha@1.2.3";
const PKG_BETA = "npm:@example-org/package-beta@2.4.0";

const TOOL_NAMES = ["read_record", "check_status"];

const fp = (hex) => `sha256:${hex.repeat(64)}`;

const SKILL = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example-org/sample-skills",
  path: "skills/site-check",
  commit: "0123456789abcdef0123456789abcdef01234567",
};

function makeServer(server, pkg, fpHexA, fpHexB) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: [
      { name: TOOL_NAMES[0], fingerprint: fp(fpHexA) },
      { name: TOOL_NAMES[1], fingerprint: fp(fpHexB) },
    ],
  };
}

function makeBelt(items, name = "package-reassignment-review") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    description: "Reassigned package origins with constant tool names.",
    license: "CC-BY-4.0",
    tasks: ["compare revised server package origins"],
    category: "testing-and-quality",
    items,
  };
}

function nameOnlySummary(belt) {
  return belt.items.map((item) =>
    item.kind === "skill"
      ? { kind: "skill", name: item.name }
      : {
          kind: "tool",
          server: item.server,
          toolCount: item.tools.length,
          toolNames: item.tools.map((tool) => tool.name),
        },
  );
}

function toolItems(belt) {
  return belt.items.filter((item) => item.kind === "tool");
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

function flattenPresentServers(presentServers) {
  return presentServers.flatMap((entry) =>
    entry.tools.map((tool) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tool,
    })),
  );
}

function refuseValuesFor(offerIndex = 0) {
  return {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(offerIndex)]: ["refuse"],
  };
}

test("detects package reassignment between two server names even when tool names and counts stay identical", () => {
  const known = [{ server: "alpha-tools", package: PKG_ALPHA }];
  const originalKnown = structuredClone(known);

  const revision1 = makeBelt([
    SKILL,
    makeServer("alpha-tools", PKG_ALPHA, "1", "2"),
    makeServer("beta-tools", PKG_BETA, "3", "4"),
  ]);
  const revision2 = makeBelt([
    SKILL,
    makeServer("alpha-tools", PKG_BETA, "3", "4"),
    makeServer("beta-tools", PKG_ALPHA, "1", "2"),
  ]);
  const originalRev1 = structuredClone(revision1);
  const originalRev2 = structuredClone(revision2);

  // A summary based on names and tool counts alone looks completely unchanged.
  assert.deepEqual(nameOnlySummary(revision1), nameOnlySummary(revision2));

  // Revision 1: alpha-tools matches recipient inventory, beta-tools is offered with PKG_BETA.
  const plan1 = planServerOffers(toolItems(revision1), known);
  assert.deepEqual(plan1.present, ["alpha-tools"]);
  assert.deepEqual(plan1.blocked, []);
  assert.deepEqual(plan1.offers, [
    {
      server: "beta-tools",
      tools: TOOL_NAMES,
      kind: "runs-program",
      package: "@example-org/package-beta",
      version: "2.4.0",
      command: ["npx", "--yes", "@example-org/package-beta@2.4.0"],
    },
  ]);

  const detailsHtml1 = renderPage(serverOfferDetailsView(plan1));
  const missingSection1 = sectionHtml(detailsHtml1, "Missing servers");
  const blockedSection1 = sectionHtml(detailsHtml1, "Blocked servers");
  const presentSection1 = sectionHtml(detailsHtml1, "Already present");

  assert.match(missingSection1, /beta-tools/);
  assert.match(missingSection1, /@example-org\/package-beta/);
  assert.match(missingSection1, /<code>2\.4\.0<\/code>/);
  assert.match(missingSection1, /<code>npx<\/code>/);
  assert.match(missingSection1, /<code>--yes<\/code>/);
  assert.match(
    missingSection1,
    /<code>@example-org\/package-beta@2\.4\.0<\/code>/,
  );
  assert.doesNotMatch(missingSection1, /@example-org\/package-alpha/);
  assert.match(blockedSection1, /None\./);
  assert.match(presentSection1, /alpha-tools/);

  // Revision 2: exact package origins exchanged against the same fresh inventory.
  const plan2 = planServerOffers(toolItems(revision2), known);
  assert.deepEqual(plan2.present, []);
  assert.deepEqual(plan2.blocked, [
    { server: "alpha-tools", reason: "name-in-use" },
  ]);
  assert.deepEqual(plan2.offers, [
    {
      server: "beta-tools",
      tools: TOOL_NAMES,
      kind: "runs-program",
      package: "@example-org/package-alpha",
      version: "1.2.3",
      command: ["npx", "--yes", "@example-org/package-alpha@1.2.3"],
    },
  ]);

  // Offer source identities differ even though server name and tool names match.
  assert.notEqual(
    serverOfferSourceIdentity(plan1.offers[0]),
    serverOfferSourceIdentity(plan2.offers[0]),
  );

  const detailsHtml2 = renderPage(serverOfferDetailsView(plan2));
  const missingSection2 = sectionHtml(detailsHtml2, "Missing servers");
  const blockedSection2 = sectionHtml(detailsHtml2, "Blocked servers");
  const presentSection2 = sectionHtml(detailsHtml2, "Already present");

  assert.match(missingSection2, /beta-tools/);
  assert.match(missingSection2, /@example-org\/package-alpha/);
  assert.match(missingSection2, /<code>1\.2\.3<\/code>/);
  assert.match(missingSection2, /<code>npx<\/code>/);
  assert.match(missingSection2, /<code>--yes<\/code>/);
  assert.match(
    missingSection2,
    /<code>@example-org\/package-alpha@1\.2\.3<\/code>/,
  );
  assert.doesNotMatch(missingSection2, /@example-org\/package-beta/);
  assert.match(blockedSection2, /alpha-tools/);
  assert.match(
    blockedSection2,
    /already uses this name with a different address/i,
  );
  assert.match(presentSection2, /None\./);
  assert.doesNotMatch(presentSection2, /alpha-tools/);

  // A prior "add" choice from revision 1 does not carry over to revision 2's swapped offer.
  const rev1Add = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
    },
    plan1,
  );
  assert.equal(rev1Add.status, "proposed");
  assert.equal(rev1Add.choices[0].decision, "add");
  const carriedHtml = renderPage(
    serverOfferDetailsView(plan2, { choices: rev1Add.choices }),
  );
  assert.match(carriedHtml, /Current proposed choice: Unanswered/);
  assert.equal(carriedHtml.includes(" checked"), false);

  // Refusal remainder for revision 1 keeps skill and alpha-tools with PKG_ALPHA.
  const preview1 = serverOfferRemainderPreview({
    belt: revision1,
    known,
    values: refuseValuesFor(0),
  });
  const direct1 = buildServerRefusalRemainder({
    belt: revision1,
    known,
    answers: { "beta-tools": "refuse" },
  });
  assert.equal(preview1.status, "proposed");
  assert.equal(preview1.proposedOnly, true);
  assert.equal(preview1.emptyRemainder, false);
  assert.deepEqual(
    preview1.available,
    flattenPresentServers(direct1.presentServers),
  );
  assert.deepEqual(preview1.available, [
    { itemIndex: 1, server: "alpha-tools", tool: "read_record" },
    { itemIndex: 1, server: "alpha-tools", tool: "check_status" },
  ]);
  assert.deepEqual(preview1.excluded, direct1.excluded);
  assert.deepEqual(
    preview1.excluded.map(({ itemIndex, server, reason, tools }) => ({
      itemIndex,
      server,
      reason,
      tools,
    })),
    [
      {
        itemIndex: 2,
        server: "beta-tools",
        reason: "refused",
        tools: TOOL_NAMES,
      },
    ],
  );
  assert.deepEqual(preview1.pending, []);
  assert.deepEqual(preview1.needsSetup, []);
  assert.deepEqual(preview1.remainder, direct1.remainder);
  assert.deepEqual(
    preview1.remainder.items.map((item) =>
      item.kind === "skill"
        ? { kind: "skill", name: item.name }
        : {
            kind: "tool",
            server: item.server,
            package: item.package,
            tools: item.tools,
          },
    ),
    [
      { kind: "skill", name: "site-check" },
      {
        kind: "tool",
        server: "alpha-tools",
        package: PKG_ALPHA,
        tools: [
          { name: "read_record", fingerprint: fp("1") },
          { name: "check_status", fingerprint: fp("2") },
        ],
      },
    ],
  );

  // Refusal remainder for revision 2 keeps only the skill; alpha-tools is excluded as name-in-use.
  const preview2 = serverOfferRemainderPreview({
    belt: revision2,
    known,
    values: refuseValuesFor(0),
  });
  const direct2 = buildServerRefusalRemainder({
    belt: revision2,
    known,
    answers: { "beta-tools": "refuse" },
  });
  assert.equal(preview2.status, "proposed");
  assert.equal(preview2.proposedOnly, true);
  assert.equal(preview2.emptyRemainder, false);
  assert.deepEqual(preview2.available, []);
  assert.deepEqual(preview2.excluded, direct2.excluded);
  assert.deepEqual(
    preview2.excluded.map(({ itemIndex, server, reason, tools }) => ({
      itemIndex,
      server,
      reason,
      tools,
    })),
    [
      {
        itemIndex: 1,
        server: "alpha-tools",
        reason: "name-in-use",
        tools: TOOL_NAMES,
      },
      {
        itemIndex: 2,
        server: "beta-tools",
        reason: "refused",
        tools: TOOL_NAMES,
      },
    ],
  );
  assert.deepEqual(preview2.pending, []);
  assert.deepEqual(preview2.needsSetup, []);
  assert.deepEqual(preview2.remainder, direct2.remainder);
  assert.deepEqual(preview2.remainder.items, [SKILL]);

  const previewHtml2 = renderPage(preview2.view);
  assert.match(
    sectionHtml(previewHtml2, "Available tools"),
    /No tools remain available in this preview; skills are listed separately\./,
  );
  const excludedHtml2 = sectionHtml(previewHtml2, "Excluded tools");
  assert.match(excludedHtml2, /alpha-tools<\/strong> \(name-in-use\)/);
  assert.match(excludedHtml2, /beta-tools<\/strong> \(refused\)/);

  // All inputs remain untouched (inert data only).
  assert.deepEqual(revision1, originalRev1);
  assert.deepEqual(revision2, originalRev2);
  assert.deepEqual(known, originalKnown);
});

test("tool-only reassigned belt produces an empty remainder after refusing the offered server", () => {
  const known = [{ server: "alpha-tools", package: PKG_ALPHA }];
  const revision1 = makeBelt([
    makeServer("alpha-tools", PKG_ALPHA, "a", "b"),
    makeServer("beta-tools", PKG_BETA, "c", "d"),
  ]);
  const revision2 = makeBelt([
    makeServer("alpha-tools", PKG_BETA, "c", "d"),
    makeServer("beta-tools", PKG_ALPHA, "a", "b"),
  ]);

  assert.deepEqual(nameOnlySummary(revision1), nameOnlySummary(revision2));

  const preview1 = serverOfferRemainderPreview({
    belt: revision1,
    known,
    values: refuseValuesFor(0),
  });
  assert.equal(preview1.status, "proposed");
  assert.equal(preview1.emptyRemainder, false);
  assert.deepEqual(
    preview1.remainder.items.map((item) => item.server),
    ["alpha-tools"],
  );

  const preview2 = serverOfferRemainderPreview({
    belt: revision2,
    known,
    values: refuseValuesFor(0),
  });
  assert.equal(preview2.status, "proposed");
  assert.equal(preview2.emptyRemainder, true);
  assert.deepEqual(preview2.available, []);
  assert.deepEqual(preview2.remainder.items, []);
  assert.deepEqual(
    preview2.excluded.map(({ server, reason }) => ({ server, reason })),
    [
      { server: "alpha-tools", reason: "name-in-use" },
      { server: "beta-tools", reason: "refused" },
    ],
  );
  const previewHtml2 = renderPage(preview2.view);
  assert.match(
    sectionHtml(previewHtml2, "Available tools"),
    /No tools remain available in this preview; skills are listed separately\./,
  );
  assert.match(previewHtml2, /Empty remainder/);
});
