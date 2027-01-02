import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

async function projectSnapshot(project) {
  const snapshot = new Map();
  const entries = await readdir(project, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    const absolute = join(entry.parentPath, entry.name);
    const name = relative(project, absolute);
    if (entry.isDirectory()) snapshot.set(name, "directory");
    else if (entry.isFile()) snapshot.set(name, await readFile(absolute));
    else assert.fail(`Unexpected project entry ${name}`);
  }
  return snapshot;
}

async function runRace({ remover, saver, removalFirst }) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-unpin-race-"));
  const root = await realpath(raw);
  try {
    const settings = join(root, "settings");
    const project = resolve(join(root, "project"));
    const sharedSkill = join(project, ".agents", "skills", "shared-skill");
    await mkdir(sharedSkill, { recursive: true });
    await writeFile(join(sharedSkill, "SKILL.md"), "# Existing shared skill\n");
    await writeFile(join(project, "src.txt"), "existing project content\n");

    const initialPins = [
      { belt: "team/remove", agent: remover, project },
      { belt: "team/unrelated", agent: "codex", project },
    ];
    const baseFile = nodePinFile(settings, project);
    const firstEntered = deferred();
    const releaseFirst = deferred();
    let holdNextWrite = false;
    const file = {
      ...baseFile,
      async withLock(operation) {
        return baseFile.withLock(async () => {
          if (holdNextWrite) {
            holdNextWrite = false;
            firstEntered.resolve();
            await releaseFirst.promise;
          }
          return operation();
        });
      },
    };
    const seed = openPinStore(file);
    await seed.pin({ belt: "team/remove", project, madeIn: remover });
    await seed.pin({ belt: "team/unrelated", project, madeIn: "codex" });
    const before = await projectSnapshot(project);
    holdNextWrite = true;

    const savePin = async (pin) => {
      await openPinStore(file).pin({
        belt: pin.belt,
        project: pin.project,
        madeIn: pin.agent,
      });
    };
    const adapters = {
      codex: createCodexAdapter({
        threadId: "fixture-codex",
        openPage: async () => "opened",
        manualWindow: async () => null,
        savePin,
      }).adapter,
      antigravity: createAntigravityAdapter({
        surface: "terminal",
        conversationId: "fixture-antigravity",
        openPage: async () => "opened",
        savePin,
      }).adapter,
    };
    const removal = () => openPinStore(file).unpin(initialPins[0]);
    const addition = () =>
      pinBelt(adapters[saver], {
        belt: "team/new",
        agent: saver,
        project,
      });

    const first = removalFirst ? removal : addition;
    const second = removalFirst ? addition : removal;
    const firstResult = first();
    await firstEntered.promise;
    const secondResult = second();
    releaseFirst.resolve();
    const [removed, saved] = removalFirst
      ? await Promise.all([firstResult, secondResult])
      : await Promise.all([secondResult, firstResult]);

    assert.equal(removed, true);
    assert.deepEqual(saved, { by: "server" });
    const reopened = openPinStore(nodePinFile(settings, project));
    assert.deepEqual(await reopened.list(), [
      { belt: "team/unrelated", agent: "codex", project },
      { belt: "team/new", agent: saver, project },
    ]);
    assert.deepEqual(await reopened.forSession("codex", project), [
      "team/unrelated",
      ...(saver === "codex" ? ["team/new"] : []),
    ]);
    assert.deepEqual(
      await reopened.forSession("antigravity", project),
      saver === "antigravity" ? ["team/new"] : [],
    );
    assert.deepEqual(await projectSnapshot(project), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

for (const [remover, saver] of [
  ["codex", "antigravity"],
  ["antigravity", "codex"],
]) {
  for (const removalFirst of [true, false]) {
    test(`${remover} unpin and ${saver} save preserve isolated pins when ${removalFirst ? "removal" : "save"} acquires the write lock first`, async () => {
      await runRace({ remover, saver, removalFirst });
    });
  }
}
