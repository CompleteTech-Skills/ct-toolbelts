import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  libraryRoot,
  openBeltLibrary,
} from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const FIXED_NOW = () => new Date("2026-07-15T09:30:00.000Z");

function beltText(name, version, description) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`check ${description}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    "    server: sample-tools",
    "    url: https://tools.example.org/mcp",
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

function openHandle(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: FIXED_NOW,
  });
}

function nativeLibraryRoot(homeDir) {
  if (process.platform === "linux") {
    return libraryRoot(
      "linux",
      { XDG_DATA_HOME: path.join(homeDir, "xdg data (café)") },
      homeDir,
    );
  }
  if (process.platform === "win32") {
    return libraryRoot(
      "win32",
      { LOCALAPPDATA: path.join(homeDir, "local data (café)") },
      homeDir,
    );
  }
  return libraryRoot("darwin", {}, homeDir);
}

test("libraryRoot preserves spaces, punctuation, and non-ASCII text on Linux, macOS, and Windows", () => {
  const linuxHome = "/home/Ada O'Brien (team, #1) — café";
  const linuxData = "/var/data/José & Co., v2 — résumé";
  assert.equal(
    libraryRoot("linux", { XDG_DATA_HOME: linuxData }, linuxHome),
    `${linuxData}/ct-toolbelts/belts`,
  );
  assert.equal(
    libraryRoot("linux", {}, linuxHome),
    `${linuxHome}/.local/share/ct-toolbelts/belts`,
  );
  assert.equal(
    libraryRoot("linux", { XDG_DATA_HOME: "relative café (dir)" }, linuxHome),
    `${linuxHome}/.local/share/ct-toolbelts/belts`,
  );

  const macHome = "/Users/Zoë O'Connor (dev, #2) — 日本語";
  assert.equal(
    libraryRoot("darwin", {}, macHome),
    `${macHome}/Library/Application Support/ct-toolbelts/belts`,
  );

  const winHome = "C:\\Users\\René O'Neil (team, #3) — café";
  const winLocal = "D:\\Apps & Data\\Søren's Files — 日本語";
  assert.equal(
    libraryRoot("win32", { LOCALAPPDATA: winLocal }, winHome),
    `${winLocal}\\ct-toolbelts\\belts`,
  );
  assert.equal(
    libraryRoot("win32", {}, winHome),
    `${winHome}\\AppData\\Local\\ct-toolbelts\\belts`,
  );
  assert.equal(
    libraryRoot("win32", { LOCALAPPDATA: "relative café (dir)" }, winHome),
    `${winHome}\\AppData\\Local\\ct-toolbelts\\belts`,
  );
});

test("cross-agent handoff works under a temp user directory with spaces, punctuation, and non-ASCII text", async (t) => {
  const rawBase = await mkdtemp(path.join(os.tmpdir(), "library-root-spaces-"));
  const base = await realpath(rawBase);
  t.after(() => rm(base, { recursive: true, force: true }));

  const primaryHome = path.join(base, "Ada O'Brien (team, #1) — café");
  const adjacentHome = path.join(base, "Ada O'Brien (team, #1) — café-copy");
  const primaryRoot = nativeLibraryRoot(primaryHome);
  const adjacentRoot = nativeLibraryRoot(adjacentHome);
  assert.notEqual(primaryRoot, adjacentRoot);

  const savedV1 = beltText("alpha-belt", "1.0.0", "saved original");
  const savedV2 = beltText("alpha-belt", "1.1.0", "saved updated");
  const savedStale = beltText("alpha-belt", "9.0.0", "stale overwrite");
  const importedV1 = beltText("beta-belt", "2.0.0", "imported original");
  const adjacentV1 = beltText("alpha-belt", "3.0.0", "adjacent root belt");

  const writerA = openHandle(primaryRoot);
  const writerB = openHandle(primaryRoot);
  const saved = await writerA.put(savedV1, "saved");
  const imported = await writerB.put(importedV1, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(saved.entry.origin, "saved");
  assert.equal(imported.entry.origin, "imported");

  const readerA = openHandle(primaryRoot);
  const readerB = openHandle(primaryRoot);
  assert.deepEqual(await readerA.get(saved.entry.id), saved.entry);
  assert.deepEqual(await readerB.get(imported.entry.id), imported.entry);
  const initialList = await readerA.list();
  assert.deepEqual(initialList.unreadable, []);
  assert.deepEqual(
    initialList.entries.map(({ id, name, version, origin, text }) => ({
      id,
      name,
      version,
      origin,
      text,
    })),
    [
      {
        id: saved.entry.id,
        name: "alpha-belt",
        version: "1.0.0",
        origin: "saved",
        text: savedV1,
      },
      {
        id: imported.entry.id,
        name: "beta-belt",
        version: "2.0.0",
        origin: "imported",
        text: importedV1,
      },
    ],
  );

  const updater = openHandle(primaryRoot);
  const replaced = await updater.replaceIfUnchanged(
    saved.entry.id,
    savedV1,
    savedV2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, saved.entry.id);
  assert.equal(replaced.entry.origin, "saved");
  assert.equal(replaced.entry.name, "alpha-belt");
  assert.equal(replaced.entry.version, "1.1.0");
  assert.equal(replaced.entry.text, savedV2);

  const staleAttempt = await writerA.replaceIfUnchanged(
    saved.entry.id,
    savedV1,
    savedStale,
    "saved",
  );
  assert.equal(staleAttempt.status, "changed");

  const adjacentBefore = openHandle(adjacentRoot);
  assert.equal(await adjacentBefore.get(saved.entry.id), undefined);
  assert.deepEqual(await adjacentBefore.list(), {
    entries: [],
    unreadable: [],
  });

  const adjacentWrite = await adjacentBefore.put(adjacentV1, "saved");
  assert.equal(adjacentWrite.status, "stored");
  assert.equal(adjacentWrite.entry.id, saved.entry.id);
  assert.equal(adjacentWrite.entry.version, "3.0.0");

  const adjacentVerify = openHandle(adjacentRoot);
  const adjacentListed = await adjacentVerify.list();
  assert.deepEqual(adjacentListed.unreadable, []);
  assert.deepEqual(
    adjacentListed.entries.map(({ id, name, version, origin, text }) => ({
      id,
      name,
      version,
      origin,
      text,
    })),
    [
      {
        id: adjacentWrite.entry.id,
        name: "alpha-belt",
        version: "3.0.0",
        origin: "saved",
        text: adjacentV1,
      },
    ],
  );

  const finalReader = openHandle(primaryRoot);
  const finalSaved = await finalReader.get(saved.entry.id);
  const finalImported = await finalReader.get(imported.entry.id);
  assert.deepEqual(finalSaved, replaced.entry);
  assert.deepEqual(finalImported, imported.entry);

  const finalList = await finalReader.list();
  assert.deepEqual(finalList.unreadable, []);
  assert.deepEqual(
    finalList.entries.map(({ id, name, version, origin, text }) => ({
      id,
      name,
      version,
      origin,
      text,
    })),
    [
      {
        id: saved.entry.id,
        name: "alpha-belt",
        version: "1.1.0",
        origin: "saved",
        text: savedV2,
      },
      {
        id: imported.entry.id,
        name: "beta-belt",
        version: "2.0.0",
        origin: "imported",
        text: importedV1,
      },
    ],
  );

  const detailed = await finalReader.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.deepEqual(
    detailed.entries.map(({ id, name, version, origin }) => ({
      id,
      name,
      version,
      origin,
    })),
    [
      {
        id: saved.entry.id,
        name: "alpha-belt",
        version: "1.1.0",
        origin: "saved",
      },
      {
        id: imported.entry.id,
        name: "beta-belt",
        version: "2.0.0",
        origin: "imported",
      },
    ],
  );

  const primaryFiles = (await readdir(primaryRoot)).sort();
  assert.deepEqual(
    primaryFiles,
    [`${saved.entry.id}.json`, `${imported.entry.id}.json`].sort(),
  );
  const adjacentFiles = await readdir(adjacentRoot);
  assert.deepEqual(adjacentFiles, [`${adjacentWrite.entry.id}.json`]);
});
