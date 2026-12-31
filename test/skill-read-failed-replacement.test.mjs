import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const skillName = "alpha-guide";
const sharedRef = "references/shared.md";
const v1OnlyRef = "references/v1-only.md";
const v2OnlyRef = "references/v2-only.md";

async function makeCachedFolder(
  parent,
  dirName,
  { description, instructions, files, commit, crlf = false },
) {
  const path = join(parent, dirName);
  await mkdir(path, { recursive: true });
  const nl = crlf ? "\r\n" : "\n";
  const skillText = [
    "---",
    `name: ${skillName}`,
    `description: ${description}`,
    "---",
    instructions,
    "",
  ].join(nl);
  await writeFile(join(path, "SKILL.md"), skillText);
  for (const [file, contents] of Object.entries(files)) {
    const target = join(path, ...file.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, contents);
  }
  return {
    path,
    files: ["SKILL.md", ...Object.keys(files)],
    identity: {
      repository: "example-org/synthetic-skills",
      folder: `skills/${skillName}`,
      commit,
    },
  };
}

function makeFakeBackend({ foldersByCommit, origins, loadPlan }) {
  const loadedNames = new Set();
  const reader = createSkillReader((name) => loadedNames.has(name));
  const loadCalls = [];
  const unloadCalls = [];

  async function syncFromOrigin(name) {
    const identity = origins.get(name);
    if (!identity) {
      loadedNames.delete(name);
      reader.remove(name);
      return undefined;
    }
    const folder = foldersByCommit.get(identity.commit);
    assert.ok(folder, `missing synthetic folder for commit ${identity.commit}`);
    const skill = await describeSkill(name, folder);
    reader.add(skill);
    loadedNames.add(name);
    return skill;
  }

  return {
    loadCalls,
    unloadCalls,
    backend: {
      async search() {
        return `skill ${skillName}: synthetic search result`;
      },
      async load(name) {
        const step = loadPlan.shift();
        loadCalls.push({ name, step });
        assert.ok(step, `unexpected load call for ${name}`);
        if (step.status === "waiting") {
          return { status: "waiting", message: step.message };
        }
        if (step.status === "refused") {
          return { status: "refused", message: step.message };
        }
        const folder = foldersByCommit.get(step.commit);
        assert.ok(folder, `missing synthetic folder for commit ${step.commit}`);
        const skill = await describeSkill(name, folder);
        origins.set(name, folder.identity);
        reader.add(skill);
        loadedNames.add(name);
        return {
          status: "loaded",
          items: [{ kind: "skill", name, shown: skill.shown }],
        };
      },
      async unload(items) {
        unloadCalls.push(items);
        for (const item of items) {
          if (item.kind === "skill") {
            origins.delete(item.name);
            loadedNames.delete(item.name);
            reader.remove(item.name);
          }
        }
      },
      async runTool() {
        throw new Error("no external tools in this offline test");
      },
      async readSkill(name, file) {
        await syncFromOrigin(name);
        return reader.read(name, file);
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
    },
  };
}

async function openServer({ root, sessionId, backend }) {
  const server = await createServer({ backend, root, sessionId });
  const callTool = async (name, args = {}) => {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return response.result;
  };
  const callText = async (name, args = {}) =>
    (await callTool(name, args)).content[0].text;
  const callJson = async (name, args = {}) =>
    JSON.parse(await callText(name, args));
  return { callTool, callText, callJson };
}

async function assertUnloaded(client, ...files) {
  for (const args of [
    { name: skillName },
    ...files.map((file) => ({ name: skillName, file })),
  ]) {
    const failed = await client.callTool("read_skill", args);
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /alpha-guide is not loaded/);
  }
}

test("loaded skill survives waiting and refused replacement attempts, switches cleanly, and fails after unload", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "skill-read-failed-replacement-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const v1Commit = "1111111111111111111111111111111111111111";
  const v2Commit = "2222222222222222222222222222222222222222";
  const v1Folder = await makeCachedFolder(tempRoot, "cached-v1", {
    description: "First synthetic version summary",
    instructions: "V1_INSTRUCTIONS_BODY_SENTINEL",
    commit: v1Commit,
    crlf: true,
    files: {
      [sharedRef]: "V1_SHARED_REFERENCE_SENTINEL\n",
      [v1OnlyRef]: "V1_ONLY_REFERENCE_SENTINEL\n",
    },
  });
  const v2Folder = await makeCachedFolder(tempRoot, "cached-v2", {
    description: "Second synthetic version summary",
    instructions:
      "V2_INSTRUCTIONS_BODY_SENTINEL with a longer replacement body",
    commit: v2Commit,
    files: {
      [sharedRef]: "V2_SHARED_REFERENCE_SENTINEL\n",
      [v2OnlyRef]: "V2_ONLY_REFERENCE_SENTINEL\n",
    },
  });

  const foldersByCommit = new Map([
    [v1Commit, v1Folder],
    [v2Commit, v2Folder],
  ]);
  const origins = new Map();
  const loadPlan = [
    { status: "loaded", commit: v1Commit },
    {
      status: "waiting",
      message: "Replacement needs approval and nobody answered.",
    },
    {
      status: "refused",
      message: "Replacement was refused by the user.",
    },
    { status: "loaded", commit: v2Commit },
  ];

  const sessionRoot = join(tempRoot, "sessions");
  const sessionId = "replacement-lifecycle";
  const first = makeFakeBackend({ foldersByCommit, origins, loadPlan });
  let client = await openServer({
    root: sessionRoot,
    sessionId,
    backend: first.backend,
  });

  const v1Item = {
    kind: "skill",
    name: skillName,
    shown: `skill ${skillName}: First synthetic version summary`,
  };
  const v2Item = {
    kind: "skill",
    name: skillName,
    shown: `skill ${skillName}: Second synthetic version summary`,
  };

  async function savedInstructionCount(expectedItem) {
    const { state } = await openSession(sessionRoot, sessionId);
    assert.deepEqual(state.loads[skillName], [expectedItem]);
    const parts = state.contextParts[`skill:${skillName}`];
    assert.equal(parts.shown, [...expectedItem.shown].length);
    return parts.instructions;
  }

  const initialLoad = await client.callJson("load", { name: skillName });
  assert.equal(initialLoad.status, "loaded");
  assert.deepEqual(initialLoad.items, [v1Item]);
  assert.equal(await savedInstructionCount(v1Item), undefined);

  async function assertServesV1(activeClient, label) {
    const instructions = await activeClient.callTool("read_skill", {
      name: skillName,
    });
    assert.equal(instructions.isError, undefined, label);
    assert.match(instructions.content[0].text, /V1_INSTRUCTIONS_BODY_SENTINEL/);
    assert.match(instructions.content[0].text, /references\/shared\.md/);
    assert.match(instructions.content[0].text, /references\/v1-only\.md/);
    assert.doesNotMatch(
      instructions.content[0].text,
      /V2_INSTRUCTIONS_BODY_SENTINEL|v2-only\.md/,
    );

    assert.equal(
      await savedInstructionCount(v1Item),
      [...instructions.content[0].text].length,
      label,
    );

    const shared = await activeClient.callTool("read_skill", {
      name: skillName,
      file: sharedRef,
    });
    assert.equal(shared.isError, undefined, label);
    assert.equal(shared.content[0].text, "V1_SHARED_REFERENCE_SENTINEL\n");

    const oldOnly = await activeClient.callTool("read_skill", {
      name: skillName,
      file: v1OnlyRef,
    });
    assert.equal(oldOnly.isError, undefined, label);
    assert.equal(oldOnly.content[0].text, "V1_ONLY_REFERENCE_SENTINEL\n");

    const futureOnly = await activeClient.callTool("read_skill", {
      name: skillName,
      file: v2OnlyRef,
    });
    assert.equal(futureOnly.isError, true, label);
    assert.match(
      futureOnly.content[0].text,
      /File is not shipped with this skill/,
    );
  }

  async function assertServesV2(activeClient, label) {
    const instructions = await activeClient.callTool("read_skill", {
      name: skillName,
    });
    assert.equal(instructions.isError, undefined, label);
    assert.match(instructions.content[0].text, /V2_INSTRUCTIONS_BODY_SENTINEL/);
    assert.match(instructions.content[0].text, /references\/shared\.md/);
    assert.match(instructions.content[0].text, /references\/v2-only\.md/);
    assert.doesNotMatch(
      instructions.content[0].text,
      /V1_INSTRUCTIONS_BODY_SENTINEL|v1-only\.md/,
    );

    assert.equal(
      await savedInstructionCount(v2Item),
      [...instructions.content[0].text].length,
      label,
    );

    const shared = await activeClient.callTool("read_skill", {
      name: skillName,
      file: sharedRef,
    });
    assert.equal(shared.isError, undefined, label);
    assert.equal(shared.content[0].text, "V2_SHARED_REFERENCE_SENTINEL\n");

    const newOnly = await activeClient.callTool("read_skill", {
      name: skillName,
      file: v2OnlyRef,
    });
    assert.equal(newOnly.isError, undefined, label);
    assert.equal(newOnly.content[0].text, "V2_ONLY_REFERENCE_SENTINEL\n");

    const oldOnly = await activeClient.callTool("read_skill", {
      name: skillName,
      file: v1OnlyRef,
    });
    assert.equal(oldOnly.isError, true, label);
    assert.match(
      oldOnly.content[0].text,
      /File is not shipped with this skill/,
    );
  }

  await assertServesV1(client, "after initial v1 load");
  const v1InstructionCount = await savedInstructionCount(v1Item);
  assert.ok(v1InstructionCount > 0);

  // Waiting replacement keeps v1 active and unchanged.
  const waitingResult = await client.callJson("load", { name: skillName });
  assert.equal(waitingResult.status, "waiting");
  assert.match(waitingResult.message, /nobody answered/);
  assert.equal(origins.get(skillName)?.commit, v1Commit);
  assert.equal(await savedInstructionCount(v1Item), v1InstructionCount);
  await assertServesV1(client, "after waiting replacement");

  // Reopen after waiting: still serves v1.
  const afterWaitingReopen = makeFakeBackend({
    foldersByCommit,
    origins,
    loadPlan,
  });
  client = await openServer({
    root: sessionRoot,
    sessionId,
    backend: afterWaitingReopen.backend,
  });
  await assertServesV1(client, "after reopen following waiting");

  // Refused replacement keeps v1 active and unchanged.
  const refusedResult = await client.callJson("load", { name: skillName });
  assert.equal(refusedResult.status, "refused");
  assert.match(refusedResult.message, /refused/);
  assert.equal(origins.get(skillName)?.commit, v1Commit);
  assert.equal(await savedInstructionCount(v1Item), v1InstructionCount);
  await assertServesV1(client, "after refused replacement");

  // Reopen after refusal: still serves v1.
  const afterRefusalReopen = makeFakeBackend({
    foldersByCommit,
    origins,
    loadPlan,
  });
  client = await openServer({
    root: sessionRoot,
    sessionId,
    backend: afterRefusalReopen.backend,
  });
  await assertServesV1(client, "after reopen following refusal");

  // The switch keeps the resident v1 instructions until the first v2 read.
  const beforeSwitch = await savedInstructionCount(v1Item);
  const switched = await client.callJson("load", { name: skillName });
  assert.equal(switched.status, "loaded");
  assert.deepEqual(switched.items, [v2Item]);
  assert.equal(origins.get(skillName)?.commit, v2Commit);
  assert.equal(await savedInstructionCount(v2Item), beforeSwitch);
  await assertServesV2(client, "after successful v2 switch");

  // Reopen after successful switch: serves v2 and keeps old references unavailable.
  const afterSwitchReopen = makeFakeBackend({
    foldersByCommit,
    origins,
    loadPlan,
  });
  client = await openServer({
    root: sessionRoot,
    sessionId,
    backend: afterSwitchReopen.backend,
  });
  await assertServesV2(client, "after reopen following v2 switch");

  // Final unload makes reads fail clearly before and after reopen.
  const unloaded = await client.callJson("unload", { name: skillName });
  assert.equal(unloaded.unloaded, skillName);
  assert.deepEqual(unloaded.stillLoaded, []);
  assert.equal(origins.get(skillName), undefined);
  const { state } = await openSession(sessionRoot, sessionId);
  assert.deepEqual(state.loads, {});

  await assertUnloaded(client, sharedRef, v2OnlyRef);

  const afterUnloadReopen = makeFakeBackend({
    foldersByCommit,
    origins,
    loadPlan,
  });
  client = await openServer({
    root: sessionRoot,
    sessionId,
    backend: afterUnloadReopen.backend,
  });
  await assertUnloaded(client, sharedRef, v2OnlyRef);

  assert.equal(loadPlan.length, 0);
});

test("waiting and refused initial loads leave no loaded skill or readable files", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "skill-read-failed-initial-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const v1Commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const v1Folder = await makeCachedFolder(tempRoot, "cached-v1", {
    description: "Synthetic summary",
    instructions: "INITIAL_INSTRUCTIONS_SENTINEL",
    commit: v1Commit,
    files: { [sharedRef]: "INITIAL_REF_SENTINEL\n" },
  });

  const sessionRoot = join(tempRoot, "sessions");
  for (const step of [
    { status: "waiting", message: "Approval is still waiting." },
    { status: "refused", message: "User refused the skill." },
  ]) {
    await t.test(step.status, async () => {
      const sessionId = `failed-initial-${step.status}`;
      const origins = new Map();
      const fake = makeFakeBackend({
        foldersByCommit: new Map([[v1Commit, v1Folder]]),
        origins,
        loadPlan: [step],
      });
      const client = await openServer({
        root: sessionRoot,
        sessionId,
        backend: fake.backend,
      });

      const result = await client.callJson("load", { name: skillName });
      assert.equal(result.status, step.status);
      const { state } = await openSession(sessionRoot, sessionId);
      assert.deepEqual(state.loads, {});
      assert.deepEqual(state.inContext, {});
      assert.equal(origins.size, 0);
      await assertUnloaded(client, sharedRef);
    });
  }
});
