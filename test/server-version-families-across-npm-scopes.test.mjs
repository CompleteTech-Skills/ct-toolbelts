import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  captureServerOfferReturnState,
  openServerOfferChoiceScreen,
} from "../packages/picker/src/server-offer-choice-return.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { reviewServerOfferPackageScopes } from "../packages/picker/src/server-offer-package-scope.ts";
import { serverOfferVersionFamilies } from "../packages/picker/src/server-offer-version-families.ts";

function server(name, origin, tool) {
  return {
    kind: "tool",
    server: name,
    ...origin,
    tools: [{ name: tool, fingerprint: `sha256:${"a".repeat(64)}` }],
  };
}

async function importBelt(mirrorScope) {
  const belt = {
    format_version: 1,
    name: "atlas-comparison",
    version: "1.0.0",
    items: [
      server(
        "preview",
        { package: "npm:@west/atlas@2.0.0-rc.1+build.7" },
        "preview_map",
      ),
      server("maps", { package: "npm:@east/atlas@1.2.3" }, "lookup"),
      server(
        "maps-mirror",
        { package: `npm:${mirrorScope}/atlas@1.2.3` },
        "lookup",
      ),
      server("remote", { url: "https://atlas.example.test/mcp" }, "locate"),
      server("plain", { package: "npm:atlas@1.2.3" }, "lookup"),
      server("archive", { package: "npm:@east/atlas@1.0.0" }, "history"),
    ],
  };
  const result = await previewImport(
    { kind: "file", path: "atlas.json" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: Readable.from([Buffer.from(JSON.stringify(belt))]),
      }),
      fetch: () => assert.fail("File review must stay offline"),
    },
  );
  assert.equal(result.status, "preview");
  return result.belt;
}

async function initialReview() {
  const belt = await importBelt("@west");
  const plan = planServerOffers(belt.items, []);
  const result = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["refuse"],
      [serverOfferFieldName(2)]: ["add"],
      [serverOfferFieldName(3)]: ["refuse"],
      [serverOfferFieldName(5)]: ["add"],
    },
    plan,
  );
  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  return { belt, plan, choices: result.choices };
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function descendants(node, tag) {
  return node.children.flatMap((child) => {
    if (typeof child === "string") return [];
    return [...(child.tag === tag ? [child] : []), ...descendants(child, tag)];
  });
}

function familyTables(view) {
  return descendants(view, "section").map((section) => {
    const [heading] = descendants(section, "h3");
    const [table] = descendants(section, "table");
    assert.equal(table.attrs["aria-label"], text(heading));
    const [body] = descendants(table, "tbody");
    return [text(heading), body.children.map((row) => row.children.map(text))];
  });
}

const status = {
  add: "Proposed to add (not installed or approved)",
  refuse: "Declined (this offer will not be added)",
  unanswered: "Unanswered (waiting for a decision)",
};

function checkOffer(card, entry, offer, item, decision) {
  const label = `Offer ${entry.offerIndex + 1}: ${item.server}`;
  const heading = text(descendants(card, "h4")[0]);
  const details = descendants(card, "dd").map(text);
  assert.equal(offer.server, item.server);
  assert.equal(entry.server, item.server);
  assert.equal(entry.decision, decision);
  assert.deepEqual(
    offer.tools,
    item.tools.map((tool) => tool.name),
  );
  assert.deepEqual(entry.tools, offer.tools);

  if (item.url) {
    assert.equal(offer.url, item.url);
    assert.equal(entry.url, item.url);
    assert.equal(heading, label);
    assert.deepEqual(details, [
      item.server,
      item.url,
      offer.host,
      status[decision],
    ]);
    assert.deepEqual(descendants(card, "code").map(text), [
      item.url,
      offer.host,
      ...offer.tools,
    ]);
    return;
  }

  const spec = `${offer.package}@${offer.version}`;
  const scope = offer.package.startsWith("@")
    ? offer.package.split("/")[0]
    : null;
  assert.equal(`npm:${spec}`, item.package);
  assert.deepEqual(offer.command, ["npx", "--yes", spec]);
  assert.equal(entry.rawPackage, offer.package);
  assert.deepEqual(entry.parsed, {
    scope,
    name: "atlas",
    fullName: offer.package,
    scoped: scope !== null,
  });
  assert.equal(entry.version, offer.version);
  assert.deepEqual(entry.command, offer.command);
  assert.equal(heading, `${label} — ${spec}`);
  assert.deepEqual(details, [
    item.server,
    scope
      ? `${scope} (namespace only; not publisher verification)`
      : "None (unscoped package)",
    "atlas",
    offer.package,
    offer.version,
    status[decision],
  ]);
  assert.deepEqual(
    descendants(card, "li").flatMap((li) => descendants(li, "code").map(text)),
    [...offer.command, ...offer.tools],
  );
}

function checkReviews(plan, choices, items, expected) {
  const decisions = choices.map((choice) => choice.decision);
  const before = structuredClone({ plan, decisions });
  const review = reviewServerOfferPackageScopes(plan, { decisions });
  const comparison = serverOfferVersionFamilies(plan);
  assert.deepEqual({ plan, decisions }, before);
  assert.deepEqual(plan.blocked, []);
  assert.equal(review.proposedOnly, true);
  assert.deepEqual(review.otherProgramOffers, []);
  assert.equal(review.groups.length, 1);
  const [group] = review.groups;
  assert.equal(group.shortName, "atlas");
  assert.equal(group.hasMultipleScopes, expected.multipleScopes);
  assert.equal(group.hasScopedAndUnscoped, true);
  assert.equal(group.hasMultipleVersions, true);
  assert.deepEqual(
    group.scopedEntries.map((entry) => entry.offerIndex),
    expected.scoped,
  );
  assert.deepEqual(
    group.unscopedEntries.map((entry) => entry.offerIndex),
    [expected.plain],
  );
  assert.deepEqual(
    review.httpsOffers.map((entry) => entry.offerIndex),
    [expected.remote],
  );

  // Check the visible details inside each offer, including the command arguments.
  const entries = [
    ...group.scopedEntries,
    ...group.unscopedEntries,
    ...review.httpsOffers,
  ];
  const cards = descendants(review.view, "section").filter((section) =>
    section.children.some((child) => child.tag === "dl"),
  );
  assert.equal(cards.length, items.length);
  assert.equal(plan.offers.length, items.length);
  for (const [position, entry] of entries.entries()) {
    const index = entry.offerIndex;
    checkOffer(
      cards[position],
      entry,
      plan.offers[index],
      items[index],
      decisions[index],
    );
  }

  // Family membership is explicit. Rows keep their positions in the whole plan.
  const rows = plan.offers.map((offer, index) => {
    const label = `${index + 1}. ${offer.server}`;
    const tools = offer.tools.join(", ");
    return offer.kind === "contacts-address"
      ? [label, offer.url, tools]
      : [label, offer.version, offer.command.join(" "), tools];
  });
  assert.deepEqual(
    familyTables(comparison),
    expected.families.map(([name, indices]) => [
      name,
      indices.map((index) => rows[index]),
    ]),
  );
  const html = renderNodes([review.view, comparison]);
  assert.doesNotMatch(html, /<(?:form|input|button|select|a)\b/i);
  return html;
}

test("scope review and version tables keep the original offer numbers across namesakes", async () => {
  const { belt, plan, choices } = await initialReview();
  assert.deepEqual(plan.present, []);
  assert.deepEqual(
    choices.map((choice) => choice.decision),
    ["add", "refuse", "add", "refuse", "unanswered", "add"],
  );
  checkReviews(plan, choices, belt.items, {
    multipleScopes: true,
    scoped: [0, 1, 2, 5],
    plain: 4,
    remote: 3,
    families: [
      ["npm:@west/atlas", [0, 2]],
      ["npm:@east/atlas", [1, 5]],
      ["npm:atlas", [4]],
      ["HTTPS addresses", [3]],
    ],
  });
});

test("a same-version scope change clears the proposal even when the new package matches a refused sibling", async () => {
  const { belt, plan, choices } = await initialReview();
  const state = captureServerOfferReturnState(plan, choices, belt);
  const revised = await importBelt("@east");
  const known = [belt.items[0]];
  const current = openServerOfferChoiceScreen({ belt: revised, known, state });
  assert.equal(current.proposedOnly, true);
  assert.deepEqual(current.plan, planServerOffers(revised.items, known));
  assert.deepEqual(current.plan.present, ["preview"]);
  assert.deepEqual(
    current.choices.map(({ index, server, decision }) => [
      index,
      server,
      decision,
    ]),
    [
      [0, "maps", "refuse"],
      [1, "maps-mirror", "unanswered"],
      [2, "remote", "refuse"],
      [3, "plain", "unanswered"],
      [4, "archive", "add"],
    ],
  );
  assert.deepEqual(
    current.needsReview.map(({ server, reason }) => [server, reason]),
    [["maps-mirror", "destination-changed"]],
  );
  const html = checkReviews(
    current.plan,
    current.choices,
    revised.items.slice(1),
    {
      multipleScopes: false,
      scoped: [0, 1, 4],
      plain: 3,
      remote: 2,
      families: [
        ["npm:@east/atlas", [0, 1, 4]],
        ["npm:atlas", [3]],
        ["HTTPS addresses", [2]],
      ],
    },
  );
  assert.doesNotMatch(html, /@west\/|preview|2\.0\.0-rc/);
});
