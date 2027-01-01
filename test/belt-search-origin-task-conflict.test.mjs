import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const SHARED_NAME = "task-conflict-kit";
const PINS = {
  saved: "111111111111111111111111111111111111111a",
  imported: "222222222222222222222222222222222222222b",
  public: "333333333333333333333333333333333333333c",
  importedUpdated: "444444444444444444444444444444444444444d",
};

function beltYaml({ tasks, commit, description }) {
  return [
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: task-conflict-skill",
    "    repo: github.com/example-org/task-conflict",
    "    path: skills/task-conflict",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function memoryCache() {
  let value;
  return {
    async read() {
      return value;
    },
    async replace(next) {
      value = next;
    },
  };
}

function publicList(tasks) {
  const built = buildBeltList([
    {
      name: `${SHARED_NAME}.yaml`,
      text: beltYaml({
        tasks,
        commit: PINS.public,
        description: "A public task conflict fixture.",
      }),
    },
  ]);
  assert.equal(built.ok, true);
  return built;
}

test("search keeps same-name and same-version origin tasks and pins independent", async (t) => {
  const rawRoot = await mkdtemp(path.join(tmpdir(), "belt-task-origin-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openBeltLibrary({
    root,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
  for (const [origin, tasks, commit] of [
    ["saved", ["review contracts", "audit invoices"], PINS.saved],
    ["imported", ["audit invoices", "publish reports"], PINS.imported],
  ]) {
    const put = await library.put(
      beltYaml({
        tasks,
        commit,
        description: `A ${origin} task conflict fixture.`,
      }),
      origin,
    );
    assert.equal(put.status, "stored");
    assert.equal(put.entry.version, "1.0.0");
  }

  let publicBuilt = publicList(["audit invoices", "approve budgets"]);
  const publicIndex = createPublicBeltIndex({
    url: "https://example.test/belts/index.json",
    file: memoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicBuilt.text, { status: 200 }),
  });
  const search = (needs) => discoverBelts({ needs, library, publicIndex });

  const oneCopy = await search(["review contracts"]);
  assert.deepEqual(
    oneCopy.matches.map((match) => match.candidate.source),
    ["saved"],
  );

  const severalCopies = await search(["audit invoices"]);
  assert.deepEqual(
    severalCopies.matches.map((match) => match.candidate.source),
    ["saved", "imported", "public"],
  );
  assert.ok(severalCopies.matches.every((match) => match.covers));

  const savedComplete = await search(["review contracts", "audit invoices"]);
  assert.equal(savedComplete.matches[0].candidate.source, "saved");
  assert.equal(savedComplete.matches[0].covers, true);
  assert.deepEqual(
    savedComplete.matches
      .slice(1)
      .map((match) => [match.candidate.source, match.covers, match.missing]),
    [
      ["imported", false, ["review contracts"]],
      ["public", false, ["review contracts"]],
    ],
  );

  const unionOnly = await search(["review contracts", "publish reports"]);
  assert.equal(unionOnly.next, "offer-partial");
  assert.ok(unionOnly.matches.every((match) => !match.covers));
  assert.deepEqual(
    unionOnly.matches.map((match) => [
      match.candidate.source,
      match.matched,
      match.missing,
    ]),
    [
      ["saved", ["review contracts"], ["publish reports"]],
      ["imported", ["publish reports"], ["review contracts"]],
    ],
  );

  const allComplete = await search(["audit invoices"]);
  assert.deepEqual(
    allComplete.matches.map((match) => match.candidate.source),
    ["saved", "imported", "public"],
  );
  assert.equal(allComplete.matches[0].covers, true);
  assert.equal(allComplete.matches[2].covers, true);

  const listing = await library.list();
  for (const match of [
    ...oneCopy.matches,
    ...severalCopies.matches,
    ...savedComplete.matches,
    ...unionOnly.matches,
  ]) {
    const resolved = resolveBeltMatch({
      match,
      libraryEntries: listing.entries,
      publicList: publicBuilt.list,
    });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.source, match.candidate.source);
    const expectedPin = PINS[match.candidate.source];
    assert.equal(resolved.belt.items[0].commit, expectedPin);
  }

  const importedUpdate = await library.put(
    beltYaml({
      tasks: ["publish reports", "archive records"],
      commit: PINS.importedUpdated,
      description: "The updated imported task conflict fixture.",
    }),
    "imported",
    { replace: true },
  );
  assert.equal(importedUpdate.status, "stored");
  const afterUpdate = await search(["audit invoices", "publish reports"]);
  assert.deepEqual(
    afterUpdate.matches.map((match) => [
      match.candidate.source,
      match.matched,
      match.missing,
      match.covers,
    ]),
    [
      ["saved", ["audit invoices"], ["publish reports"], false],
      ["imported", ["publish reports"], ["audit invoices"], false],
      ["public", ["audit invoices"], ["publish reports"], false],
    ],
  );
  const updatedListing = await library.list();
  const importedMatch = afterUpdate.matches.find(
    (match) => match.candidate.source === "imported",
  );
  const resolvedImported = resolveBeltMatch({
    match: importedMatch,
    libraryEntries: updatedListing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedImported.status, "resolved");
  assert.equal(resolvedImported.source, "imported");
  assert.equal(resolvedImported.belt.items[0].commit, PINS.importedUpdated);
});
