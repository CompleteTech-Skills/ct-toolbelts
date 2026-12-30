import assert from "node:assert/strict";
import test from "node:test";
import {
  createScriptApprovals,
  createScriptGate,
} from "../packages/server/src/script-approvals.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

const definition = (name, annotations) => ({ name, annotations });
const setup = (options = {}) => {
  const definitions = new Map();
  const questions = [];
  const runs = [];
  let tick = 0;
  const approvals = createScriptApprovals();
  const gate = createScriptGate({
    find: async (tool) => {
      const item = definitions.get(tool);
      return item
        ? { definition: item, approvedFingerprint: await toolFingerprint(item) }
        : null;
    },
    ask: async (question) => {
      questions.push(question);
      return options.ask ? options.ask(question, questions.length) : "allow";
    },
    run: async (tool, args, fingerprint) => {
      runs.push({ tool, args, fingerprint });
      if (options.run) return options.run(tool, args, fingerprint);
      return { content: [{ type: "text", text: "ok" }] };
    },
    approvals,
    now: () => new Date(1_800_000_000_000 + tick++),
  });
  return { gate, definitions, questions, runs, approvals };
};

test("allows one tool and asks separately for another", async () => {
  const s = setup();
  s.definitions.set("alpha/search", definition("search"));
  s.definitions.set("beta/search", definition("search"));
  await s.gate.call("alpha/search", {});
  await s.gate.call("beta/search", {});
  assert.deepEqual(
    s.questions.map((q) => q.tool),
    ["alpha/search", "beta/search"],
  );
  assert.equal(s.runs.length, 2);
});

test("uses full server and tool identity for session approvals", async () => {
  const approvals = createScriptApprovals();
  approvals.add("alpha/search", "fp");
  assert.equal(approvals.has("alpha/search", "fp"), true);
  assert.equal(approvals.has("beta/search", "fp"), false);
  assert.equal(approvals.has("alpha/other", "fp"), false);
  assert.equal(approvals.has("alpha/search", "changed"), false);
});

test("no answer stops before running and stops later calls without asking", async () => {
  const s = setup({ ask: async () => null });
  s.definitions.set("alpha/read", definition("read"));
  await assert.rejects(s.gate.call("alpha/read", {}), /stopped/);
  await assert.rejects(s.gate.call("alpha/read", {}), /stopped/);
  assert.equal(s.gate.stopped(), true);
  assert.equal(s.questions.length, 1);
  assert.equal(s.runs.length, 0);
  assert.deepEqual(
    s.gate.calls().map((call) => call.outcome),
    ["stopped", "stopped"],
  );
});

test("refusal is sticky for that tool only", async () => {
  const s = setup({ ask: async (_q, n) => (n === 1 ? "refuse" : "allow") });
  s.definitions.set("alpha/one", definition("one"));
  s.definitions.set("alpha/two", definition("two"));
  await assert.rejects(s.gate.call("alpha/one", {}), /refused/);
  await assert.rejects(s.gate.call("alpha/one", {}), /refused/);
  await s.gate.call("alpha/two", {});
  assert.deepEqual(
    s.questions.map((q) => q.tool),
    ["alpha/one", "alpha/two"],
  );
  assert.deepEqual(
    s.gate.calls().map((call) => call.outcome),
    ["refused", "refused", "done"],
  );
});

test("read-only labels are shown but still require a question", async () => {
  const s = setup();
  s.definitions.set("alpha/read", definition("read", { readOnlyHint: true }));
  await s.gate.call("alpha/read", {});
  assert.equal(s.questions.length, 1);
  assert.equal(s.questions[0].readOnlyClaim, true);
  assert.match(s.questions[0].note, /server wrote/);
});

test("rechecks the definition after asking", async () => {
  const s = setup({
    ask: async () => {
      s.definitions.set("alpha/tool", definition("tool", { changed: true }));
      return "allow";
    },
  });
  s.definitions.set("alpha/tool", definition("tool"));
  await assert.rejects(s.gate.call("alpha/tool", {}), /changed/);
  assert.equal(s.runs.length, 0);
  assert.equal(s.gate.calls()[0].outcome, "refused");
});

test("runs the copied input shown in the question", async () => {
  const s = setup();
  s.definitions.set("alpha/tool", definition("tool"));
  const args = { nested: { value: "before" } };
  const pending = s.gate.call("alpha/tool", args);
  args.nested.value = "after";
  await pending;
  assert.equal(s.questions[0].input, '{"nested":{"value":"before"}}');
  assert.deepEqual(s.runs[0].args, { nested: { value: "before" } });
});

test("parallel calls for one new tool share one question and log in call order", async () => {
  let answer;
  const s = setup({ ask: () => new Promise((resolve) => (answer = resolve)) });
  s.definitions.set("alpha/tool", definition("tool"));
  const first = s.gate.call("alpha/tool", { n: 1 });
  const second = s.gate.call("alpha/tool", { n: 2 });
  while (!answer) await new Promise((resolve) => setImmediate(resolve));
  answer("allow");
  await Promise.all([first, second]);
  assert.equal(s.questions.length, 1);
  assert.deepEqual(
    s.gate.calls().map((call) => call.input),
    ['{"n":1}', '{"n":2}'],
  );
});

test("records tool errors and refuses unknown tools", async () => {
  const s = setup({
    run: async () => {
      throw new Error("backend failed");
    },
  });
  s.definitions.set("alpha/tool", definition("tool"));
  await assert.rejects(s.gate.call("alpha/tool", {}), /backend failed/);
  await assert.rejects(s.gate.call("missing/tool", {}), /not available/);
  assert.deepEqual(
    s.gate.calls().map((call) => call.outcome),
    ["tool-error", "refused"],
  );
  assert.equal(s.gate.calls()[0].reason, "backend failed");
});

test("rejects non-JSON arguments before asking or running", async () => {
  const s = setup();
  s.definitions.set("alpha/tool", definition("tool"));
  await assert.rejects(
    s.gate.call("alpha/tool", { bad: undefined }),
    /plain JSON/,
  );
  assert.equal(s.questions.length, 0);
  assert.equal(s.runs.length, 0);
});
