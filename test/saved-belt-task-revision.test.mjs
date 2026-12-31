import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { refreshLibraryBeltIndex } from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const NEED_AUDIT = "audit dependencies";
const NEED_HEADERS = "check license headers";
const NEEDS = [NEED_AUDIT, NEED_HEADERS];
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml(name, tasks, description) {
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
    "    name: dependency-audit",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/dependency-audit",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function publicBeltList() {
  const built = buildBeltList([
    {
      name: "public-release-kit.yaml",
      text: beltYaml("public-release-kit", NEEDS, "Public release audit kit."),
    },
  ]);
  assert.equal(built.ok, true);
  return parsePublicBeltList(built.text);
}

test("saved belt task revisions refresh indexed details and change discovery ranking", async (t) => {
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), "saved-belt-revision-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const libraryRoot = path.join(root, "library");
  const library = openBeltLibrary({
    root: libraryRoot,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
  const index = await openLocalIndex(
    nodeIndexFile(path.join(root, "local-index.json")),
  );
  const publicEntries = publicBeltList();
  let publicAvailable = true;
  const publicIndex = {
    async get() {
      return {
        entries: publicAvailable ? publicEntries : [],
        from: "saved",
        fetchedAt: NOW.toISOString(),
        skipped: 0,
      };
    },
  };

  const stored = await library.put(
    beltYaml("release-kit", NEEDS, "Saved complete release audit kit."),
    "saved",
  );
  assert.equal(stored.status, "stored");

  async function refreshAndDiscover() {
    const refresh = await refreshLibraryBeltIndex({ library, index });
    assert.equal(refresh.status, "refreshed");
    return discoverBelts({ needs: NEEDS, library, publicIndex });
  }

  const initial = await refreshAndDiscover();
  assert.deepEqual(
    initial.matches.map(({ candidate, covers }) => [
      candidate.source,
      candidate.entry.name,
      covers,
    ]),
    [
      ["saved", "release-kit", true],
      ["public", "public-release-kit", true],
    ],
  );

  const revised = await library.put(
    beltYaml(
      "release-kit",
      [NEED_AUDIT],
      "Saved release kit for dependency audits.",
    ),
    "saved",
    { replace: true },
  );
  assert.equal(revised.status, "stored");

  const withPublicAlternative = await refreshAndDiscover();
  assert.deepEqual(
    withPublicAlternative.matches.map(({ candidate, covers, missing }) => [
      candidate.source,
      candidate.entry.name,
      covers,
      missing,
    ]),
    [
      ["public", "public-release-kit", true, []],
      ["saved", "release-kit", false, [NEED_HEADERS]],
    ],
  );
  const indexedSaved = index
    .all()
    .find((entry) => entry.sources.value.includes("saved"));
  assert.ok(indexedSaved);
  assert.deepEqual(
    indexedSaved.tasks?.value.map(({ verb, object }) => `${verb} ${object}`),
    [NEED_AUDIT],
  );
  publicAvailable = false;
  const withoutPublicAlternative = await refreshAndDiscover();
  assert.equal(withoutPublicAlternative.next, "offer-partial");
  assert.deepEqual(
    withoutPublicAlternative.matches.map(({ candidate, covers, missing }) => [
      candidate.source,
      candidate.entry.name,
      covers,
      missing,
    ]),
    [["saved", "release-kit", false, [NEED_HEADERS]]],
  );

  const restored = await library.put(
    beltYaml(
      "release-kit",
      NEEDS,
      "Saved release kit for dependency audits and license headers.",
    ),
    "saved",
    { replace: true },
  );
  assert.equal(restored.status, "stored");

  const laterRevision = await refreshAndDiscover();
  assert.deepEqual(
    laterRevision.matches.map(({ candidate, covers }) => [
      candidate.source,
      candidate.entry.name,
      covers,
    ]),
    [["saved", "release-kit", true]],
  );
});
