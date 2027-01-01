import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const NOW = new Date("2026-12-30T12:00:00.000Z");
const NEEDS = ["check website links", "audit accessibility"];
const MISSING_NEED = "audit accessibility";
const SHARED_NAME = "site-audit";
const PARTIAL_NAME = "site-links-only";

const COMMITS = {
  saved: "111111111111111111111111111111111111111a",
  imported: "222222222222222222222222222222222222222b",
  public: "333333333333333333333333333333333333333c",
  partial: "444444444444444444444444444444444444444d",
  tieAlpha: "555555555555555555555555555555555555555e",
  tieBeta: "666666666666666666666666666666666666666f",
};

const FINGERPRINTS = {
  saved: `sha256:${"1".repeat(64)}`,
  imported: `sha256:${"2".repeat(64)}`,
  public: `sha256:${"3".repeat(64)}`,
  partial: `sha256:${"4".repeat(64)}`,
  tieAlpha: `sha256:${"5".repeat(64)}`,
  tieBeta: `sha256:${"6".repeat(64)}`,
};

function localId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function beltYaml({
  name,
  description,
  tasks,
  skillName,
  commit,
  serverName,
  fingerprint,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${skillName}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${serverName}`,
    `    package: npm:@example-org/${serverName}@1.2.3`,
    "    tools:",
    "      - name: run_audit",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function buildPublicListText(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built.text;
}

function cachedSnapshotText(listText) {
  const entries = parsePublicBeltList(listText);
  return JSON.stringify({
    format: 2,
    url: INDEX_URL,
    fetchedAt: NOW.toISOString(),
    text: JSON.stringify(entries),
    leftOut: 0,
    skipped: 0,
  });
}

function makePublicCache(initialListText) {
  let raw = cachedSnapshotText(initialListText);
  let fetchCalls = 0;
  const open = () =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file: {
        async read() {
          return raw;
        },
        async replace(next) {
          raw = next;
        },
      },
      now: () => NOW,
      keepMs: 60_000,
      parse: parsePublicBeltList,
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("network access is forbidden in offline fallback test");
      },
    });
  let publicIndex = open();
  return {
    getIndex() {
      return publicIndex;
    },
    setList(nextListText) {
      raw = cachedSnapshotText(nextListText);
      publicIndex = open();
    },
    getFetchCalls() {
      return fetchCalls;
    },
  };
}

function createLibrary(root) {
  return openBeltLibrary({
    root,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
}

function itemSummary(belt) {
  return belt.items.map((item) =>
    item.kind === "skill"
      ? { kind: item.kind, name: item.name, commit: item.commit }
      : {
          kind: item.kind,
          server: item.server,
          fingerprint: item.tools[0].fingerprint,
        },
  );
}

function assertWinnerItems(resolved, expected) {
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.refreshRequired, false);
  assert.equal(resolved.source, expected.source);
  assert.equal(resolved.name, expected.name);
  assert.deepEqual(itemSummary(resolved.belt), [
    { kind: "skill", name: expected.skillName, commit: expected.commit },
    {
      kind: "tool",
      server: expected.serverName,
      fingerprint: expected.fingerprint,
    },
  ]);
}

async function discoverAndCrossCheckRank({
  needs,
  library,
  publicIndex,
  listText,
}) {
  const discovery = await discoverBelts({ needs, library, publicIndex });
  const localSnapshot = await readLibrarySearchSnapshot(library);
  const publicCandidates = parsePublicBeltList(listText).map((entry) => ({
    source: "public",
    entry,
  }));
  const directRanked = rankBelts(needs, [
    ...localSnapshot.candidates,
    ...publicCandidates,
  ]);
  assert.deepEqual(
    discovery.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.name,
      m.candidate.entry.id,
      m.covers,
      m.matched,
      m.missing,
    ]),
    directRanked.map((m) => [
      m.candidate.source,
      m.candidate.entry.name,
      m.candidate.entry.id,
      m.covers,
      m.matched,
      m.missing,
    ]),
  );
  return discovery;
}

test("belt fallback origin ladder stays deterministic as matches disappear", async (t) => {
  await t.test(
    "walks saved -> imported -> public -> partial -> single-items and restores deterministically",
    async (t2) => {
      const tempRoot = await realpath(
        await mkdtemp(path.join(tmpdir(), "ct-fallback-ladder-")),
      );
      t2.after(() => rm(tempRoot, { recursive: true, force: true }));

      const specs = {
        saved: {
          source: "saved",
          name: SHARED_NAME,
          description: "Saved complete belt.",
          tasks: NEEDS,
          skillName: "saved-audit-skill",
          commit: COMMITS.saved,
          serverName: "saved-audit-tools",
          fingerprint: FINGERPRINTS.saved,
        },
        imported: {
          source: "imported",
          name: SHARED_NAME,
          description: "Imported complete belt.",
          tasks: NEEDS,
          skillName: "imported-audit-skill",
          commit: COMMITS.imported,
          serverName: "imported-audit-tools",
          fingerprint: FINGERPRINTS.imported,
        },
        public: {
          source: "public",
          name: SHARED_NAME,
          description: "Public complete belt.",
          tasks: NEEDS,
          skillName: "public-audit-skill",
          commit: COMMITS.public,
          serverName: "public-audit-tools",
          fingerprint: FINGERPRINTS.public,
        },
        partial: {
          source: "public",
          name: PARTIAL_NAME,
          description: "Partial link check belt.",
          tasks: ["check website links"],
          skillName: "partial-links-skill",
          commit: COMMITS.partial,
          serverName: "partial-links-tools",
          fingerprint: FINGERPRINTS.partial,
        },
      };

      const savedYaml = beltYaml(specs.saved);
      const importedYaml = beltYaml(specs.imported);
      const publicCompleteFile = {
        name: `${SHARED_NAME}.yaml`,
        text: beltYaml(specs.public),
      };
      const publicPartialFile = {
        name: `${PARTIAL_NAME}.yaml`,
        text: beltYaml(specs.partial),
      };

      const fullPublicList = buildPublicListText([
        publicCompleteFile,
        publicPartialFile,
      ]);
      const partialOnlyPublicList = buildPublicListText([publicPartialFile]);
      const emptyPublicList = buildPublicListText([]);

      const library = createLibrary(tempRoot);
      const putSaved = await library.put(savedYaml, "saved");
      assert.equal(putSaved.status, "stored");
      const putImported = await library.put(importedYaml, "imported");
      assert.equal(putImported.status, "stored");

      const cache = makePublicCache(fullPublicList);

      const snapshotRun = async (listText) => {
        const discovery = await discoverAndCrossCheckRank({
          needs: NEEDS,
          library,
          publicIndex: cache.getIndex(),
          listText,
        });
        assert.equal(discovery.publicData.status, "saved");
        assert.equal(cache.getFetchCalls(), 0);
        const listing = await library.list();
        const winner = discovery.matches[0];
        const resolved = winner
          ? resolveBeltMatch({
              match: winner,
              libraryEntries: listing.entries,
              publicList: listText,
            })
          : undefined;
        return { discovery, listing, resolved };
      };

      // Step 0: All three complete belts share a name; saved wins.
      const baseline = await snapshotRun(fullPublicList);
      assert.equal(baseline.discovery.next, "offer-belt");
      assert.deepEqual(
        baseline.discovery.matches.map((m) => [
          m.candidate.source,
          m.candidate.entry.name,
          m.covers,
        ]),
        [
          ["saved", SHARED_NAME, true],
          ["imported", SHARED_NAME, true],
          ["public", SHARED_NAME, true],
          ["public", PARTIAL_NAME, false],
        ],
      );
      assertWinnerItems(baseline.resolved, specs.saved);

      // Step 1: Remove winning personal entry (saved); imported wins.
      await rm(path.join(tempRoot, `${localId("saved", SHARED_NAME)}.json`));
      const afterSavedRemoved = await snapshotRun(fullPublicList);
      assert.equal(afterSavedRemoved.discovery.next, "offer-belt");
      assert.deepEqual(
        afterSavedRemoved.discovery.matches.map((m) => [
          m.candidate.source,
          m.candidate.entry.name,
          m.covers,
        ]),
        [
          ["imported", SHARED_NAME, true],
          ["public", SHARED_NAME, true],
          ["public", PARTIAL_NAME, false],
        ],
      );
      assertWinnerItems(afterSavedRemoved.resolved, specs.imported);
      const staleSaved = resolveBeltMatch({
        match: baseline.discovery.matches[0],
        libraryEntries: afterSavedRemoved.listing.entries,
        publicList: fullPublicList,
      });
      assert.equal(staleSaved.status, "refresh-required");
      assert.equal(staleSaved.reason, "missing");

      // Step 2: Remove remaining personal match (imported); public wins.
      await rm(path.join(tempRoot, `${localId("imported", SHARED_NAME)}.json`));
      const afterImportedRemoved = await snapshotRun(fullPublicList);
      assert.equal(afterImportedRemoved.discovery.next, "offer-belt");
      assert.deepEqual(
        afterImportedRemoved.discovery.matches.map((m) => [
          m.candidate.source,
          m.candidate.entry.name,
          m.covers,
        ]),
        [
          ["public", SHARED_NAME, true],
          ["public", PARTIAL_NAME, false],
        ],
      );
      assertWinnerItems(afterImportedRemoved.resolved, specs.public);
      const staleImported = resolveBeltMatch({
        match: afterSavedRemoved.discovery.matches[0],
        libraryEntries: afterImportedRemoved.listing.entries,
        publicList: fullPublicList,
      });
      assert.equal(staleImported.status, "refresh-required");
      assert.equal(staleImported.reason, "missing");

      // Step 3: Remove public complete match; partial match remains and names missing needs.
      cache.setList(partialOnlyPublicList);
      const afterPublicCompleteRemoved = await snapshotRun(
        partialOnlyPublicList,
      );
      assert.equal(afterPublicCompleteRemoved.discovery.next, "offer-partial");
      assert.equal(afterPublicCompleteRemoved.discovery.matches.length, 1);
      const partialMatch = afterPublicCompleteRemoved.discovery.matches[0];
      assert.equal(partialMatch.covers, false);
      assert.deepEqual(partialMatch.missing, [MISSING_NEED]);
      assert.match(
        afterPublicCompleteRemoved.discovery.message,
        new RegExp(PARTIAL_NAME),
      );
      assert.match(
        afterPublicCompleteRemoved.discovery.message,
        new RegExp(MISSING_NEED),
      );
      assertWinnerItems(afterPublicCompleteRemoved.resolved, specs.partial);
      const stalePublic = resolveBeltMatch({
        match: afterImportedRemoved.discovery.matches[0],
        libraryEntries: afterImportedRemoved.listing.entries,
        publicList: partialOnlyPublicList,
      });
      assert.equal(stalePublic.status, "refresh-required");
      assert.equal(stalePublic.reason, "missing");

      // Step 4: Remove partial match; exhausted coverage allows individual search.
      cache.setList(emptyPublicList);
      const exhausted = await snapshotRun(emptyPublicList);
      assert.equal(exhausted.discovery.matches.length, 0);
      assert.equal(exhausted.discovery.next, "single-items");
      assert.match(exhausted.discovery.message, /Single items come next\./);
      assert.equal(exhausted.resolved, undefined);

      // Step 5: Restore original snapshot and verify deterministic results.
      assert.equal((await library.put(savedYaml, "saved")).status, "stored");
      assert.equal(
        (await library.put(importedYaml, "imported")).status,
        "stored",
      );
      cache.setList(fullPublicList);
      const restored = await snapshotRun(fullPublicList);
      assert.deepEqual(restored.discovery, baseline.discovery);
      assert.deepEqual(restored.resolved, baseline.resolved);
      assert.equal(cache.getFetchCalls(), 0);
    },
  );

  await t.test(
    "respects existing deterministic ties among personal entries",
    async (t2) => {
      const tempRoot = await realpath(
        await mkdtemp(path.join(tmpdir(), "ct-fallback-ties-")),
      );
      t2.after(() => rm(tempRoot, { recursive: true, force: true }));

      const tieAlpha = {
        source: "saved",
        name: "alpha-audit",
        description: "First tied saved belt.",
        tasks: NEEDS,
        skillName: "alpha-skill",
        commit: COMMITS.tieAlpha,
        serverName: "alpha-tools",
        fingerprint: FINGERPRINTS.tieAlpha,
      };
      const tieBeta = {
        source: "saved",
        name: "beta-audit",
        description: "Second tied saved belt.",
        tasks: NEEDS,
        skillName: "beta-skill",
        commit: COMMITS.tieBeta,
        serverName: "beta-tools",
        fingerprint: FINGERPRINTS.tieBeta,
      };
      const importedSameJob = {
        source: "imported",
        name: "alpha-audit",
        description: "Imported belt sharing name with alpha.",
        tasks: NEEDS,
        skillName: "imported-alpha-skill",
        commit: COMMITS.imported,
        serverName: "imported-alpha-tools",
        fingerprint: FINGERPRINTS.imported,
      };

      const library = createLibrary(tempRoot);
      // Insert in reverse alphabetical order to confirm ordering does not depend on write order.
      assert.equal(
        (await library.put(beltYaml(tieBeta), "saved")).status,
        "stored",
      );
      assert.equal(
        (await library.put(beltYaml(tieAlpha), "saved")).status,
        "stored",
      );
      assert.equal(
        (await library.put(beltYaml(importedSameJob), "imported")).status,
        "stored",
      );

      const emptyPublicList = buildPublicListText([]);
      const cache = makePublicCache(emptyPublicList);

      const first = await discoverAndCrossCheckRank({
        needs: NEEDS,
        library,
        publicIndex: cache.getIndex(),
        listText: emptyPublicList,
      });
      assert.equal(first.next, "offer-belt");
      assert.deepEqual(
        first.matches.map((m) => [m.candidate.source, m.candidate.entry.name]),
        [
          ["saved", "alpha-audit"],
          ["saved", "beta-audit"],
          ["imported", "alpha-audit"],
        ],
      );
      assertWinnerItems(
        resolveBeltMatch({
          match: first.matches[0],
          libraryEntries: (await library.list()).entries,
          publicList: emptyPublicList,
        }),
        tieAlpha,
      );

      // Remove alpha-audit (saved); beta-audit (saved) remains ahead of imported alpha-audit.
      await rm(path.join(tempRoot, `${localId("saved", "alpha-audit")}.json`));
      const second = await discoverAndCrossCheckRank({
        needs: NEEDS,
        library,
        publicIndex: cache.getIndex(),
        listText: emptyPublicList,
      });
      assert.deepEqual(
        second.matches.map((m) => [m.candidate.source, m.candidate.entry.name]),
        [
          ["saved", "beta-audit"],
          ["imported", "alpha-audit"],
        ],
      );
      assertWinnerItems(
        resolveBeltMatch({
          match: second.matches[0],
          libraryEntries: (await library.list()).entries,
          publicList: emptyPublicList,
        }),
        tieBeta,
      );

      // Remove beta-audit (saved); imported alpha-audit wins.
      await rm(path.join(tempRoot, `${localId("saved", "beta-audit")}.json`));
      const third = await discoverAndCrossCheckRank({
        needs: NEEDS,
        library,
        publicIndex: cache.getIndex(),
        listText: emptyPublicList,
      });
      assert.deepEqual(
        third.matches.map((m) => [m.candidate.source, m.candidate.entry.name]),
        [["imported", "alpha-audit"]],
      );
      assertWinnerItems(
        resolveBeltMatch({
          match: third.matches[0],
          libraryEntries: (await library.list()).entries,
          publicList: emptyPublicList,
        }),
        importedSameJob,
      );
      assert.equal(cache.getFetchCalls(), 0);
    },
  );
});
