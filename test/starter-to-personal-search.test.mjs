import assert from "node:assert/strict";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_C = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

const FULL_NEEDS = ["check a website", "review accessibility issues"];
const PARTIAL_ONLY_NEEDS = ["check a website", "publish changelog"];
const UNMATCHED_NEEDS = ["translate invoice pdf"];

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function openLibraryAt(root, now = () => new Date("2026-12-30T12:00:00.000Z")) {
  return openBeltLibrary({ root, read: readForLibrary, now });
}

function tempFileStore(filePath) {
  return {
    async read() {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(value) {
      await writeFile(filePath, value, "utf8");
    },
  };
}

function makeBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category = "testing-and-quality",
  license = "CC-BY-4.0",
  commit = COMMIT_A,
  localToolOnly = false,
  fingerprint = FINGERPRINT_A,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    ...(license !== undefined ? [`license: ${license}`] : []),
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
  ];
  if (localToolOnly) {
    lines.push(
      "  - kind: tool",
      `    server: ${name}-tools`,
      "    tools:",
      "      - name: run_check",
      `        fingerprint: ${fingerprint}`,
    );
  } else {
    lines.push(
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/${name}`,
      `    commit: ${commit}`,
    );
  }
  return `${lines.join(eol)}${eol}`;
}

function buildPublicListText() {
  const starterYaml = makeBeltYaml({
    name: "starter-site-check",
    description: "Ordinary starter belt for quick site checks.",
    tasks: ["check a website"],
    commit: COMMIT_A,
  });
  const communityYaml = makeBeltYaml({
    name: "community-site-suite",
    description: "Public belt for full site and accessibility verification.",
    tasks: FULL_NEEDS,
    commit: COMMIT_B,
  });

  // List the starter first so ordering cannot come from input position.
  const built = buildBeltList([
    { name: "starter-site-check.yaml", text: starterYaml },
    { name: "community-site-suite.yaml", text: communityYaml },
  ]);
  assert.equal(built.ok, true);
  return built.text;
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

test("first-time user moves from empty library to saved and imported belts competing with a public starter", async (t) => {
  const workDir = await createTempDir(t, "starter-personal-");
  const libraryRoot = join(workDir, "library");
  const publicCachePath = join(workDir, "public-index.json");

  const listBody = buildPublicListText();
  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: tempFileStore(publicCachePath),
    fetch: async () => {
      fetchCalls += 1;
      return new Response(listBody, { status: 200 });
    },
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });

  await t.test(
    "empty library ranks a stronger public belt ahead of a weaker starter with no special treatment",
    async () => {
      const library = openLibraryAt(libraryRoot);
      const snapshot = await readLibrarySearchSnapshot(library);
      assert.deepEqual(snapshot, { candidates: [], unreadable: [] });

      const result = await discoverBelts({
        needs: FULL_NEEDS,
        library,
        publicIndex,
      });
      assert.equal(fetchCalls, 1);
      assert.equal(result.next, "offer-belt");
      assert.equal(result.publicUnavailable, false);
      assert.equal(result.localPages, 0);
      assert.deepEqual(result.unreadable, []);
      assert.deepEqual(result.publicData, {
        status: "download",
        fetchedAt: "2026-12-30T12:00:00.000Z",
        skipped: 0,
        entryCount: 2,
      });

      assert.deepEqual(summarizeMatches(result), [
        {
          source: "public",
          name: "community-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "public",
          name: "starter-site-check",
          covers: false,
          matched: ["check a website"],
          missing: ["review accessibility issues"],
        },
      ]);

      for (const match of result.matches) {
        assert.equal(match.candidate.entry.private, false);
        assert.equal(match.candidate.entry.mayBeSaved, true);
        assert.equal("provider" in match.candidate.entry, false);
        assert.equal("useCases" in match.candidate.entry, false);
        assert.deepEqual(match.candidate.entry.kind, {
          value: "belt",
          origin: "stated",
        });
        assert.deepEqual(match.candidate.entry.sources, {
          value: ["public-belt-list"],
          origin: "stated",
        });
      }

      // When both public belts cover the same single need, name order decides
      // and the starter receives no special rank or trust.
      const tie = await discoverBelts({
        needs: ["check a website"],
        library,
        publicIndex,
      });
      assert.equal(fetchCalls, 1);
      assert.equal(tie.publicData.status, "saved");
      assert.deepEqual(
        tie.matches.map((m) => [m.candidate.source, m.candidate.entry.name]),
        [
          ["public", "community-site-suite"],
          ["public", "starter-site-check"],
        ],
      );
    },
  );

  let importedId;
  let savedFullId;
  let savedPartialId;

  await t.test(
    "adding an imported belt covering the same needs leads public matches after reopening",
    async () => {
      const writer = openLibraryAt(
        libraryRoot,
        () => new Date("2026-12-30T12:01:00.000Z"),
      );
      const importedText = makeBeltYaml({
        name: "imported-site-suite",
        description: "Imported website and accessibility suite.",
        tasks: FULL_NEEDS,
        commit: COMMIT_C,
        eol: "\r\n",
      });
      const stored = await writer.put(importedText, "imported");
      assert.equal(stored.status, "stored");
      importedId = stored.entry.id;

      const reopened = openLibraryAt(libraryRoot);
      const snapshot = await readLibrarySearchSnapshot(reopened);
      assert.deepEqual(snapshot.unreadable, []);
      assert.equal(snapshot.candidates.length, 1);
      assert.equal(snapshot.candidates[0].source, "imported");
      assert.equal(snapshot.candidates[0].entry.id, importedId);
      assert.equal(snapshot.candidates[0].entry.private, true);
      assert.equal(snapshot.candidates[0].entry.mayBeSaved, false);

      const result = await discoverBelts({
        needs: FULL_NEEDS,
        library: reopened,
        publicIndex,
      });
      assert.equal(fetchCalls, 1);
      assert.equal(result.publicData.status, "saved");
      assert.equal(result.next, "offer-belt");
      assert.equal(result.publicUnavailable, false);
      assert.deepEqual(result.unreadable, []);
      assert.deepEqual(summarizeMatches(result), [
        {
          source: "imported",
          name: "imported-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "public",
          name: "community-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "public",
          name: "starter-site-check",
          covers: false,
          matched: ["check a website"],
          missing: ["review accessibility issues"],
        },
      ]);
    },
  );

  await t.test(
    "adding saved full and partial belts reorders reopened discovery and reports missing needs",
    async () => {
      const writer = openLibraryAt(
        libraryRoot,
        () => new Date("2026-12-30T12:02:00.000Z"),
      );
      const savedFullText = makeBeltYaml({
        name: "saved-site-suite",
        description: "Personal saved belt covering both site tasks.",
        tasks: FULL_NEEDS,
        license: undefined,
        localToolOnly: true,
        fingerprint: FINGERPRINT_A,
      });
      const savedPartialText = makeBeltYaml({
        name: "saved-site-partial",
        description: "Personal saved belt for basic website checks only.",
        tasks: ["check a website"],
        license: undefined,
        localToolOnly: true,
        fingerprint: FINGERPRINT_B,
      });

      // Refused portable import leaves no side effects in the library.
      const filesBeforeReject = (await readdir(libraryRoot)).sort();
      const rejected = await writer.put(savedFullText, "imported");
      assert.equal(rejected.status, "invalid");
      assert.deepEqual((await readdir(libraryRoot)).sort(), filesBeforeReject);

      const storedFull = await writer.put(savedFullText, "saved");
      assert.equal(storedFull.status, "stored");
      savedFullId = storedFull.entry.id;

      const storedPartial = await writer.put(savedPartialText, "saved");
      assert.equal(storedPartial.status, "stored");
      savedPartialId = storedPartial.entry.id;

      const reopened = openLibraryAt(libraryRoot);
      const snapshot = await readLibrarySearchSnapshot(reopened);
      assert.deepEqual(snapshot.unreadable, []);
      assert.deepEqual(
        snapshot.candidates
          .map((c) => [c.source, c.entry.name, c.entry.id])
          .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)),
        [
          ["imported", "imported-site-suite", importedId],
          ["saved", "saved-site-partial", savedPartialId],
          ["saved", "saved-site-suite", savedFullId],
        ],
      );

      // Full query: saved full leads imported full, then public full, then partials.
      const fullResult = await discoverBelts({
        needs: FULL_NEEDS,
        library: reopened,
        publicIndex,
      });
      assert.equal(fetchCalls, 1);
      assert.equal(fullResult.next, "offer-belt");
      assert.equal(fullResult.publicUnavailable, false);
      assert.equal(fullResult.publicData.status, "saved");
      assert.equal(fullResult.matches[0].candidate.entry.id, savedFullId);
      assert.deepEqual(summarizeMatches(fullResult), [
        {
          source: "saved",
          name: "saved-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "imported",
          name: "imported-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "public",
          name: "community-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "saved",
          name: "saved-site-partial",
          covers: false,
          matched: ["check a website"],
          missing: ["review accessibility issues"],
        },
        {
          source: "public",
          name: "starter-site-check",
          covers: false,
          matched: ["check a website"],
          missing: ["review accessibility issues"],
        },
      ]);

      // Partial-only query: saved partial matches lead, reporting the missing need.
      const partialResult = await discoverBelts({
        needs: PARTIAL_ONLY_NEEDS,
        library: reopened,
        publicIndex,
      });
      assert.equal(partialResult.next, "offer-partial");
      assert.equal(partialResult.publicUnavailable, false);
      assert.equal(partialResult.matches[0].candidate.entry.id, savedPartialId);
      assert.match(partialResult.message, /saved-site-partial/);
      assert.match(partialResult.message, /publish changelog/);
      assert.deepEqual(summarizeMatches(partialResult), [
        {
          source: "saved",
          name: "saved-site-partial",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
        {
          source: "saved",
          name: "saved-site-suite",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
        {
          source: "imported",
          name: "imported-site-suite",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
        {
          source: "public",
          name: "community-site-suite",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
        {
          source: "public",
          name: "starter-site-check",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
      ]);

      // Unmatched query falls back to single items.
      const noneResult = await discoverBelts({
        needs: UNMATCHED_NEEDS,
        library: reopened,
        publicIndex,
      });
      assert.equal(noneResult.next, "single-items");
      assert.deepEqual(noneResult.matches, []);
      assert.equal(noneResult.publicUnavailable, false);
      assert.match(noneResult.message, /single items/i);
    },
  );

  await t.test(
    "repeating discovery with the public source unavailable keeps exact local ranking and missing needs",
    async () => {
      const offlineCachePath = join(workDir, "missing-public-index.json");
      const offlinePublicIndex = createPublicBeltIndex({
        url: INDEX_URL,
        file: tempFileStore(offlineCachePath),
        fetch: async () => {
          throw new Error("public source offline");
        },
        now: () => new Date("2026-12-30T12:05:00.000Z"),
        keepMs: 60_000,
        parse: parsePublicBeltList,
      });

      const reopened = openLibraryAt(libraryRoot);
      const snapshot = await readLibrarySearchSnapshot(reopened);
      assert.deepEqual(snapshot.unreadable, []);
      assert.equal(snapshot.candidates.length, 3);

      const offlineFull = await discoverBelts({
        needs: FULL_NEEDS,
        library: reopened,
        publicIndex: offlinePublicIndex,
      });
      assert.equal(offlineFull.next, "offer-belt");
      assert.equal(offlineFull.publicUnavailable, true);
      assert.equal(offlineFull.publicData.status, "unavailable");
      assert.match(offlineFull.publicData.reason, /public source offline/);
      assert.match(offlineFull.message, /unavailable/i);
      assert.equal(offlineFull.matches[0].candidate.entry.id, savedFullId);
      assert.deepEqual(summarizeMatches(offlineFull), [
        {
          source: "saved",
          name: "saved-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "imported",
          name: "imported-site-suite",
          covers: true,
          matched: FULL_NEEDS,
          missing: [],
        },
        {
          source: "saved",
          name: "saved-site-partial",
          covers: false,
          matched: ["check a website"],
          missing: ["review accessibility issues"],
        },
      ]);

      const offlinePartial = await discoverBelts({
        needs: PARTIAL_ONLY_NEEDS,
        library: reopened,
        publicIndex: offlinePublicIndex,
      });
      assert.equal(offlinePartial.next, "offer-partial");
      assert.equal(offlinePartial.publicUnavailable, true);
      assert.equal(offlinePartial.publicData.status, "unavailable");
      assert.match(offlinePartial.message, /publish changelog/);
      assert.match(offlinePartial.message, /unavailable/i);
      assert.deepEqual(summarizeMatches(offlinePartial), [
        {
          source: "saved",
          name: "saved-site-partial",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
        {
          source: "saved",
          name: "saved-site-suite",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
        {
          source: "imported",
          name: "imported-site-suite",
          covers: false,
          matched: ["check a website"],
          missing: ["publish changelog"],
        },
      ]);

      const offlineNone = await discoverBelts({
        needs: UNMATCHED_NEEDS,
        library: reopened,
        publicIndex: offlinePublicIndex,
      });
      assert.equal(offlineNone.next, "single-items");
      assert.deepEqual(offlineNone.matches, []);
      assert.equal(offlineNone.publicUnavailable, true);
      assert.equal(offlineNone.publicData.status, "unavailable");
      assert.match(offlineNone.message, /unavailable/i);
      assert.match(offlineNone.message, /single items/i);

      // Empty library with unavailable public source yields single items without fabricating starters.
      const emptyLibrary = openLibraryAt(join(workDir, "empty-offline"));
      const emptyOffline = await discoverBelts({
        needs: FULL_NEEDS,
        library: emptyLibrary,
        publicIndex: offlinePublicIndex,
      });
      assert.equal(emptyOffline.next, "single-items");
      assert.deepEqual(emptyOffline.matches, []);
      assert.equal(emptyOffline.publicUnavailable, true);
      assert.equal(emptyOffline.publicData.status, "unavailable");
    },
  );
});
