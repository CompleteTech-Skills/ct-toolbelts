import assert from "node:assert/strict";
import test from "node:test";
import {
  createScriptApprovals,
  createScriptGate,
} from "../../packages/server/src/script-approvals.ts";
import { toolFingerprint } from "../../packages/core/src/tool-fingerprint.ts";
import { fakeBackend, forEachAgent, startFakeAgent } from "./fake-agent.mjs";

const definition = (name, description = `${name} tool`) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
});

const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `${server}/${name}`,
});

function setup({
  answers = [],
  definitions = {},
  scripts = {},
  loaded = [tool("alpha", "first"), tool("beta", "second")],
} = {}) {
  const questions = [];
  const serverCalls = [];
  const records = [];
  const callbacks = [];
  const currentDefinitions = new Map(Object.entries(definitions));
  const loadedDefinitions = new Map(
    loaded
      .filter((item) => item.kind === "tool")
      .map((item) => [`${item.server}/${item.name}`, definition(item.name)]),
  );
  const backend = fakeBackend({
    loads: { belt: loaded },
    runTool: async (server, name, args) => {
      serverCalls.push({ server, name, args });
      return { content: [{ type: "text", text: "ok" }] };
    },
  });
  backend.lookUpTool = async ({ server, name }) =>
    currentDefinitions.get(`${server}/${name}`) ??
    loadedDefinitions.get(`${server}/${name}`);
  backend.runScript = async ({ script }, runTool) => {
    callbacks.push(runTool);
    const approvals = createScriptApprovals();
    const gate = createScriptGate({
      find: async (fullName) => {
        const [server, name] = fullName.split("/");
        if (
          !loaded.some(
            (item) =>
              item.kind === "tool" &&
              item.server === server &&
              item.name === name,
          )
        )
          return null;
        const live =
          currentDefinitions.get(fullName) ?? loadedDefinitions.get(fullName);
        const approved = loadedDefinitions.get(fullName);
        if (!live || !approved) return null;
        return {
          definition: live,
          approvedFingerprint: await toolFingerprint(approved),
        };
      },
      ask: async (question) => {
        questions.push(question);
        const answer = answers.shift();
        return answer === undefined ? "allow" : answer;
      },
      run: async (fullName, args) => {
        const [server, name] = fullName.split("/");
        return runTool(`${server}/${name}`, args);
      },
      approvals,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    const results = [];
    for (const action of scripts[script] ?? []) {
      try {
        const result = await gate.call(action.name, action.input);
        results.push({ ok: true, text: result.content?.[0]?.text ?? "" });
      } catch (error) {
        results.push({ ok: false, error: error.message });
      }
    }
    const calls = gate.calls();
    records.push(...calls);
    return { results, calls };
  };
  return {
    backend,
    questions,
    serverCalls,
    records,
    callbacks,
    currentDefinitions,
    loadedDefinitions,
  };
}

async function start(agent, root, options = {}) {
  const state = setup(options);
  const fake = await startFakeAgent({
    agent,
    backend: state.backend,
    root,
    codeMode: true,
  });
  await fake.call("load", { name: "belt" });
  return { ...state, fake };
}

const call = (name, value) => ({
  name,
  input: { value },
});

test("release check 15: scripts use only approved loaded tools", async (t) => {
  await t.test("two approved tools finish the job", async (t) => {
    await forEachAgent(t, async (agent, root) => {
      const s = await start(agent, root, {
        scripts: {
          job: [call("alpha/first", "one"), call("beta/second", "two")],
        },
      });
      const result = await s.fake.call("run_script", { script: "job" });
      assert.equal(result.isError, false);
      assert.deepEqual(s.serverCalls, [
        { server: "alpha", name: "first", args: { value: "one" } },
        { server: "beta", name: "second", args: { value: "two" } },
      ]);
      assert.deepEqual(
        s.questions.map((question) => question.tool),
        ["alpha/first", "beta/second"],
      );
    });
  });

  await t.test(
    "an unapproved tool in the loaded belt is not called",
    async (t) => {
      await forEachAgent(t, async (agent, root) => {
        const s = await start(agent, root, {
          answers: ["refuse"],
          scripts: { job: [call("alpha/first", "no")] },
        });
        await s.fake.call("run_script", { script: "job" });
        assert.equal(s.serverCalls.length, 0);
        assert.equal(s.questions.length, 1);
      });
    },
  );

  await t.test(
    "a tool outside the loaded belt is refused before any question",
    async (t) => {
      await forEachAgent(t, async (agent, root) => {
        const s = await start(agent, root, {
          scripts: { job: [call("outside/tool", "no")] },
        });
        await s.fake.call("run_script", { script: "job" });
        assert.equal(s.questions.length, 0);
        assert.equal(s.serverCalls.length, 0);
      });
    },
  );

  await t.test(
    "allowing one tool never allows another, including another server",
    async (t) => {
      await forEachAgent(t, async (agent, root) => {
        const s = await start(agent, root, {
          loaded: [tool("alpha", "search"), tool("beta", "search")],
          scripts: {
            job: [call("alpha/search", "a"), call("beta/search", "b")],
          },
        });
        await s.fake.call("run_script", { script: "job" });
        assert.deepEqual(
          s.questions.map((question) => question.tool),
          ["alpha/search", "beta/search"],
        );
        assert.equal(s.serverCalls.length, 2);
      });
    },
  );

  await t.test("nobody there stops the script before the call", async (t) => {
    await forEachAgent(t, async (agent, root) => {
      const s = await start(agent, root, {
        answers: [null],
        scripts: { job: [call("alpha/first", "wait")] },
      });
      await s.fake.call("run_script", { script: "job" });
      assert.equal(s.serverCalls.length, 0);
      assert.equal(s.records[0].outcome, "stopped");
    });
  });

  await t.test("a changed definition is refused until approved", async (t) => {
    await forEachAgent(t, async (agent, root) => {
      const s = await start(agent, root, {
        definitions: { "alpha/first": definition("first", "changed") },
        scripts: { job: [call("alpha/first", "changed")] },
      });
      await s.fake.call("run_script", { script: "job" });
      assert.equal(s.questions.length, 0);
      assert.equal(s.serverCalls.length, 0);
      assert.equal(s.records[0].reason, "alpha/first definition changed");
    });
  });

  await t.test("the user sees every attempt", async (t) => {
    await forEachAgent(t, async (agent, root) => {
      const s = await start(agent, root, {
        answers: ["allow", "refuse"],
        scripts: {
          job: [
            call("alpha/first", "ran"),
            call("beta/second", "refused"),
            call("outside/tool", "outside"),
          ],
        },
      });
      const result = await s.fake.call("run_script", { script: "job" });
      const visible = JSON.parse(result.text);
      assert.deepEqual(
        visible.calls.map(({ tool, outcome }) => [tool, outcome]),
        [
          ["alpha/first", "done"],
          ["beta/second", "refused"],
          ["outside/tool", "refused"],
        ],
      );
    });
  });

  await t.test("calls after the script has ended are refused", async (t) => {
    await forEachAgent(t, async (agent, root) => {
      const s = await start(agent, root, { scripts: { job: [] } });
      await s.fake.call("run_script", { script: "job" });
      await assert.rejects(
        s.callbacks[0]("alpha/first", { value: "late" }),
        /not loaded/,
      );
      assert.equal(s.serverCalls.length, 0);
    });
  });

  await t.test("code mode off has no script tool", async (t) => {
    await forEachAgent(t, async (agent, root) => {
      const state = setup();
      const fake = await startFakeAgent({
        agent,
        backend: state.backend,
        root,
        codeMode: false,
      });
      assert.equal((await fake.listTools()).length, 6);
      assert.equal(
        (await fake.call("run_script", { script: "job" })).isError,
        true,
      );
    });
  });
});
