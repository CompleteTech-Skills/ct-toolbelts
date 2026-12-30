import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml({ name, tasks }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} synthetic belt for removal checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function expectedId(fileName) {
  return `belt:${JSON.stringify(["public-list", `belts/${fileName}`])}`;
}

function parsedIdentities(text) {
  return parsePublicBeltList(text).map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version,
  }));
}

function memoryFile(initial) {
  let value = initial;
  return {
    async read() {
      return value;
    },
    async replace(next) {
      value = next;
    },
  };
}

function publicNames(result) {
  return result.matches
    .filter((match) => match.candidate.source === "public")
    .map((match) => match.candidate.entry.name)
    .sort();
}

test("removing middle and last belts marks previous index stale, keeps output stable, updates parsed identities, and supports restore", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-removal-check-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  const indexPath = path.join(beltsFolder, "index.json");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const syntheticBelts = [
    {
      fileName: "alpha.yaml",
      name: "alpha",
      task: "audit dependencies",
      text: beltYaml({ name: "alpha", tasks: ["audit dependencies"] }),
    },
    {
      fileName: "bravo.yaml",
      name: "bravo",
      task: "format documents",
      text: beltYaml({ name: "bravo", tasks: ["format documents"] }),
    },
    {
      fileName: "charlie.yaml",
      name: "charlie",
      task: "review accessibility",
      text: beltYaml({ name: "charlie", tasks: ["review accessibility"] }),
    },
  ];

  // Write ignored support files alongside the synthetic belt files.
  await writeFile(path.join(beltsFolder, ".gitkeep"), "", "utf8");
  await writeFile(
    path.join(beltsFolder, "LICENSING.md"),
    "# Licensing\n\nSynthetic test fixture.\n",
    "utf8",
  );
  await writeFile(indexPath, "{}\n", "utf8");
  for (const belt of syntheticBelts) {
    await writeFile(path.join(beltsFolder, belt.fileName), belt.text, "utf8");
  }

  let responseBody = "";
  const cache = memoryFile(undefined);
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: cache,
    fetch: async () => new Response(responseBody, { status: 200 }),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });
  const library = {
    async list() {
      return { entries: [], unreadable: [] };
    },
  };

  async function expectDiscovery(expectedByTask, refreshPublic) {
    let refreshed = false;
    for (const [task, expected] of expectedByTask) {
      const found = await discoverBelts({
        needs: [task],
        library,
        publicIndex,
        refreshPublic: refreshPublic && !refreshed,
      });
      refreshed = true;
      assert.deepEqual(publicNames(found), expected);
    }
  }

  // Initial state: all three synthetic belts are discovered; support files are ignored.
  const initialFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(
    initialFiles.map((file) => file.name),
    ["alpha.yaml", "bravo.yaml", "charlie.yaml"],
  );
  const initialBuilt = buildBeltList(initialFiles);
  assert.equal(initialBuilt.ok, true);
  assert.equal(initialBuilt.list.belts.length, 3);
  const initialEntryByFile = new Map(
    initialBuilt.list.belts.map((entry) => [entry.file, entry]),
  );

  await writeFile(indexPath, initialBuilt.text, "utf8");
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), initialBuilt.text),
    true,
  );
  assert.equal(
    isListCurrent(
      (await readFile(indexPath, "utf8")).replace(/\n/g, "\r\n"),
      initialBuilt.text,
    ),
    true,
  );
  assert.deepEqual(parsedIdentities(initialBuilt.text), [
    { id: expectedId("alpha.yaml"), name: "alpha", version: "1.0.0" },
    { id: expectedId("bravo.yaml"), name: "bravo", version: "1.0.0" },
    { id: expectedId("charlie.yaml"), name: "charlie", version: "1.0.0" },
  ]);

  responseBody = initialBuilt.text;
  await expectDiscovery(
    [
      ["audit dependencies", ["alpha"]],
      ["format documents", ["bravo"]],
      ["review accessibility", ["charlie"]],
    ],
    false,
  );

  // Step 1: remove the middle entry (bravo.yaml), keeping the previous index.json in place.
  await unlink(path.join(beltsFolder, "bravo.yaml"));
  const afterMiddleFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(
    afterMiddleFiles.map((file) => file.name),
    ["alpha.yaml", "charlie.yaml"],
  );
  const afterMiddleBuilt = buildBeltList(afterMiddleFiles);
  assert.equal(afterMiddleBuilt.ok, true);
  assert.equal(afterMiddleBuilt.list.belts.length, 2);

  // Remaining definitions are unchanged, yet the old committed list must be stale.
  assert.deepEqual(
    afterMiddleBuilt.list.belts[0],
    initialEntryByFile.get("belts/alpha.yaml"),
  );
  assert.deepEqual(
    afterMiddleBuilt.list.belts[1],
    initialEntryByFile.get("belts/charlie.yaml"),
  );
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), afterMiddleBuilt.text),
    false,
  );

  const afterMiddleRegenerated = buildBeltList(
    await readBeltFolder(beltsFolder),
  );
  assert.equal(afterMiddleRegenerated.ok, true);
  assert.equal(afterMiddleRegenerated.text, afterMiddleBuilt.text);

  assert.deepEqual(parsedIdentities(afterMiddleBuilt.text), [
    { id: expectedId("alpha.yaml"), name: "alpha", version: "1.0.0" },
    { id: expectedId("charlie.yaml"), name: "charlie", version: "1.0.0" },
  ]);

  responseBody = afterMiddleBuilt.text;
  await expectDiscovery(
    [
      ["audit dependencies", ["alpha"]],
      ["format documents", []],
      ["review accessibility", ["charlie"]],
    ],
    true,
  );

  await writeFile(indexPath, afterMiddleBuilt.text, "utf8");
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), afterMiddleBuilt.text),
    true,
  );

  // Step 2: remove the last remaining belt files, keeping previous index.json and support files.
  await unlink(path.join(beltsFolder, "alpha.yaml"));
  await unlink(path.join(beltsFolder, "charlie.yaml"));
  const emptyFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(emptyFiles, []);

  const emptyBuilt = buildBeltList(emptyFiles);
  assert.equal(emptyBuilt.ok, true);
  assert.deepEqual(emptyBuilt.list, { list_version: 1, belts: [] });
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), emptyBuilt.text),
    false,
  );

  const emptyRegenerated = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(emptyRegenerated.ok, true);
  assert.equal(emptyRegenerated.text, emptyBuilt.text);
  assert.deepEqual(parsedIdentities(emptyBuilt.text), []);

  responseBody = emptyBuilt.text;
  await expectDiscovery(
    [
      ["audit dependencies", []],
      ["format documents", []],
      ["review accessibility", []],
    ],
    true,
  );

  await writeFile(indexPath, emptyBuilt.text, "utf8");
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), emptyBuilt.text),
    true,
  );

  // Step 3: restore one belt (bravo.yaml), keeping the empty index.json in place.
  const bravo = syntheticBelts[1];
  await writeFile(path.join(beltsFolder, bravo.fileName), bravo.text, "utf8");
  const restoredFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(
    restoredFiles.map((file) => file.name),
    ["bravo.yaml"],
  );

  const restoredBuilt = buildBeltList(restoredFiles);
  assert.equal(restoredBuilt.ok, true);
  assert.equal(restoredBuilt.list.belts.length, 1);
  assert.deepEqual(
    restoredBuilt.list.belts[0],
    initialEntryByFile.get("belts/bravo.yaml"),
  );
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), restoredBuilt.text),
    false,
  );

  const restoredRegenerated = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(restoredRegenerated.ok, true);
  assert.equal(restoredRegenerated.text, restoredBuilt.text);
  assert.deepEqual(parsedIdentities(restoredBuilt.text), [
    { id: expectedId("bravo.yaml"), name: "bravo", version: "1.0.0" },
  ]);

  responseBody = restoredBuilt.text;
  await expectDiscovery(
    [
      ["audit dependencies", []],
      ["format documents", ["bravo"]],
      ["review accessibility", []],
    ],
    true,
  );

  await writeFile(indexPath, restoredBuilt.text, "utf8");
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), restoredBuilt.text),
    true,
  );
});
