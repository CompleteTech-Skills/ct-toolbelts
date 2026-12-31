import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  planServerOffers,
  runServerOffers,
} from "../packages/core/src/missing-server-offer.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const fp = (hex) => `sha256:${hex.repeat(64)}`;

const ALPHA_SERVER = "alpha-tools";
const ALPHA_PACKAGE = "npm:@example-org/alpha-tools@1.2.0";
const BETA_SERVER = "beta-tools";
const BETA_PACKAGE = "npm:@example-org/beta-tools@2.4.0";
const GAMMA_SERVER = "gamma-remote";
const GAMMA_URL = "https://gamma.example.test/mcp";

const BELT_YAML = `format_version: 1
name: server-refusal-reopen
version: 1.3.0
description: Synthetic imported belt verifying server refusal does not alter stored text.
license: CC-BY-4.0
tasks:
  - review server offers across library reopen
category: testing-and-quality
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT}
  - kind: tool
    server: ${ALPHA_SERVER}
    package: ${ALPHA_PACKAGE}
    tools:
      - name: check_status
        fingerprint: ${fp("1")}
      - name: alpha_read
        fingerprint: ${fp("2")}
  - kind: tool
    server: ${BETA_SERVER}
    package: ${BETA_PACKAGE}
    tools:
      - name: check_status
        fingerprint: ${fp("3")}
      - name: beta_run
        fingerprint: ${fp("4")}
  - kind: tool
    server: ${GAMMA_SERVER}
    url: ${GAMMA_URL}
    tools:
      - name: check_status
        fingerprint: ${fp("5")}
      - name: gamma_fetch
        fingerprint: ${fp("6")}
`;

function openLibraryAt(root) {
  return openBeltLibrary({
    root,
    read: (value, origin) =>
      readBelt(value, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function createTempRoot(t) {
  const created = await mkdtemp(join(tmpdir(), "server-refusal-reopen-"));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function previewSyntheticBelt(text = BELT_YAML) {
  const bytes = new TextEncoder().encode(text);
  let opens = 0;
  let fetches = 0;
  const preview = await previewImport(
    { kind: "file", path: "memory://server-refusal-reopen.yaml" },
    {
      openFile: async () => {
        opens += 1;
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      fetch: async () => {
        fetches += 1;
        throw new Error("network fetch must not run for synthetic import");
      },
    },
  );
  assert.equal(preview.status, "preview");
  assert.equal(opens, 1);
  assert.equal(fetches, 0);
  return preview;
}

function formValuesFor(plan, decisions) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    if (decisions[offer.server] !== undefined) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  });
  return values;
}

function toolSummary(belt) {
  return belt.items
    .filter((item) => item.kind === "tool")
    .map((item) => ({
      server: item.server,
      address: item.package ?? item.url,
      tools: item.tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
    }));
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

test("declining a package after storing a reviewed import preserves the stored belt for reopened offers with a different inventory", async (t) => {
  const root = await createTempRoot(t);
  const preview = await previewSyntheticBelt();
  const originalParsed = readBelt(BELT_YAML, "portable");
  assert.equal(originalParsed.ok, true);
  if (!originalParsed.ok) return;

  let library = openLibraryAt(root);
  const saved = await storeReviewedImport({
    preview,
    choice: "save",
    library,
  });
  assert.equal(saved.status, "stored");
  if (saved.status !== "stored") return;
  assert.equal(saved.entry.origin, "imported");
  assert.equal(saved.entry.name, "server-refusal-reopen");
  assert.equal(saved.entry.version, "1.3.0");
  assert.equal(saved.entry.text, BELT_YAML);

  const storedBeltResult = readBelt(saved.entry.text, "portable");
  assert.equal(storedBeltResult.ok, true);
  if (!storedBeltResult.ok) return;
  const storedBelt = storedBeltResult.belt;
  const storedSnapshot = structuredClone(storedBelt);
  const initialTools = storedBelt.items.filter((item) => item.kind === "tool");

  const initialKnown = [{ server: ALPHA_SERVER, package: ALPHA_PACKAGE }];
  const initialPlan = planServerOffers(initialTools, initialKnown);
  assert.deepEqual(initialPlan.present, [ALPHA_SERVER]);
  assert.deepEqual(initialPlan.blocked, []);
  assert.deepEqual(
    initialPlan.offers.map((offer) => offer.server),
    [BETA_SERVER, GAMMA_SERVER],
  );

  // Refusing through runServerOffers never handles keys or saves any server.
  const asked = [];
  const outcomes = await runServerOffers(
    initialPlan.offers.filter((offer) => offer.server === BETA_SERVER),
    {
      ask: async (offer) => {
        asked.push(offer.server);
        return false;
      },
      keyNames: async () => {
        throw new Error("keyNames must not be called for a refused server");
      },
      storeKey: async () => {
        throw new Error("storeKey must not be called for a refused server");
      },
      saveServer: async () => {
        throw new Error("saveServer must not be called for a refused server");
      },
    },
  );
  assert.deepEqual(asked, [BETA_SERVER]);
  assert.deepEqual(outcomes, [{ server: BETA_SERVER, status: "refused" }]);

  const initialValues = formValuesFor(initialPlan, {
    [BETA_SERVER]: "refuse",
  });
  const choiceResult = readServerOfferChoices(initialValues, initialPlan);
  assert.equal(choiceResult.status, "proposed");
  assert.equal(choiceResult.hasRefused, true);
  assert.equal(choiceResult.hasUnanswered, true);

  const previewResult = serverOfferRemainderPreview({
    belt: storedBelt,
    known: initialKnown,
    values: initialValues,
  });
  const directRemainder = buildServerRefusalRemainder({
    belt: storedBelt,
    known: initialKnown,
    answers: new Map([
      [BETA_SERVER, "refuse"],
      [GAMMA_SERVER, "unanswered"],
    ]),
  });

  assert.equal(previewResult.status, "proposed");
  assert.equal(previewResult.proposedOnly, true);
  assert.equal(previewResult.emptyRemainder, false);
  assert.deepEqual(previewResult.remainder, directRemainder.remainder);
  assert.deepEqual(directRemainder.preservedSkills, ["site-check"]);
  assert.deepEqual(previewResult.available, [
    { itemIndex: 1, server: ALPHA_SERVER, tool: "check_status" },
    { itemIndex: 1, server: ALPHA_SERVER, tool: "alpha_read" },
  ]);
  assert.deepEqual(toolSummary(previewResult.remainder), [
    {
      server: ALPHA_SERVER,
      address: ALPHA_PACKAGE,
      tools: [
        { name: "check_status", fingerprint: fp("1") },
        { name: "alpha_read", fingerprint: fp("2") },
      ],
    },
  ]);
  assert.deepEqual(
    previewResult.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: BETA_SERVER,
        reason: "refused",
        tools: ["check_status", "beta_run"],
      },
    ],
  );
  assert.deepEqual(
    previewResult.pending.map(({ server, status, tools }) => ({
      server,
      status,
      tools,
    })),
    [
      {
        server: GAMMA_SERVER,
        status: "unanswered",
        tools: ["check_status", "gamma_fetch"],
      },
    ],
  );

  const html = renderPage(previewResult.view);
  assert.match(sectionHtml(html, "Available tools"), /alpha-tools/);
  assert.match(sectionHtml(html, "Available tools"), /check_status/);
  assert.doesNotMatch(sectionHtml(html, "Available tools"), /beta-tools/);
  assert.match(sectionHtml(html, "Excluded tools"), /beta-tools/);
  assert.match(sectionHtml(html, "Excluded tools"), /check_status/);
  assert.match(sectionHtml(html, "Waiting for an answer"), /gamma-remote/);
  assert.deepEqual(storedBelt, storedSnapshot);

  // Close the library handle reference and reopen a fresh handle on the same directory.
  library = null;
  const reopened = openLibraryAt(root);
  const listing = await reopened.list();
  assert.deepEqual(
    listing.entries.map((entry) => entry.id),
    [saved.entry.id],
  );
  const reopenedEntry = await reopened.get(saved.entry.id);
  assert.ok(reopenedEntry);
  assert.equal(reopenedEntry.text, BELT_YAML);
  assert.deepEqual(reopenedEntry, saved.entry);

  const reopenedParsed = readBelt(reopenedEntry.text, "portable");
  assert.equal(reopenedParsed.ok, true);
  if (!reopenedParsed.ok) return;
  const reopenedBelt = reopenedParsed.belt;
  assert.deepEqual(toolSummary(reopenedBelt), toolSummary(originalParsed.belt));

  // Rebuild offers with a different simulated inventory where only gamma-remote is present.
  const differentKnown = [{ server: GAMMA_SERVER, url: GAMMA_URL }];
  const rebuiltPlan = planServerOffers(
    reopenedBelt.items.filter((item) => item.kind === "tool"),
    differentKnown,
  );
  assert.deepEqual(rebuiltPlan.present, [GAMMA_SERVER]);
  assert.deepEqual(rebuiltPlan.blocked, []);
  assert.deepEqual(rebuiltPlan.offers, [
    {
      server: ALPHA_SERVER,
      tools: ["check_status", "alpha_read"],
      kind: "runs-program",
      package: "@example-org/alpha-tools",
      version: "1.2.0",
      command: ["npx", "--yes", "@example-org/alpha-tools@1.2.0"],
    },
    {
      server: BETA_SERVER,
      tools: ["check_status", "beta_run"],
      kind: "runs-program",
      package: "@example-org/beta-tools",
      version: "2.4.0",
      command: ["npx", "--yes", "@example-org/beta-tools@2.4.0"],
    },
  ]);

  // Verify the rebuilt offer and remainder preview against the original stored text.
  const rebuiltValues = formValuesFor(rebuiltPlan, {
    [ALPHA_SERVER]: "add",
    [BETA_SERVER]: "refuse",
  });
  const rebuiltPreview = serverOfferRemainderPreview({
    belt: reopenedBelt,
    known: differentKnown,
    values: rebuiltValues,
  });
  assert.equal(rebuiltPreview.status, "proposed");
  assert.deepEqual(rebuiltPreview.available, [
    { itemIndex: 3, server: GAMMA_SERVER, tool: "check_status" },
    { itemIndex: 3, server: GAMMA_SERVER, tool: "gamma_fetch" },
  ]);
  assert.deepEqual(
    rebuiltPreview.needsSetup.map(({ server, installed, tools }) => ({
      server,
      installed,
      tools,
    })),
    [
      {
        server: ALPHA_SERVER,
        installed: false,
        tools: ["check_status", "alpha_read"],
      },
    ],
  );
  assert.deepEqual(
    rebuiltPreview.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: BETA_SERVER,
        reason: "refused",
        tools: ["check_status", "beta_run"],
      },
    ],
  );
  assert.deepEqual(toolSummary(rebuiltPreview.remainder), [
    {
      server: GAMMA_SERVER,
      address: GAMMA_URL,
      tools: [
        { name: "check_status", fingerprint: fp("5") },
        { name: "gamma_fetch", fingerprint: fp("6") },
      ],
    },
  ]);
  assert.equal((await reopened.get(saved.entry.id))?.text, BELT_YAML);
});

test("cancelled import and offer reviews write nothing and leave all servers intact after reopen", async (t) => {
  const root = await createTempRoot(t);
  const preview = await previewSyntheticBelt();
  let library = openLibraryAt(root);

  const cancelledImport = await storeReviewedImport({
    preview,
    choice: "cancel",
    library,
  });
  assert.equal(cancelledImport.status, "cancelled");
  assert.deepEqual((await library.list()).entries, []);

  const saved = await storeReviewedImport({
    preview,
    choice: "save",
    library,
  });
  assert.equal(saved.status, "stored");
  if (saved.status !== "stored") return;

  const parsed = readBelt(saved.entry.text, "portable");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const initialKnown = [{ server: ALPHA_SERVER, package: ALPHA_PACKAGE }];
  const plan = planServerOffers(
    parsed.belt.items.filter((item) => item.kind === "tool"),
    initialKnown,
  );
  // Build and discard a refusal preview to represent a cancelled offer review.
  const cancelledOfferPreview = serverOfferRemainderPreview({
    belt: parsed.belt,
    known: initialKnown,
    values: formValuesFor(plan, {
      [BETA_SERVER]: "refuse",
      [GAMMA_SERVER]: "refuse",
    }),
  });
  assert.equal(cancelledOfferPreview.status, "proposed");
  assert.equal(cancelledOfferPreview.excluded.length, 2);

  // Close and reopen, then rebuild offers against an empty inventory.
  library = null;
  const reopened = openLibraryAt(root);
  const reopenedEntry = await reopened.get(saved.entry.id);
  assert.ok(reopenedEntry);
  assert.equal(reopenedEntry.text, BELT_YAML);

  const reopenedParsed = readBelt(reopenedEntry.text, "portable");
  assert.equal(reopenedParsed.ok, true);
  if (!reopenedParsed.ok) return;
  const emptyPlan = planServerOffers(
    reopenedParsed.belt.items.filter((item) => item.kind === "tool"),
    [],
  );
  assert.deepEqual(emptyPlan.present, []);
  assert.deepEqual(emptyPlan.blocked, []);
  assert.deepEqual(emptyPlan.offers, [
    {
      server: ALPHA_SERVER,
      tools: ["check_status", "alpha_read"],
      kind: "runs-program",
      package: "@example-org/alpha-tools",
      version: "1.2.0",
      command: ["npx", "--yes", "@example-org/alpha-tools@1.2.0"],
    },
    {
      server: BETA_SERVER,
      tools: ["check_status", "beta_run"],
      kind: "runs-program",
      package: "@example-org/beta-tools",
      version: "2.4.0",
      command: ["npx", "--yes", "@example-org/beta-tools@2.4.0"],
    },
    {
      server: GAMMA_SERVER,
      tools: ["check_status", "gamma_fetch"],
      kind: "contacts-address",
      url: GAMMA_URL,
      host: "gamma.example.test",
    },
  ]);
});
