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
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { comparePairedLibraryRevisions } from "../packages/picker/src/library-paired-revision-text-changes.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FIXED_TIME = "2026-06-01T12:00:00.000Z";

function beltText({
  name = "sample",
  version = "1.0.0",
  order = ["alpha", "beta"],
  alphaCommit = COMMIT_A,
  comment = "",
  swapAlphaKeys = false,
} = {}) {
  const items = {
    alpha: swapAlphaKeys
      ? [
          "  - kind: skill",
          "    repo: github.com/example/skills",
          "    name: alpha",
          "    path: skills/alpha",
          `    commit: ${alphaCommit}`,
        ]
      : [
          "  - kind: skill",
          "    name: alpha",
          "    repo: github.com/example/skills",
          "    path: skills/alpha",
          `    commit: ${alphaCommit}`,
        ],
    beta: [
      "  - kind: skill",
      "    name: beta",
      "    repo: github.com/example/skills",
      "    path: skills/beta",
      `    commit: ${COMMIT_A}`,
    ],
  };
  const header = comment ? [`# ${comment}`] : [];
  return [
    ...header,
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "description: Sample belt",
    "items:",
    ...order.flatMap((itemName) => items[itemName]),
    "",
  ].join("\n");
}

function openFixtureLibrary(root, now = () => new Date(FIXED_TIME)) {
  return openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now,
  });
}

async function setupPair(t, now = () => new Date(FIXED_TIME)) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-paired-revision-text-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openFixtureLibrary(root, now);
  const initial = beltText();
  const savedPut = await library.put(initial, "saved");
  const importedPut = await library.put(initial, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  return {
    root,
    library,
    baseline: { saved: savedPut.entry, imported: importedPut.entry },
  };
}

function viewText(view) {
  function flatten(node) {
    if (typeof node === "string") return node;
    return (node.children ?? []).map(flatten).join(" ");
  }
  return view.body.map(flatten).join(" ");
}

test("explains simultaneous comment and pin edits with equal timestamps and preserves layout", async (t) => {
  const { root, library, baseline } = await setupPair(t);
  const beforeFiles = (await readdir(root)).sort();

  const savedEdit = await library.replaceIfUnchanged(
    baseline.saved.id,
    baseline.saved.text,
    beltText({ comment: "personal formatting note", swapAlphaKeys: true }),
    "saved",
  );
  const importedEdit = await library.replaceIfUnchanged(
    baseline.imported.id,
    baseline.imported.text,
    beltText({ alphaCommit: COMMIT_B }),
    "imported",
  );
  assert.equal(savedEdit.status, "stored");
  assert.equal(importedEdit.status, "stored");
  assert.equal(savedEdit.entry.storedAt, baseline.saved.storedAt);
  assert.equal(importedEdit.entry.storedAt, baseline.imported.storedAt);

  const result = await comparePairedLibraryRevisions(baseline, library);
  const afterFiles = (await readdir(root)).sort();

  assert.deepEqual(afterFiles, beforeFiles);
  assert.equal(result.status, "ready");
  assert.equal(result.saved.status, "text-only");
  assert.equal(result.saved.origin, "saved");
  assert.equal(result.saved.current.id, savedEdit.entry.id);
  assert.equal(result.saved.current.text, savedEdit.entry.text);
  assert.equal(result.imported.status, "definition-changed");
  assert.equal(result.imported.origin, "imported");
  assert.equal(result.imported.current.id, importedEdit.entry.id);
  assert.equal(result.imported.current.text, importedEdit.entry.text);

  const text = viewText(result.view);
  assert.match(text, /Saved copy.*formatting only changed/);
  assert.match(text, /Imported copy.*item content or belt definition changed/);

  const savedDisk = JSON.parse(
    await readFile(join(root, `${baseline.saved.id}.json`), "utf8"),
  );
  const importedDisk = JSON.parse(
    await readFile(join(root, `${baseline.imported.id}.json`), "utf8"),
  );
  assert.equal(savedDisk.origin, "saved");
  assert.equal(importedDisk.origin, "imported");
});

test("classifies reversed item order as a definition change at the same version", async (t) => {
  const { library, baseline } = await setupPair(t);

  const savedEdit = await library.replaceIfUnchanged(
    baseline.saved.id,
    baseline.saved.text,
    beltText({ order: ["beta", "alpha"] }),
    "saved",
  );
  const importedEdit = await library.replaceIfUnchanged(
    baseline.imported.id,
    baseline.imported.text,
    beltText({ comment: "comment only" }),
    "imported",
  );
  assert.equal(savedEdit.status, "stored");
  assert.equal(importedEdit.status, "stored");

  const result = await comparePairedLibraryRevisions(baseline, library);

  assert.equal(result.status, "ready");
  assert.equal(result.saved.status, "definition-changed");
  assert.equal(result.saved.version, baseline.saved.version);
  assert.equal(result.imported.status, "text-only");
  assert.equal(result.imported.version, baseline.imported.version);
});

test("requires a fresh read when a record is replaced between reads and never shows a stable comparison", async (t) => {
  const { library, baseline } = await setupPair(t);
  let importedReads = 0;
  let edits = 0;
  const unstableReader = {
    async get(id) {
      const entry = await library.get(id);
      if (id === baseline.imported.id) {
        importedReads += 1;
        if (importedReads === 1 || importedReads === 3) {
          edits += 1;
          await library.put(
            beltText({ comment: `concurrent replacement ${edits}` }),
            "imported",
            { replace: true },
          );
        }
      }
      return entry;
    },
  };

  const result = await comparePairedLibraryRevisions(baseline, unstableReader);

  assert.equal(result.status, "refresh");
  assert.equal(result.refreshSide, "imported");
  assert.equal(result.reason, "replaced");
  assert.equal(result.imported.status, "refresh");
  assert.equal(result.saved.status, "deferred");
  const text = viewText(result.view);
  assert.match(text, /Imported copy.*requires a fresh read.*replaced/);
  assert.match(text, /Saved copy.*requires a fresh read together/);
});

test("reports an unreadable copy without presenting a stable comparison", async (t) => {
  const { root, library, baseline } = await setupPair(t);
  await writeFile(
    join(root, `${baseline.imported.id}.json`),
    "{corrupted json",
    "utf8",
  );

  const diskResult = await comparePairedLibraryRevisions(baseline, library);
  assert.equal(diskResult.status, "refresh");
  assert.equal(diskResult.refreshSide, "imported");
  assert.equal(diskResult.reason, "disappeared");
  assert.equal(diskResult.saved.status, "deferred");
  assert.equal(diskResult.imported.status, "refresh");

  const rejectingReader = {
    async get(id) {
      if (id === baseline.saved.id) {
        throw new Error("synthetic read error");
      }
      return library.get(id);
    },
  };
  const rejectedResult = await comparePairedLibraryRevisions(
    baseline,
    rejectingReader,
  );
  assert.equal(rejectedResult.status, "refresh");
  assert.equal(rejectedResult.refreshSide, "saved");
  assert.equal(rejectedResult.reason, "unreadable");
  assert.equal(rejectedResult.imported.status, "deferred");
  assert.match(
    viewText(rejectedResult.view),
    /Saved copy.*requires a fresh read.*could not be read/,
  );
});

test("retries cleanly from a second library handle sharing the same storage", async (t) => {
  const { root, library, baseline } = await setupPair(t);
  const secondHandle = openFixtureLibrary(root);

  await library.replaceIfUnchanged(
    baseline.saved.id,
    baseline.saved.text,
    beltText({ comment: "updated by first handle" }),
    "saved",
  );
  await secondHandle.replaceIfUnchanged(
    baseline.imported.id,
    baseline.imported.text,
    beltText({ alphaCommit: COMMIT_B }),
    "imported",
  );

  let raced = false;
  const racingHandle = {
    async get(id) {
      const entry = await library.get(id);
      if (!raced && id === baseline.imported.id) {
        raced = true;
        await secondHandle.put(
          beltText({ alphaCommit: COMMIT_B, comment: "settled on retry" }),
          "imported",
          { replace: true },
        );
      }
      return entry;
    },
  };

  const result = await comparePairedLibraryRevisions(baseline, racingHandle);

  assert.equal(raced, true);
  assert.equal(result.status, "ready");
  assert.equal(result.saved.status, "text-only");
  assert.equal(result.imported.status, "definition-changed");
  assert.match(result.imported.current.text, /settled on retry/);
  assert.equal(result.saved.origin, "saved");
  assert.equal(result.imported.origin, "imported");
});

test("rejects mismatched origin metadata and unparseable baselines safely", async (t) => {
  const { library, baseline } = await setupPair(t);

  const wrongOrigin = await comparePairedLibraryRevisions(
    {
      saved: { ...baseline.saved, origin: "imported" },
      imported: baseline.imported,
    },
    library,
  );
  assert.equal(wrongOrigin.status, "refresh");
  assert.equal(wrongOrigin.refreshSide, "saved");
  assert.equal(wrongOrigin.reason, "unreadable");

  const invalidBaseline = await comparePairedLibraryRevisions(
    {
      saved: baseline.saved,
      imported: { ...baseline.imported, text: "not: [valid yaml" },
    },
    library,
  );
  assert.equal(invalidBaseline.status, "refresh");
  assert.equal(invalidBaseline.refreshSide, "imported");
  assert.equal(invalidBaseline.reason, "invalid-comparison");
  assert.match(
    viewText(invalidBaseline.view),
    /Imported copy.*could not be parsed/,
  );
});
