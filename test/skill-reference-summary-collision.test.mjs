import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const summary = "A short summary shared with a reference file.";
const referencePath = "references/summary.md";
const repeatedInstructionsPath = "references/instructions-copy.md";

async function makeSkill(root, name, instructions, referenceText) {
  const path = join(root, name);
  await mkdir(join(path, "references"), { recursive: true });
  const skillMd = `---\nname: ${name}\ndescription: ${summary}\n---\n${instructions}`;
  await writeFile(join(path, "SKILL.md"), skillMd);
  await writeFile(join(path, referencePath), referenceText);
  await writeFile(join(path, repeatedInstructionsPath), instructions);
  return describeSkill(name, {
    path,
    files: ["SKILL.md", referencePath, repeatedInstructionsPath],
    identity: {
      repository: "example-org/synthetic-skills",
      folder: `skills/${name}`,
      commit: "synthetic-commit",
    },
  });
}

test("summary collisions keep lazy skill reads and accounting scoped by path and skill", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-reference-summary-collision-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const instructionsA = "Instructions for alpha. Repeat this exact text.";
  const instructionsB = "Instructions for beta. Repeat this exact text.";
  const skillA = await makeSkill(temporary, "alpha", instructionsA, summary);
  const skillB = await makeSkill(temporary, "beta", instructionsB, summary);
  const delivered = new Map([
    [skillA.name, skillA],
    [skillB.name, skillB],
  ]);
  const loaded = new Set();
  const reader = createSkillReader((name) => loaded.has(name));
  const backend = {
    async search() {
      return "";
    },
    async load(name) {
      const skill = delivered.get(name);
      if (!skill) return { status: "refused", message: "unknown fixture" };
      loaded.add(name);
      reader.add(skill);
      return {
        status: "loaded",
        items: [{ kind: "skill", name, shown: skill.shown }],
      };
    },
    async unload(items) {
      for (const item of items) {
        if (item.kind === "skill") {
          loaded.delete(item.name);
          reader.remove(item.name);
        }
      }
    },
    async runTool() {
      throw new Error("No tools in this fixture");
    },
    readSkill(name, file) {
      return reader.read(name, file);
    },
    async status() {
      return "fixture";
    },
  };
  const sessionRoot = join(temporary, "sessions");
  const sessionId = "summary-collision-session";
  let requestId = 0;

  async function openClient() {
    const server = await createServer({
      backend,
      root: sessionRoot,
      sessionId,
    });
    async function call(name, args = {}) {
      const response = await server.handle({
        jsonrpc: "2.0",
        id: ++requestId,
        method: "tools/call",
        params: { name, arguments: args },
      });
      assert.ok(response && "result" in response);
      const result = response.result;
      if (result.isError) throw new Error(result.content[0].text);
      return result.content[0].text;
    }
    return {
      call,
      state: async () => (await openSession(sessionRoot, sessionId)).state,
    };
  }

  let client = await openClient();
  for (const skill of [skillA, skillB]) {
    const loadedText = await client.call("load", { name: skill.name });
    assert.match(loadedText, new RegExp(`skill ${skill.name}: ${summary}`));
    assert.doesNotMatch(loadedText, /Instructions for (?:alpha|beta)/);
  }

  const readAndReopen = async (name, file) => {
    const text = await client.call("read_skill", { name, file });
    client = await openClient();
    return text;
  };
  assert.equal(await readAndReopen("alpha", referencePath), summary);
  assert.equal(await readAndReopen("alpha", referencePath), summary);
  assert.equal(
    await readAndReopen("alpha", repeatedInstructionsPath),
    instructionsA,
  );
  assert.equal(await readAndReopen("beta", referencePath), summary);
  assert.equal(
    await readAndReopen("beta", repeatedInstructionsPath),
    instructionsB,
  );

  let state = await client.state();
  assert.deepEqual(state.contextParts["skill:alpha"], {
    shown: skillA.shown.length,
    [`file:${referencePath}`]: summary.length,
    [`file:${repeatedInstructionsPath}`]: instructionsA.length,
  });
  assert.deepEqual(state.contextParts["skill:beta"], {
    shown: skillB.shown.length,
    [`file:${referencePath}`]: summary.length,
    [`file:${repeatedInstructionsPath}`]: instructionsB.length,
  });

  await client.call("unload", { name: "alpha" });
  const stateAfterUnload = await client.state();
  await assert.rejects(
    client.call("read_skill", { name: "alpha", file: referencePath }),
    /alpha is not loaded/,
  );
  assert.deepEqual(await client.state(), stateAfterUnload);
  assert.equal(
    await client.call("read_skill", { name: "beta", file: referencePath }),
    summary,
  );
  state = await client.state();
  assert.deepEqual(state.contextParts["skill:beta"], {
    shown: skillB.shown.length,
    [`file:${referencePath}`]: summary.length,
    [`file:${repeatedInstructionsPath}`]: instructionsB.length,
  });
});
