import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skill = (name, path, commit = COMMIT_A) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit,
});

const toolServer = (
  server = "site-tools",
  tools = [{ name: "check_links", fingerprint: FP_1 }],
  pkg = "npm:@example-org/site-tools@1.2.3",
) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const baseBelt = () => ({
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Check a small website before release.",
  license: "CC-BY-4.0",
  tasks: ["check a website", "review links"],
  category: "testing-and-quality",
  items: [skill("site-check", "skills/site-check", COMMIT_A), toolServer()],
});

function memoryEventFiles() {
  const files = new Map();
  let lock = Promise.resolve();
  return {
    async mkdir() {},
    async read(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = files.get(path) ?? "";
      files.set(
        path,
        Buffer.from(current, "utf8").subarray(0, byteLength).toString("utf8"),
      );
    },
    async withLock(_path, action) {
      const previous = lock;
      let release;
      lock = new Promise((done) => {
        release = done;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

async function openMemoryRecorder(sessionId) {
  let tick = 0;
  return openSessionEvents({
    root: resolve("in-memory-session-events"),
    sessionId,
    files: memoryEventFiles(),
    now: () => new Date(Date.UTC(2026, 11, 30, 10, 0, tick++)),
  });
}

function openLibraryAt(root) {
  let tick = 0;
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  });
}

async function sandbox(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `belt-selective-unload-${label}-`));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, library: openLibraryAt(root) };
}

function readStoredBelt(entry) {
  const mode = entry.origin === "imported" ? "portable" : "local";
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

async function buildSelectiveUnloadScenario() {
  const belt = baseBelt();
  const baseSkillRef = { kind: "skill", id: "site-check" };
  const baseToolRef = { kind: "tool", id: "site-tools/check_links" };
  const beltItems = [baseSkillRef, baseToolRef];

  const siblingTool = toolServer("site-tools", [
    { name: "check_images", fingerprint: FP_2 },
  ]);
  const siblingToolRef = { kind: "tool", id: "site-tools/check_images" };

  const otherFolderSkill = skill(
    "active-audit",
    "other-folder/active-audit",
    COMMIT_B,
  );
  const otherFolderSkillRef = { kind: "skill", id: "active-audit" };

  const recorder = await openMemoryRecorder("selective-unload");
  await recorder.record({ type: "load", item: baseSkillRef, cause: "user" });
  await recorder.record({ type: "load", item: baseToolRef, cause: "user" });
  await recorder.record({ type: "round-end" });
  await recorder.record({ type: "unload", item: baseToolRef });
  await recorder.record({ type: "load", item: siblingToolRef, cause: "user" });
  await recorder.record({
    type: "load",
    item: otherFolderSkillRef,
    cause: "user",
  });
  await recorder.record({ type: "round-end" });

  const expectedItems = [
    belt.items[0],
    toolServer("site-tools", [
      { name: "check_links", fingerprint: FP_1 },
      { name: "check_images", fingerprint: FP_2 },
    ]),
    otherFolderSkill,
  ];

  return {
    belt,
    initialText: JSON.stringify(belt, null, 2),
    beltItems,
    events: recorder.list(),
    candidates: [
      { ref: siblingToolRef, item: siblingTool },
      { ref: otherFolderSkillRef, item: otherFolderSkill },
    ],
    expectedGained: ["active-audit", "site-tools/check_images"],
    expectedItems,
  };
}

test("update and save-as-new preserve an unloaded original tool while adding its sibling and a skill from another folder", async (t) => {
  const scenario = await buildSelectiveUnloadScenario();
  assert.equal(scenario.events.length, 7);

  const updateEnv = await sandbox(t, "update");
  const updateStored = await updateEnv.library.put(
    scenario.initialText,
    "imported",
  );
  assert.equal(updateStored.status, "stored");

  const updateProposal = await offerUpdateFromSession({
    library: updateEnv.library,
    loaded: { id: updateStored.entry.id, version: updateStored.entry.version },
    beltItems: scenario.beltItems,
    events: scenario.events,
    candidates: scenario.candidates,
  });
  assert.equal(updateProposal.status, "offered");
  assert.equal(updateProposal.offer.entry.id, updateStored.entry.id);
  assert.deepEqual(updateProposal.offer.gained, scenario.expectedGained);
  assert.deepEqual(updateProposal.offer.conflicts, []);
  assert.equal(updateProposal.offer.nextVersion, "1.3.0");
  assert.deepEqual(updateProposal.offer.items, scenario.expectedItems);
  assert.deepEqual(updateProposal.offer.choices, [
    "update",
    "save-as-new",
    "not-now",
  ]);

  const updated = await answerBeltUpdate({
    offer: updateProposal.offer,
    belt: scenario.belt,
    answer: { choice: "update" },
    library: updateEnv.library,
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.id, updateStored.entry.id);
  assert.equal(updated.entry.origin, "imported");
  assert.equal(updated.entry.name, "sample-belt");
  assert.equal(updated.entry.version, "1.3.0");

  const reopenedUpdateLibrary = openLibraryAt(updateEnv.root);
  const rereadUpdated = await reopenedUpdateLibrary.get(updateStored.entry.id);
  assert.ok(rereadUpdated);
  assert.equal(rereadUpdated.text, updated.entry.text);
  assert.equal(rereadUpdated.name, "sample-belt");
  assert.equal(rereadUpdated.version, "1.3.0");
  assert.equal(rereadUpdated.origin, "imported");
  const updatedBelt = readStoredBelt(rereadUpdated);
  assert.equal(updatedBelt.name, "sample-belt");
  assert.equal(updatedBelt.version, "1.3.0");
  assert.equal(updatedBelt.description, scenario.belt.description);
  assert.equal(updatedBelt.license, scenario.belt.license);
  assert.deepEqual(updatedBelt.tasks, scenario.belt.tasks);
  assert.equal(updatedBelt.category, scenario.belt.category);
  assert.deepEqual(updatedBelt.items, scenario.expectedItems);

  const saveAsNewEnv = await sandbox(t, "save-as-new");
  const saveStored = await saveAsNewEnv.library.put(
    scenario.initialText,
    "imported",
  );
  assert.equal(saveStored.status, "stored");

  const saveProposal = await offerUpdateFromSession({
    library: saveAsNewEnv.library,
    loaded: { id: saveStored.entry.id, version: saveStored.entry.version },
    beltItems: scenario.beltItems,
    events: scenario.events,
    candidates: scenario.candidates,
  });
  assert.equal(saveProposal.status, "offered");
  assert.equal(saveProposal.offer.entry.id, saveStored.entry.id);
  assert.deepEqual(saveProposal.offer.gained, scenario.expectedGained);
  assert.deepEqual(saveProposal.offer.conflicts, []);
  assert.deepEqual(saveProposal.offer.items, scenario.expectedItems);

  const saved = await answerBeltUpdate({
    offer: saveProposal.offer,
    belt: scenario.belt,
    answer: { choice: "save-as-new", name: "sample-belt-copy" },
    library: saveAsNewEnv.library,
  });
  assert.equal(saved.status, "saved");
  assert.notEqual(saved.entry.id, saveStored.entry.id);
  assert.equal(saved.entry.origin, "saved");
  assert.equal(saved.entry.name, "sample-belt-copy");
  assert.equal(saved.entry.version, "1.0.0");

  const reopenedSaveLibrary = openLibraryAt(saveAsNewEnv.root);
  const rereadSaved = await reopenedSaveLibrary.get(saved.entry.id);
  assert.ok(rereadSaved);
  assert.equal(rereadSaved.text, saved.entry.text);
  assert.equal(rereadSaved.name, "sample-belt-copy");
  assert.equal(rereadSaved.version, "1.0.0");
  assert.equal(rereadSaved.origin, "saved");
  const savedBelt = readStoredBelt(rereadSaved);
  assert.equal(savedBelt.name, "sample-belt-copy");
  assert.equal(savedBelt.version, "1.0.0");
  assert.equal(savedBelt.description, scenario.belt.description);
  assert.equal(savedBelt.license, scenario.belt.license);
  assert.deepEqual(savedBelt.tasks, scenario.belt.tasks);
  assert.equal(savedBelt.category, scenario.belt.category);
  assert.deepEqual(savedBelt.items, scenario.expectedItems);

  const rereadOriginal = await reopenedSaveLibrary.get(saveStored.entry.id);
  assert.ok(rereadOriginal);
  assert.equal(rereadOriginal.text, scenario.initialText);
  assert.equal(rereadOriginal.name, "sample-belt");
  assert.equal(rereadOriginal.version, "1.2.3");
  assert.equal(rereadOriginal.origin, "imported");
  const originalBelt = readStoredBelt(rereadOriginal);
  assert.equal(originalBelt.name, "sample-belt");
  assert.equal(originalBelt.version, "1.2.3");
  assert.deepEqual(originalBelt.items, scenario.belt.items);
});

test("declining an offer after selective unload leaves the stored base untouched", async (t) => {
  const scenario = await buildSelectiveUnloadScenario();
  const env = await sandbox(t, "decline");
  const stored = await env.library.put(scenario.initialText, "imported");
  assert.equal(stored.status, "stored");

  const filesBefore = (await readdir(env.root)).sort();
  const entryBefore = await env.library.get(stored.entry.id);
  assert.ok(entryBefore);

  const proposal = await offerUpdateFromSession({
    library: env.library,
    loaded: { id: stored.entry.id, version: stored.entry.version },
    beltItems: scenario.beltItems,
    events: scenario.events,
    candidates: scenario.candidates,
  });
  assert.equal(proposal.status, "offered");
  assert.deepEqual(proposal.offer.gained, scenario.expectedGained);
  assert.deepEqual(proposal.offer.items, scenario.expectedItems);

  const declined = await answerBeltUpdate({
    offer: proposal.offer,
    belt: scenario.belt,
    answer: { choice: "not-now" },
    library: env.library,
  });
  assert.deepEqual(declined, { status: "not-saved" });

  assert.deepEqual((await readdir(env.root)).sort(), filesBefore);
  const reopenedLibrary = openLibraryAt(env.root);
  const reread = await reopenedLibrary.get(stored.entry.id);
  assert.deepEqual(reread, entryBefore);
  assert.ok(reread);
  const parsed = readStoredBelt(reread);
  assert.equal(parsed.name, "sample-belt");
  assert.equal(parsed.version, "1.2.3");
  assert.deepEqual(parsed.items, scenario.belt.items);
});

test("unloading an original member without gains returns no-gains and leaves storage untouched", async (t) => {
  const belt = baseBelt();
  const initialText = JSON.stringify(belt, null, 2);
  const baseSkillRef = { kind: "skill", id: "site-check" };
  const baseToolRef = { kind: "tool", id: "site-tools/check_links" };

  const recorder = await openMemoryRecorder("unload-only");
  await recorder.record({ type: "load", item: baseSkillRef, cause: "user" });
  await recorder.record({ type: "load", item: baseToolRef, cause: "user" });
  await recorder.record({ type: "unload", item: baseToolRef });
  await recorder.record({ type: "round-end" });

  const env = await sandbox(t, "unload-only");
  const stored = await env.library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const filesBefore = (await readdir(env.root)).sort();
  const entryBefore = await env.library.get(stored.entry.id);
  assert.ok(entryBefore);

  const proposal = await offerUpdateFromSession({
    library: env.library,
    loaded: { id: stored.entry.id, version: stored.entry.version },
    beltItems: [baseSkillRef, baseToolRef],
    events: recorder.list(),
    candidates: [],
  });
  assert.deepEqual(proposal, { status: "no-gains" });
  assert.deepEqual((await readdir(env.root)).sort(), filesBefore);
  const reopenedLibrary = openLibraryAt(env.root);
  assert.deepEqual(await reopenedLibrary.get(stored.entry.id), entryBefore);
});
