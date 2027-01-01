import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBelt(name, version, description, task) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function createLibraryPair(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "search-reopen-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () =>
    openBeltLibrary({
      root,
      read: readForLibrary,
      now: () => new Date("2026-06-01T12:00:00.000Z"),
    });
  return { root, writer: open(), reader: open(), verify: open() };
}

test("search selections reopen in original order across second-handle mutations", async (t) => {
  const { root, writer, reader, verify } = await createLibraryPair(t);
  const initial = [
    ["zeta-saved", "saved", "1.0.0", "Old zeta saved", "inspect zeta"],
    [
      "alpha-imported",
      "imported",
      "1.0.0",
      "Old alpha imported",
      "inspect alpha",
    ],
    ["middle-saved", "saved", "1.0.0", "Old middle saved", "inspect middle"],
    [
      "alpha-imported",
      "saved",
      "1.0.0",
      "Alpha saved copy",
      "inspect alpha saved",
    ],
  ];
  const stored = new Map();
  for (const [name, origin, version, description, task] of initial) {
    const result = await writer.put(
      makeBelt(name, version, description, task),
      origin,
    );
    assert.equal(result.status, "stored");
    stored.set(`${origin}:${name}`, result.entry);
  }

  const firstSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(firstSnapshot.unreadable, []);
  assert.deepEqual(
    firstSnapshot.candidates.map(
      ({ source, entry }) => `${source}:${entry.name}`,
    ),
    [
      "imported:alpha-imported",
      "saved:alpha-imported",
      "saved:middle-saved",
      "saved:zeta-saved",
    ],
  );

  const byOriginAndName = new Map(
    firstSnapshot.candidates.map(({ source, entry }) => [
      `${source}:${entry.name}`,
      entry,
    ]),
  );
  const selectionKeys = [
    "saved:zeta-saved",
    "imported:alpha-imported",
    "saved:middle-saved",
    "saved:alpha-imported",
    "saved:zeta-saved",
    "imported:alpha-imported",
  ];
  const selected = await Promise.all(
    selectionKeys.map(async (key) => {
      const projected = byOriginAndName.get(key);
      assert.ok(projected, `missing snapshot selection ${key}`);
      const entry = await reader.get(projected.id);
      assert.ok(entry);
      assert.equal(entry.origin, projected.sources.value[0]);
      return entry;
    }),
  );

  const zeta = stored.get("saved:zeta-saved");
  const alphaImported = stored.get("imported:alpha-imported");
  const middle = stored.get("saved:middle-saved");
  const zetaSameVersion = makeBelt(
    "zeta-saved",
    "1.0.0",
    "New zeta saved contents",
    "audit zeta",
  );
  const alphaRevision = makeBelt(
    "alpha-imported",
    "2.0.0",
    "Revised alpha imported contents",
    "audit alpha",
  );
  assert.equal(
    (
      await writer.replaceIfUnchanged(
        zeta.id,
        zeta.text,
        zetaSameVersion,
        "saved",
      )
    ).status,
    "stored",
  );
  assert.equal(
    (
      await writer.replaceIfUnchanged(
        alphaImported.id,
        alphaImported.text,
        alphaRevision,
        "imported",
      )
    ).status,
    "stored",
  );
  // The library intentionally has no delete API; remove the selected file from the disposable root.
  await rm(join(root, `${middle.id}.json`));

  const results = await reopenLibraryBatch(selected, reader);
  assert.deepEqual(
    results.map((result) => result.status),
    ["revised", "revised", "missing", "unchanged", "revised", "revised"],
  );
  assert.deepEqual(
    results.map((result) =>
      result.status === "missing" ? undefined : result.entry.origin,
    ),
    ["saved", "imported", undefined, "saved", "saved", "imported"],
  );
  assert.deepEqual(results[0].differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.deepEqual(results[1].differences, {
    text: true,
    version: true,
    origin: false,
  });
  assert.deepEqual(results[3].differences, {
    text: false,
    version: false,
    origin: false,
  });
  assert.equal(results[0].entry.text, zetaSameVersion);
  assert.equal(results[1].entry.text, alphaRevision);
  assert.deepEqual(results[0], results[4]);
  assert.deepEqual(results[1], results[5]);

  const independentResults = await Promise.all(
    selected.map(async (entry) => {
      const listing = await verify.list();
      return reconcileLibraryRevisionSelection(entry, {
        list: async () => listing,
      });
    }),
  );
  assert.deepEqual(results, independentResults);

  const freshSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(freshSnapshot.unreadable, []);
  assert.deepEqual(
    freshSnapshot.candidates.map(
      ({ source, entry }) => `${source}:${entry.name}`,
    ),
    ["imported:alpha-imported", "saved:alpha-imported", "saved:zeta-saved"],
  );
  const freshByKey = new Map(
    freshSnapshot.candidates.map(({ source, entry }) => [
      `${source}:${entry.name}`,
      entry,
    ]),
  );
  assert.equal(
    freshByKey.get("saved:zeta-saved").description,
    "New zeta saved contents",
  );
  assert.equal(
    freshByKey.get("imported:alpha-imported").description,
    "Revised alpha imported contents",
  );
  assert.deepEqual(freshByKey.get("saved:zeta-saved").tasks.value, [
    { verb: "audit", object: "zeta" },
  ]);
  assert.deepEqual(freshByKey.get("imported:alpha-imported").tasks.value, [
    { verb: "audit", object: "alpha" },
  ]);

  // The original snapshot remains the exact selection view, even after the writer changed disk.
  assert.equal(
    byOriginAndName.get("saved:zeta-saved").description,
    "Old zeta saved",
  );
  assert.deepEqual(byOriginAndName.get("saved:zeta-saved").tasks.value, [
    { verb: "inspect", object: "zeta" },
  ]);
  assert.equal(
    byOriginAndName.get("imported:alpha-imported").description,
    "Old alpha imported",
  );
  assert.deepEqual(byOriginAndName.get("imported:alpha-imported").tasks.value, [
    { verb: "inspect", object: "alpha" },
  ]);
});
