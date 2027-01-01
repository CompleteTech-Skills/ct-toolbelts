import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { IMPORT_REVIEW_CANCEL_ACTION } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { serverOfferAddressComparison } from "../packages/picker/src/server-offer-address-comparison.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferDraftDifferences } from "../packages/picker/src/server-offer-draft-differences.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";
import { createServerOfferReviewLoop } from "../packages/picker/src/server-offer-review-loop.ts";

const packageName = "@example-org/library";
const version = "3.2.1";
const pin = `npm:${packageName}@${version}`;
const url = "https://archive.example.test:8443/v2/mcp";
const skills = ["prepare-notes", "review-notes"].map((name) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/skills",
  path: `skills/${name}`,
  commit: "a".repeat(40),
}));

function tool(name, digit) {
  return { name, fingerprint: `sha256:${digit.repeat(64)}` };
}

async function revision(beltVersion, archiveOrigin) {
  const document = {
    format_version: 1,
    name: "library-review",
    version: beltVersion,
    items: [
      skills[0],
      {
        kind: "tool",
        server: "catalog",
        package: pin,
        tools: [tool("lookup", "1"), tool("list_books", "2")],
      },
      skills[1],
      {
        kind: "tool",
        server: "archive",
        ...archiveOrigin,
        tools: [tool("read_record", "3"), tool("lookup", "4")],
      },
    ],
  };
  const result = await previewImport(
    { kind: "file", path: "library.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(JSON.stringify(document));
          })(),
        };
      },
      fetch: () => assert.fail("Unexpected network request"),
    },
  );
  assert.equal(result.status, "preview");
  assert.deepEqual(result.belt, document);
  return result;
}

function definitions(row) {
  return Array.from(
    row.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/gs),
    ([, label, value]) => [
      label,
      value.includes("<ol>")
        ? codeValues(value)
        : value.replace(/<[^>]+>/g, ""),
    ],
  );
}

function codeValues(html) {
  return Array.from(html.matchAll(/<code>(.*?)<\/code>/gs), ([, text]) => text);
}

// Check the entire disclosure within each offer. The adjacent offer can have
// the same command and always has a tool with the same name.
function checkFields(html, expected, refused) {
  const fields = html.match(/<fieldset>.*?<\/fieldset>/gs) ?? [];
  assert.equal(fields.length, expected.length);
  for (const [index, { server, address, tools }] of expected.entries()) {
    const field = fields[index];
    assert.ok(field.includes(`<legend>Offer ${index + 1}: ${server}</legend>`));
    assert.deepEqual(definitions(field), [
      ["Server", server],
      ...(address === pin
        ? [
            ["Package", packageName],
            ["Version", version],
            [
              "Command arguments (shown as inert text, not executed)",
              ["npx", "--yes", `${packageName}@${version}`],
            ],
          ]
        : [
            ["HTTPS address (shown as inert text, not contacted)", address],
            ["Host", "archive.example.test:8443"],
          ]),
    ]);
    assert.deepEqual(codeValues(field.match(/<ul>.*?<\/ul>/s)[0]), tools);
    const checked = Array.from(
      field.matchAll(/<input [^>]*value="([^"]+)" checked[^>]*>/g),
      ([, value]) => value,
    );
    assert.deepEqual(checked, index === refused ? ["refuse"] : []);
  }
}

function checkComparisons(comparison, changes, expected, refused) {
  const addresses = renderNodes([comparison]).match(/<li>.*?<\/li>/gs) ?? [];
  const differences =
    renderNodes(changes.view.body).match(/<li>.*?<\/li>/gs) ?? [];
  assert.equal(addresses.length, 2);
  assert.equal(differences.length, 2);
  assert.deepEqual(
    changes.rows,
    expected.map((row, index) => ({
      ...row,
      index,
      previous: "unanswered",
      current: index === refused ? "refuse" : "unanswered",
      change: index === refused ? "newly-refused" : "unanswered",
    })),
  );

  for (const [index, { server, address, tools }] of expected.entries()) {
    const row = addresses[index];
    const diff = differences[index];
    for (const displayed of [row, diff]) {
      assert.equal(displayed.match(/<h3>(.*?)<\/h3>/)?.[1], server);
    }
    assert.deepEqual(definitions(row), [
      ["Known server", "No local server with this name."],
      ...(address === pin
        ? [
            ["Requested package", `npm:${packageName}`],
            ["Requested version", version],
          ]
        : [["Requested HTTPS address", address]]),
      ["Affected tools", tools.join(", ")],
    ]);
    assert.deepEqual(definitions(diff), [
      ["Exact package version or HTTPS address", address],
      ["Affected tools", tools.join(", ")],
    ]);
    assert.ok(
      row.includes(
        `Current proposed choice: ${index === refused ? "Do not add" : "Unanswered"}.`,
      ),
    );
    assert.ok(
      diff.includes(
        `Previous: unanswered; current: ${changes.rows[index].current}.`,
      ),
    );
  }
}

function checkRemainder(preview, plan, expected, refused) {
  const html = renderNodes(preview.view.body);
  checkFields(html, expected, refused);
  const pending = 1 - refused;
  const itemIndexes = [1, 3];
  assert.equal(preview.excluded.length, 1);
  assert.equal(preview.pending.length, 1);
  assert.equal(preview.excluded[0].reason, "refused");
  assert.equal(preview.pending[0].status, "unanswered");
  assert.deepEqual(preview.pending[0].offer, plan.offers[pending]);
  for (const [heading, index, entry] of [
    ["Excluded tools", refused, preview.excluded[0]],
    ["Waiting for an answer", pending, preview.pending[0]],
  ]) {
    assert.equal(entry.itemIndex, itemIndexes[index]);
    assert.equal(entry.server, expected[index].server);
    assert.deepEqual(entry.tools, expected[index].tools);
    const section = html
      .split(`<h2>${heading}</h2>`)[1]
      ?.split("</section>")[0];
    assert.ok(section, heading);
    assert.deepEqual(section.match(/<strong>.*?<\/strong>/gs), [
      `<strong>${expected[index].server}</strong>`,
    ]);
    assert.deepEqual(codeValues(section), expected[index].tools);
  }
  assert.deepEqual(preview.available, []);
  assert.deepEqual(preview.needsSetup, []);
  assert.equal(preview.emptyRemainder, false);
  assert.deepEqual(
    preview.skills.map(({ itemIndex, name }) => [itemIndex, name]),
    [
      [0, skills[0].name],
      [2, skills[1].name],
    ],
  );
  const remaining = html
    .split("<h2>Skills remaining</h2>")[1]
    ?.split("</section>")[0];
  assert.ok(remaining);
  assert.deepEqual(
    remaining.match(/<strong>.*?<\/strong>/gs),
    skills.map(({ name }) => `<strong>${name}</strong>`),
  );
}

function checkDraft(imported, archiveAddress, refused) {
  const original = structuredClone(imported);
  const { belt } = imported;
  const expected = [
    { server: "catalog", address: pin, tools: ["lookup", "list_books"] },
    {
      server: "archive",
      address: archiveAddress,
      tools: ["read_record", "lookup"],
    },
  ];
  assert.deepEqual(
    imported.rows
      .filter((row) => row.kind === "tool")
      .map(({ server, address, tool }) => [server, address, tool]),
    expected.flatMap(({ server, address, tools }) =>
      tools.map((tool) => [server, address, tool]),
    ),
  );

  const requested = belt.items.filter((item) => item.kind === "tool");
  const known = [];
  const plan = planServerOffers(requested, known);
  const blank = { action: [SERVER_OFFER_REVIEW_ACTION] };
  const values = { ...blank, [serverOfferFieldName(refused)]: ["refuse"] };
  const before = readServerOfferChoices(blank, plan);
  const after = readServerOfferChoices(values, plan);
  assert.equal(before.status, "proposed");
  assert.equal(after.status, "proposed");
  const initial = { plan, choices: before.choices };
  const draft = { plan, choices: after.choices };
  const changes = serverOfferDraftDifferences(initial, draft);
  assert.equal(changes.status, "proposed");
  assert.equal(changes.proposedOnly, true);
  const comparison = serverOfferAddressComparison(
    plan,
    requested,
    known,
    draft.choices,
  );
  checkComparisons(comparison, changes, expected, refused);
  const preview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(preview.status, "proposed");
  assert.equal(preview.proposedOnly, true);
  assert.deepEqual(preview.choices, draft.choices);
  assert.deepEqual(preview.remainder, { ...belt, items: skills });
  checkRemainder(preview, plan, expected, refused);
  assert.deepEqual(imported, original);
  return { initial, draft, changes, expected, values, preview };
}

test("one shared package becomes two addresses and requires a fresh review", async () => {
  const first = await revision("1.0.0", { package: pin });
  const earlier = checkDraft(first, pin, 1);
  const saved = structuredClone(earlier);
  const revised = await revision("1.1.0", { url });
  const current = checkDraft(revised, url, 0);

  const stale = serverOfferDraftDifferences(earlier.draft, current.draft);
  assert.equal(stale.status, "invalid");
  assert.equal(stale.proposedOnly, true);
  assert.match(stale.message, /fresh review/i);
  const fresh = renderNodes(stale.view.body);
  assert.match(fresh, /fresh review/i);
  checkFields(fresh, current.expected, undefined);

  assert.deepEqual(earlier, saved);
  assert.deepEqual(
    serverOfferDraftDifferences(earlier.initial, earlier.draft),
    saved.changes,
  );
  checkFields(renderNodes(earlier.preview.view.body), saved.expected, 1);
});

test("cancelling a refusal of the HTTPS server retires the revised proposal", async () => {
  const revised = await revision("1.1.0", { url });
  const original = structuredClone(revised);
  const { values, preview } = checkDraft(revised, url, 1);
  const loop = createServerOfferReviewLoop({
    initialPreview: revised,
    knownServers: [],
  });
  const submission = { ...values, previewId: [loop.getCurrentPreviewId()] };
  await loop.actions[SERVER_OFFER_REVIEW_ACTION](submission);
  const summary = loop.getSummary();
  assert.equal(summary.proposedOnly, true);
  assert.deepEqual(summary.choices, preview.choices);
  assert.deepEqual(summary.excluded, preview.excluded);
  assert.deepEqual(summary.pendingOffers, preview.pending);
  assert.deepEqual(summary.remainder, preview.remainder);
  for (const flag of [
    "installed",
    "contacted",
    "executed",
    "keysCollected",
    "permissionsGranted",
    "agentSettingsChanged",
  ]) {
    assert.equal(summary[flag], false, flag);
  }

  const cancelled = await loop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  assert.match(cancelled.main, /Import cancelled/);
  assert.doesNotMatch(cancelled.main, /<form|<fieldset/);
  assert.equal(loop.getCurrentPreviewId(), null);
  assert.equal(loop.getSummary(), null);
  await loop.actions[SERVER_OFFER_REVIEW_ACTION](submission);
  assert.equal(loop.getOutcome().status, "cancelled");
  assert.equal(loop.getSummary(), null);
  assert.deepEqual(revised, original);
});
