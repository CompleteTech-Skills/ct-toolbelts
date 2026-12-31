import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import {
  readPersonalBeltCandidates,
  refreshLibraryBeltIndex,
} from "../packages/core/src/library-belt-refresh.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const charts = ["render charts", "plot trends"];
const invoices = ["sort invoices", "audit payouts"];
const corrected = ["sort invoices", "audit payments"];
const queries = new Set([...charts, ...invoices, ...corrected]);

function beltText(tasks, version) {
  return JSON.stringify({
    format_version: 1,
    name: "shared-belt",
    version,
    tasks,
    items: [
      {
        kind: "skill",
        name: "sample",
        repo: "github.com/example-org/skills",
        path: "skills/sample",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
    ],
  });
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-06-01T12:00:00Z"),
  });
}

function indexedRevision({ source, entry }) {
  assert.deepEqual(entry.sources, { value: [source], origin: "stated" });
  assert.equal(entry.tasks.origin, "stated");
  assert.equal(entry.private, true);
  assert.equal(entry.mayBeSaved, false);
  return {
    id: entry.id,
    origin: source,
    name: entry.name,
    version: entry.version,
    tasks: entry.tasks.value.map(taskText),
  };
}

async function checkSearch(index, expected) {
  const candidates = readPersonalBeltCandidates(index);
  assert.equal(index.all().length, expected.length);
  assert.deepEqual(new Set(candidates.map(indexedRevision)), new Set(expected));

  // Query even the retired labels, including the gap halfway through the swap.
  for (const task of queries) {
    const result = await searchBelts({
      needs: [task],
      local: async () => candidates,
      publicBelts: async () => [],
    });
    assert.deepEqual(
      result.matches.map(({ candidate }) => indexedRevision(candidate)),
      expected.filter((revision) => revision.tasks.includes(task)),
      task,
    );
  }
}

test("open selections and indexed tasks follow each origin through a swap and reopen", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "belt-selection-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "library");
  const file = nodeIndexFile(join(dir, "index.json"));
  const writer = openLibrary(root);
  const reader = openLibrary(root);
  const index = await openLocalIndex(file);
  const originals = new Map();
  const current = new Map();

  async function inspect(library) {
    const revisions = [];
    for (const [origin, selected] of originals) {
      const latest = current.get(origin);
      const result = await reconcileLibraryRevisionSelection(selected, library);
      const text = selected.text !== latest.text;
      const version = selected.version !== latest.version;
      assert.deepEqual(result, {
        status: text || version ? "revised" : "unchanged",
        entry: latest,
        differences: { text, version, origin: false },
      });
      const { entry } = result;
      revisions.push({
        id: entry.id,
        origin: entry.origin,
        name: entry.name,
        version: entry.version,
        tasks: JSON.parse(entry.text).tasks,
      });
    }
    return revisions;
  }

  async function verify(library, index) {
    const before = await library.list();
    assert.deepEqual(before.unreadable, []);
    assert.deepEqual(new Set(before.entries), new Set(current.values()));
    const expected = await inspect(library);
    const refresh = await refreshLibraryBeltIndex({ library, index });
    assert.equal(refresh.status, "refreshed");
    assert.deepEqual(refresh.unreadable, []);
    assert.deepEqual(
      new Set(refresh.candidates.map(indexedRevision)),
      new Set(expected),
    );
    await checkSearch(index, expected);

    // A second refresh after inspection could hide a rollback.
    assert.deepEqual(await inspect(library), expected);
    assert.deepEqual(await library.list(), before);
    await checkSearch(index, expected);
  }

  async function write(origin, tasks, version = "1.0.0") {
    const text = beltText(tasks, version);
    const previous = current.get(origin);
    const result = previous
      ? await writer.replaceIfUnchanged(
          previous.id,
          previous.text,
          text,
          origin,
        )
      : await writer.put(text, origin);
    assert.equal(result.status, "stored");
    assert.equal(result.entry.origin, origin);
    assert.equal(result.entry.version, version);
    assert.equal(result.entry.text, text);
    if (previous) {
      assert.equal(result.entry.id, previous.id);
    } else {
      const selected = await reader.get(result.entry.id);
      assert.deepEqual(selected, result.entry);
      originals.set(origin, Object.freeze(selected));
    }
    current.set(origin, result.entry);
    await verify(reader, index);
  }

  await write("saved", charts);
  await write("imported", invoices);
  assert.notEqual(originals.get("saved").id, originals.get("imported").id);

  // Both copies briefly have identical text and version but distinct identities.
  await write("saved", invoices);
  await write("imported", charts);
  await write("saved", corrected);
  await write("imported", charts, "2.0.0");

  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.all(), []);
  await verify(openLibrary(root), reopened);
});
