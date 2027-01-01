import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { startContext } from "../packages/core/src/available-context.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

async function createIsolatedSettings(t) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "ct-context-boundary-")),
  );
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const filePath = join(directory, "context-sizes.json");
  let writes = 0;
  async function contents() {
    try {
      return await readFile(filePath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    }
  }
  return {
    get writes() {
      return writes;
    },
    contents,
    openStore() {
      return openContextSizes({
        async read() {
          return contents();
        },
        async replace(text) {
          await writeFile(filePath, text, "utf8");
          writes += 1;
        },
      });
    },
  };
}

const key = { agent: "codex", model: "unreported-model" };
const unreported = { totalWindow: null, freeSpace: null };
const request = {
  key,
  report: unreported,
  personPresent: true,
  phase: "mid-session",
  previousContext: startContext({ report: unreported, userSetting: null }),
  change: {
    type: "load",
    items: [{ id: "small-load", kind: "tool", tokens: 10 }],
  },
};

function answer(flow, tokens) {
  return flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  });
}

test("manual size prompt rejects out-of-range values and recovers at both boundaries", async (t) => {
  const settings = await createIsolatedSettings(t);
  const store = settings.openStore();
  const flow = createContextPromptFlow(store);
  const initial = await flow.open(request);
  assert.equal(initial.shouldPrompt, true);
  assert.match(renderNodes(initial.view.body), /min="1000"/);
  assert.match(renderNodes(initial.view.body), /max="100000000"/);
  assert.equal(await settings.contents(), undefined);

  for (const [index, [invalid, valid, expectedFreeSpace, expectedScore]] of [
    ["999", 1_000, "Free space: 990 tokens (estimate)", "3"],
    ["100000001", 100_000_000, "Free space: 99999990 tokens (estimate)", "0.5"],
  ].entries()) {
    if (index > 0) await flow.edit(request);
    const before = await settings.contents();
    const writeCount = settings.writes;
    const rejected = await answer(flow, invalid);
    assert.ok(rejected.problem);
    assert.ok(rejected.view);
    assert.equal(rejected.shouldPrompt, index === 0);
    assert.equal(await settings.contents(), before);
    assert.equal(settings.writes, writeCount);

    const recovered = await answer(flow, valid);
    assert.equal(recovered.problem, null);
    assert.equal(recovered.view, null);
    assert.deepEqual(recovered.saved, { state: "set", tokens: valid });
    assert.equal(recovered.freeSpaceLabel, expectedFreeSpace);
    assert.equal(recovered.scoreInput.totalContext, valid);
    assert.deepEqual(recovered.scoreInput.items, [
      { kind: "tool", tokens: 10, loaded: true },
    ]);
    assert.equal(
      calculateLoadScore(recovered.scoreInput).display,
      expectedScore,
    );

    const reopened = await createContextPromptFlow(settings.openStore()).open(
      request,
    );
    assert.equal(reopened.shouldPrompt, false);
    assert.equal(reopened.view, null);
    assert.deepEqual(reopened.saved, { state: "set", tokens: valid });
    assert.equal(reopened.freeSpaceLabel, expectedFreeSpace);
    assert.equal(reopened.scoreInput.totalContext, valid);
  }

  const editFlow = createContextPromptFlow(settings.openStore());
  const edit = await editFlow.edit(request);
  assert.match(renderNodes(edit.view.body), /value="100000000"/);
  const beforeEdit = await settings.contents();
  const rejectedEdit = await answer(editFlow, "100000001");
  assert.ok(rejectedEdit.problem);
  assert.ok(rejectedEdit.view);
  assert.equal(await settings.contents(), beforeEdit);
  assert.equal(rejectedEdit.saved.tokens, 100_000_000);

  const repairedEdit = await answer(editFlow, 1_000);
  assert.deepEqual(repairedEdit.saved, { state: "set", tokens: 1_000 });
  assert.equal(
    repairedEdit.freeSpaceLabel,
    "Free space: 990 tokens (estimate)",
  );
  const finalReopen = await createContextPromptFlow(settings.openStore()).open(
    request,
  );
  assert.equal(finalReopen.shouldPrompt, false);
  assert.equal(finalReopen.view, null);
  assert.deepEqual(finalReopen.saved, { state: "set", tokens: 1_000 });
});
