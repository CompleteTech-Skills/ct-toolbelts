import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = {
  kind: "skill",
  name: "shared-guide",
  shown: "skill shared-guide: instructions",
};
const toolA = {
  kind: "tool",
  server: "server-a",
  name: "search",
  shown: "tool server-a/search: definition A",
};
const toolB = {
  kind: "tool",
  server: "server-b",
  name: "search",
  shown: "tool server-b/search: definition B",
};
const replacementTool = {
  kind: "tool",
  server: "server-b",
  name: "lookup",
  shown: "tool server-b/lookup: replacement definition",
};

const entry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});

function scoreInput(state) {
  const residentTokens = Object.fromEntries(
    Object.entries(state.inContext).map(([key, value]) => [key, value.tokens]),
  );
  return toSessionScoreInput(state, { freeContext: 8_000, residentTokens });
}

async function makeRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "unload-twins-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("replacement and sequential unload preserve qualified twins, retained context, and score across reopen", async (t) => {
  const root = await makeRoot(t);
  const session = await openSession(root, "twins-session");
  session.state.loads = {
    "belt-alpha": [toolA, skill],
    "belt-beta": [toolB, skill],
  };
  session.state.inContext = {
    [itemKey(toolA)]: entry(toolA, 31),
    [itemKey(skill)]: entry(skill, 47),
  };

  // Replacing beta's membership removes its old twin and adds a new qualified tool.
  session.state.loads["belt-beta"] = [replacementTool, skill];
  await session.save();
  const uninterrupted = structuredClone(session.state);
  assert.deepEqual(uninterrupted.loads["belt-beta"].map(itemKey), [
    "tool:server-b/lookup",
    "skill:shared-guide",
  ]);
  assert.equal(
    uninterrupted.loads["belt-beta"].some(
      (item) => itemKey(item) === "tool:server-b/search",
    ),
    false,
  );

  const first = planUnload(uninterrupted, "belt-alpha");
  assert.deepEqual(first.removed.map(itemKey), ["tool:server-a/search"]);
  assert.deepEqual(first.sharedKept, ["shared-guide"]);
  assert.deepEqual(first.loads, { "belt-beta": [replacementTool, skill] });
  assert.deepEqual(first.staysInContext, [entry(toolA, 31)]);
  assert.deepEqual(first.earlierInContext, []);
  assert.deepEqual(first.stillLoaded, ["server-b/lookup", "shared-guide"]);

  const afterFirst = { loads: first.loads, inContext: uninterrupted.inContext };
  const firstSession = await openSession(root, "twins-session");
  firstSession.state.loads = afterFirst.loads;
  await firstSession.save();
  const reopened = (await openSession(root, "twins-session")).state;
  assert.deepEqual(reopened.loads, afterFirst.loads);
  assert.deepEqual(reopened.inContext, uninterrupted.inContext);

  const reopenedScoreInput = scoreInput(reopened);
  assert.deepEqual(reopenedScoreInput, scoreInput(afterFirst));
  assert.deepEqual(
    scoreSession(reopened, {
      freeContext: 8_000,
      residentTokens: Object.fromEntries(
        Object.entries(reopened.inContext).map(([key, value]) => [
          key,
          value.tokens,
        ]),
      ),
    }),
    scoreSession(afterFirst, {
      freeContext: 8_000,
      residentTokens: Object.fromEntries(
        Object.entries(afterFirst.inContext).map(([key, value]) => [
          key,
          value.tokens,
        ]),
      ),
    }),
  );

  const view = loadedItemsView(
    {
      loaded: [
        {
          id: "tool:server-b/lookup",
          kind: "tool",
          name: "server-b/lookup",
          tokens: 22,
        },
        {
          id: "skill:shared-guide",
          kind: "skill",
          name: "shared-guide",
          tokens: 47,
        },
      ],
      staying: [
        {
          id: "tool:server-a/search",
          kind: "tool",
          name: "server-a/search",
          tokens: 31,
        },
      ],
      warning: {
        score: "12.4",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        note: null,
      },
    },
    undefined,
    { supported: true },
  );
  const html = renderNodes(view.body);
  assert.match(html, /server-a\/search/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.equal(
    view.announcement,
    "Still in the conversation: tool server-a/search. These unloaded items still use context and count in the load score.",
  );

  const final = planUnload(reopened);
  assert.deepEqual(final.removed.map(itemKey), [
    "tool:server-b/lookup",
    "skill:shared-guide",
  ]);
  assert.deepEqual(final.loads, {});
  assert.deepEqual(final.sharedKept, []);
  assert.deepEqual(final.stillLoaded, []);
  assert.deepEqual(final.staysInContext, [entry(skill, 47)]);
  assert.deepEqual(final.earlierInContext, [entry(toolA, 31)]);

  const finalView = loadedItemsView(
    {
      loaded: [],
      staying: [
        {
          id: "tool:server-a/search",
          kind: "tool",
          name: "server-a/search",
          tokens: 31,
        },
        {
          id: "skill:shared-guide",
          kind: "skill",
          name: "shared-guide",
          tokens: 47,
        },
      ],
      warning: {
        score: "9.8",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        note: null,
      },
    },
    undefined,
    { supported: true },
  );
  const finalHtml = renderNodes(finalView.body);
  assert.match(finalHtml, /server-a\/search/);
  assert.match(finalHtml, /shared-guide/);
  assert.match(finalHtml, /Start a new session/);
  assert.equal(
    finalView.announcement,
    "Still in the conversation: skill shared-guide, tool server-a/search. These unloaded items still use context and count in the load score.",
  );

  const emptied = { loads: final.loads, inContext: reopened.inContext };
  const finalScoreInput = scoreInput(emptied);
  const uninterruptedFinal = planUnload(afterFirst);
  assert.deepEqual(
    scoreInput({
      loads: uninterruptedFinal.loads,
      inContext: afterFirst.inContext,
    }),
    finalScoreInput,
  );
  const persistedFinal = await openSession(root, "twins-session");
  persistedFinal.state.loads = final.loads;
  await persistedFinal.save();
  const finalReopened = (await openSession(root, "twins-session")).state;
  assert.deepEqual(scoreInput(finalReopened), finalScoreInput);
  assert.deepEqual(finalReopened.loads, {});
  assert.deepEqual(Object.keys(finalReopened.inContext).sort(), [
    "skill:shared-guide",
    "tool:server-a/search",
  ]);
});
