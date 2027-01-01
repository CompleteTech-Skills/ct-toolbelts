import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
  let writes = 0;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
      writes += 1;
    },
  };
}

function request(key, phase, previousContext, change) {
  return {
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    ...(phase ? { phase } : {}),
    ...(previousContext ? { previousContext } : {}),
    ...(change ? { change } : {}),
  };
}

function formValues(view, action, tokens) {
  const form = view.body.find(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) =>
          child.tag === "input" &&
          child.attrs.name === "action" &&
          child.attrs.value === action,
      ),
  );
  assert.ok(form, `missing ${action} form`);
  const data = new FormData();
  for (const input of form.children) {
    if (input.tag !== "input" || input.attrs.disabled) continue;
    const { name, value, type } = input.attrs;
    if (name === "tokens") {
      assert.equal(type, "number");
      data.append(name, String(tokens));
    } else {
      assert.equal(type, "hidden");
      data.append(name, value);
    }
  }
  const values = Object.create(null);
  for (const [name, value] of new URLSearchParams(
    new URLSearchParams(data).toString(),
  )) {
    (values[name] ??= []).push(value);
  }
  return values;
}

function expandedUsage(userSetting) {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting,
  });
  return applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "guide",
          event: "loaded",
          text: "summary text ".repeat(20),
          resident: true,
        },
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: "expanded instructions ".repeat(100),
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting,
    },
  );
}

test("reopened context form edits survive skill expansion for same-agent models", async () => {
  const file = memoryFile();
  const keyA = { agent: "synthetic-agent", model: "model-a" };
  const keyB = { agent: "synthetic-agent", model: "model-b" };

  const initialFlow = createContextPromptFlow(openContextSizes(file));
  const initialA = await initialFlow.open(request(keyA));
  assert.equal(initialA.shouldPrompt, true);
  assert.match(renderNodes(initialA.view.body), /name="tokens"/);
  const savedA = await initialFlow.handle(
    formValues(initialA.view, "save-context-size", 64_000),
  );
  assert.deepEqual(savedA.saved, { state: "set", tokens: 64_000 });

  const initialB = await initialFlow.open(request(keyB));
  assert.equal(initialB.shouldPrompt, true);
  const skippedB = await initialFlow.handle(
    formValues(initialB.view, "skip-context-size"),
  );
  assert.deepEqual(skippedB.saved, { state: "skipped" });
  assert.equal(file.writes, 2);

  const summaryUsage = {
    events: [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "summary text ".repeat(20),
        resident: true,
      },
    ],
  };
  const expandedUsageInput = {
    events: [
      ...summaryUsage.events,
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "expanded instructions ".repeat(100),
      },
    ],
  };

  for (const [key, oldSize, newSize] of [
    [keyA, 64_000, 96_000],
    [keyB, null, 128_000],
  ]) {
    const reopenedStore = openContextSizes(file);
    const flow = createContextPromptFlow(reopenedStore);
    const saved = await reopenedStore.get(key);
    const beforeExpansion = await flow.open(request(key));
    assert.deepEqual(beforeExpansion.saved, saved);
    assert.equal(beforeExpansion.shouldPrompt, false);
    assert.equal(beforeExpansion.view, null);
    assert.equal(
      beforeExpansion.freeSpaceLabel,
      oldSize === null
        ? "Free space not known"
        : `Free space: ${oldSize} tokens (estimate)`,
    );

    let usage = startUsageContext({
      report: { totalWindow: null, freeSpace: null },
      userSetting: oldSize,
    });
    usage = applyUsageContext(usage, summaryUsage, {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: oldSize,
    });

    const summaryRequest = request(
      key,
      "mid-session",
      beforeExpansion.context,
      {
        type: "load",
        items: [{ id: "skill:guide", kind: "skill", tokens: 280 }],
      },
    );
    const summaryState = await flow.open(summaryRequest);
    assert.equal(summaryState.shouldPrompt, false);
    assert.equal(summaryState.view, null);
    assert.equal(
      summaryState.freeSpaceLabel,
      oldSize === null
        ? "Free space not known"
        : `Free space: ${oldSize - 280} tokens (estimate)`,
    );

    const expandedRequest = request(key, "mid-session", summaryState.context, {
      type: "expand",
      items: [{ id: "skill:guide", kind: "skill", tokens: 460 }],
    });
    const editing = await flow.edit(expandedRequest);
    assert.ok(editing.view);
    assert.equal(
      editing.freeSpaceLabel,
      oldSize === null
        ? "Free space not known"
        : `Free space: ${oldSize - 460} tokens (estimate)`,
    );
    const html = renderNodes(editing.view.body);
    assert.match(html, /name="tokens"/);
    assert.match(html, /name="editId"/);
    const updated = await flow.handle(
      formValues(editing.view, "save-context-size", newSize),
      expandedRequest,
    );
    assert.deepEqual(updated.saved, { state: "set", tokens: newSize });
    assert.equal(updated.userSetting, newSize);
    assert.equal(updated.shouldPrompt, false);
    assert.equal(updated.view, null);
    assert.equal(
      updated.freeSpaceLabel,
      `Free space: ${newSize - 460} tokens (estimate)`,
    );
    assert.deepEqual(await openContextSizes(file).get(key), {
      state: "set",
      tokens: newSize,
    });

    const bridgeState = applyUsageContext(usage, expandedUsageInput, {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: updated.userSetting,
    });
    const freshReplay = expandedUsage(updated.userSetting);
    assert.deepEqual(getScoreInput(bridgeState), getScoreInput(freshReplay));
    assert.equal(bridgeState.scoreInput.totalContext, newSize);
    assert.equal(bridgeState.contextEstimate, true);
    assert.equal(updated.estimate, true);
    assert.match(updated.freeSpaceLabel, /\(estimate\)$/);

    const reopenedAgain = createContextPromptFlow(openContextSizes(file));
    const afterEdit = await reopenedAgain.open(request(key));
    assert.equal(afterEdit.shouldPrompt, false);
    assert.equal(afterEdit.view, null);
    assert.equal(afterEdit.userSetting, newSize);
    assert.match(afterEdit.freeSpaceLabel, /\(estimate\)$/);
  }

  assert.deepEqual(JSON.parse(file.content), {
    [JSON.stringify([keyA.agent, keyA.model])]: 96_000,
    [JSON.stringify([keyB.agent, keyB.model])]: 128_000,
  });
  assert.equal(file.writes, 4);
});
