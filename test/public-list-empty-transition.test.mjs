import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdir,
  mkdtemp,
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
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-12-30T12:00:00.000Z");

function beltYaml({ name, tasks, version = "1.0.0" }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${name} synthetic public belt.`,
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

function namesForTask(entries, task) {
  const result = searchIndex(entries, {
    text: task,
    filters: { kind: "belt" },
  });
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => names.get(hit.id)).sort();
}

test("removing the final public belt publishes and caches a valid empty list", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-empty-transition-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  const fixturePath = path.join(root, "index.json");
  const cachePath = path.join(root, "public-index-cache.json");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(
    path.join(beltsFolder, "alpha.yaml"),
    beltYaml({ name: "alpha", tasks: ["audit dependencies"] }),
  );
  await writeFile(
    path.join(beltsFolder, "bravo.yaml"),
    beltYaml({ name: "bravo", tasks: ["format documents"] }),
  );

  const makeList = async () => {
    const built = buildBeltList(await readBeltFolder(beltsFolder));
    assert.equal(built.ok, true);
    return built.text;
  };
  let committed = await makeList();
  await writeFile(fixturePath, committed, "utf8");
  assert.equal(
    isListCurrent(await readFile(fixturePath, "utf8"), committed),
    true,
  );
  assert.deepEqual(
    parsePublicBeltList(committed).map((entry) => entry.name),
    ["alpha", "bravo"],
  );

  let fetchCount = 0;
  let failResponse = false;
  const fixtureFetch = async () => {
    fetchCount += 1;
    if (failResponse) return new Response("unreadable", { status: 503 });
    return new Response(await readFile(fixturePath), { status: 200 });
  };
  const makeIndex = (file = nodeCacheFile(cachePath), fetch = fixtureFetch) =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file,
      fetch,
      now: () => new Date(NOW),
      keepMs: 60_000,
      parse: parsePublicBeltList,
    });
  const index = makeIndex();

  const initial = await index.get();
  assert.equal(initial.from, "download");
  assert.deepEqual(
    initial.entries.map((entry) => entry.name),
    ["alpha", "bravo"],
  );
  assert.deepEqual(namesForTask(initial.entries, "audit dependencies"), [
    "alpha",
  ]);
  assert.deepEqual(namesForTask(initial.entries, "format documents"), [
    "bravo",
  ]);

  for (const [name, oldTask, remaining] of [
    ["alpha", "audit dependencies", ["bravo"]],
    ["bravo", "format documents", []],
  ]) {
    await unlink(path.join(beltsFolder, `${name}.yaml`));
    const regenerated = await makeList();
    assert.equal(isListCurrent(committed, regenerated), false);
    await writeFile(fixturePath, regenerated, "utf8");
    const fixtureBytes = await readFile(fixturePath);
    assert.deepEqual(
      parsePublicBeltList(new TextDecoder().decode(fixtureBytes)).map(
        (entry) => entry.name,
      ),
      remaining,
    );

    const refreshed = await index.get({ refresh: true });
    assert.equal(refreshed.from, "download");
    assert.deepEqual(
      refreshed.entries.map((entry) => entry.name),
      remaining,
    );
    assert.deepEqual(namesForTask(refreshed.entries, oldTask), []);
    assert.equal(fetchCount, remaining.length === 1 ? 2 : 3);
    committed = regenerated;
    assert.equal(
      isListCurrent(await readFile(fixturePath, "utf8"), committed),
      true,
    );
  }

  const emptyBytes = await readFile(fixturePath);
  assert.deepEqual(JSON.parse(emptyBytes.toString("utf8")), {
    list_version: 1,
    belts: [],
  });

  const offlineIndex = makeIndex(nodeCacheFile(cachePath), async () => {
    throw new Error("network disabled");
  });
  const reopened = await offlineIndex.get();
  assert.equal(reopened.from, "saved");
  assert.deepEqual(reopened.entries, []);

  const unreadableIndex = makeIndex(
    {
      async read() {
        return undefined;
      },
      async replace() {},
    },
    async () => new Response("unreadable", { status: 503 }),
  );
  await assert.rejects(unreadableIndex.get(), /HTTP 503/);
  failResponse = true;
  const staleEmpty = await index.get({ refresh: true });
  assert.equal(staleEmpty.from, "stale");
  assert.deepEqual(staleEmpty.entries, []);

  await writeFile(
    path.join(beltsFolder, "alpha.yaml"),
    beltYaml({
      name: "alpha",
      version: "2.0.0",
      tasks: ["plan release rollouts"],
    }),
  );
  const restored = await makeList();
  assert.equal(isListCurrent(committed, restored), false);
  await writeFile(fixturePath, restored, "utf8");
  failResponse = false;
  const restoredIndex = await index.get({ refresh: true });
  assert.equal(restoredIndex.from, "download");
  assert.deepEqual(
    namesForTask(restoredIndex.entries, "audit dependencies"),
    [],
  );
  assert.deepEqual(
    namesForTask(restoredIndex.entries, "plan release rollouts"),
    ["alpha"],
  );
  assert.equal(restoredIndex.entries[0].version, "2.0.0");
  assert.deepEqual(
    parsePublicBeltList(restored).map((entry) => entry.name),
    ["alpha"],
  );
});
