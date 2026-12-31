import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const key = { agent: "agent-a", model: "model-a" };
const otherModel = { ...key, model: "model-b" };
const otherAgent = { ...key, agent: "agent-b" };
const missing = { totalWindow: null, freeSpace: null };
const unasked = { state: "unasked" };
const independent = { state: "set", tokens: 32_000 };
const edited = { state: "set", tokens: 80_000 };

function request(key) {
  return { key, personPresent: true, report: missing };
}

function submit(key, answer) {
  const fields = { agent: [key.agent], model: [key.model] };
  return answer.state === "skipped"
    ? { ...fields, action: ["skip-context-size"] }
    : {
        ...fields,
        action: ["save-context-size"],
        tokens: [String(answer.tokens)],
      };
}

function checkFallback(state, answer) {
  assert.deepEqual(state.saved, answer);
  assert.equal(state.shouldPrompt, answer.state === "unasked");
  assert.equal(state.userSetting, answer.tokens ?? null);
  assert.equal(state.estimate, true);
  if (answer.state === "set") {
    assert.deepEqual(state.chosen, { tokens: answer.tokens, estimate: true });
    assert.deepEqual(state.scoreInput, {
      items: [],
      totalContext: answer.tokens,
    });
    assert.equal(
      state.freeSpaceLabel,
      `Free space: ${answer.tokens} tokens (estimate)`,
    );
  } else {
    assert.equal(state.chosen, null);
    assert.deepEqual(state.scoreInput, { items: [] });
    assert.equal(state.freeSpaceLabel, "Free space not known");
  }
}

function checkPrompt(state, answer) {
  checkFallback(state, answer);
  assert.equal(state.problem, null);
  if (answer.state === "unasked") {
    assert.ok(state.view);
    assert.equal(state.view.attempted, undefined);
  } else {
    assert.equal(state.view, null);
  }
}

for (const answer of [{ state: "set", tokens: 48_000 }, { state: "skipped" }]) {
  for (const timing of ["before", "after"]) {
    test(`context answer ${answer.state} with an error ${timing} replacement`, async (t) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-context-")));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const path = join(dir, "sizes.json");
      const freshFlow = () =>
        createContextPromptFlow(openContextSizes(nodeCacheFile(path)));

      const control = freshFlow();
      checkPrompt(await control.open(request(otherModel)), unasked);
      checkPrompt(
        await control.handle(submit(otherModel, independent)),
        independent,
      );

      const file = nodeCacheFile(path);
      const before = await file.read();
      let attempts = 0;
      const interrupted = createContextPromptFlow(
        openContextSizes({
          ...file,
          async replace(text) {
            attempts++;
            if (timing === "after") await file.replace(text);
            throw new Error(`interrupted ${timing} replacement`);
          },
        }),
      );
      checkPrompt(await interrupted.open(request(key)), unasked);
      const failed = await interrupted.handle(submit(key, answer));
      assert.equal(attempts, 1);
      assert.match(failed.problem, /could not save.*reopen/i);
      assert.equal(failed.view.announcement, failed.problem);
      checkFallback(failed, unasked);
      if (answer.state === "set") {
        assert.deepEqual(failed.view.attempted, {
          value: String(answer.tokens),
          status: "save unconfirmed",
        });
      }

      const stored = timing === "after" ? answer : unasked;
      const snapshot = await file.read();
      if (timing === "before") assert.equal(snapshot, before);
      const disk = openContextSizes(nodeCacheFile(path));
      assert.deepEqual(await disk.get(key), stored);
      assert.deepEqual(await disk.get(otherModel), independent);

      // A report can hide the question even when the write never took effect.
      const measured = await freshFlow().open({
        ...request(key),
        phase: "mid-session",
        report: { totalWindow: 96_000, freeSpace: 21_000 },
      });
      assert.equal(measured.problem, null);
      assert.deepEqual(measured.saved, stored);
      assert.equal(measured.shouldPrompt, false);
      assert.equal(measured.view, null);
      assert.deepEqual(measured.chosen, { tokens: 96_000, estimate: false });
      assert.equal(measured.estimate, false);
      assert.equal(measured.freeSpaceLabel, "Free space: 21000 tokens");
      assert.deepEqual(measured.scoreInput, { items: [], freeContext: 21_000 });

      const reopened = freshFlow();
      checkPrompt(await reopened.open(request(key)), stored);
      assert.equal(await file.read(), snapshot);
      if (timing === "before") {
        checkPrompt(await reopened.handle(submit(key, answer)), answer);
      } else {
        // A stale submission cannot overwrite the recovered answer without an editor.
        const refused = await reopened.handle(submit(key, edited));
        assert.match(refused.problem, /no context size prompt/i);
        assert.equal(refused.view, null);
        checkFallback(refused, answer);
        assert.equal(await file.read(), snapshot);
      }

      const editor = await reopened.edit();
      checkFallback(editor, answer);
      assert.equal(editor.problem, null);
      assert.match(
        renderNodes(editor.view.body),
        answer.state === "set"
          ? /value="48000"/
          : /chose not to set a context size/i,
      );
      checkPrompt(await reopened.handle(submit(key, edited)), edited);

      checkPrompt(await freshFlow().open(request(key)), edited);
      checkPrompt(await freshFlow().open(request(otherModel)), independent);
      checkPrompt(await freshFlow().open(request(otherAgent)), unasked);
    });
  }
}
