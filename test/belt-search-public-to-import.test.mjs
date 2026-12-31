import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const BELT_NAME = "release-review-belt";
const VERSION = "1.2.0";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(tasks) {
  return [
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${VERSION}`,
    "description: Review release work.",
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: release-review",
    "    repo: github.com/example-org/review-skills",
    "    path: skills/release-review",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function publicList(text) {
  const built = buildBeltList([{ name: `${BELT_NAME}.yaml`, text }]);
  assert.equal(built.ok, true);
  return built.text;
}

test("public task divergence keeps the imported copy searchable and independently resolvable", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-public-import-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const importedText = beltText([
    "check release notes",
    "verify build artifacts",
  ]);
  const preview = await previewImport(
    { kind: "file", path: "memory://release-review-belt.yaml" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(importedText);
        })(),
      }),
      fetch: async () => {
        throw new Error("unexpected fetch");
      },
    },
  );
  assert.equal(preview.status, "preview");
  const stored = await storeReviewedImport({
    preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;

  const initialList = publicList(importedText);
  assert.equal(parsePublicBeltList(initialList).length, 1);
  const revisedList = publicList(
    beltText(["check release notes", "audit accessibility"]),
  );
  let activeList = initialList;
  const publicIndex = {
    async get() {
      return {
        entries: parsePublicBeltList(activeList),
        from: "download",
        fetchedAt: "2026-12-30T12:01:00.000Z",
        skipped: 0,
      };
    },
  };

  const initialCommonQuery = await discoverBelts({
    needs: ["check release notes"],
    library,
    publicIndex,
  });
  assert.equal(initialCommonQuery.publicUnavailable, false);
  assert.deepEqual(
    initialCommonQuery.matches.map(({ candidate }) => candidate.source),
    ["imported", "public"],
  );
  assert.deepEqual(
    initialCommonQuery.matches.map(({ covers, matched, missing }) => ({
      covers,
      matched,
      missing,
    })),
    [
      { covers: true, matched: ["check release notes"], missing: [] },
      { covers: true, matched: ["check release notes"], missing: [] },
    ],
  );

  const initialDivergenceQuery = await discoverBelts({
    needs: ["verify build artifacts", "audit accessibility"],
    library,
    publicIndex,
  });
  assert.deepEqual(
    initialDivergenceQuery.matches.map(
      ({ candidate, covers, matched, missing }) => ({
        source: candidate.source,
        covers,
        matched,
        missing,
      }),
    ),
    [
      {
        source: "imported",
        covers: false,
        matched: ["verify build artifacts"],
        missing: ["audit accessibility"],
      },
      {
        source: "public",
        covers: false,
        matched: ["verify build artifacts"],
        missing: ["audit accessibility"],
      },
    ],
  );

  activeList = revisedList;
  const commonQuery = await discoverBelts({
    needs: ["check release notes"],
    library,
    publicIndex,
  });
  assert.equal(commonQuery.publicUnavailable, false);
  assert.deepEqual(
    commonQuery.matches.map(({ candidate }) => [
      candidate.source,
      candidate.entry.name,
      candidate.entry.version,
    ]),
    [
      ["imported", BELT_NAME, VERSION],
      ["public", BELT_NAME, VERSION],
    ],
  );
  assert.deepEqual(
    commonQuery.matches.map(({ covers, matched, missing }) => ({
      covers,
      matched,
      missing,
    })),
    [
      { covers: true, matched: ["check release notes"], missing: [] },
      { covers: true, matched: ["check release notes"], missing: [] },
    ],
  );

  const libraryEntries = (await library.list()).entries;
  const importedResolution = resolveBeltMatch({
    match: commonQuery.matches[0],
    libraryEntries,
    publicList: revisedList,
  });
  const publicResolution = resolveBeltMatch({
    match: commonQuery.matches[1],
    libraryEntries,
    publicList: revisedList,
  });
  assert.equal(importedResolution.status, "resolved");
  assert.equal(importedResolution.source, "imported");
  assert.equal(importedResolution.version, VERSION);
  assert.deepEqual(importedResolution.belt.tasks, [
    "check release notes",
    "verify build artifacts",
  ]);
  assert.equal(publicResolution.status, "resolved");
  assert.equal(publicResolution.source, "public");
  assert.equal(publicResolution.version, VERSION);
  assert.deepEqual(publicResolution.belt.tasks, [
    "check release notes",
    "audit accessibility",
  ]);

  const publicOnlyQuery = await discoverBelts({
    needs: ["check release notes", "audit accessibility"],
    library,
    publicIndex,
  });
  assert.deepEqual(
    publicOnlyQuery.matches.map(({ candidate, covers, matched, missing }) => ({
      source: candidate.source,
      version: candidate.entry.version,
      covers,
      matched,
      missing,
    })),
    [
      {
        source: "public",
        version: VERSION,
        covers: true,
        matched: ["check release notes", "audit accessibility"],
        missing: [],
      },
      {
        source: "imported",
        version: VERSION,
        covers: false,
        matched: ["check release notes"],
        missing: ["audit accessibility"],
      },
    ],
  );
  const publicOnlyResolution = resolveBeltMatch({
    match: publicOnlyQuery.matches[0],
    libraryEntries,
    publicList: revisedList,
  });
  assert.equal(publicOnlyResolution.status, "resolved");
  assert.equal(publicOnlyResolution.source, "public");
  assert.equal(publicOnlyResolution.version, VERSION);

  const unavailable = await discoverBelts({
    needs: ["verify build artifacts"],
    library,
    publicIndex: {
      async get() {
        throw new Error("synthetic public source unavailable");
      },
    },
  });
  assert.equal(unavailable.publicUnavailable, true);
  assert.equal(unavailable.publicData.status, "unavailable");
  assert.deepEqual(
    unavailable.matches.map(({ candidate, covers, matched, missing }) => ({
      source: candidate.source,
      version: candidate.entry.version,
      covers,
      matched,
      missing,
    })),
    [
      {
        source: "imported",
        version: VERSION,
        covers: true,
        matched: ["verify build artifacts"],
        missing: [],
      },
    ],
  );
});
