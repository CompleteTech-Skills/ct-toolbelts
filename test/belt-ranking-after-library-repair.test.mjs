import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const NOW = new Date("2026-12-30T12:00:00.000Z");
const NEEDS = ["check website links", "audit accessibility"];
const COVERED_PARTIAL_NEED = "check website links";
const MISSING_NEED = "audit accessibility";

const SAVED_FULL_NAME = "saved-site-audit";
const IMPORTED_PARTIAL_NAME = "imported-links-only";
const PUBLIC_FULL_NAME = "public-site-audit";

const COMMITS = {
  saved: "111111111111111111111111111111111111111a",
  imported: "222222222222222222222222222222222222222b",
  public: "333333333333333333333333333333333333333c",
};

const FINGERPRINTS = {
  saved: `sha256:${"1".repeat(64)}`,
  imported: `sha256:${"2".repeat(64)}`,
  public: `sha256:${"3".repeat(64)}`,
};

function localId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function beltYaml({ name, description, tasks, commit, fingerprint }) {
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
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${name}-tools`,
    `    package: npm:@example-org/${name}-tools@1.2.3`,
    "    tools:",
    "      - name: run_check",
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

function makeOfflinePublicIndex(initialSnapshotText) {
  let raw = initialSnapshotText;
  let fetchCalls = 0;
  let replaceCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: {
      async read() {
        return raw;
      },
      async replace(next) {
        replaceCalls += 1;
        raw = next;
      },
    },
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("network access is forbidden in offline discovery test");
    },
  });
  return {
    publicIndex,
    getSnapshot() {
      return raw;
    },
    getFetchCalls() {
      return fetchCalls;
    },
    getReplaceCalls() {
      return replaceCalls;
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

function summarizeMatches(result) {
  return result.matches.map((match) => ({
    source: match.candidate.source,
    name: match.candidate.entry.name,
    covers: match.covers,
    matched: match.matched,
    missing: match.missing,
  }));
}

async function seedFixture(tempRoot) {
  const savedYaml = beltYaml({
    name: SAVED_FULL_NAME,
    description: "Saved belt covering every job need.",
    tasks: NEEDS,
    commit: COMMITS.saved,
    fingerprint: FINGERPRINTS.saved,
  });
  const importedYaml = beltYaml({
    name: IMPORTED_PARTIAL_NAME,
    description: "Imported belt covering only link checks.",
    tasks: [COVERED_PARTIAL_NEED],
    commit: COMMITS.imported,
    fingerprint: FINGERPRINTS.imported,
  });
  const publicYaml = beltYaml({
    name: PUBLIC_FULL_NAME,
    description: "Public belt covering every job need.",
    tasks: NEEDS,
    commit: COMMITS.public,
    fingerprint: FINGERPRINTS.public,
  });

  const library = createLibrary(tempRoot);
  assert.equal((await library.put(savedYaml, "saved")).status, "stored");
  assert.equal((await library.put(importedYaml, "imported")).status, "stored");

  const savedFileName = `${localId("saved", SAVED_FULL_NAME)}.json`;
  const savedFilePath = path.join(tempRoot, savedFileName);
  const savedOriginalBytes = await readFile(savedFilePath, "utf8");

  const publicListText = buildPublicListText([
    { name: `${PUBLIC_FULL_NAME}.yaml`, text: publicYaml },
  ]);
  const initialSnapshot = cachedSnapshotText(publicListText);
  const publicCache = makeOfflinePublicIndex(initialSnapshot);

  return {
    savedFileName,
    savedFilePath,
    savedOriginalBytes,
    initialSnapshot,
    publicCache,
  };
}

test("belt ranking recovers personal precedence after a saved library entry is repaired", async (t) => {
  await t.test(
    "falls back to cached public full match while saved entry is corrupt JSON, explains gaps without cache, and restores precedence",
    async (t2) => {
      const tempRoot = await realpath(
        await mkdtemp(path.join(tmpdir(), "ct-ranking-repair-json-")),
      );
      t2.after(() => rm(tempRoot, { recursive: true, force: true }));

      const fixture = await seedFixture(tempRoot);
      const { publicIndex } = fixture.publicCache;

      // Baseline: saved full match wins ahead of public full match and imported partial match.
      const baseline = await discoverBelts({
        needs: NEEDS,
        library: createLibrary(tempRoot),
        publicIndex,
      });
      assert.equal(baseline.next, "offer-belt");
      assert.equal(baseline.publicUnavailable, false);
      assert.deepEqual(baseline.publicData, {
        status: "saved",
        fetchedAt: NOW.toISOString(),
        skipped: 0,
        entryCount: 1,
      });
      assert.deepEqual(baseline.unreadable, []);
      assert.deepEqual(summarizeMatches(baseline), [
        {
          source: "saved",
          name: SAVED_FULL_NAME,
          covers: true,
          matched: NEEDS,
          missing: [],
        },
        {
          source: "public",
          name: PUBLIC_FULL_NAME,
          covers: true,
          matched: NEEDS,
          missing: [],
        },
        {
          source: "imported",
          name: IMPORTED_PARTIAL_NAME,
          covers: false,
          matched: [COVERED_PARTIAL_NEED],
          missing: [MISSING_NEED],
        },
      ]);

      // Temporarily corrupt the saved full match on disk.
      await writeFile(fixture.savedFilePath, "{not valid json", "utf8");

      const degraded = await discoverBelts({
        needs: NEEDS,
        library: createLibrary(tempRoot),
        publicIndex,
      });
      assert.equal(degraded.next, "offer-belt");
      assert.equal(degraded.publicUnavailable, false);
      assert.deepEqual(degraded.publicData, {
        status: "saved",
        fetchedAt: NOW.toISOString(),
        skipped: 0,
        entryCount: 1,
      });
      assert.deepEqual(degraded.unreadable, [
        { kind: "library", name: fixture.savedFileName },
      ]);
      assert.deepEqual(summarizeMatches(degraded), [
        {
          source: "public",
          name: PUBLIC_FULL_NAME,
          covers: true,
          matched: NEEDS,
          missing: [],
        },
        {
          source: "imported",
          name: IMPORTED_PARTIAL_NAME,
          covers: false,
          matched: [COVERED_PARTIAL_NEED],
          missing: [MISSING_NEED],
        },
      ]);

      // Offline run with no cached public list: partial imported offer explains its gaps.
      const withoutCache = await discoverBelts({
        needs: NEEDS,
        library: createLibrary(tempRoot),
      });
      assert.equal(withoutCache.next, "offer-partial");
      assert.equal(withoutCache.publicUnavailable, true);
      assert.equal(withoutCache.publicData.status, "unavailable");
      assert.deepEqual(withoutCache.unreadable, [
        { kind: "library", name: fixture.savedFileName },
      ]);
      assert.deepEqual(summarizeMatches(withoutCache), [
        {
          source: "imported",
          name: IMPORTED_PARTIAL_NAME,
          covers: false,
          matched: [COVERED_PARTIAL_NEED],
          missing: [MISSING_NEED],
        },
      ]);
      assert.match(withoutCache.message, new RegExp(IMPORTED_PARTIAL_NAME));
      assert.match(withoutCache.message, new RegExp(MISSING_NEED));
      assert.match(withoutCache.message, /Public belts are unavailable\./);

      // Offline run with an empty public cache and failing network keeps the same partial offer and gaps.
      const emptyPublicCache = makeOfflinePublicIndex(undefined);
      const offlineFailed = await discoverBelts({
        needs: NEEDS,
        library: createLibrary(tempRoot),
        publicIndex: emptyPublicCache.publicIndex,
      });
      assert.equal(offlineFailed.next, "offer-partial");
      assert.equal(offlineFailed.publicUnavailable, true);
      assert.equal(offlineFailed.publicData.status, "unavailable");
      assert.match(
        offlineFailed.publicData.reason,
        /network access is forbidden/,
      );
      assert.deepEqual(offlineFailed.unreadable, [
        { kind: "library", name: fixture.savedFileName },
      ]);
      assert.deepEqual(summarizeMatches(offlineFailed), [
        {
          source: "imported",
          name: IMPORTED_PARTIAL_NAME,
          covers: false,
          matched: [COVERED_PARTIAL_NEED],
          missing: [MISSING_NEED],
        },
      ]);
      assert.match(offlineFailed.message, new RegExp(IMPORTED_PARTIAL_NAME));
      assert.match(offlineFailed.message, new RegExp(MISSING_NEED));
      assert.match(offlineFailed.message, /Public belts are unavailable\./);
      assert.equal(emptyPublicCache.getFetchCalls(), 1);
      assert.equal(emptyPublicCache.getReplaceCalls(), 0);

      // Restore the saved entry without modifying the cached public snapshot, reopen, and repeat.
      await writeFile(
        fixture.savedFilePath,
        fixture.savedOriginalBytes,
        "utf8",
      );
      const reopened = createLibrary(tempRoot);
      const restored = await discoverBelts({
        needs: NEEDS,
        library: reopened,
        publicIndex,
      });

      assert.equal(restored.next, "offer-belt");
      assert.equal(restored.publicUnavailable, false);
      assert.deepEqual(restored.publicData, {
        status: "saved",
        fetchedAt: NOW.toISOString(),
        skipped: 0,
        entryCount: 1,
      });
      assert.deepEqual(restored.unreadable, []);
      assert.deepEqual(restored, baseline);
      assert.equal(fixture.publicCache.getSnapshot(), fixture.initialSnapshot);
      assert.equal(fixture.publicCache.getFetchCalls(), 0);
      assert.equal(fixture.publicCache.getReplaceCalls(), 0);
    },
  );

  await t.test(
    "attributes unreadable YAML inside a valid saved record wrapper to the library and clears after repair",
    async (t2) => {
      const tempRoot = await realpath(
        await mkdtemp(path.join(tmpdir(), "ct-ranking-repair-yaml-")),
      );
      t2.after(() => rm(tempRoot, { recursive: true, force: true }));

      const fixture = await seedFixture(tempRoot);
      const { publicIndex } = fixture.publicCache;

      const parsedWrapper = JSON.parse(fixture.savedOriginalBytes);
      await writeFile(
        fixture.savedFilePath,
        JSON.stringify({
          ...parsedWrapper,
          text: "format_version: [unterminated",
        }),
        "utf8",
      );

      const degraded = await discoverBelts({
        needs: NEEDS,
        library: createLibrary(tempRoot),
        publicIndex,
      });
      assert.equal(degraded.next, "offer-belt");
      assert.equal(degraded.publicUnavailable, false);
      assert.deepEqual(degraded.unreadable, [
        { kind: "library", name: fixture.savedFileName },
      ]);
      assert.deepEqual(summarizeMatches(degraded), [
        {
          source: "public",
          name: PUBLIC_FULL_NAME,
          covers: true,
          matched: NEEDS,
          missing: [],
        },
        {
          source: "imported",
          name: IMPORTED_PARTIAL_NAME,
          covers: false,
          matched: [COVERED_PARTIAL_NEED],
          missing: [MISSING_NEED],
        },
      ]);

      await writeFile(
        fixture.savedFilePath,
        fixture.savedOriginalBytes,
        "utf8",
      );
      const restored = await discoverBelts({
        needs: NEEDS,
        library: createLibrary(tempRoot),
        publicIndex,
      });
      assert.equal(restored.next, "offer-belt");
      assert.equal(restored.publicUnavailable, false);
      assert.deepEqual(restored.unreadable, []);
      assert.deepEqual(
        summarizeMatches(restored).map((m) => [m.source, m.name, m.covers]),
        [
          ["saved", SAVED_FULL_NAME, true],
          ["public", PUBLIC_FULL_NAME, true],
          ["imported", IMPORTED_PARTIAL_NAME, false],
        ],
      );
      assert.equal(fixture.publicCache.getSnapshot(), fixture.initialSnapshot);
      assert.equal(fixture.publicCache.getFetchCalls(), 0);
      assert.equal(fixture.publicCache.getReplaceCalls(), 0);
    },
  );
});
