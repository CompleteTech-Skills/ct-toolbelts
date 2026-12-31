import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import test from "node:test";
import {
  libraryRoot,
  openBeltLibrary,
} from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeSavedBelt({
  name,
  version,
  description,
  task,
  server,
  toolName,
  fingerprint,
  eol = "\r\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function makeImportedBelt({
  name,
  version,
  description,
  task,
  skillName,
  skillPath,
  commit,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "category: documents-and-files",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${skillPath}`,
    `    commit: ${commit}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function openHandle(root, isoTime) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(isoTime),
  });
}

function sortExpected(entries) {
  return [...entries].sort((a, b) =>
    a.name < b.name
      ? -1
      : a.name > b.name
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
}

async function assertLibraryState(library, expectedMap, absentIds = []) {
  const expectedEntries = sortExpected(expectedMap.values());
  const expectedDetailed = expectedEntries.map(
    ({ id, origin, storedAt, name, version }) => ({
      id,
      origin,
      storedAt,
      name,
      version,
    }),
  );

  const listing = await library.list();
  assert.deepEqual(listing.unreadable, []);
  assert.deepEqual(listing.entries, expectedEntries);

  const detailed = await library.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.deepEqual(detailed.entries, expectedDetailed);

  for (const expected of expectedEntries) {
    assert.deepEqual(await library.get(expected.id), expected);
  }
  for (const absentId of absentIds) {
    assert.equal(await library.get(absentId), undefined);
  }
}

test("libraryRoot resolves independent per-user roots from synthetic platform inputs", () => {
  const linuxFirst = libraryRoot(
    "linux",
    { XDG_DATA_HOME: "/synthetic/data/one" },
    "/synthetic/home/one",
  );
  const linuxSecond = libraryRoot(
    "linux",
    { XDG_DATA_HOME: "/synthetic/data/two" },
    "/synthetic/home/two",
  );
  const linuxRelativeFallback = libraryRoot(
    "linux",
    { XDG_DATA_HOME: "relative/data" },
    "/synthetic/home/three",
  );
  assert.equal(linuxFirst, "/synthetic/data/one/ct-toolbelts/belts");
  assert.equal(linuxSecond, "/synthetic/data/two/ct-toolbelts/belts");
  assert.equal(
    linuxRelativeFallback,
    "/synthetic/home/three/.local/share/ct-toolbelts/belts",
  );
  assert.notEqual(linuxFirst, linuxSecond);
  assert.equal(posix.isAbsolute(linuxFirst), true);
  assert.equal(posix.isAbsolute(linuxRelativeFallback), true);

  const darwinFirst = libraryRoot("darwin", {}, "/Synthetic/Users/one");
  const darwinSecond = libraryRoot("darwin", {}, "/Synthetic/Users/two");
  assert.equal(
    darwinFirst,
    "/Synthetic/Users/one/Library/Application Support/ct-toolbelts/belts",
  );
  assert.equal(
    darwinSecond,
    "/Synthetic/Users/two/Library/Application Support/ct-toolbelts/belts",
  );
  assert.notEqual(darwinFirst, darwinSecond);
  assert.equal(posix.isAbsolute(darwinFirst), true);

  const winFirst = libraryRoot(
    "win32",
    { LOCALAPPDATA: "C:\\Synthetic\\Data\\One" },
    "C:\\Synthetic\\Users\\One",
  );
  const winSecond = libraryRoot(
    "win32",
    { LOCALAPPDATA: "relative\\data" },
    "C:\\Synthetic\\Users\\Two",
  );
  assert.equal(winFirst, "C:\\Synthetic\\Data\\One\\ct-toolbelts\\belts");
  assert.equal(
    winSecond,
    "C:\\Synthetic\\Users\\Two\\AppData\\Local\\ct-toolbelts\\belts",
  );
  assert.notEqual(winFirst, winSecond);
  assert.equal(win32.isAbsolute(winFirst), true);
  assert.equal(win32.isAbsolute(winSecond), true);

  assert.throws(
    () => libraryRoot("freebsd", {}, "/synthetic/home/one"),
    /Unsupported platform/,
  );
  assert.throws(
    () => libraryRoot("linux", {}, "relative/home"),
    /Home must be absolute/,
  );
  assert.throws(
    () => libraryRoot("win32", {}, "Users\\One"),
    /Home must be absolute/,
  );
});

test("two roots with matching names and versions keep origin metadata, reads, listings, and revision selections independent", async (t) => {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), "library-origin-roots-")),
  );
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const rootA = join(workspace, "root-a");
  const rootB = join(workspace, "root-b");

  // Multiple handles per root.
  const aWriter = openHandle(rootA, "2026-08-01T10:00:00.000Z");
  const aAltWriter = openHandle(rootA, "2026-08-01T10:05:00.000Z");
  const aReader = openHandle(rootA, "2026-08-01T10:10:00.000Z");

  const bWriter = openHandle(rootB, "2026-08-01T11:00:00.000Z");
  const bAltWriter = openHandle(rootB, "2026-08-01T11:05:00.000Z");
  const bReader = openHandle(rootB, "2026-08-01T11:10:00.000Z");

  const fixtures = {
    aSharedSavedV1: makeSavedBelt({
      name: "shared-pair",
      version: "1.0.0",
      description: "Root A saved v1",
      task: "check root a local",
      server: "root-a-tools",
      toolName: "run_a",
      fingerprint: FINGERPRINT_A,
    }),
    aSharedSavedV2: makeSavedBelt({
      name: "shared-pair",
      version: "1.0.0",
      description: "Root A saved updated",
      task: "verify root a local",
      server: "root-a-tools",
      toolName: "run_a_v2",
      fingerprint: FINGERPRINT_B,
    }),
    aSharedImportedV1: makeImportedBelt({
      name: "shared-pair",
      version: "1.0.0",
      description: "Root A imported v1",
      task: "summarize root a notes",
      skillName: "a-notes",
      skillPath: "skills/a-notes",
      commit: COMMIT_A,
    }),
    aSharedImportedV2: makeImportedBelt({
      name: "shared-pair",
      version: "2.0.0",
      description: "Root A imported v2",
      task: "publish root a notes",
      skillName: "a-notes-v2",
      skillPath: "skills/a-notes-v2",
      commit: COMMIT_B,
    }),
    bSharedSavedV1: makeSavedBelt({
      name: "shared-pair",
      version: "1.0.0",
      description: "Root B saved v1",
      task: "check root b local",
      server: "root-b-tools",
      toolName: "run_b",
      fingerprint: FINGERPRINT_A,
    }),
    bSharedImportedV1: makeImportedBelt({
      name: "shared-pair",
      version: "1.0.0",
      description: "Root B imported v1",
      task: "summarize root b notes",
      skillName: "b-notes",
      skillPath: "skills/b-notes",
      commit: COMMIT_A,
    }),
    bSharedImportedV2: makeImportedBelt({
      name: "shared-pair",
      version: "1.0.0",
      description: "Root B imported updated",
      task: "review root b notes",
      skillName: "b-notes-v2",
      skillPath: "skills/b-notes-v2",
      commit: COMMIT_B,
    }),
    aPartialSaved: makeSavedBelt({
      name: "partial-origin",
      version: "1.0.0",
      description: "Root A partial saved",
      task: "check partial a",
      server: "partial-a",
      toolName: "check_a",
      fingerprint: FINGERPRINT_A,
    }),
    aPartialImported: makeImportedBelt({
      name: "partial-origin",
      version: "1.0.0",
      description: "Root A partial imported",
      task: "draft partial a",
      skillName: "partial-a-skill",
      skillPath: "skills/partial-a",
      commit: COMMIT_A,
    }),
    bPartialSaved: makeSavedBelt({
      name: "partial-origin",
      version: "1.0.0",
      description: "Root B partial saved",
      task: "check partial b",
      server: "partial-b",
      toolName: "check_b",
      fingerprint: FINGERPRINT_B,
    }),
    aOnlyImported: makeImportedBelt({
      name: "root-a-only",
      version: "1.0.0",
      description: "Root A only imported",
      task: "archive root a only",
      skillName: "only-a-skill",
      skillPath: "skills/only-a",
      commit: COMMIT_A,
    }),
  };

  // Seed Root A: same-name saved+imported pair, partial-origin pair, and root-a-only imported.
  const aSharedSavedInit = await aWriter.put(fixtures.aSharedSavedV1, "saved");
  const aSharedImportedInit = await aAltWriter.put(
    fixtures.aSharedImportedV1,
    "imported",
  );
  const aPartialSavedInit = await aWriter.put(fixtures.aPartialSaved, "saved");
  const aPartialImportedInit = await aAltWriter.put(
    fixtures.aPartialImported,
    "imported",
  );
  const aOnlyImportedInit = await aWriter.put(
    fixtures.aOnlyImported,
    "imported",
  );

  // Seed Root B: same-name saved+imported pair, partial-origin with only saved (missing imported).
  const bSharedSavedInit = await bWriter.put(fixtures.bSharedSavedV1, "saved");
  const bSharedImportedInit = await bAltWriter.put(
    fixtures.bSharedImportedV1,
    "imported",
  );
  const bPartialSavedInit = await bWriter.put(fixtures.bPartialSaved, "saved");

  for (const res of [
    aSharedSavedInit,
    aSharedImportedInit,
    aPartialSavedInit,
    aPartialImportedInit,
    aOnlyImportedInit,
    bSharedSavedInit,
    bSharedImportedInit,
    bPartialSavedInit,
  ]) {
    assert.equal(res.status, "stored");
  }

  // Same origin + relative name yield identical storage IDs across independent roots.
  assert.equal(aSharedSavedInit.entry.id, bSharedSavedInit.entry.id);
  assert.equal(aSharedImportedInit.entry.id, bSharedImportedInit.entry.id);
  assert.equal(aPartialSavedInit.entry.id, bPartialSavedInit.entry.id);
  // Same name with different origin yields distinct IDs within each root.
  assert.notEqual(aSharedSavedInit.entry.id, aSharedImportedInit.entry.id);
  assert.notEqual(bSharedSavedInit.entry.id, bSharedImportedInit.entry.id);

  // Separately recorded expected records per root.
  const expectedA = new Map([
    [
      aSharedSavedInit.entry.id,
      {
        id: aSharedSavedInit.entry.id,
        origin: "saved",
        storedAt: "2026-08-01T10:00:00.000Z",
        name: "shared-pair",
        version: "1.0.0",
        text: fixtures.aSharedSavedV1,
      },
    ],
    [
      aSharedImportedInit.entry.id,
      {
        id: aSharedImportedInit.entry.id,
        origin: "imported",
        storedAt: "2026-08-01T10:05:00.000Z",
        name: "shared-pair",
        version: "1.0.0",
        text: fixtures.aSharedImportedV1,
      },
    ],
    [
      aPartialSavedInit.entry.id,
      {
        id: aPartialSavedInit.entry.id,
        origin: "saved",
        storedAt: "2026-08-01T10:00:00.000Z",
        name: "partial-origin",
        version: "1.0.0",
        text: fixtures.aPartialSaved,
      },
    ],
    [
      aPartialImportedInit.entry.id,
      {
        id: aPartialImportedInit.entry.id,
        origin: "imported",
        storedAt: "2026-08-01T10:05:00.000Z",
        name: "partial-origin",
        version: "1.0.0",
        text: fixtures.aPartialImported,
      },
    ],
    [
      aOnlyImportedInit.entry.id,
      {
        id: aOnlyImportedInit.entry.id,
        origin: "imported",
        storedAt: "2026-08-01T10:00:00.000Z",
        name: "root-a-only",
        version: "1.0.0",
        text: fixtures.aOnlyImported,
      },
    ],
  ]);

  const expectedB = new Map([
    [
      bSharedSavedInit.entry.id,
      {
        id: bSharedSavedInit.entry.id,
        origin: "saved",
        storedAt: "2026-08-01T11:00:00.000Z",
        name: "shared-pair",
        version: "1.0.0",
        text: fixtures.bSharedSavedV1,
      },
    ],
    [
      bSharedImportedInit.entry.id,
      {
        id: bSharedImportedInit.entry.id,
        origin: "imported",
        storedAt: "2026-08-01T11:05:00.000Z",
        name: "shared-pair",
        version: "1.0.0",
        text: fixtures.bSharedImportedV1,
      },
    ],
    [
      bPartialSavedInit.entry.id,
      {
        id: bPartialSavedInit.entry.id,
        origin: "saved",
        storedAt: "2026-08-01T11:00:00.000Z",
        name: "partial-origin",
        version: "1.0.0",
        text: fixtures.bPartialSaved,
      },
    ],
  ]);

  // Verify origin metadata is stored outside the belt YAML text.
  const aDisk = JSON.parse(
    await readFile(join(rootA, `${aSharedSavedInit.entry.id}.json`), "utf8"),
  );
  const bDisk = JSON.parse(
    await readFile(join(rootB, `${bSharedImportedInit.entry.id}.json`), "utf8"),
  );
  assert.equal(aDisk.origin, "saved");
  assert.equal(aDisk.text, fixtures.aSharedSavedV1);
  assert.equal(aDisk.text.includes("origin:"), false);
  assert.equal(bDisk.origin, "imported");
  assert.equal(bDisk.text, fixtures.bSharedImportedV1);
  assert.equal(bDisk.text.includes("origin:"), false);

  await assertLibraryState(aReader, expectedA);
  await assertLibraryState(bReader, expectedB, [
    aPartialImportedInit.entry.id,
    aOnlyImportedInit.entry.id,
  ]);

  // Round 1: succeed in Root A (saved, same version), stale conditional replace in Root B (using Root A's text).
  const aReplace1Time = "2026-08-01T12:00:00.000Z";
  const aReplace1 = await openHandle(rootA, aReplace1Time).replaceIfUnchanged(
    aSharedSavedInit.entry.id,
    fixtures.aSharedSavedV1,
    fixtures.aSharedSavedV2,
    "saved",
  );
  assert.equal(aReplace1.status, "stored");
  expectedA.set(aSharedSavedInit.entry.id, {
    id: aSharedSavedInit.entry.id,
    origin: "saved",
    storedAt: aReplace1Time,
    name: "shared-pair",
    version: "1.0.0",
    text: fixtures.aSharedSavedV2,
  });

  const bStale1 = await bAltWriter.replaceIfUnchanged(
    bSharedSavedInit.entry.id,
    fixtures.aSharedSavedV2,
    fixtures.bSharedSavedV1,
    "saved",
  );
  assert.deepEqual(bStale1, { status: "changed" });

  // Stale replace for the origin missing in Root B must not create it or borrow Root A's copy.
  const bMissingOriginAttempt = await bWriter.replaceIfUnchanged(
    aPartialImportedInit.entry.id,
    fixtures.aPartialImported,
    fixtures.bSharedImportedV2,
    "imported",
  );
  assert.deepEqual(bMissingOriginAttempt, { status: "changed" });

  // Round 2: succeed in Root B (imported, same version), stale conditional replace in Root A (old saved text).
  const bReplace2Time = "2026-08-01T12:10:00.000Z";
  const bReplace2 = await openHandle(rootB, bReplace2Time).replaceIfUnchanged(
    bSharedImportedInit.entry.id,
    fixtures.bSharedImportedV1,
    fixtures.bSharedImportedV2,
    "imported",
  );
  assert.equal(bReplace2.status, "stored");
  expectedB.set(bSharedImportedInit.entry.id, {
    id: bSharedImportedInit.entry.id,
    origin: "imported",
    storedAt: bReplace2Time,
    name: "shared-pair",
    version: "1.0.0",
    text: fixtures.bSharedImportedV2,
  });

  const aStale2 = await aAltWriter.replaceIfUnchanged(
    aSharedSavedInit.entry.id,
    fixtures.aSharedSavedV1,
    fixtures.aSharedSavedV1,
    "saved",
  );
  assert.deepEqual(aStale2, { status: "changed" });

  // Round 3: succeed in Root A (imported, bumped version), stale conditional replace in Root B (old imported text).
  const aReplace3Time = "2026-08-01T12:20:00.000Z";
  const aReplace3 = await openHandle(rootA, aReplace3Time).replaceIfUnchanged(
    aSharedImportedInit.entry.id,
    fixtures.aSharedImportedV1,
    fixtures.aSharedImportedV2,
    "imported",
  );
  assert.equal(aReplace3.status, "stored");
  expectedA.set(aSharedImportedInit.entry.id, {
    id: aSharedImportedInit.entry.id,
    origin: "imported",
    storedAt: aReplace3Time,
    name: "shared-pair",
    version: "2.0.0",
    text: fixtures.aSharedImportedV2,
  });

  const bStale3 = await bReader.replaceIfUnchanged(
    bSharedImportedInit.entry.id,
    fixtures.bSharedImportedV1,
    fixtures.aSharedImportedV2,
    "imported",
  );
  assert.deepEqual(bStale3, { status: "changed" });

  // Mismatched origin on conditional replace fails without side effects.
  const aOriginMismatch = await aWriter.replaceIfUnchanged(
    aSharedSavedInit.entry.id,
    fixtures.aSharedSavedV2,
    fixtures.aSharedImportedV2,
    "imported",
  );
  assert.deepEqual(aOriginMismatch, { status: "changed" });

  // Reopen both roots with fresh handles and compare listing, direct reads, and revision selection.
  const reopenedA = openHandle(rootA, "2026-08-01T13:00:00.000Z");
  const reopenedB = openHandle(rootB, "2026-08-01T13:00:00.000Z");

  await assertLibraryState(reopenedA, expectedA);
  await assertLibraryState(reopenedB, expectedB, [
    aPartialImportedInit.entry.id,
    aOnlyImportedInit.entry.id,
  ]);

  assert.deepEqual(
    await reconcileLibraryRevisionSelection(aSharedSavedInit.entry, reopenedA),
    {
      status: "revised",
      entry: expectedA.get(aSharedSavedInit.entry.id),
      differences: { text: true, version: false, origin: false },
    },
  );
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(bSharedSavedInit.entry, reopenedB),
    {
      status: "unchanged",
      entry: expectedB.get(bSharedSavedInit.entry.id),
      differences: { text: false, version: false, origin: false },
    },
  );
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(
      aSharedImportedInit.entry,
      reopenedA,
    ),
    {
      status: "revised",
      entry: expectedA.get(aSharedImportedInit.entry.id),
      differences: { text: true, version: true, origin: false },
    },
  );
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(
      bSharedImportedInit.entry,
      reopenedB,
    ),
    {
      status: "revised",
      entry: expectedB.get(bSharedImportedInit.entry.id),
      differences: { text: true, version: false, origin: false },
    },
  );

  // Missing imported origin in Root B reports Root B's saved namesake as an alternative, never Root A's imported entry.
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(
      aPartialImportedInit.entry,
      reopenedB,
    ),
    {
      status: "alternative",
      alternative: expectedB.get(bPartialSavedInit.entry.id),
    },
  );
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(aOnlyImportedInit.entry, reopenedB),
    { status: "missing" },
  );
});
