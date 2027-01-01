import assert from "node:assert/strict";
import test from "node:test";
import {
  compareCodeMode,
  openCodeModeChoices,
} from "../packages/core/src/code-mode-suggestion.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  codeModePreferenceScreen,
  readCodeModePreference,
} from "../packages/picker/src/code-mode-preference-screen.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { auditPickerSubmitActions } from "../packages/picker/src/picker-submit-action-audit.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  return {
    text: undefined,
    async read() {
      return this.text;
    },
    async replace(text) {
      this.text = text;
    },
  };
}

function compare(tokens, settings) {
  return compareCodeMode({
    items: [{ kind: "tool", tokens, loaded: true }],
    context: { totalContext: 10_000 },
    listingTokens: 105,
    settings,
  });
}

const better = compare(1000);
async function visit(file, belt, gain = "gain", comparison = better) {
  const choices = openCodeModeChoices(file);
  const suggestion = await choices.suggest({ belt, comparison, gain });
  return codeModePreferenceScreen({
    belt,
    on: await choices.isOn(belt),
    comparison,
    suggestion,
  });
}

function buttons(view) {
  const form = view.body.find((node) => node.tag === "form");
  function collect(node) {
    if (typeof node === "string") return [];
    return node.tag === "button" ? [node] : node.children.flatMap(collect);
  }
  return collect(form);
}

function submit(button, belt) {
  assert.equal(button.attrs.type, "submit");
  return readCodeModePreference(
    { [button.attrs.name]: [button.attrs.value] },
    belt,
  );
}

function checkPreferencesOnly(view, on = false) {
  const html = renderNodes(view.body);
  assert.ok(html.includes(`Code mode is ${on ? "on" : "off"} for`));
  assert.doesNotMatch(html, /suggest|estimate|tokens|may lower|measured/i);
  assert.equal(view.announcement, null);
  assert.equal(buttons(view).length, 5);
}

test("starts off and shows both estimates with the core's unmeasured saving notice", async () => {
  const file = memoryFile();
  const view = await visit(file, "maps", "not-measured");
  const html = renderNodes(view.body);
  assert.match(html, /Code mode is off for maps/);
  assert.match(html, /Warning to Good/);
  assert.match(html, /The saving has not been measured in this agent\./);
  assert.match(html, /Normal: 25\.5 \(warning\), about 1000 tokens/);
  assert.match(html, /Code mode: 2\.6 \(good\), about 105 tokens/);
  assert.match(html, /Both scores and token counts are estimates/);
  assert.equal(await openCodeModeChoices(file).isOn("maps"), false);
});

test("uses the supplied custom levels and keeps the measured case distinct", async () => {
  const comparison = compare(260, {
    warning: 2,
    slowDown: 5,
    strongWarning: 6,
    multiplier: 5,
  });
  const view = await visit(memoryFile(), "maps", "gain", comparison);
  const html = renderNodes(view.body);
  assert.match(html, /Strong warning to Warning/);
  assert.doesNotMatch(html, /not been measured/);
});

test("same-level and no-gain visits leave preferences available and the first prompt unused", async () => {
  const file = memoryFile();
  checkPreferencesOnly(await visit(file, "maps", "gain", compare(260)));
  checkPreferencesOnly(await visit(file, "maps", "no-gain"));
  assert.equal(file.text, undefined);
  assert.match(renderNodes((await visit(file, "maps")).body), /may lower/);
});

test("concurrent visits ask once per belt, including after cancellation and reopening", async () => {
  const file = memoryFile();
  const views = await Promise.all([visit(file, "maps"), visit(file, "maps")]);
  const suggested = views.filter((view) =>
    renderNodes(view.body).includes("may lower"),
  );
  assert.equal(suggested.length, 1);
  const before = file.text;
  assert.deepEqual(submit(buttons(suggested[0]).at(-1), "maps"), {
    kind: "cancel",
  });
  assert.equal(file.text, before);
  checkPreferencesOnly(await visit(file, "maps"));
  assert.match(renderNodes((await visit(file, "charts")).body), /may lower/);
});

test("a failed save of the asked flag cannot produce a suggestion", async () => {
  const file = memoryFile();
  const replace = file.replace;
  file.replace = async () => {
    throw new Error("write failed");
  };
  checkPreferencesOnly(await visit(file, "maps"));
  assert.equal(file.text, undefined);
  file.replace = replace;
  assert.match(renderNodes((await visit(file, "maps")).body), /may lower/);
});

test("keyboard labels identify the target and each button yields only its local intent", async () => {
  const file = memoryFile();
  const belt = "maps <east> & west";
  const view = await visit(file, belt);
  const before = file.text;
  assert.match(renderNodes(view.body), /maps &lt;east&gt; &amp; west/);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(auditPickerSubmitActions(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.map(({ label }) => label),
    [
      `Turn on for this belt (${belt})`,
      `Turn off for this belt (${belt})`,
      "Turn on for all belts",
      "Turn off for all belts",
      "Cancel",
    ],
  );
  assert.deepEqual(
    buttons(view).map((button) => submit(button, belt)),
    [
      { kind: "set-belt", belt, on: true },
      { kind: "set-belt", belt, on: false },
      { kind: "set-all", on: true },
      { kind: "set-all", on: false },
      { kind: "cancel" },
    ],
  );
  assert.equal(file.text, before);
});

test("missing, ambiguous, inherited and retargeted actions yield no intent", async () => {
  const file = memoryFile();
  const view = await visit(file, "maps");
  const before = file.text;
  const [on, off, all] = buttons(view).map((button) => button.attrs.value);
  for (const values of [
    null,
    undefined,
    {},
    { action: [] },
    { action: on },
    { action: [true] },
    { action: ["on"] },
    { action: [on, on] },
    { action: [on, off] },
    { action: [on, all] },
    Object.create({ action: [all] }),
    { action: [on], belt: ["charts"] },
    { action: [off], scope: ["all"] },
  ]) {
    assert.equal(readCodeModePreference(values, "maps"), null);
  }
  for (const belt of ["", "x".repeat(201), undefined]) {
    assert.equal(readCodeModePreference({ action: [on] }, belt), null);
  }
  assert.equal(file.text, before);
});

test("all belts replaces old choices and later individual choices work in either direction", async () => {
  const file = memoryFile();
  const choices = openCodeModeChoices(file);
  for (const on of [true, false]) {
    await choices.setBelt("maps", !on);
    const initial = await visit(file, "maps");
    checkPreferencesOnly(initial, !on);
    assert.match(
      renderNodes(initial.body),
      /replaces individual belt choices/i,
    );
    const global = submit(buttons(initial)[on ? 2 : 3], "maps");
    assert.deepEqual(global, { kind: "set-all", on });
    await choices.setAll(global.on);
    const changed = await visit(file, "maps");
    checkPreferencesOnly(changed, on);
    const local = submit(buttons(changed)[on ? 1 : 0], "maps");
    assert.deepEqual(local, { kind: "set-belt", belt: "maps", on: !on });
    await choices.setBelt(local.belt, local.on);
    checkPreferencesOnly(await visit(file, "maps"), !on);
    checkPreferencesOnly(await visit(file, "charts"), on);
  }
});
