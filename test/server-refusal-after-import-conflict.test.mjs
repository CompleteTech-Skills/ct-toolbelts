import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  buildServerOfferImportCrosswalk,
  serverOfferImportCrosswalkView,
} from "../packages/picker/src/server-offer-import-crosswalk.ts";
import { serverOfferNameConflictReviewView } from "../packages/picker/src/server-offer-name-conflict-review.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_SHARED = `sha256:${"1".repeat(64)}`;
const FP_ORIGINAL = `sha256:${"2".repeat(64)}`;
const FP_CONFLICT = `sha256:${"3".repeat(64)}`;

const ORIGINAL_PACKAGE = "npm:@example-org/site-tools@1.2.3";
const CONFLICT_PACKAGE = "npm:@example-org/site-tools@1.2.4";

function makeBeltYaml({ pkg, exportFingerprint }) {
  return [
    "format_version: 1",
    "name: shared-review-pack",
    "version: 1.2.0",
    "items:",
    "  - kind: skill",
    "    name: docs-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/docs-check",
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    "    server: site-tools",
    `    package: ${pkg}`,
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FP_SHARED}`,
    "      - name: export_report",
    `        fingerprint: ${exportFingerprint}`,
    "",
  ].join("\n");
}

const originalText = makeBeltYaml({
  pkg: ORIGINAL_PACKAGE,
  exportFingerprint: FP_ORIGINAL,
});

const conflictText = makeBeltYaml({
  pkg: CONFLICT_PACKAGE,
  exportFingerprint: FP_CONFLICT,
});

function readPortableOrLocal(value, origin) {
  return readBelt(value, origin === "imported" ? "portable" : "local");
}

async function setupLibrary(t) {
  const created = await mkdtemp(join(tmpdir(), "server-refusal-conflict-"));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = () => new Date("2026-12-30T12:00:00.000Z");
  const library = openBeltLibrary({ root, read: readPortableOrLocal, now });
  const reopen = () =>
    openBeltLibrary({ root, read: readPortableOrLocal, now });
  return { root, library, reopen };
}

async function previewText(text, label) {
  let opens = 0;
  let fetches = 0;
  const preview = await previewImport(
    { kind: "file", path: `memory://${label}` },
    {
      openFile: async () => {
        opens++;
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch: async () => {
        fetches++;
        throw new Error("unexpected fetch");
      },
    },
  );
  assert.equal(preview.status, "preview");
  return {
    preview,
    get opens() {
      return opens;
    },
    get fetches() {
      return fetches;
    },
  };
}

function planForPreview(preview, known) {
  return planServerOffers(
    preview.belt.items
      .filter((item) => item.kind === "tool")
      .map(({ server, package: pkg, url, tools }) => ({
        server,
        package: pkg,
        url,
        tools,
      })),
    known,
  );
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

test("conflict on same name and version keeps separate offers tied to each preview's exact version and rows", async (t) => {
  const { library } = await setupLibrary(t);
  const firstPreview = await previewText(originalText, "original");
  const secondPreview = await previewText(conflictText, "conflict");

  const stored = await storeReviewedImport({
    preview: firstPreview.preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");

  const conflict = await storeReviewedImport({
    preview: secondPreview.preview,
    choice: "save",
    library,
  });
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.entry.id, stored.entry.id);
  assert.equal(conflict.entry.version, "1.2.0");
  assert.equal(conflict.entry.text, originalText);

  const originalPlan = planForPreview(firstPreview.preview, []);
  const conflictPlan = planForPreview(secondPreview.preview, []);

  assert.equal(originalPlan.offers.length, 1);
  assert.equal(conflictPlan.offers.length, 1);
  assert.equal(originalPlan.offers[0].server, "site-tools");
  assert.equal(conflictPlan.offers[0].server, "site-tools");
  assert.deepEqual(originalPlan.offers[0].tools, [
    "check_links",
    "export_report",
  ]);
  assert.deepEqual(conflictPlan.offers[0].tools, [
    "check_links",
    "export_report",
  ]);
  assert.equal(originalPlan.offers[0].version, "1.2.3");
  assert.equal(conflictPlan.offers[0].version, "1.2.4");
  assert.deepEqual(originalPlan.offers[0].command, [
    "npx",
    "--yes",
    "@example-org/site-tools@1.2.3",
  ]);
  assert.deepEqual(conflictPlan.offers[0].command, [
    "npx",
    "--yes",
    "@example-org/site-tools@1.2.4",
  ]);

  const originalCrosswalk = buildServerOfferImportCrosswalk(
    firstPreview.preview,
    originalPlan,
    [],
  );
  const conflictCrosswalk = buildServerOfferImportCrosswalk(
    secondPreview.preview,
    conflictPlan,
    [],
  );

  assert.equal(originalCrosswalk.requiresFreshReview, false);
  assert.equal(conflictCrosswalk.requiresFreshReview, false);
  assert.equal(originalCrosswalk.counts.packageOffers, 2);
  assert.equal(conflictCrosswalk.counts.packageOffers, 2);
  assert.deepEqual(
    originalCrosswalk.toolRows.map((row) => [
      row.tool,
      row.fingerprint,
      row.status.display,
    ]),
    [
      ["check_links", FP_SHARED, ORIGINAL_PACKAGE],
      ["export_report", FP_ORIGINAL, ORIGINAL_PACKAGE],
    ],
  );
  assert.deepEqual(
    conflictCrosswalk.toolRows.map((row) => [
      row.tool,
      row.fingerprint,
      row.status.display,
    ]),
    [
      ["check_links", FP_SHARED, CONFLICT_PACKAGE],
      ["export_report", FP_CONFLICT, CONFLICT_PACKAGE],
    ],
  );

  const originalHtml = renderPage(originalCrosswalk.view);
  const conflictHtml = renderPage(conflictCrosswalk.view);
  assert.ok(originalHtml.includes(ORIGINAL_PACKAGE));
  assert.ok(!originalHtml.includes(CONFLICT_PACKAGE));
  assert.ok(conflictHtml.includes(CONFLICT_PACKAGE));
  assert.ok(!conflictHtml.includes(ORIGINAL_PACKAGE));

  const swappedOriginal = buildServerOfferImportCrosswalk(
    firstPreview.preview,
    conflictPlan,
    [],
  );
  const swappedConflict = buildServerOfferImportCrosswalk(
    secondPreview.preview,
    originalPlan,
    [],
  );
  assert.equal(swappedOriginal.requiresFreshReview, true);
  assert.equal(swappedConflict.requiresFreshReview, true);
  assert.equal(swappedOriginal.counts.inconsistent, 2);
  assert.equal(swappedConflict.counts.inconsistent, 2);
  assert.match(renderPage(swappedOriginal.view), /Fresh review required/);
  assert.match(renderPage(swappedConflict.view), /Fresh review required/);

  assert.equal(firstPreview.fetches, 0);
  assert.equal(secondPreview.fetches, 0);
  assert.equal(firstPreview.opens, 1);
  assert.equal(secondPreview.opens, 1);
});

test("refusing the missing server in each document leaves the unrelated skill available", async () => {
  const firstPreview = await previewText(originalText, "original-refusal");
  const secondPreview = await previewText(conflictText, "conflict-refusal");

  for (const [label, preview, expectedVersion] of [
    ["original", firstPreview.preview, "1.2.3"],
    ["conflict", secondPreview.preview, "1.2.4"],
  ]) {
    const refused = buildServerRefusalRemainder({
      belt: preview.belt,
      known: [],
      answers: { "site-tools": "refuse" },
    });

    assert.equal(refused.proposedOnly, true, label);
    assert.equal(refused.emptyRemainder, false, label);
    assert.deepEqual(refused.preservedSkills, ["docs-check"], label);
    assert.deepEqual(refused.presentServers, [], label);
    assert.deepEqual(
      refused.remainder.items.map((item) =>
        item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
      ),
      ["skill:docs-check"],
      label,
    );
    assert.equal(refused.plan.offers[0].version, expectedVersion, label);
    assert.equal(refused.excluded.length, 1, label);
    assert.equal(refused.excluded[0].server, "site-tools", label);
    assert.equal(refused.excluded[0].reason, "refused", label);
    assert.deepEqual(
      refused.excluded[0].tools,
      ["check_links", "export_report"],
      label,
    );
    assert.deepEqual(refused.pendingOffers, [], label);
    assert.deepEqual(refused.needsSetup, [], label);
  }

  const unanswered = buildServerRefusalRemainder({
    belt: secondPreview.preview.belt,
    known: [],
  });
  assert.deepEqual(unanswered.preservedSkills, ["docs-check"]);
  assert.deepEqual(unanswered.excluded, []);
  assert.equal(unanswered.pendingOffers.length, 1);
  assert.equal(unanswered.pendingOffers[0].status, "unanswered");
  assert.equal(unanswered.pendingOffers[0].offer.version, "1.2.4");

  const markedToAdd = buildServerRefusalRemainder({
    belt: secondPreview.preview.belt,
    known: [],
    answers: { "site-tools": "add" },
  });
  assert.deepEqual(markedToAdd.preservedSkills, ["docs-check"]);
  assert.deepEqual(
    markedToAdd.remainder.items.map((i) => i.kind),
    ["skill"],
  );
  assert.equal(markedToAdd.needsSetup.length, 1);
  assert.equal(markedToAdd.needsSetup[0].installed, false);
  assert.equal(markedToAdd.needsSetup[0].offer.version, "1.2.4");
});

test("when the original server version is known, the conflicting document shows a read-only name conflict", async () => {
  const firstPreview = await previewText(originalText, "original-known");
  const secondPreview = await previewText(conflictText, "conflict-known");
  const known = [{ server: "site-tools", package: ORIGINAL_PACKAGE }];

  const originalRemainder = buildServerRefusalRemainder({
    belt: firstPreview.preview.belt,
    known,
    answers: { "site-tools": "refuse" },
  });
  assert.deepEqual(originalRemainder.preservedSkills, ["docs-check"]);
  assert.deepEqual(originalRemainder.presentServers, [
    {
      itemIndex: 1,
      server: "site-tools",
      tools: ["check_links", "export_report"],
    },
  ]);
  assert.deepEqual(originalRemainder.excluded, []);
  assert.deepEqual(originalRemainder.plan.offers, []);

  const conflictPlan = planForPreview(secondPreview.preview, known);
  assert.deepEqual(conflictPlan.present, []);
  assert.deepEqual(conflictPlan.offers, []);
  assert.deepEqual(conflictPlan.blocked, [
    { server: "site-tools", reason: "name-in-use" },
  ]);

  const conflictRemainder = buildServerRefusalRemainder({
    belt: secondPreview.preview.belt,
    known,
    answers: { "site-tools": "add" },
  });
  assert.deepEqual(conflictRemainder.preservedSkills, ["docs-check"]);
  assert.deepEqual(conflictRemainder.presentServers, []);
  assert.deepEqual(conflictRemainder.needsSetup, []);
  assert.equal(conflictRemainder.excluded.length, 1);
  assert.equal(conflictRemainder.excluded[0].reason, "name-in-use");
  assert.deepEqual(conflictRemainder.excluded[0].tools, [
    "check_links",
    "export_report",
  ]);

  const conflictReview = serverOfferNameConflictReviewView(
    conflictPlan,
    secondPreview.preview.belt,
    known,
  );
  assert.equal(conflictReview.hasConflicts, true);
  assert.equal(conflictReview.conflicts.length, 1);
  assert.equal(
    conflictReview.conflicts[0].conflictKind,
    "package-version-change",
  );
  assert.equal(conflictReview.conflicts[0].readOnly, true);
  assert.equal(conflictReview.conflicts[0].offersReplacement, false);
  assert.equal(conflictReview.conflicts[0].hasSetupChoice, false);
  assert.equal(conflictReview.conflicts[0].proposedOrigin.version, "1.2.4");
  assert.equal(conflictReview.conflicts[0].knownOrigins[0].version, "1.2.3");

  const reviewHtml = renderPage(conflictReview.view);
  const conflictSection = sectionHtml(reviewHtml, "Name-in-use conflicts");
  assert.match(conflictSection, /1\.2\.4/);
  assert.match(conflictSection, /1\.2\.3/);
  assert.match(conflictSection, /no replacement is offered/i);
  assert.doesNotMatch(
    conflictSection,
    /<(form|button|input|select|textarea)\b/i,
  );

  const crosswalk = buildServerOfferImportCrosswalk(
    secondPreview.preview,
    conflictPlan,
    known,
  );
  assert.equal(crosswalk.requiresFreshReview, false);
  assert.equal(crosswalk.counts.skills, 1);
  assert.equal(crosswalk.counts.blocked, 2);
  assert.deepEqual(
    crosswalk.toolRows.map((row) => [
      row.tool,
      row.fingerprint,
      row.status.kind,
      row.status.reason,
    ]),
    [
      ["check_links", FP_SHARED, "blocked", "name-in-use"],
      ["export_report", FP_CONFLICT, "blocked", "name-in-use"],
    ],
  );
});

test("cancelling the conflicting import leaves the original library entry untouched after reopen", async (t) => {
  const { library, reopen } = await setupLibrary(t);
  const firstPreview = await previewText(originalText, "original-cancel");
  const secondPreview = await previewText(conflictText, "conflict-cancel");

  const stored = await storeReviewedImport({
    preview: firstPreview.preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");

  const cancelled = await storeReviewedImport({
    preview: secondPreview.preview,
    choice: "cancel",
    library,
  });
  assert.deepEqual(cancelled, { status: "cancelled" });

  const reopened = reopen();
  const listed = await reopened.list();
  assert.equal(listed.entries.length, 1);
  const persisted = await reopened.get(stored.entry.id);
  assert.deepEqual(persisted, stored.entry);
  assert.ok(persisted.text.includes(ORIGINAL_PACKAGE));
  assert.ok(persisted.text.includes(FP_ORIGINAL));
  assert.ok(!persisted.text.includes(CONFLICT_PACKAGE));
  assert.ok(!persisted.text.includes(FP_CONFLICT));
  assert.equal(firstPreview.fetches, 0);
  assert.equal(secondPreview.fetches, 0);
});

test("presentation views stay read-only and do not mutate inputs", async () => {
  const firstPreview = await previewText(originalText, "original-readonly");
  const secondPreview = await previewText(conflictText, "conflict-readonly");
  const known = [];
  const originalPlan = planForPreview(firstPreview.preview, known);
  const conflictPlan = planForPreview(secondPreview.preview, known);

  const snapshot = structuredClone({
    first: firstPreview.preview,
    second: secondPreview.preview,
    originalPlan,
    conflictPlan,
    known,
  });

  const view = serverOfferImportCrosswalkView(
    secondPreview.preview,
    conflictPlan,
    known,
  );
  const html = renderPage(view);
  assert.doesNotMatch(html, /<(form|button|input|a)\b/i);
  assert.ok(html.includes(CONFLICT_PACKAGE));
  assert.ok(html.includes("docs-check"));

  assert.deepEqual(
    {
      first: firstPreview.preview,
      second: secondPreview.preview,
      originalPlan,
      conflictPlan,
      known,
    },
    snapshot,
  );
});
