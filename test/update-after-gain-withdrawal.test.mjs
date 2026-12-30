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
const COMMIT_C = "c".repeat(40);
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

async function sandbox(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `belt-gain-withdrawal-${label}-`));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  });
  return { root, library };
}

function readStoredBelt(entry) {
  const mode = entry.origin === "imported" ? "portable" : "local";
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

test("update and save-as-new propose only the surviving gain after one withdrawal", async (t) => {
  const belt = baseBelt();
  const initialText = JSON.stringify(belt, null, 2);

  const baseSkillRef = { kind: "skill", id: "site-check" };
  const baseToolRef = { kind: "tool", id: "site-tools/check_links" };
  const beltItems = [baseSkillRef, baseToolRef];

  const keptSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
  const keptRef = { kind: "skill", id: "link-audit" };

  const withdrawnTool = toolServer(
    "extra-tools",
    [{ name: "check_images", fingerprint: FP_2 }],
    "npm:@example-org/extra-tools@2.0.0",
  );
  const withdrawnRef = { kind: "tool", id: "extra-tools/check_images" };

  const recorder = await openMemoryRecorder("single-withdrawal");
  await recorder.record({ type: "load", item: baseSkillRef, cause: "user" });
  await recorder.record({ type: "load", item: baseToolRef, cause: "user" });
  await recorder.record({ type: "load", item: keptRef, cause: "user" });
  await recorder.record({ type: "load", item: withdrawnRef, cause: "user" });
  await recorder.record({ type: "round-end" });
  await recorder.record({ type: "unload", item: withdrawnRef });
  await recorder.record({ type: "round-end" });

  const events = recorder.list();
  assert.equal(events.length, 7);

  const candidates = [
    { ref: keptRef, item: keptSkill },
    { ref: withdrawnRef, item: withdrawnTool },
  ];
  const expectedItems = [...belt.items, keptSkill];

  const updateEnv = await sandbox(t, "update");
  const updateStored = await updateEnv.library.put(initialText, "imported");
  assert.equal(updateStored.status, "stored");

  const updateProposal = await offerUpdateFromSession({
    library: updateEnv.library,
    loaded: { id: updateStored.entry.id, version: updateStored.entry.version },
    beltItems,
    events,
    candidates,
  });
  assert.equal(updateProposal.status, "offered");
  assert.equal(updateProposal.offer.entry.id, updateStored.entry.id);
  assert.deepEqual(updateProposal.offer.gained, ["link-audit"]);
  assert.deepEqual(updateProposal.offer.conflicts, []);
  assert.equal(updateProposal.offer.nextVersion, "1.3.0");
  assert.deepEqual(updateProposal.offer.items, expectedItems);
  assert.deepEqual(updateProposal.offer.choices, [
    "update",
    "save-as-new",
    "not-now",
  ]);

  const updated = await answerBeltUpdate({
    offer: updateProposal.offer,
    belt,
    answer: { choice: "update" },
    library: updateEnv.library,
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.id, updateStored.entry.id);
  assert.equal(updated.entry.origin, "imported");
  assert.equal(updated.entry.name, "sample-belt");
  assert.equal(updated.entry.version, "1.3.0");

  const rereadUpdated = await updateEnv.library.get(updateStored.entry.id);
  assert.ok(rereadUpdated);
  assert.equal(rereadUpdated.text, updated.entry.text);
  const updatedBelt = readStoredBelt(rereadUpdated);
  assert.equal(updatedBelt.name, "sample-belt");
  assert.equal(updatedBelt.version, "1.3.0");
  assert.equal(updatedBelt.description, belt.description);
  assert.equal(updatedBelt.license, belt.license);
  assert.deepEqual(updatedBelt.tasks, belt.tasks);
  assert.equal(updatedBelt.category, belt.category);
  assert.deepEqual(updatedBelt.items, expectedItems);

  const saveAsNewEnv = await sandbox(t, "save-as-new");
  const saveStored = await saveAsNewEnv.library.put(initialText, "imported");
  assert.equal(saveStored.status, "stored");

  const saveProposal = await offerUpdateFromSession({
    library: saveAsNewEnv.library,
    loaded: { id: saveStored.entry.id, version: saveStored.entry.version },
    beltItems,
    events,
    candidates,
  });
  assert.equal(saveProposal.status, "offered");
  assert.deepEqual(saveProposal.offer.gained, ["link-audit"]);
  assert.deepEqual(saveProposal.offer.items, expectedItems);

  const saved = await answerBeltUpdate({
    offer: saveProposal.offer,
    belt,
    answer: { choice: "save-as-new", name: "sample-belt-copy" },
    library: saveAsNewEnv.library,
  });
  assert.equal(saved.status, "saved");
  assert.notEqual(saved.entry.id, saveStored.entry.id);
  assert.equal(saved.entry.origin, "saved");
  assert.equal(saved.entry.name, "sample-belt-copy");
  assert.equal(saved.entry.version, "1.0.0");

  const rereadSaved = await saveAsNewEnv.library.get(saved.entry.id);
  assert.ok(rereadSaved);
  const savedBelt = readStoredBelt(rereadSaved);
  assert.equal(savedBelt.name, "sample-belt-copy");
  assert.equal(savedBelt.version, "1.0.0");
  assert.equal(savedBelt.description, belt.description);
  assert.equal(savedBelt.license, belt.license);
  assert.deepEqual(savedBelt.tasks, belt.tasks);
  assert.equal(savedBelt.category, belt.category);
  assert.deepEqual(savedBelt.items, expectedItems);

  const rereadOriginal = await saveAsNewEnv.library.get(saveStored.entry.id);
  assert.ok(rereadOriginal);
  assert.equal(rereadOriginal.text, initialText);
  assert.equal(rereadOriginal.origin, "imported");
  const originalBelt = readStoredBelt(rereadOriginal);
  assert.equal(originalBelt.name, "sample-belt");
  assert.equal(originalBelt.version, "1.2.3");
  assert.deepEqual(originalBelt.items, belt.items);
});

test("withdrawing both gains returns no-gains and leaves library storage untouched", async (t) => {
  const belt = baseBelt();
  const initialText = JSON.stringify(belt, null, 2);

  const baseSkillRef = { kind: "skill", id: "site-check" };
  const baseToolRef = { kind: "tool", id: "site-tools/check_links" };
  const beltItems = [baseSkillRef, baseToolRef];

  const firstSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
  const firstRef = { kind: "skill", id: "link-audit" };

  const secondSkill = skill("image-audit", "skills/image-audit", COMMIT_C);
  const secondRef = { kind: "skill", id: "image-audit" };

  const recorder = await openMemoryRecorder("both-withdrawn");
  await recorder.record({ type: "load", item: baseSkillRef, cause: "user" });
  await recorder.record({ type: "load", item: baseToolRef, cause: "user" });
  await recorder.record({ type: "load", item: firstRef, cause: "user" });
  await recorder.record({ type: "load", item: secondRef, cause: "user" });
  await recorder.record({ type: "unload", item: firstRef });
  await recorder.record({ type: "unload", item: secondRef });
  await recorder.record({ type: "round-end" });

  const env = await sandbox(t, "no-gains");
  const stored = await env.library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const filesBefore = (await readdir(env.root)).sort();
  const entryBefore = await env.library.get(stored.entry.id);
  assert.ok(entryBefore);

  const proposal = await offerUpdateFromSession({
    library: env.library,
    loaded: { id: stored.entry.id, version: stored.entry.version },
    beltItems,
    events: recorder.list(),
    candidates: [
      { ref: firstRef, item: firstSkill },
      { ref: secondRef, item: secondSkill },
    ],
  });

  assert.deepEqual(proposal, { status: "no-gains" });
  assert.deepEqual((await readdir(env.root)).sort(), filesBefore);
  assert.deepEqual(await env.library.get(stored.entry.id), entryBefore);
});
