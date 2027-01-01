import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { prepareTools } from "../packages/server/src/belt-item-prepare.ts";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const review = { kind: "skill", name: "review", shown: "Review notes" };
const publish = {
  kind: "tool",
  server: "notes",
  name: "publish",
  shown: "Publish a draft",
};
const list = {
  kind: "tool",
  server: "notes",
  name: "list",
  shown: "List drafts",
};
const original = [review, publish];
const partial = [review, list];
const partialRequest = [
  {
    kind: "skill",
    name: "review",
    repo: "github.com/example/skills",
    path: "skills/review",
    commit: "a".repeat(40),
  },
  {
    kind: "tool",
    server: "notes",
    package: "npm:notes@1.0.0",
    tools: [
      { name: "publish", fingerprint: "sha256:" + "b".repeat(64) },
      { name: "list", fingerprint: "sha256:" + "c".repeat(64) },
    ],
  },
];
const failures = [
  {
    label: "notes/publish",
    status: "failed",
    reason: "Tool is missing from the server.",
  },
];

// The shared skill includes its description and the instructions read before the second load.
const skillText = { kind: "skill", name: "review", tokens: 7 };
const publishText = { kind: "tool", name: "notes/publish", tokens: 4 };
const listText = { kind: "tool", name: "notes/list", tokens: 3 };

async function setup(t, keep = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "partial-unload-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessionId = "editing";
  const state = async () => (await openSession(root, sessionId)).state;
  const cleanup = [];
  const activeTools = new Set();
  const decisions = [];
  const backend = {
    async load(name) {
      if (name === "original") {
        activeTools.add("notes/publish");
        return { status: "loaded", items: structuredClone(original) };
      }
      assert.equal(name, "partial");
      return loadBelt(partialRequest, {
        async prepare(item) {
          if (item.kind === "skill")
            return { ready: [{ ...review }], failed: [], async release() {} };
          return prepareTools(item, {
            async load() {
              activeTools.add("notes/list");
              return {
                items: [
                  { kind: "tool", name: "notes/list", shown: list.shown },
                ],
                missing: ["publish"],
                held: [],
              };
            },
            listLoaded: () => [...activeTools],
            isLoaded: (key) => activeTools.has(key),
            unload: (key) => activeTools.delete(key),
          });
        },
        async keepRest(failed, ready) {
          decisions.push(structuredClone({ failed, ready }));
          return keep;
        },
        async score(ready) {
          return describeScore(
            scoreSession(
              { loads: { partial: ready }, inContext: {} },
              { totalContext: 1000 },
            ),
            { estimate: false, personPresent: true },
          );
        },
        async confirmScore() {
          assert.fail("Unexpected score confirmation");
        },
      });
    },
    async readSkill(name) {
      assert.equal(name, "review");
      return "Check each draft";
    },
    async unload(items) {
      cleanup.push(structuredClone(items));
      for (const item of items) {
        if (item.kind === "tool")
          activeTools.delete(`${item.server}/${item.name}`);
      }
    },
  };

  const server = await createServer({ root, sessionId, backend });
  let id = 0;
  async function call(name, args) {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(response.error, undefined);
    const text = response.result.content[0].text;
    assert.ok(!response.result.isError, text);
    return name === "read_skill" ? text : JSON.parse(text);
  }

  assert.equal((await call("load", { name: "original" })).status, "loaded");
  assert.equal(
    await call("read_skill", { name: "review" }),
    "Check each draft",
  );
  const before = await state();
  assert.deepEqual(before.loads, { original });
  assert.deepEqual(before.inContext, {
    "skill:review": skillText,
    "tool:notes/publish": publishText,
  });

  const result = await call("load", { name: "partial" });
  assert.deepEqual(decisions, [{ failed: failures, ready: partial }]);
  assert.equal(result.status, keep ? "loaded" : "refused");
  assert.deepEqual(result.failures, failures);
  assert.deepEqual(cleanup, []);
  return { call, state, cleanup, activeTools, before, root };
}

test("declining the remainder releases only the new definition and leaves the original belt intact", async (t) => {
  const { state, before, activeTools } = await setup(t, false);
  assert.deepEqual(await state(), before);
  assert.deepEqual([...activeTools], ["notes/publish"]);
});

function checkSession(state, loads) {
  assert.deepEqual(state.loads, loads);
  assert.deepEqual(state.inContext, {
    "skill:review": skillText,
    "tool:notes/publish": publishText,
    "tool:notes/list": listText,
  });
  const score = scoreSession(state, { totalContext: 1000 });
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 14);
}

function checkNotice(result, retained, earlier) {
  assert.deepEqual(result.staysInContext, retained);
  const names = retained
    .map(({ name, tokens }) => `${name} (${tokens} tokens)`)
    .join(", ");
  assert.ok(
    result.message.includes(
      `Stays in the conversation and keeps counting in the load score until a new session: ${names}. Start a new session to clear it.`,
    ),
    result.message,
  );
  if (earlier) {
    assert.ok(
      result.message.endsWith(
        `Earlier items still in the conversation: ${earlier.name} (${earlier.tokens} tokens).`,
      ),
      result.message,
    );
  } else {
    assert.doesNotMatch(result.message, /Earlier items/);
  }
}

for (const scenario of [
  {
    first: "original",
    last: "partial",
    remaining: { partial },
    stillLoaded: ["notes/list", "review"],
    removed: publish,
    retained: publishText,
    finalItems: partial,
    finalText: [skillText, listText],
  },
  {
    first: "partial",
    last: "original",
    remaining: { original },
    stillLoaded: ["notes/publish", "review"],
    removed: list,
    retained: listText,
    finalItems: original,
    finalText: [skillText, publishText],
  },
  {
    last: "all",
    finalItems: [review, publish, list],
    finalText: [skillText, publishText, listText],
  },
]) {
  const order = scenario.first
    ? `${scenario.first} then ${scenario.last}`
    : "all at once";
  test(`unload ${order} after keeping the partial belt`, async (t) => {
    const { call, state, cleanup, activeTools, root } = await setup(t);
    checkSession(await state(), { original, partial });
    assert.deepEqual([...activeTools], ["notes/publish", "notes/list"]);

    if (scenario.first) {
      const first = await call("unload", { name: scenario.first });
      assert.equal(first.unloaded, scenario.first);
      assert.deepEqual(cleanup, [[scenario.removed]]);
      assert.deepEqual(first.loads, scenario.remaining);
      assert.deepEqual(first.sharedKept, ["review"]);
      assert.deepEqual(first.stillLoaded, scenario.stillLoaded);
      assert.deepEqual([...activeTools], [scenario.stillLoaded[0]]);
      assert.match(
        first.message,
        /Kept shared items still used by another load: review\./,
      );
      assert.ok(
        first.message.includes(
          `Still loaded: ${scenario.stillLoaded.join(", ")}.`,
        ),
      );
      checkNotice(first, [scenario.retained]);
      checkSession(await state(), scenario.remaining);
    }

    const last = await call(
      "unload",
      scenario.first ? { name: scenario.last } : {},
    );
    assert.equal(last.unloaded, scenario.last);
    assert.deepEqual(
      cleanup,
      scenario.first
        ? [[scenario.removed], scenario.finalItems]
        : [scenario.finalItems],
    );
    assert.deepEqual([...activeTools], []);
    assert.deepEqual(last.loads, {});
    assert.deepEqual(last.sharedKept, []);
    assert.deepEqual(last.stillLoaded, []);
    assert.doesNotMatch(last.message, /Kept shared items|Still loaded:/);
    checkNotice(last, scenario.finalText, scenario.retained);
    checkSession(await state(), {});

    const fresh = await openSession(root, "new-session");
    assert.deepEqual(fresh.state, { loads: {}, inContext: {} });
    assert.equal(
      scoreSession(fresh.state, { totalContext: 1000 }).tokensUsed,
      0,
    );
  });
}
