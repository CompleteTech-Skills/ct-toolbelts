import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { contextSizeView } from "../packages/picker/src/context-size-view.ts";

const plus = { agent: "Équipe+北 & %20", model: "模型+pro&v=%2B" };
const space = { agent: plus.agent, model: "模型 pro&v=%2B" };
const other = { agent: "Équipe 北 & %20", model: plus.model };

function request(key) {
  return {
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  };
}

function formValues(view, action, key, tokens, initial = "") {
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
      assert.equal(value, initial);
      data.append(name, String(tokens));
    } else {
      assert.equal(type, "hidden");
      data.append(name, value);
    }
  }

  // Simulate the picker POST and the server's array-valued fields without HTTP.
  const body = new URLSearchParams(data).toString();
  const values = Object.create(null);
  for (const [name, value] of new URLSearchParams(body)) {
    (values[name] ??= []).push(value);
  }
  assert.deepEqual(values.action, [action]);
  assert.deepEqual(values.agent, [key.agent]);
  assert.deepEqual(values.model, [key.model]);
  assert.deepEqual(
    values.tokens,
    tokens === undefined ? undefined : [String(tokens)],
  );
  return values;
}

function assertUnasked(state, key) {
  assert.deepEqual(state.key, key);
  assert.deepEqual(state.saved, { state: "unasked" });
  assert.equal(state.shouldPrompt, true);
  assert.ok(state.view);
  assert.equal(state.freeSpaceLabel, "Free space not known");
}

function assertAnswered(state, key, tokens) {
  assert.equal(state.problem, null);
  assert.deepEqual(state.key, key);
  assert.equal(state.shouldPrompt, false);
  assert.equal(state.view, null);
  assert.equal(state.estimate, true);
  assert.equal(state.userSetting, tokens);
  if (tokens === null) {
    assert.deepEqual(state.saved, { state: "skipped" });
    assert.equal(state.chosen, null);
    assert.equal(state.freeSpaceLabel, "Free space not known");
  } else {
    assert.deepEqual(state.saved, { state: "set", tokens });
    assert.deepEqual(state.chosen, { tokens, estimate: true });
    assert.equal(
      state.freeSpaceLabel,
      `Free space: ${tokens} tokens (estimate)`,
    );
  }
}

test("context forms keep literal plus and space distinct across save, skip and edit", async () => {
  const writes = [];
  const file = {
    async read() {
      return writes.at(-1);
    },
    async replace(text) {
      writes.push(text);
    },
  };
  const flow = createContextPromptFlow(openContextSizes(file));
  const first = await flow.open(request(plus));
  assertUnasked(first, plus);
  const save = formValues(first.view, "save-context-size", plus, 32_000);
  assertAnswered(await flow.handle(save), plus, 32_000);

  const sibling = await flow.open(request(space));
  assertUnasked(sibling, space);
  const skip = formValues(sibling.view, "skip-context-size", space);
  assertAnswered(await flow.handle(skip), space, null);
  assert.equal(writes.length, 2);

  const reopened = createContextPromptFlow(openContextSizes(file));
  assertAnswered(await reopened.open(request(space)), space, null);
  assertAnswered(await reopened.open(request(plus)), plus, 32_000);
  const edit = await reopened.edit();
  assert.equal(edit.shouldPrompt, false);
  assert.ok(edit.view);

  // Neither a previous model's form nor another agent's form can edit this pair.
  const otherView = contextSizeView(other, { state: "unasked" });
  const otherSave = formValues(otherView, "save-context-size", other, 96_000);
  for (const values of [skip, otherSave]) {
    const refused = await reopened.handle(values);
    assert.match(refused.problem, /does not match/i);
    assert.deepEqual(refused.key, plus);
    assert.deepEqual(refused.saved, { state: "set", tokens: 32_000 });
    assert.equal(writes.length, 2);
  }

  const update = formValues(
    edit.view,
    "save-context-size",
    plus,
    64_000,
    "32000",
  );
  assertAnswered(await reopened.handle(update), plus, 64_000);

  const finalFlow = createContextPromptFlow(openContextSizes(file));
  assertAnswered(await finalFlow.open(request(plus)), plus, 64_000);
  assertAnswered(await finalFlow.open(request(space)), space, null);
  assertUnasked(await finalFlow.open(request(other)), other);
  assert.equal(writes.length, 3);
  assert.deepEqual(JSON.parse(await file.read()), {
    [JSON.stringify([plus.agent, plus.model])]: 64_000,
    [JSON.stringify([space.agent, space.model])]: "skipped",
  });
});
