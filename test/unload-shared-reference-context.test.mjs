import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const shared = {
  kind: "skill",
  name: "shared-guide",
  shown: "skill shared-guide: shared synthetic summary",
};
const sibling = {
  kind: "skill",
  name: "unused-sibling",
  shown: "skill unused-sibling: summary that is never expanded",
};
const instructions = "Synthetic full instructions for the shared guide.";
const firstFile = "Synthetic content from reference one.";
const secondFile = "Synthetic content from reference two, distinct from one.";
const firstPath = "references/first.md";
const secondPath = "references/second.md";

function makeBackend() {
  const readable = new Set();
  const texts = new Map([
    ["shared-guide\u0000", instructions],
    [`shared-guide\u0000${firstPath}`, firstFile],
    [`shared-guide\u0000${secondPath}`, secondFile],
  ]);
  return {
    async search() {
      return "synthetic results";
    },
    async load(name) {
      const items = name === "alpha" ? [shared, sibling] : [shared];
      for (const item of items) readable.add(item.name);
      return { status: "loaded", items };
    },
    async unload(items) {
      for (const item of items) readable.delete(item.name);
    },
    async runTool() {
      throw new Error("no tools in this synthetic fixture");
    },
    async readSkill(name, file) {
      assert.ok(
        readable.has(name),
        `${name} should remain readable while owned`,
      );
      const key = `${name}\u0000${file ?? ""}`;
      assert.ok(texts.has(key), `unexpected synthetic read: ${key}`);
      return texts.get(key);
    },
    async status() {
      return "synthetic";
    },
  };
}

async function setup(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "unload-shared-ref-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await createServer({
    backend: makeBackend(),
    root,
    sessionId,
  });
  const call = async (name, args = {}) => {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(
      response.result.isError,
      undefined,
      response.result.content?.[0]?.text,
    );
    return response.result.content[0].text;
  };
  const callJson = async (name, args = {}) =>
    JSON.parse(await call(name, args));
  return { root, server, call, callJson, sessionId };
}

function expectedSize(...parts) {
  return estimateItemSize(parts.join(""));
}

test("shared skill references remain readable and score once through owner unloads", async (t) => {
  for (const firstOwner of ["alpha", "beta"]) {
    await t.test(`release ${firstOwner} first`, async (t) => {
      const fixture = await setup(t, `release-${firstOwner}`);
      await fixture.callJson("load", { name: "alpha" });
      await fixture.callJson("load", { name: "beta" });
      await fixture.call("read_skill", { name: shared.name });
      await fixture.call("read_skill", { name: shared.name, file: firstPath });
      await fixture.call("read_skill", { name: shared.name, file: secondPath });

      const before = (await openSession(fixture.root, fixture.sessionId)).state;
      const sharedKey = itemKey(shared);
      const siblingKey = itemKey(sibling);
      const expandedSize = expectedSize(
        shared.shown,
        instructions,
        firstFile,
        secondFile,
      );
      assert.equal(before.inContext[sharedKey].tokens, expandedSize);
      assert.equal(
        before.inContext[siblingKey].tokens,
        estimateItemSize(sibling.shown),
      );

      const plannedFirst = planUnload(before, firstOwner);
      assert.deepEqual(plannedFirst.sharedKept, [shared.name]);
      assert.ok(plannedFirst.loads.alpha || plannedFirst.loads.beta);
      assert.equal(
        plannedFirst.removed.some((item) => item.name === shared.name),
        false,
      );

      const released = await fixture.callJson("unload", { name: firstOwner });
      assert.deepEqual(released.sharedKept, [shared.name]);
      assert.ok(released.stillLoaded.includes(shared.name));
      assert.equal(
        await fixture.call("read_skill", { name: shared.name }),
        instructions,
      );
      assert.equal(
        await fixture.call("read_skill", {
          name: shared.name,
          file: firstPath,
        }),
        firstFile,
      );

      const afterFirst = (await openSession(fixture.root, fixture.sessionId))
        .state;
      const scoreAfterFirst = scoreSession(afterFirst, {
        totalContext: 20_000,
      });
      const inputAfterFirst = toSessionScoreInput(afterFirst, {
        totalContext: 20_000,
      });
      assert.equal(afterFirst.inContext[sharedKey].tokens, expandedSize);
      assert.equal(
        inputAfterFirst.items.filter(
          (item) => item.kind === "skill" && item.tokens === expandedSize,
        ).length,
        1,
      );
      assert.equal(
        scoreAfterFirst.tokensUsed,
        expandedSize + estimateItemSize(sibling.shown),
      );

      const plannedLast = planUnload(
        afterFirst,
        firstOwner === "alpha" ? "beta" : "alpha",
      );
      assert.deepEqual(plannedLast.sharedKept, []);
      assert.deepEqual(
        plannedLast.removed.map((item) => item.name).sort(),
        firstOwner === "alpha"
          ? [shared.name]
          : [shared.name, sibling.name].sort(),
      );
      const lastOwner = firstOwner === "alpha" ? "beta" : "alpha";
      const finalUnload = await fixture.callJson("unload", { name: lastOwner });
      assert.deepEqual(finalUnload.sharedKept, []);
      assert.deepEqual(finalUnload.stillLoaded, []);
      const blocked = await fixture.server.handle({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "read_skill",
          arguments: { name: shared.name, file: secondPath },
        },
      });
      assert.equal(blocked.result.isError, true);

      const afterLast = (await openSession(fixture.root, fixture.sessionId))
        .state;
      const finalScore = scoreSession(afterLast, { totalContext: 20_000 });
      const finalInput = toSessionScoreInput(afterLast, {
        totalContext: 20_000,
      });
      assert.equal(afterLast.loads.alpha, undefined);
      assert.equal(afterLast.loads.beta, undefined);
      assert.equal(afterLast.inContext[sharedKey].tokens, expandedSize);
      assert.equal(
        finalInput.items.filter((item) => item.tokens === expandedSize).length,
        1,
      );
      assert.equal(
        finalScore.tokensUsed,
        expandedSize + estimateItemSize(sibling.shown),
      );
    });
  }

  await t.test("unload all together and start fresh", async (t) => {
    const fixture = await setup(t, "unload-all");
    await fixture.callJson("load", { name: "alpha" });
    await fixture.callJson("load", { name: "beta" });
    await fixture.call("read_skill", { name: shared.name });
    await fixture.call("read_skill", { name: shared.name, file: firstPath });
    await fixture.call("read_skill", { name: shared.name, file: secondPath });

    const before = (await openSession(fixture.root, fixture.sessionId)).state;
    const together = planUnload(before);
    const firstRelease = planUnload(before, "alpha");
    const separately = planUnload({
      loads: firstRelease.loads,
      inContext: before.inContext,
    });
    assert.deepEqual(together.removed.map((item) => item.name).sort(), [
      shared.name,
      sibling.name,
    ]);
    assert.deepEqual(
      [...firstRelease.removed, ...separately.removed]
        .map((item) => item.name)
        .sort(),
      [shared.name, sibling.name].sort(),
    );
    assert.deepEqual(together.sharedKept, []);

    const unloaded = await fixture.callJson("unload");
    assert.deepEqual(unloaded.loads, {});
    assert.deepEqual(unloaded.sharedKept, []);
    const after = (await openSession(fixture.root, fixture.sessionId)).state;
    const retainedScore = scoreSession(after, { totalContext: 20_000 });
    const retainedInput = toSessionScoreInput(after, { totalContext: 20_000 });
    assert.equal(
      retainedInput.items.filter(
        (item) =>
          item.tokens ===
          expectedSize(shared.shown, instructions, firstFile, secondFile),
      ).length,
      1,
    );
    assert.equal(
      retainedScore.tokensUsed,
      expectedSize(shared.shown, instructions, firstFile, secondFile) +
        estimateItemSize(sibling.shown),
    );

    const fresh = await setup(t, "fresh-session");
    const freshState = (await openSession(fresh.root, fresh.sessionId)).state;
    const freshScore = scoreSession(freshState, { totalContext: 20_000 });
    assert.deepEqual(freshState, { loads: {}, inContext: {} });
    assert.equal(freshScore.itemCount, 0);
    assert.equal(freshScore.tokensUsed, 0);
  });
});
