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
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const NAME = "root-isolation-sample";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function beltText(description, kind) {
  const lines = [
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    `  - ${JSON.stringify(`check ${description}`)}`,
    "items:",
  ];
  if (kind === "saved") {
    lines.push(
      "  - kind: tool",
      "    server: local-tools",
      "    tools:",
      "      - name: run_check",
      `        fingerprint: ${FINGERPRINT}`,
    );
  } else {
    lines.push(
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: ${COMMIT}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function open(root, fs) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...(fs ? { fs } : {}),
  });
}

function candidateFor(snapshot, origin) {
  const matches = snapshot.candidates.filter(
    (candidate) => candidate.source === origin,
  );
  assert.equal(matches.length, 1);
  return matches[0];
}

test("library roots isolate users while sharing each user's belts across handles", async (t) => {
  const syntheticHomes = {
    linux: ["/users/alice", "/users/bob"],
    darwin: ["/Users/alice", "/Users/bob"],
    win32: ["C:\\Users\\alice", "C:\\Users\\bob"],
  };
  assert.equal(
    libraryRoot(
      "linux",
      { XDG_DATA_HOME: "/data/alice" },
      syntheticHomes.linux[0],
    ),
    "/data/alice/ct-toolbelts/belts",
  );
  assert.equal(
    libraryRoot("darwin", {}, syntheticHomes.darwin[0]),
    "/Users/alice/Library/Application Support/ct-toolbelts/belts",
  );
  assert.equal(
    libraryRoot("win32", {}, syntheticHomes.win32[0]),
    "C:\\Users\\alice\\AppData\\Local\\ct-toolbelts\\belts",
  );
  for (const [platform, homes] of Object.entries(syntheticHomes)) {
    const path = platform === "win32" ? win32 : posix;
    const roots = homes.map((home) => libraryRoot(platform, {}, home));
    assert.notEqual(roots[0], roots[1]);
    assert.equal(path.isAbsolute(roots[0]), true);
  }

  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), "library-user-roots-")),
  );
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const userRoots = [join(workspace, "alice"), join(workspace, "bob")];
  const aliceWriter = open(userRoots[0]);
  const aliceAgent = open(userRoots[0]);
  const bobWriter = open(userRoots[1]);
  const aliceText = beltText("Alice saved belt", "saved");
  const bobText = beltText("Bob imported belt", "imported");

  const aliceStored = await aliceWriter.put(aliceText, "saved");
  const bobStored = await bobWriter.put(bobText, "imported");
  assert.equal(aliceStored.status, "stored");
  assert.equal(bobStored.status, "stored");
  assert.equal((await aliceAgent.get(aliceStored.entry.id))?.text, aliceText);
  assert.equal(await aliceAgent.get(bobStored.entry.id), undefined);
  assert.equal(await bobWriter.get(aliceStored.entry.id), undefined);
  assert.equal(aliceStored.entry.origin, "saved");
  assert.equal(bobStored.entry.origin, "imported");
  assert.equal(aliceStored.entry.text.includes("origin:"), false);
  assert.equal(bobStored.entry.text.includes("origin:"), false);

  const aliceReplacement = beltText("Alice updated belt", "saved");
  const aliceReplaceResult = await open(userRoots[0]).replaceIfUnchanged(
    aliceStored.entry.id,
    aliceText,
    aliceReplacement,
    "saved",
  );
  assert.equal(aliceReplaceResult.status, "stored");

  const aliceSnapshot = await readLibrarySearchSnapshot(open(userRoots[0]));
  const bobSnapshot = await readLibrarySearchSnapshot(open(userRoots[1]));
  assert.deepEqual(aliceSnapshot.unreadable, []);
  assert.deepEqual(bobSnapshot.unreadable, []);
  assert.equal(
    candidateFor(aliceSnapshot, "saved").entry.description,
    "Alice updated belt",
  );
  assert.equal(candidateFor(aliceSnapshot, "saved").entry.version, "1.0.0");
  assert.equal(
    candidateFor(bobSnapshot, "imported").entry.description,
    "Bob imported belt",
  );
  assert.equal(candidateFor(bobSnapshot, "imported").entry.version, "1.0.0");

  const failingBob = open(userRoots[1], {
    rename: async () => {
      const error = new Error("simulated replace failure");
      error.code = "EIO";
      throw error;
    },
  });
  await assert.rejects(
    failingBob.replaceIfUnchanged(
      bobStored.entry.id,
      bobText,
      beltText("Bob attempted update", "imported"),
      "imported",
    ),
    /simulated replace failure/,
  );
  const reopenedAlice = await readLibrarySearchSnapshot(open(userRoots[0]));
  const reopenedBob = await readLibrarySearchSnapshot(open(userRoots[1]));
  assert.equal(
    candidateFor(reopenedAlice, "saved").entry.description,
    "Alice updated belt",
  );
  assert.equal(
    candidateFor(reopenedBob, "imported").entry.description,
    "Bob imported belt",
  );
  const bobRecord = JSON.parse(
    await readFile(join(userRoots[1], `${bobStored.entry.id}.json`), "utf8"),
  );
  assert.equal(bobRecord.origin, "imported");
  assert.equal(bobRecord.text, bobText);
});
