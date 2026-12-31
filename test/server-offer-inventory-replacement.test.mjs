import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { serverOfferAddressComparison } from "../packages/picker/src/server-offer-address-comparison.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const catalog = { server: "catalog", package: "npm:@example/catalog@2.0.0" };
const oldCatalog = { server: "catalog", package: "npm:@example/catalog@1.0.0" };
const maps = { server: "maps", url: "https://maps.example.test/v2/mcp" };

function serverItem(origin, ...names) {
  return {
    kind: "tool",
    ...origin,
    tools: names.map((name, index) => ({
      name,
      fingerprint: `sha256:${String(index + 1).repeat(64)}`,
    })),
  };
}

async function importBelt() {
  const fixture = {
    format_version: 1,
    name: "field-notes",
    version: "1.0.0",
    items: [
      serverItem(catalog, "lookup"),
      {
        kind: "skill",
        name: "field-guide",
        repo: "github.com/example/skills",
        path: "skills/field-guide",
        commit: "a".repeat(40),
      },
      serverItem(maps, "lookup", "locate"),
      serverItem(
        { server: "notes", package: "npm:@example/notes@3.1.0" },
        "lookup",
        "annotate",
      ),
      serverItem(
        { server: "weather", url: "https://weather.example.test/api/mcp" },
        "forecast",
      ),
    ],
  };
  const result = await previewImport(
    { kind: "file", path: "field-notes.json" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: Readable.from([Buffer.from(JSON.stringify(fixture))]),
      }),
      fetch: () => assert.fail("A file import must stay offline"),
    },
  );
  assert.equal(result.status, "preview");
  return result.belt;
}

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function review(belt, known, fields = {}) {
  const requested = belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(requested, known);
  const values = { action: [SERVER_OFFER_REVIEW_ACTION], ...fields };
  const preview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(preview.status, "proposed");
  assert.equal(preview.proposedOnly, true);
  assert.deepEqual(preview.needsSetup, []);
  const disclosure = serverOfferAddressComparison(
    plan,
    requested,
    known,
    preview.choices,
  );
  const rows = Object.fromEntries(
    elements([disclosure], "li").map((row) => [
      text(elements([row], "h3")[0]),
      row,
    ]),
  );
  return { plan, rows, preview };
}

function sectionRows(view, heading) {
  const section = elements(view.body, "section").find(
    (node) => text(elements([node], "h2")[0]) === heading,
  );
  assert.ok(section, `Missing section ${heading}`);
  return elements([section], "li").map((row) => [
    text(elements([row], "strong")[0]),
    ...elements([row], "code").map(text),
  ]);
}

function assertForm(view, offers, refusedServer) {
  const [form] = elements(view.body, "form");
  const groups = elements([form], "fieldset");
  assert.deepEqual(
    elements([form], "legend").map(text),
    offers.map(({ server }, i) => `Offer ${i + 1}: ${server}`),
  );
  assert.equal(groups.length, offers.length);
  groups.forEach((group, i) => {
    const offer = offers[i];
    const details =
      offer.kind === "runs-program"
        ? [offer.package, offer.version, ...offer.command]
        : [offer.url, offer.host];
    assert.deepEqual(elements([group], "code").map(text), [
      ...details,
      ...offer.tools,
    ]);
    assert.deepEqual(
      elements([group], "input").map(({ attrs }) => [
        attrs.type,
        attrs.name,
        attrs.value,
        Boolean(attrs.checked),
      ]),
      [
        ["radio", serverOfferFieldName(i), "add", false],
        [
          "radio",
          serverOfferFieldName(i),
          "refuse",
          offer.server === refusedServer,
        ],
      ],
    );
  });
}

const notesOffer = {
  server: "notes",
  kind: "runs-program",
  package: "@example/notes",
  version: "3.1.0",
  command: ["npx", "--yes", "@example/notes@3.1.0"],
  tools: ["lookup", "annotate"],
};
const weatherOffer = {
  server: "weather",
  kind: "contacts-address",
  url: "https://weather.example.test/api/mcp",
  host: "weather.example.test",
  tools: ["forecast"],
};

test("replacing a conflicting version and adding an HTTPS match shrinks the same import's review", async () => {
  const belt = await importBelt();
  const initial = [oldCatalog];
  const updated = [maps, catalog];
  const original = structuredClone({ belt, initial, updated });
  const before = review(belt, initial);
  const after = review(belt, updated);

  const mapsOffer = {
    ...maps,
    kind: "contacts-address",
    host: "maps.example.test",
    tools: ["lookup", "locate"],
  };
  assert.deepEqual(before.plan, {
    present: [],
    blocked: [{ server: "catalog", reason: "name-in-use" }],
    offers: [mapsOffer, notesOffer, weatherOffer],
  });
  assert.deepEqual(after.plan, {
    present: ["catalog", "maps"],
    blocked: [],
    offers: [notesOffer, weatherOffer],
  });

  assert.match(text(before.rows.catalog), /Blocked:.*different address/);
  assert.deepEqual(elements([before.rows.catalog], "dd").map(text), [
    "npm:@example/catalog",
    "1.0.0",
    "npm:@example/catalog",
    "2.0.0",
    "lookup",
  ]);
  assert.deepEqual(elements([after.rows.catalog], "dd").map(text), [
    "npm:@example/catalog",
    "2.0.0",
    "npm:@example/catalog",
    "2.0.0",
    "lookup",
  ]);
  assert.match(text(before.rows.maps), /offered separately/);
  assert.deepEqual(elements([before.rows.maps], "code").map(text), [maps.url]);
  assert.deepEqual(elements([after.rows.maps], "code").map(text), [
    maps.url,
    maps.url,
  ]);
  for (const row of [after.rows.catalog, after.rows.maps]) {
    assert.match(text(row), /Exact address match/);
    assert.doesNotMatch(text(row), /Current proposed choice/);
  }
  assert.deepEqual(after.rows.notes, before.rows.notes);
  assert.deepEqual(after.rows.weather, before.rows.weather);
  assert.deepEqual(elements([after.rows.notes], "code").map(text), [
    "npm:@example/notes",
    "3.1.0",
  ]);
  assert.deepEqual(elements([after.rows.weather], "code").map(text), [
    weatherOffer.url,
  ]);

  const [local, skill, remote] = belt.items;
  assert.deepEqual(before.preview.remainder.items, [skill]);
  assert.deepEqual(before.preview.available, []);
  assert.deepEqual(
    before.preview.excluded.map(({ server, reason, tools }) => [
      server,
      reason,
      tools,
    ]),
    [["catalog", "name-in-use", ["lookup"]]],
  );
  assert.deepEqual(after.preview.remainder.items, [local, skill, remote]);
  assert.deepEqual(after.preview.excluded, []);
  for (const { plan, preview } of [before, after]) {
    const details = serverOfferDetailsView(plan);
    assertForm(details, plan.offers);
    assert.deepEqual(
      sectionRows(details, "Already present"),
      plan.present.map((server) => [server]),
    );
    assert.deepEqual(
      sectionRows(details, "Blocked servers"),
      plan.blocked.map(({ server }) => [server]),
    );
    assert.deepEqual(
      sectionRows(preview.view, "Waiting for an answer"),
      plan.offers.map(({ server, tools }) => [server, ...tools]),
    );
    assertForm(preview.view, plan.offers);
    assert.deepEqual(
      preview.pending.map((entry) => entry.offer),
      plan.offers,
    );
  }
  assert.deepEqual({ belt, initial, updated }, original);
});

test("declining the renumbered package offer excludes only its tools, even with shared names", async () => {
  const belt = await importBelt();
  const known = [maps, catalog];
  const original = structuredClone({ belt, known });
  const before = review(belt, [oldCatalog], {
    [serverOfferFieldName(0)]: ["refuse"],
  });
  assert.match(text(before.rows.maps), /Do not add/);

  const refreshed = review(belt, known);
  // The first radio group now belongs to notes. The old refusal must not preselect it.
  assertForm(
    serverOfferDetailsView(refreshed.plan, { choices: before.preview.choices }),
    [notesOffer, weatherOffer],
  );
  const { preview, rows } = review(belt, known, {
    [serverOfferFieldName(0)]: ["refuse"],
  });
  assertForm(preview.view, [notesOffer, weatherOffer], "notes");
  assert.deepEqual(sectionRows(preview.view, "Available tools"), [
    ["catalog", "lookup"],
    ["maps", "lookup"],
    ["maps", "locate"],
  ]);
  assert.deepEqual(sectionRows(preview.view, "Excluded tools"), [
    ["notes", "lookup", "annotate"],
  ]);
  assert.deepEqual(sectionRows(preview.view, "Waiting for an answer"), [
    ["weather", "forecast"],
  ]);
  assert.match(text(rows.notes), /Do not add/);
  assert.match(text(rows.weather), /Unanswered/);
  assert.deepEqual(
    preview.choices.map(({ server, decision }) => [server, decision]),
    [
      ["notes", "refuse"],
      ["weather", "unanswered"],
    ],
  );
  assert.deepEqual(
    preview.excluded.map(({ itemIndex, server, reason, tools }) => [
      itemIndex,
      server,
      reason,
      tools,
    ]),
    [[3, "notes", "refused", ["lookup", "annotate"]]],
  );
  assert.deepEqual(
    preview.pending.map((entry) => entry.offer),
    [weatherOffer],
  );
  assert.deepEqual(preview.available, [
    { itemIndex: 0, server: "catalog", tool: "lookup" },
    { itemIndex: 2, server: "maps", tool: "lookup" },
    { itemIndex: 2, server: "maps", tool: "locate" },
  ]);
  assert.deepEqual(preview.remainder, refreshed.preview.remainder);
  assert.deepEqual(preview.remainder.items, belt.items.slice(0, 3));
  assert.deepEqual({ belt, known }, original);
});

test("losing a package match while gaining a URL match keeps a conflict distinct from a refusal", async () => {
  const belt = await importBelt();
  const before = review(belt, [catalog]);
  const after = review(belt, [oldCatalog, maps], {
    [serverOfferFieldName(1)]: ["refuse"],
  });
  assert.deepEqual(before.plan.present, ["catalog"]);
  assert.deepEqual(after.plan.present, ["maps"]);
  assert.deepEqual(after.plan.blocked, [
    { server: "catalog", reason: "name-in-use" },
  ]);
  assert.match(text(before.rows.catalog), /Exact address match/);
  assert.match(text(after.rows.catalog), /Blocked:.*different address/);
  assert.match(text(after.rows.maps), /Exact address match/);
  assertForm(after.preview.view, [notesOffer, weatherOffer], "weather");
  assert.deepEqual(
    after.preview.excluded.map(({ server, reason, tools }) => [
      server,
      reason,
      tools,
    ]),
    [
      ["catalog", "name-in-use", ["lookup"]],
      ["weather", "refused", ["forecast"]],
    ],
  );
  assert.deepEqual(
    after.preview.pending.map((entry) => entry.offer),
    [notesOffer],
  );
  const [local, skill, remote] = belt.items;
  assert.deepEqual(before.preview.remainder.items, [local, skill]);
  assert.deepEqual(after.preview.remainder.items, [skill, remote]);
});
