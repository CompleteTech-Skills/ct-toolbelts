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
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  buildLibraryVersionDirectory,
  readLibraryVersionDirectory,
} from "../packages/core/src/library-version-directory.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function beltYaml({ name, version, description = "Synthetic test belt" }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "check synthetic fixture"',
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function createClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-version-directory-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const entries = [];
  for (const name of names) {
    entries.push([name, await readFile(join(root, name), "utf8")]);
  }
  return entries;
}

test("finds identical name and version across saved and imported origins without choosing a preferred copy", async (t) => {
  const root = await makeRoot(t);
  const library = openBeltLibrary({
    root,
    read: readByOrigin,
    now: createClock("2026-12-30T12:00:00.000Z"),
  });

  const saved = await library.put(
    beltYaml({
      name: "shared-belt",
      version: "1.2.3",
      description: "Saved copy",
    }),
    "saved",
  );
  const imported = await library.put(
    beltYaml({
      name: "shared-belt",
      version: "1.2.3",
      description: "Imported copy",
    }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const beforeFiles = await snapshotFiles(root);
  let listCalls = 0;
  const countingReader = {
    async listDetailed() {
      listCalls += 1;
      return library.listDetailed();
    },
  };

  const directory = await readLibraryVersionDirectory(countingReader);
  assert.equal(listCalls, 1);
  assert.equal(directory.complete, true);
  assert.deepEqual(directory.problems, { unreadable: [], rejected: [] });
  assert.deepEqual(await snapshotFiles(root), beforeFiles);

  const lookup = directory.find("shared-belt", "1.2.3");
  assert.equal(lookup.status, "found");
  assert.equal(lookup.complete, true);
  assert.deepEqual(lookup.problems, { unreadable: [], rejected: [] });
  assert.deepEqual(lookup.copies, [
    {
      id: imported.entry.id,
      origin: "imported",
      storedAt: imported.entry.storedAt,
      name: "shared-belt",
      version: "1.2.3",
    },
    {
      id: saved.entry.id,
      origin: "saved",
      storedAt: saved.entry.storedAt,
      name: "shared-belt",
      version: "1.2.3",
    },
  ]);

  const missing = directory.find("shared-belt", "9.9.9");
  assert.equal(missing.status, "absent");
  assert.equal(missing.complete, true);
  assert.deepEqual(missing.copies, []);
  assert.deepEqual(missing.problems, { unreadable: [], rejected: [] });

  // Mutating returned results does not change the directory.
  lookup.copies.pop();
  const lookupAgain = directory.find("shared-belt", "1.2.3");
  assert.equal(lookupAgain.copies.length, 2);
});

test("keeps prereleases and build metadata as distinct exact versions", async (t) => {
  const root = await makeRoot(t);
  const library = openBeltLibrary({
    root,
    read: readByOrigin,
    now: createClock("2026-12-30T12:00:00.000Z"),
  });

  const versions = [
    ["release-belt", "1.0.0", "saved"],
    ["pre-belt", "1.0.0-alpha.1", "saved"],
    ["pre-build-1", "1.0.0-alpha.1+build.1", "saved"],
    ["pre-build-2", "1.0.0-alpha.1+build.2", "imported"],
    ["meta-1", "1.0.0+exp.sha.1", "saved"],
    ["meta-2", "1.0.0+exp.sha.2", "imported"],
  ];

  const stored = new Map();
  for (const [name, version, origin] of versions) {
    const result = await library.put(beltYaml({ name, version }), origin);
    assert.equal(result.status, "stored");
    stored.set(`${name}@${version}`, result.entry);
  }

  const directory = await readLibraryVersionDirectory(library);
  assert.equal(directory.complete, true);

  for (const [name, version] of versions) {
    const entry = stored.get(`${name}@${version}`);
    const match = directory.find(name, version);
    assert.equal(match.status, "found");
    assert.deepEqual(match.copies, [
      {
        id: entry.id,
        origin: entry.origin,
        storedAt: entry.storedAt,
        name: entry.name,
        version: entry.version,
      },
    ]);
  }

  // Build metadata is part of the exact lookup key.
  assert.equal(directory.find("pre-build-1", "1.0.0-alpha.1").status, "absent");
  assert.equal(directory.find("pre-belt", "1.0.0").status, "absent");
  assert.equal(directory.find("meta-1", "1.0.0+exp.sha.2").status, "absent");
});

test("preserves case distinctions in both belt name and version", async (t) => {
  const root = await makeRoot(t);
  const parseSynthetic = (text) => {
    const nameMatch = /^name: (.+)$/m.exec(text);
    const versionMatch = /^version: (.+)$/m.exec(text);
    if (!nameMatch || !versionMatch) {
      return { ok: false, problems: [{ message: "Missing identity" }] };
    }
    return {
      ok: true,
      belt: { name: nameMatch[1], version: versionMatch[1] },
    };
  };

  const library = openBeltLibrary({
    root,
    read: parseSynthetic,
    now: createClock("2026-12-30T12:00:00.000Z"),
  });

  const lower = await library.put(
    "name: demo-belt\nversion: 1.0.0-alpha+builda\n",
    "saved",
  );
  const upperName = await library.put(
    "name: Demo-Belt\nversion: 1.0.0-alpha+builda\n",
    "saved",
  );
  const upperVersion = await library.put(
    "name: demo-belt\nversion: 1.0.0-Alpha+BuildA\n",
    "imported",
  );
  assert.equal(lower.status, "stored");
  assert.equal(upperName.status, "stored");
  assert.equal(upperVersion.status, "stored");

  const directory = await readLibraryVersionDirectory(library);
  assert.equal(directory.complete, true);
  assert.equal(directory.names.length, 2);

  assert.deepEqual(
    directory.find("demo-belt", "1.0.0-alpha+builda").copies.map((c) => c.id),
    [lower.entry.id],
  );
  assert.deepEqual(
    directory.find("Demo-Belt", "1.0.0-alpha+builda").copies.map((c) => c.id),
    [upperName.entry.id],
  );
  assert.deepEqual(
    directory.find("demo-belt", "1.0.0-Alpha+BuildA").copies.map((c) => c.id),
    [upperVersion.entry.id],
  );
  assert.equal(
    directory.find("DEMO-BELT", "1.0.0-alpha+builda").status,
    "absent",
  );
});

test("returns rejected and unreadable listing problems separately so missing lookups are incomplete", async (t) => {
  const root = await makeRoot(t);
  const library = openBeltLibrary({
    root,
    read: readByOrigin,
    now: createClock("2026-12-30T12:00:00.000Z"),
  });

  const valid = await library.put(
    beltYaml({ name: "healthy-belt", version: "1.0.0" }),
    "saved",
  );
  const broken = await library.put(
    beltYaml({ name: "rejected-belt", version: "2.0.0" }),
    "imported",
  );
  assert.equal(valid.status, "stored");
  assert.equal(broken.status, "stored");

  const brokenPath = join(root, `${broken.entry.id}.json`);
  const brokenRecord = JSON.parse(await readFile(brokenPath, "utf8"));
  brokenRecord.text = beltYaml({
    name: "rejected-belt",
    version: "2.0.0",
    description: "",
  }).replace('description: ""', "description: 7");
  await writeFile(brokenPath, JSON.stringify(brokenRecord));
  await writeFile(join(root, "corrupt.json"), "{");

  const beforeFiles = await snapshotFiles(root);
  const directory = await readLibraryVersionDirectory(library);
  assert.deepEqual(await snapshotFiles(root), beforeFiles);

  assert.equal(directory.complete, false);
  assert.deepEqual(directory.problems.unreadable, [{ file: "corrupt.json" }]);
  assert.equal(directory.problems.rejected.length, 1);
  assert.equal(directory.problems.rejected[0].file, `${broken.entry.id}.json`);
  assert.equal(directory.problems.rejected[0].origin, "imported");
  assert.equal(directory.problems.rejected[0].problems.length, 1);

  const missing = directory.find("rejected-belt", "2.0.0");
  assert.equal(missing.status, "incomplete");
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.copies, []);
  assert.deepEqual(missing.problems.unreadable, [{ file: "corrupt.json" }]);
  assert.equal(missing.problems.rejected.length, 1);

  const present = directory.find("healthy-belt", "1.0.0");
  assert.equal(present.status, "found");
  assert.equal(present.complete, false);
  assert.equal(present.copies.length, 1);
  assert.equal(present.copies[0].id, valid.entry.id);
  assert.deepEqual(present.problems.unreadable, [{ file: "corrupt.json" }]);
  assert.equal(present.problems.rejected.length, 1);

  // Mutating returned problem arrays does not affect later lookups.
  missing.problems.unreadable.pop();
  assert.equal(
    directory.find("rejected-belt", "2.0.0").problems.unreadable.length,
    1,
  );
});

test("keeps each directory snapshot consistent across a replacement between listings", async (t) => {
  const root = await makeRoot(t);
  const library = openBeltLibrary({
    root,
    read: readByOrigin,
    now: createClock("2026-12-30T12:00:00.000Z"),
  });

  const v1Text = beltYaml({ name: "evolving-belt", version: "1.0.0" });
  const v2Text = beltYaml({ name: "evolving-belt", version: "2.0.0" });

  const initial = await library.put(v1Text, "saved");
  assert.equal(initial.status, "stored");

  const firstDirectory = await readLibraryVersionDirectory(library);

  const replaced = await library.replaceIfUnchanged(
    initial.entry.id,
    v1Text,
    v2Text,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const secondDirectory = await readLibraryVersionDirectory(library);

  // First snapshot remains pinned to its listing.
  assert.equal(firstDirectory.find("evolving-belt", "1.0.0").status, "found");
  assert.equal(firstDirectory.find("evolving-belt", "2.0.0").status, "absent");
  assert.equal(
    firstDirectory.find("evolving-belt", "1.0.0").copies[0].storedAt,
    initial.entry.storedAt,
  );

  // Second snapshot reflects the replacement.
  assert.equal(secondDirectory.find("evolving-belt", "1.0.0").status, "absent");
  assert.equal(secondDirectory.find("evolving-belt", "2.0.0").status, "found");
  assert.equal(
    secondDirectory.find("evolving-belt", "2.0.0").copies[0].storedAt,
    replaced.entry.storedAt,
  );
});

test("buildLibraryVersionDirectory handles prototype property names safely", () => {
  const directory = buildLibraryVersionDirectory({
    entries: [
      {
        id: "a".repeat(64),
        origin: "saved",
        storedAt: "2026-12-30T12:00:00.000Z",
        name: "__proto__",
        version: "constructor",
      },
    ],
    unreadable: [],
    rejected: [],
  });

  const found = directory.find("__proto__", "constructor");
  assert.equal(found.status, "found");
  assert.equal(found.copies.length, 1);
  assert.equal(directory.find("toString", "valueOf").status, "absent");
});
