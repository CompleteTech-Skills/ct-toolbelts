import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  EXPORT_CLEARANCE_NOTICE,
  reviewLibraryPortability,
} from "../packages/core/src/library-portability-review.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(name = "site-check") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit,
  };
}

function server(name, origin = {}) {
  return {
    kind: "tool",
    server: name,
    ...origin,
    tools: [{ name: `${name}_tool`, fingerprint }],
  };
}

function belt(name, version, items) {
  return {
    format_version: 1,
    name,
    version,
    items,
  };
}

function serialize(value, eol = "\n") {
  return `${JSON.stringify(value, null, 2).replace(/\n/g, eol)}${eol}`;
}

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "library-portability-review-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const contents = new Map();
  for (const name of names) {
    contents.set(name, await readFile(join(root, name), "utf8"));
  }
  return { names, contents };
}

test("reviews same-name entries from different origins, flags local-only server, and sees corrected replacement from a second handle", async (t) => {
  const root = await sandbox(t);
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 0, 2, 3, 4, clock++));
  const handleA = openBeltLibrary({ root, read: readByOrigin, now });
  const handleB = openBeltLibrary({ root, read: readByOrigin, now });

  const localOnlySaved = belt("shared-belt", "1.0.0", [
    skill(),
    server("local-tools"),
  ]);
  const portableImported = belt("shared-belt", "1.0.0", [
    skill(),
    server("remote-tools", { url: "https://tools.example.org/mcp" }),
  ]);
  const portableSaved = belt("alpha-belt", "2.0.0", [
    skill("alpha-check"),
    server("npm-tools", { package: "npm:@example-org/tools@1.2.3" }),
  ]);

  const savedPut = await handleA.put(
    serialize(localOnlySaved, "\r\n"),
    "saved",
  );
  const importedPut = await handleA.put(
    serialize(portableImported),
    "imported",
  );
  const alphaPut = await handleA.put(serialize(portableSaved), "saved");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(alphaPut.status, "stored");

  const before = await snapshotFiles(root);
  const initial = await reviewLibraryPortability(handleB);
  const after = await snapshotFiles(root);

  assert.deepEqual(after.names, before.names);
  for (const name of before.names) {
    assert.equal(after.contents.get(name), before.contents.get(name));
  }

  assert.equal(initial.ok, false);
  assert.equal(initial.exportCleared, false);
  assert.equal(initial.notice, EXPORT_CLEARANCE_NOTICE);
  assert.match(initial.notice, /does not clear a belt for export/i);
  assert.equal(initial.listError, undefined);
  assert.deepEqual(initial.unreadable, []);
  assert.deepEqual(initial.summary, {
    total: 3,
    formatPortable: 2,
    needsEditing: 1,
    saved: 2,
    imported: 1,
    unreadable: 0,
    listingFailed: false,
  });

  assert.deepEqual(
    initial.byOrigin.saved.map((entry) => ({
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
      formatPortable: entry.formatPortable,
      needsEditing: entry.needsEditing,
      exportCleared: entry.exportCleared,
    })),
    [
      {
        id: alphaPut.entry.id,
        origin: "saved",
        name: "alpha-belt",
        version: "2.0.0",
        formatPortable: true,
        needsEditing: false,
        exportCleared: false,
      },
      {
        id: savedPut.entry.id,
        origin: "saved",
        name: "shared-belt",
        version: "1.0.0",
        formatPortable: false,
        needsEditing: true,
        exportCleared: false,
      },
    ],
  );
  assert.deepEqual(
    initial.byOrigin.imported.map((entry) => ({
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
      formatPortable: entry.formatPortable,
      needsEditing: entry.needsEditing,
      exportCleared: entry.exportCleared,
    })),
    [
      {
        id: importedPut.entry.id,
        origin: "imported",
        name: "shared-belt",
        version: "1.0.0",
        formatPortable: true,
        needsEditing: false,
        exportCleared: false,
      },
    ],
  );

  assert.deepEqual(
    initial.entries.map((entry) => `${entry.name}:${entry.origin}`),
    ["alpha-belt:saved", "shared-belt:imported", "shared-belt:saved"],
  );

  const flagged = initial.byOrigin.saved[1];
  assert.deepEqual(flagged.sharedProblems, []);
  assert.deepEqual(flagged.localOnlyProblems, []);
  assert.deepEqual(flagged.portableOnlyProblems, [
    {
      line: 13,
      field: "items[1]",
      message: "Portable tool servers require an origin.",
      fix: "Add exactly one package or URL origin.",
    },
  ]);

  const corrected = belt("shared-belt", "1.0.1", [
    skill(),
    server("local-tools", { package: "npm:@example-org/local-tools@1.0.0" }),
  ]);
  const replaced = await handleB.replaceIfUnchanged(
    savedPut.entry.id,
    savedPut.entry.text,
    serialize(corrected),
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const recheck = await reviewLibraryPortability(handleA);
  assert.equal(recheck.ok, true);
  assert.equal(recheck.exportCleared, false);
  assert.equal(recheck.notice, EXPORT_CLEARANCE_NOTICE);
  assert.deepEqual(recheck.summary, {
    total: 3,
    formatPortable: 3,
    needsEditing: 0,
    saved: 2,
    imported: 1,
    unreadable: 0,
    listingFailed: false,
  });
  assert.equal(recheck.byOrigin.saved[1].version, "1.0.1");
  assert.equal(recheck.byOrigin.saved[1].formatPortable, true);
  assert.equal(recheck.byOrigin.saved[1].needsEditing, false);
  assert.equal(recheck.byOrigin.saved[1].exportCleared, false);
  assert.deepEqual(recheck.byOrigin.saved[1].portableOnlyProblems, []);
});

test("preserves unreadable library entries separately from readable entries", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => new Date("2026-01-02T03:04:05.000Z"),
  });

  const valid = await lib.put(
    serialize(
      belt("clean-belt", "1.0.0", [
        skill(),
        server("npm-tools", { package: "npm:@example-org/tools@1.2.3" }),
      ]),
    ),
    "saved",
  );
  assert.equal(valid.status, "stored");

  const badFileA = `${"a".repeat(64)}.json`;
  const badFileB = `${"b".repeat(64)}.json`;
  await writeFile(join(root, badFileB), "{not json");
  await writeFile(join(root, badFileA), "{}");

  const result = await reviewLibraryPortability(lib);
  assert.equal(result.ok, false);
  assert.equal(result.exportCleared, false);
  assert.equal(result.listError, undefined);
  assert.deepEqual(result.unreadable, [badFileA, badFileB]);
  assert.deepEqual(result.summary, {
    total: 1,
    formatPortable: 1,
    needsEditing: 0,
    saved: 1,
    imported: 0,
    unreadable: 2,
    listingFailed: false,
  });
  assert.equal(result.byOrigin.saved.length, 1);
  assert.equal(result.byOrigin.saved[0].id, valid.entry.id);
});

test("preserves library listing failures separately from unreadable entries", async () => {
  const error = Object.assign(new Error("permission denied"), {
    code: "EACCES",
  });
  const failingLibrary = {
    async list() {
      throw error;
    },
  };

  const result = await reviewLibraryPortability(failingLibrary);
  assert.equal(result.ok, false);
  assert.equal(result.exportCleared, false);
  assert.equal(result.notice, EXPORT_CLEARANCE_NOTICE);
  assert.deepEqual(result.listError, {
    message: "permission denied",
    code: "EACCES",
  });
  assert.deepEqual(result.unreadable, []);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.byOrigin, { saved: [], imported: [] });
  assert.deepEqual(result.summary, {
    total: 0,
    formatPortable: 0,
    needsEditing: 0,
    saved: 0,
    imported: 0,
    unreadable: 0,
    listingFailed: true,
  });
});

test("reports an empty library cleanly while still stating format checks do not clear export", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => new Date("2026-01-02T03:04:05.000Z"),
  });

  const result = await reviewLibraryPortability(lib);
  assert.equal(result.ok, true);
  assert.equal(result.exportCleared, false);
  assert.equal(result.notice, EXPORT_CLEARANCE_NOTICE);
  assert.equal(result.listError, undefined);
  assert.deepEqual(result.unreadable, []);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.byOrigin, { saved: [], imported: [] });
  assert.deepEqual(result.summary, {
    total: 0,
    formatPortable: 0,
    needsEditing: 0,
    saved: 0,
    imported: 0,
    unreadable: 0,
    listingFailed: false,
  });
});

test("treats malformed entries from a custom library reader as unreadable", async () => {
  const customLibrary = {
    async list() {
      return {
        entries: [
          {
            id: "bad-origin-id",
            origin: "unknown",
            storedAt: "2026-01-02T03:04:05.000Z",
            name: "bad",
            version: "1.0.0",
            text: "{}",
          },
        ],
        unreadable: [],
      };
    },
  };

  const result = await reviewLibraryPortability(customLibrary);
  assert.equal(result.ok, false);
  assert.equal(result.exportCleared, false);
  assert.deepEqual(result.unreadable, ["bad-origin-id"]);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.summary, {
    total: 0,
    formatPortable: 0,
    needsEditing: 0,
    saved: 0,
    imported: 0,
    unreadable: 1,
    listingFailed: false,
  });
});
