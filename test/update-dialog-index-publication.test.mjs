import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import {
  readPersonalBeltCandidates,
  refreshLibraryBeltIndex,
} from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import { createUpdateOfferPageLifecycle } from "../packages/picker/src/update-offer-page-lifecycle.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const TASK = "check a website";

function makeSkill(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function savedBeltDoc() {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: [TASK],
    category: "testing-and-quality",
    items: [
      makeSkill("site-check", "skills/site-check", COMMIT_A),
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          { name: "check_links", fingerprint: FP_1 },
          { name: "check_headers", fingerprint: FP_2 },
        ],
      },
    ],
  };
}

function importedControlDoc() {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "0.9.0",
    description: "Imported copy sharing the same belt name.",
    license: "CC-BY-4.0",
    tasks: [TASK],
    category: "testing-and-quality",
    items: [makeSkill("site-check", "skills/site-check", COMMIT_A)],
  };
}

const ADDED_ITEMS = [
  makeSkill("link-audit", "skills/link-audit", COMMIT_B),
  {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [{ name: "check_images", fingerprint: FP_3 }],
  },
];

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function parseEntryBelt(entry) {
  const parsed = readForLibrary(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

function summarizeCandidates(candidates) {
  return [...candidates]
    .map(({ source, entry }) => ({
      id: entry.id,
      source,
      name: entry.name,
      version: entry.version,
      description: entry.description ?? null,
      category: entry.category ?? null,
      tasks: entry.tasks ?? null,
      private: entry.private,
      mayBeSaved: entry.mayBeSaved,
    }))
    .sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : a.source.localeCompare(b.source),
    );
}

async function listLibraryDocs(library) {
  const listing = await library.list();
  assert.deepEqual(listing.unreadable, []);
  return [...listing.entries]
    .map((entry) => ({
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
      text: entry.text,
      belt: parseEntryBelt(entry),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

async function searchSummary(index) {
  const result = await searchBelts({
    needs: [TASK],
    local: async () => readPersonalBeltCandidates(index),
    publicBelts: async () => [],
  });
  return result.matches
    .map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      name: match.candidate.entry.name,
      version: match.candidate.entry.version,
      covers: match.covers,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function updateAction(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name === undefined ? {} : { name: [name] }),
  };
}

async function setupScenario(t, label) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), `update-dialog-index-pub-${label}-`)),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));

  let tick = 0;
  const libraryRoot = join(folder, "library");
  const indexPath = join(folder, "local-index.json");
  const openLibrary = () =>
    openBeltLibrary({
      root: libraryRoot,
      read: readForLibrary,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  const openIndex = () => openLocalIndex(nodeIndexFile(indexPath));

  const library = openLibrary();
  const savedDoc = savedBeltDoc();
  const savedText = JSON.stringify(savedDoc, null, 2);
  const importedDoc = importedControlDoc();
  const importedText = JSON.stringify(importedDoc, null, 2);

  const savedPut = await library.put(savedText, "saved");
  assert.equal(savedPut.status, "stored");
  const importedPut = await library.put(importedText, "imported");
  assert.equal(importedPut.status, "stored");

  const index = await openIndex();
  const beforeRefresh = await refreshLibraryBeltIndex({ library, index });
  assert.equal(beforeRefresh.status, "refreshed");
  assert.deepEqual(beforeRefresh.unreadable, []);

  const beforeDocs = await listLibraryDocs(library);
  const beforeCandidates = summarizeCandidates(beforeRefresh.candidates);
  const beforeSearch = await searchSummary(index);

  const offer = offerBeltUpdate(savedPut.entry, savedDoc, ADDED_ITEMS);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["link-audit", "site-tools/check_images"]);
  assert.equal(offer.nextVersion, "1.3.0");

  return {
    openLibrary,
    openIndex,
    library,
    index,
    savedDoc,
    savedText,
    savedEntry: savedPut.entry,
    importedDoc,
    importedText,
    importedEntry: importedPut.entry,
    offer,
    beforeDocs,
    beforeCandidates,
    beforeSearch,
  };
}

test("update offer lifecycle publishes expected library and local index state", async (t) => {
  await t.test(
    "accept update preserves name and raises version",
    async (st) => {
      const env = await setupScenario(st, "accept");
      const lifecycle = createUpdateOfferPageLifecycle({
        offer: env.offer,
        belt: env.savedDoc,
        library: env.library,
        savePrompt: async () => null,
      });

      const outcomePromise = lifecycle.presentUpdate();
      assert.match(await lifecycle.page(), /update-belt-answer/);

      const updateView = await lifecycle.actions[UPDATE_BELT_ACTION](
        updateAction("update"),
      );
      assert.match(updateView.main, /sample-belt/);
      assert.match(updateView.main, /updated to version 1\.3\.0/i);
      assert.match(
        updateView.announcement,
        /sample-belt.*updated to version 1\.3\.0/i,
      );
      assert.deepEqual(await outcomePromise, {
        status: "updated",
        name: "sample-belt",
        version: "1.3.0",
      });

      const reopenedLibrary = env.openLibrary();
      const afterDocs = await listLibraryDocs(reopenedLibrary);
      assert.equal(afterDocs.length, 2);

      const expectedSavedBelt = {
        ...env.savedDoc,
        version: "1.3.0",
        items: env.offer.items,
      };
      const expectedDocs = [
        {
          id: env.importedEntry.id,
          origin: "imported",
          name: env.importedDoc.name,
          version: env.importedDoc.version,
          text: env.importedText,
          belt: env.importedDoc,
        },
        {
          id: env.savedEntry.id,
          origin: "saved",
          name: "sample-belt",
          version: "1.3.0",
          text: JSON.stringify(expectedSavedBelt, null, 2),
          belt: expectedSavedBelt,
        },
      ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      assert.deepEqual(afterDocs, expectedDocs);

      const refreshed = await refreshLibraryBeltIndex({
        library: reopenedLibrary,
        index: env.index,
      });
      assert.equal(refreshed.status, "refreshed");
      assert.deepEqual(refreshed.unreadable, []);

      const expectedCandidates = env.beforeCandidates.map((entry) =>
        entry.id === env.savedEntry.id ? { ...entry, version: "1.3.0" } : entry,
      );
      assert.deepEqual(
        summarizeCandidates(refreshed.candidates),
        expectedCandidates,
      );
      assert.deepEqual(
        summarizeCandidates(readPersonalBeltCandidates(env.index)),
        expectedCandidates,
      );

      const expectedSearch = env.beforeSearch.map((entry) =>
        entry.id === env.savedEntry.id ? { ...entry, version: "1.3.0" } : entry,
      );
      assert.deepEqual(await searchSummary(env.index), expectedSearch);

      const reopenedIndex = await env.openIndex();
      assert.deepEqual(reopenedIndex.all(), []);
      assert.deepEqual(readPersonalBeltCandidates(reopenedIndex), []);

      const republished = await refreshLibraryBeltIndex({
        library: reopenedLibrary,
        index: reopenedIndex,
      });
      assert.equal(republished.status, "refreshed");
      assert.deepEqual(republished.unreadable, []);
      assert.deepEqual(
        summarizeCandidates(republished.candidates),
        expectedCandidates,
      );
      assert.deepEqual(await searchSummary(reopenedIndex), expectedSearch);
    },
  );

  await t.test(
    "save as new preserves original and control bytes",
    async (st) => {
      const env = await setupScenario(st, "fork");
      const lifecycle = createUpdateOfferPageLifecycle({
        offer: env.offer,
        belt: env.savedDoc,
        library: env.library,
        savePrompt: async () => null,
      });

      const outcomePromise = lifecycle.presentUpdate();
      assert.match(await lifecycle.page(), /update-belt-answer/);

      const saveView = await lifecycle.actions[UPDATE_BELT_ACTION](
        updateAction("save-as-new", "sample-belt-copy"),
      );
      assert.match(saveView.main, /sample-belt-copy/);
      assert.match(saveView.main, /version 1\.0\.0/i);
      assert.match(saveView.announcement, /sample-belt-copy.*version 1\.0\.0/i);
      assert.deepEqual(await outcomePromise, {
        status: "saved",
        name: "sample-belt-copy",
        version: "1.0.0",
      });

      const reopenedLibrary = env.openLibrary();
      const afterDocs = await listLibraryDocs(reopenedLibrary);
      assert.equal(afterDocs.length, 3);

      const forkedDoc = afterDocs.find(
        (doc) => doc.name === "sample-belt-copy",
      );
      assert.ok(forkedDoc);
      assert.notEqual(forkedDoc.id, env.savedEntry.id);
      assert.notEqual(forkedDoc.id, env.importedEntry.id);

      const expectedForkBelt = {
        ...env.savedDoc,
        name: "sample-belt-copy",
        version: "1.0.0",
        items: env.offer.items,
      };
      const expectedDocs = [
        ...env.beforeDocs,
        {
          id: forkedDoc.id,
          origin: "saved",
          name: "sample-belt-copy",
          version: "1.0.0",
          text: JSON.stringify(expectedForkBelt, null, 2),
          belt: expectedForkBelt,
        },
      ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      assert.deepEqual(afterDocs, expectedDocs);

      const savedAfter = afterDocs.find((doc) => doc.id === env.savedEntry.id);
      assert.equal(savedAfter.text, env.savedText);
      const importedAfter = afterDocs.find(
        (doc) => doc.id === env.importedEntry.id,
      );
      assert.equal(importedAfter.text, env.importedText);

      const refreshed = await refreshLibraryBeltIndex({
        library: reopenedLibrary,
        index: env.index,
      });
      assert.equal(refreshed.status, "refreshed");
      assert.deepEqual(refreshed.unreadable, []);

      const expectedCandidates = [
        ...env.beforeCandidates,
        {
          id: forkedDoc.id,
          source: "saved",
          name: "sample-belt-copy",
          version: "1.0.0",
          description: env.savedDoc.description,
          category: { value: "testing-and-quality", origin: "stated" },
          tasks: {
            value: [{ verb: "check", object: "a website" }],
            origin: "stated",
          },
          private: true,
          mayBeSaved: false,
        },
      ].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : a.source.localeCompare(b.source),
      );
      assert.deepEqual(
        summarizeCandidates(refreshed.candidates),
        expectedCandidates,
      );
      assert.deepEqual(
        summarizeCandidates(readPersonalBeltCandidates(env.index)),
        expectedCandidates,
      );

      const expectedSearch = [
        ...env.beforeSearch,
        {
          id: forkedDoc.id,
          source: "saved",
          name: "sample-belt-copy",
          version: "1.0.0",
          covers: true,
        },
      ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      assert.deepEqual(await searchSummary(env.index), expectedSearch);

      const reopenedIndex = await env.openIndex();
      assert.deepEqual(reopenedIndex.all(), []);
      assert.deepEqual(readPersonalBeltCandidates(reopenedIndex), []);

      const republished = await refreshLibraryBeltIndex({
        library: reopenedLibrary,
        index: reopenedIndex,
      });
      assert.equal(republished.status, "refreshed");
      assert.deepEqual(republished.unreadable, []);
      assert.deepEqual(
        summarizeCandidates(republished.candidates),
        expectedCandidates,
      );
      assert.deepEqual(await searchSummary(reopenedIndex), expectedSearch);
    },
  );

  await t.test("cancel changes neither library nor index", async (st) => {
    const env = await setupScenario(st, "cancel");
    const lifecycle = createUpdateOfferPageLifecycle({
      offer: env.offer,
      belt: env.savedDoc,
      library: env.library,
      savePrompt: async () => null,
    });

    const outcomePromise = lifecycle.presentUpdate();
    assert.match(await lifecycle.page(), /update-belt-answer/);

    const cancelView = await lifecycle.actions[UPDATE_BELT_ACTION](
      updateAction("not-now"),
    );
    assert.match(cancelView.main, /nothing was saved/i);
    assert.match(cancelView.announcement, /nothing was saved/i);
    assert.deepEqual(await outcomePromise, { status: "not-saved" });

    const reopenedLibrary = env.openLibrary();
    assert.deepEqual(await listLibraryDocs(reopenedLibrary), env.beforeDocs);

    const refreshed = await refreshLibraryBeltIndex({
      library: reopenedLibrary,
      index: env.index,
    });
    assert.equal(refreshed.status, "refreshed");
    assert.deepEqual(refreshed.unreadable, []);
    assert.deepEqual(
      summarizeCandidates(refreshed.candidates),
      env.beforeCandidates,
    );
    assert.deepEqual(
      summarizeCandidates(readPersonalBeltCandidates(env.index)),
      env.beforeCandidates,
    );
    assert.deepEqual(await searchSummary(env.index), env.beforeSearch);

    const reopenedIndex = await env.openIndex();
    assert.deepEqual(reopenedIndex.all(), []);
    assert.deepEqual(readPersonalBeltCandidates(reopenedIndex), []);

    const republished = await refreshLibraryBeltIndex({
      library: reopenedLibrary,
      index: reopenedIndex,
    });
    assert.equal(republished.status, "refreshed");
    assert.deepEqual(republished.unreadable, []);
    assert.deepEqual(
      summarizeCandidates(republished.candidates),
      env.beforeCandidates,
    );
    assert.deepEqual(await searchSummary(reopenedIndex), env.beforeSearch);
  });
});
