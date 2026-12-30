import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { loadPinnedBelts } from "../packages/server/src/pinned-load.ts";

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_V1 = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_V2 = `sha256:${"b".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLibrary(root, timestamp = "2026-12-01T10:00:00.000Z") {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(timestamp),
  });
}

function makeSavedBeltYaml({
  name,
  version,
  fingerprint,
  description,
  eol = "\n",
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    '  - "check a website"',
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join(eol);
}

function makeImportedBeltYaml({
  name,
  version,
  commit,
  description,
  eol = "\n",
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    '  - "check a website"',
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
    "",
  ].join(eol);
}

async function withWorkspace(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "ct-pin-library-replacement-"),
  );
  const dir = await realpath(raw);
  const settingsRoot = path.join(dir, "settings");
  const libraryRoot = path.join(dir, "library");
  const projectA = path.join(dir, "project-a");
  const projectB = path.join(dir, "project-b");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(projectA, { recursive: true });
  await mkdir(projectB, { recursive: true });
  try {
    await run({ dir, settingsRoot, libraryRoot, projectA, projectB });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function snapshotById(library) {
  const { entries, unreadable } = await library.list();
  assert.deepEqual(unreadable, []);
  return new Map(entries.map((entry) => [entry.id, entry]));
}

test("project and every-session pins follow their library entry IDs across update, reopen, and unpin", async () => {
  await withWorkspace(
    async ({ dir, settingsRoot, libraryRoot, projectA, projectB }) => {
      const displayName = "release-check";
      const library = makeLibrary(libraryRoot, "2026-12-01T10:00:00.000Z");

      const savedV1Text = makeSavedBeltYaml({
        name: displayName,
        version: "1.0.0",
        fingerprint: FINGERPRINT_V1,
        description: "Saved release check v1",
      });
      const importedV1Text = makeImportedBeltYaml({
        name: displayName,
        version: "1.0.0",
        commit: COMMIT_V1,
        description: "Imported release check v1",
      });

      const savedPut = await library.put(savedV1Text, "saved");
      const importedPut = await library.put(importedV1Text, "imported");
      assert.equal(savedPut.status, "stored");
      assert.equal(importedPut.status, "stored");
      assert.equal(savedPut.entry.name, displayName);
      assert.equal(importedPut.entry.name, displayName);
      assert.notEqual(savedPut.entry.id, importedPut.entry.id);

      const pins = openPinStore(nodePinFile(settingsRoot, projectA));
      const projectPins = await pins.pin({
        belt: savedPut.entry.id,
        project: projectA,
        madeIn: "claude-code",
      });
      const globalPins = await pins.pin({
        belt: importedPut.entry.id,
        project: null,
        madeIn: "codex",
      });

      assert.deepEqual(projectPins, [
        {
          belt: savedPut.entry.id,
          agent: "claude-code",
          project: path.resolve(projectA),
        },
      ]);
      assert.deepEqual(globalPins, [
        {
          belt: importedPut.entry.id,
          agent: "codex",
          project: null,
        },
      ]);

      // Confirm initial agent and project scoping before the update.
      assert.deepEqual(await pins.forSession("claude-code", projectA), [
        savedPut.entry.id,
      ]);
      assert.deepEqual(await pins.forSession("claude-code", projectB), []);
      assert.deepEqual(await pins.forSession("codex", projectA), [
        importedPut.entry.id,
      ]);
      assert.deepEqual(await pins.forSession("codex", projectB), [
        importedPut.entry.id,
      ]);
      assert.deepEqual(await pins.forSession("codex", null), [
        importedPut.entry.id,
      ]);

      // Update only the pinned saved entry between sessions.
      const savedV2Text = makeSavedBeltYaml({
        name: displayName,
        version: "1.1.0",
        fingerprint: FINGERPRINT_V2,
        description: "Saved release check v2",
      });
      const updater = makeLibrary(libraryRoot, "2026-12-02T10:00:00.000Z");
      const replaced = await updater.replaceIfUnchanged(
        savedPut.entry.id,
        savedPut.entry.text,
        savedV2Text,
        "saved",
      );
      assert.equal(replaced.status, "stored");
      assert.equal(replaced.entry.id, savedPut.entry.id);
      assert.equal(replaced.entry.version, "1.1.0");
      assert.equal(replaced.entry.origin, "saved");

      // Reopen both stores and resolve pins against the latest library snapshot by ID.
      const reopenedPins = openPinStore(nodePinFile(settingsRoot, projectA));
      const reopenedLibrary = makeLibrary(
        libraryRoot,
        "2026-12-03T10:00:00.000Z",
      );
      const latest = await snapshotById(reopenedLibrary);
      assert.equal(latest.size, 2);

      const claudeSessionIds = await reopenedPins.forSession(
        "claude-code",
        projectA,
      );
      const codexSessionIds = await reopenedPins.forSession("codex", projectB);
      assert.deepEqual(claudeSessionIds, [savedPut.entry.id]);
      assert.deepEqual(codexSessionIds, [importedPut.entry.id]);

      const resolvedSaved = latest.get(claudeSessionIds[0]);
      const resolvedImported = latest.get(codexSessionIds[0]);
      assert.ok(resolvedSaved);
      assert.ok(resolvedImported);
      assert.equal(resolvedSaved.id, savedPut.entry.id);
      assert.equal(resolvedSaved.origin, "saved");
      assert.equal(resolvedSaved.version, "1.1.0");
      assert.equal(resolvedSaved.text, savedV2Text);
      assert.equal(resolvedImported.id, importedPut.entry.id);
      assert.equal(resolvedImported.origin, "imported");
      assert.equal(resolvedImported.version, "1.0.0");
      assert.equal(resolvedImported.text, importedV1Text);

      // Verify simulated pinned session loading resolves strictly by entry ID.
      const loadedForClaude = await loadPinnedBelts({
        belts: claudeSessionIds,
        async load(beltId) {
          const entry = latest.get(beltId);
          if (!entry) return { status: "refused", message: "Not found." };
          return {
            status: "loaded",
            items: [
              {
                kind: "skill",
                name: `${entry.origin}-${entry.version}`,
                shown: `${entry.origin}-${entry.version}`,
              },
            ],
          };
        },
      });
      assert.deepEqual(loadedForClaude.notLoaded, []);
      assert.equal(loadedForClaude.loaded.length, 1);
      assert.equal(loadedForClaude.loaded[0].belt, savedPut.entry.id);
      assert.equal(loadedForClaude.loaded[0].items[0].name, "saved-1.1.0");

      const loadedForCodex = await loadPinnedBelts({
        belts: codexSessionIds,
        async load(beltId) {
          const entry = latest.get(beltId);
          if (!entry) return { status: "refused", message: "Not found." };
          return {
            status: "loaded",
            items: [
              {
                kind: "skill",
                name: `${entry.origin}-${entry.version}`,
                shown: `${entry.origin}-${entry.version}`,
              },
            ],
          };
        },
      });
      assert.deepEqual(loadedForCodex.notLoaded, []);
      assert.equal(loadedForCodex.loaded.length, 1);
      assert.equal(loadedForCodex.loaded[0].belt, importedPut.entry.id);
      assert.equal(loadedForCodex.loaded[0].items[0].name, "imported-1.0.0");

      // Removing the project pin leaves both library belts and the every-session pin untouched.
      assert.equal(await reopenedPins.unpin(projectPins[0]), true);
      assert.equal(await reopenedPins.unpin(projectPins[0]), false);

      const afterFirstUnpinPins = openPinStore(
        nodePinFile(settingsRoot, projectA),
      );
      const afterFirstUnpinLibrary = makeLibrary(libraryRoot);
      assert.deepEqual(
        await afterFirstUnpinPins.forSession("claude-code", projectA),
        [],
      );
      assert.deepEqual(
        await afterFirstUnpinPins.forSession("codex", projectB),
        [importedPut.entry.id],
      );
      assert.equal(
        (await afterFirstUnpinLibrary.get(savedPut.entry.id))?.text,
        savedV2Text,
      );
      assert.equal(
        (await afterFirstUnpinLibrary.get(importedPut.entry.id))?.text,
        importedV1Text,
      );

      // Removing the every-session pin also leaves both library belts untouched.
      assert.equal(await afterFirstUnpinPins.unpin(globalPins[0]), true);
      const afterSecondUnpinPins = openPinStore(
        nodePinFile(settingsRoot, projectA),
      );
      const afterSecondUnpinLibrary = makeLibrary(libraryRoot);
      assert.deepEqual(await afterSecondUnpinPins.list(), []);
      const finalSnapshot = await snapshotById(afterSecondUnpinLibrary);
      assert.equal(finalSnapshot.size, 2);
      assert.equal(finalSnapshot.get(savedPut.entry.id)?.text, savedV2Text);
      assert.equal(
        finalSnapshot.get(importedPut.entry.id)?.text,
        importedV1Text,
      );

      // Nothing was written into either project directory or any .agents directory.
      assert.deepEqual(await readdir(projectA), []);
      assert.deepEqual(await readdir(projectB), []);
      assert.deepEqual((await readdir(dir)).sort(), [
        "library",
        "project-a",
        "project-b",
        "settings",
      ]);
    },
  );
});

test("missing pinned entry is never substituted with a same-name entry of the other origin", async () => {
  await withWorkspace(async ({ settingsRoot, libraryRoot, projectA }) => {
    const displayName = "shared-belt";
    const library = makeLibrary(libraryRoot);

    const savedPut = await library.put(
      makeSavedBeltYaml({
        name: displayName,
        version: "1.0.0",
        fingerprint: FINGERPRINT_V1,
        description: "Saved entry",
      }),
      "saved",
    );
    const importedPut = await library.put(
      makeImportedBeltYaml({
        name: displayName,
        version: "1.0.0",
        commit: COMMIT_V1,
        description: "Imported entry",
      }),
      "imported",
    );
    assert.equal(savedPut.status, "stored");
    assert.equal(importedPut.status, "stored");

    const pins = openPinStore(nodePinFile(settingsRoot, projectA));
    await pins.pin({
      belt: importedPut.entry.id,
      project: projectA,
      madeIn: "claude-code",
    });

    // Update the unrelated saved entry with the same display name.
    const savedV2Text = makeSavedBeltYaml({
      name: displayName,
      version: "2.0.0",
      fingerprint: FINGERPRINT_V2,
      description: "Saved entry v2",
    });
    const replaced = await library.replaceIfUnchanged(
      savedPut.entry.id,
      savedPut.entry.text,
      savedV2Text,
      "saved",
    );
    assert.equal(replaced.status, "stored");

    // Simulate the pinned imported entry disappearing from the library snapshot.
    await rm(path.join(libraryRoot, `${importedPut.entry.id}.json`));

    const reopenedPins = openPinStore(nodePinFile(settingsRoot, projectA));
    const reopenedLibrary = makeLibrary(libraryRoot);
    const latest = await snapshotById(reopenedLibrary);
    assert.equal(latest.size, 1);
    assert.equal(latest.get(savedPut.entry.id)?.name, displayName);

    const sessionBelts = await reopenedPins.forSession("claude-code", projectA);
    assert.deepEqual(sessionBelts, [importedPut.entry.id]);
    assert.equal(latest.get(sessionBelts[0]), undefined);
    assert.equal(await reopenedLibrary.get(sessionBelts[0]), undefined);

    const loaded = await loadPinnedBelts({
      belts: sessionBelts,
      async load(beltId) {
        const entry = latest.get(beltId);
        if (!entry) {
          return { status: "refused", message: "Pinned entry not found." };
        }
        return {
          status: "loaded",
          items: [{ kind: "skill", name: entry.name, shown: entry.name }],
        };
      },
    });
    assert.deepEqual(loaded.loaded, []);
    assert.deepEqual(loaded.notLoaded, [
      {
        belt: importedPut.entry.id,
        status: "refused",
        reason: "Pinned entry not found.",
      },
    ]);
  });
});

test("CRLF saved entry update keeps the same pin binding after reopen", async () => {
  await withWorkspace(async ({ settingsRoot, libraryRoot, projectA }) => {
    const displayName = "crlf-shared";
    const library = makeLibrary(libraryRoot);

    const savedV1Text = makeSavedBeltYaml({
      name: displayName,
      version: "1.0.0",
      fingerprint: FINGERPRINT_V1,
      description: "Saved CRLF v1",
      eol: "\r\n",
    });
    const importedText = makeImportedBeltYaml({
      name: displayName,
      version: "1.0.0",
      commit: COMMIT_V1,
      description: "Imported LF v1",
    });

    const savedPut = await library.put(savedV1Text, "saved");
    const importedPut = await library.put(importedText, "imported");
    assert.equal(savedPut.status, "stored");
    assert.equal(importedPut.status, "stored");

    const pins = openPinStore(nodePinFile(settingsRoot, projectA));
    await pins.pin({
      belt: savedPut.entry.id,
      project: projectA,
      madeIn: "codex",
    });

    const savedV2Text = makeSavedBeltYaml({
      name: displayName,
      version: "1.2.0",
      fingerprint: FINGERPRINT_V2,
      description: "Saved CRLF v2",
      eol: "\r\n",
    });
    const replaced = await library.replaceIfUnchanged(
      savedPut.entry.id,
      savedPut.entry.text,
      savedV2Text,
      "saved",
    );
    assert.equal(replaced.status, "stored");

    const reopenedPins = openPinStore(nodePinFile(settingsRoot, projectA));
    const reopenedLibrary = makeLibrary(libraryRoot);
    const latest = await snapshotById(reopenedLibrary);

    const resolvedIds = await reopenedPins.forSession("codex", projectA);
    assert.deepEqual(resolvedIds, [savedPut.entry.id]);
    assert.equal(latest.get(resolvedIds[0])?.version, "1.2.0");
    assert.equal(latest.get(resolvedIds[0])?.text, savedV2Text);
    assert.equal(latest.get(importedPut.entry.id)?.text, importedText);
  });
});

test("pin file helper refuses settings inside a project or .agents path", async () => {
  await withWorkspace(async ({ dir, projectA }) => {
    assert.throws(
      () => nodePinFile(path.join(projectA, "settings"), projectA),
      /projectRoot/,
    );
    assert.throws(
      () => nodePinFile(path.join(dir, ".agents", "skills"), projectA),
      /\.agents/,
    );
    assert.deepEqual(await readdir(projectA), []);
    assert.ok(!(await readdir(dir)).includes(".agents"));
  });
});
