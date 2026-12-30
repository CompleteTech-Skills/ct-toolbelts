import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../../packages/core/src/load-score.ts";
import { openSession } from "../../packages/server/src/session-state.ts";
import { itemKey, planUnload } from "../../packages/server/src/unload-plan.ts";
import { fakeBackend, forEachAgent, startFakeAgent } from "./fake-agent.mjs";

const DOCS_BELT = [
  { kind: "skill", name: "alpha-notes", shown: "Alpha notes summary." },
  {
    kind: "tool",
    server: "docs-server",
    name: "create_page",
    shown: "Create a documentation page in the workspace.",
  },
];

const EXTRA_BELT = [
  { kind: "skill", name: "beta-review", shown: "Beta review checklist." },
];

const SHARED_TOOL = {
  kind: "tool",
  server: "docs-server",
  name: "create_page",
  shown: "Create a documentation page in the workspace.",
};

const SECOND_BELT_WITH_SHARED = [
  SHARED_TOOL,
  { kind: "skill", name: "gamma-check", shown: "Gamma check instructions." },
];

const SKILLS = {
  "alpha-notes":
    "# Alpha notes\n\nWrite clear documentation pages with concise headings and verify links before saving.\n",
  "beta-review": "# Beta review\n\nCheck spelling and structure.\n",
  "gamma-check": "# Gamma check\n\nConfirm formatting.\n",
};

function makeBackend(loads) {
  return fakeBackend({ loads, skills: SKILLS });
}

test("every item is gone after unload", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({ "docs-belt": DOCS_BELT });
    const fake = await startFakeAgent({ agent, backend, root });

    const loaded = await fake.call("load", { name: "docs-belt" });
    assert.equal(loaded.isError, false);

    const unloaded = await fake.call("unload", { name: "docs-belt" });
    assert.equal(unloaded.isError, false);

    const callsBefore = backend.calls.length;

    const runRes = await fake.call("run_tool", {
      name: "docs-server/create_page",
      arguments: { title: "After unload" },
    });
    assert.equal(runRes.isError, true);

    const skillRes = await fake.call("read_skill", { name: "alpha-notes" });
    assert.equal(skillRes.isError, true);

    assert.equal(backend.calls.length, callsBefore);
  });
});

test("unload without a name removes everything", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({
      "docs-belt": DOCS_BELT,
      "extra-belt": EXTRA_BELT,
    });
    const fake = await startFakeAgent({ agent, backend, root });

    await fake.call("load", { name: "docs-belt" });
    await fake.call("load", { name: "extra-belt" });

    const sessionBefore = await openSession(root, `${agent}-session`);
    const plan = planUnload(sessionBefore.state);
    assert.deepEqual(plan.loads, {});
    assert.deepEqual(plan.stillLoaded, []);

    const unloaded = await fake.call("unload", {});
    assert.equal(unloaded.isError, false);
    assert.deepEqual(JSON.parse(unloaded.text).loads, {});

    const callsBefore = backend.calls.length;
    assert.equal(
      (
        await fake.call("run_tool", {
          name: "docs-server/create_page",
          arguments: { title: "Gone" },
        })
      ).isError,
      true,
    );
    assert.equal(
      (await fake.call("read_skill", { name: "alpha-notes" })).isError,
      true,
    );
    assert.equal(
      (await fake.call("read_skill", { name: "beta-review" })).isError,
      true,
    );
    assert.equal(backend.calls.length, callsBefore);
  });
});

test("unloading one thing names what is still loaded", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({
      "docs-belt": DOCS_BELT,
      "extra-belt": EXTRA_BELT,
    });
    const fake = await startFakeAgent({ agent, backend, root });

    await fake.call("load", { name: "docs-belt" });
    await fake.call("load", { name: "extra-belt" });

    const sessionBefore = await openSession(root, `${agent}-session`);
    const plan = planUnload(sessionBefore.state, "alpha-notes");
    assert.ok(plan.message.includes("alpha-notes"));
    assert.ok(plan.message.includes("docs-server/create_page"));
    assert.ok(plan.message.includes("beta-review"));
    assert.deepEqual(plan.stillLoaded, [
      "beta-review",
      "docs-server/create_page",
    ]);

    const beltPlan = planUnload(sessionBefore.state, "docs-belt");
    assert.ok(beltPlan.message.includes("beta-review"));
    assert.deepEqual(beltPlan.stillLoaded, ["beta-review"]);
  });
});

test("used skills and seen definitions are named as staying", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({ "docs-belt": DOCS_BELT });
    const fake = await startFakeAgent({ agent, backend, root });

    await fake.call("load", { name: "docs-belt" });
    const read = await fake.call("read_skill", { name: "alpha-notes" });
    assert.equal(read.isError, false);

    const session = await openSession(root, `${agent}-session`);
    const plan = planUnload(session.state, "docs-belt");

    assert.ok(plan.staysInContext.some((item) => item.name === "alpha-notes"));
    assert.ok(
      plan.staysInContext.some(
        (item) => item.name === "docs-server/create_page",
      ),
    );
    assert.ok(plan.message.includes("alpha-notes"));
    assert.ok(plan.message.includes("docs-server/create_page"));
    assert.match(plan.message, /new session/i);
  });
});

test("staying items keep counting", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({ "docs-belt": DOCS_BELT });
    const fake = await startFakeAgent({ agent, backend, root });

    await fake.call("load", { name: "docs-belt" });
    await fake.call("read_skill", { name: "alpha-notes" });

    const before = await openSession(root, `${agent}-session`);
    const skillKey = itemKey(DOCS_BELT[0]);
    const toolKey = itemKey(DOCS_BELT[1]);
    const skillTokensBefore = before.state.inContext[skillKey].tokens;
    const toolTokensBefore = before.state.inContext[toolKey].tokens;
    assert.ok(skillTokensBefore > 0);
    assert.ok(toolTokensBefore > 0);

    await fake.call("unload", { name: "docs-belt" });

    const after = await openSession(root, `${agent}-session`);
    assert.equal(after.state.inContext[skillKey].tokens, skillTokensBefore);
    assert.equal(after.state.inContext[toolKey].tokens, toolTokensBefore);

    const score = calculateLoadScore({
      items: Object.values(after.state.inContext).map((entry) => ({
        kind: entry.kind,
        tokens: entry.tokens,
        loaded: false,
        inContext: true,
      })),
      totalContext: 100_000,
    });
    assert.ok(score.itemCount >= 2);
    assert.ok(score.tokensUsed >= skillTokensBefore + toolTokensBefore);
    assert.ok(score.rawScore > 0);
  });
});

test("an item shared with another loaded belt stays loaded", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({
      "docs-belt": DOCS_BELT,
      "second-belt": SECOND_BELT_WITH_SHARED,
    });
    const fake = await startFakeAgent({ agent, backend, root });

    await fake.call("load", { name: "docs-belt" });
    await fake.call("load", { name: "second-belt" });

    const sessionBefore = await openSession(root, `${agent}-session`);
    const plan = planUnload(sessionBefore.state, "docs-belt");
    assert.deepEqual(plan.sharedKept, ["docs-server/create_page"]);
    assert.ok(plan.stillLoaded.includes("docs-server/create_page"));
    assert.ok(plan.stillLoaded.includes("gamma-check"));
    assert.ok(plan.message.includes("docs-server/create_page"));

    await fake.call("unload", { name: "docs-belt" });

    const runShared = await fake.call("run_tool", {
      name: "docs-server/create_page",
      arguments: { title: "Shared still works" },
    });
    assert.equal(runShared.isError, false);

    const callsBefore = backend.calls.length;
    const readGone = await fake.call("read_skill", { name: "alpha-notes" });
    assert.equal(readGone.isError, true);
    assert.equal(backend.calls.length, callsBefore);
  });
});

test("a restart does not bring the belt back", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({ "docs-belt": DOCS_BELT });
    const first = await startFakeAgent({ agent, backend, root });

    await first.call("load", { name: "docs-belt" });
    await first.call("unload", { name: "docs-belt" });

    const restarted = await first.restart();
    const status = await restarted.call("status", {});
    assert.equal(status.isError, false);
    assert.ok(!status.text.includes("docs-belt"));

    const callsBefore = backend.calls.length;
    assert.equal(
      (
        await restarted.call("run_tool", {
          name: "docs-server/create_page",
          arguments: { title: "After restart" },
        })
      ).isError,
      true,
    );
    assert.equal(
      (await restarted.call("read_skill", { name: "alpha-notes" })).isError,
      true,
    );
    assert.equal(backend.calls.length, callsBefore);
  });
});

test("a new session starts empty", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({ "docs-belt": DOCS_BELT });
    const first = await startFakeAgent({
      agent,
      backend,
      root,
      sessionId: `${agent}-first`,
    });

    await first.call("load", { name: "docs-belt" });
    await first.call("read_skill", { name: "alpha-notes" });
    await first.call("unload", { name: "docs-belt" });

    const freshId = `${agent}-fresh`;
    const fresh = await startFakeAgent({
      agent,
      backend,
      root,
      sessionId: freshId,
    });
    const status = await fresh.call("status", {});
    assert.equal(status.isError, false);
    assert.match(status.text, /Loaded: none/);

    const freshSession = await openSession(root, freshId);
    assert.deepEqual(freshSession.state.loads, {});
    assert.deepEqual(freshSession.state.inContext, {});

    const score = calculateLoadScore({
      items: Object.values(freshSession.state.inContext).map((entry) => ({
        kind: entry.kind,
        tokens: entry.tokens,
        loaded: false,
        inContext: true,
      })),
      totalContext: 100_000,
    });
    assert.equal(score.itemCount, 0);
    assert.equal(score.tokensUsed, 0);
    assert.equal(score.rawScore, 0);
  });
});

test("unloading something that is not loaded says so and changes nothing", async (t) => {
  await forEachAgent(t, async (agent, root) => {
    const backend = makeBackend({ "docs-belt": DOCS_BELT });
    const fake = await startFakeAgent({ agent, backend, root });

    await fake.call("load", { name: "docs-belt" });
    const before = await openSession(root, `${agent}-session`);

    const missing = await fake.call("unload", { name: "not-loaded-belt" });
    assert.equal(missing.isError, true);
    assert.ok(missing.text.includes("not-loaded-belt"));
    assert.match(missing.text, /not (a )?loaded/i);

    assert.throws(
      () => planUnload(before.state, "not-loaded-belt"),
      /not-loaded-belt.*not loaded/i,
    );

    const after = await openSession(root, `${agent}-session`);
    assert.deepEqual(after.state, before.state);

    const stillWorks = await fake.call("run_tool", {
      name: "docs-server/create_page",
      arguments: { title: "Still loaded" },
    });
    assert.equal(stillWorks.isError, false);
  });
});
