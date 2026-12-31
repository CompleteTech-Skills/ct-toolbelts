import test from "node:test";
import assert from "node:assert/strict";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  PICKER_SCRIPT,
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function decodeHtml(value) {
  return value.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return '"';
      default:
        return "'";
    }
  });
}

function makeWarning(overrides = {}) {
  return {
    score: "60",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: "Slow down.",
    note: "Estimate: the agent did not report its context size.",
    confirm: "none",
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    loaded: [],
    staying: [],
    warning: makeWarning(),
    ...overrides,
  };
}

function parseForms(html) {
  const forms = [];
  for (const match of html.matchAll(
    /<form method="post" action="\/action">([\s\S]*?)<\/form>/g,
  )) {
    const inner = match[1];
    const hidden = {};
    for (const input of inner.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      (hidden[decodeHtml(input[1])] ??= []).push(decodeHtml(input[2]));
    }
    const buttonMatch = /<button\b([^>]*)>([\s\S]*?)<\/button>/.exec(inner);
    if (!buttonMatch) continue;
    const attrs = buttonMatch[1];
    const idMatch = /\bid="([^"]*)"/.exec(attrs);
    forms.push({
      hidden,
      button: {
        tagName: "BUTTON",
        isHTMLElement: true,
        id: idMatch ? decodeHtml(idMatch[1]) : "",
        label: decodeHtml(buttonMatch[2]),
        type: /\btype="([^"]*)"/.exec(attrs)?.[1] ?? "",
        focus() {
          this.ownerDocument.activeElement = this;
        },
      },
    });
  }
  return forms;
}

function makePicker(initialView, handle) {
  const heading = {
    tagName: "H1",
    isHTMLElement: true,
    id: "",
    textContent: initialView.title,
    focus() {
      document.activeElement = this;
    },
  };
  const main = {
    html: "",
    forms: [],
    controls: [],
    set innerHTML(value) {
      this.html = value;
      this.forms = parseForms(value);
      this.controls = this.forms.map((entry) => {
        entry.button.ownerDocument = document;
        return entry.button;
      });
    },
  };
  const announcement = { textContent: "" };
  const document = {
    title: initialView.title,
    activeElement: null,
    addEventListener(_type, listener) {
      this.submit = listener;
    },
    getElementById(id) {
      if (id === PICKER_MAIN_ID) return main;
      if (id === PICKER_ANNOUNCEMENT_ID) return announcement;
      return main.controls.find((control) => control.id === id) ?? null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };
  class HTMLFormElement {
    constructor(values) {
      this.values = values;
    }
  }
  class HTMLElement {
    static [Symbol.hasInstance](value) {
      return value?.isHTMLElement === true;
    }
  }
  class FormData {
    constructor(form) {
      this.entries = Object.entries(form.values).flatMap(([key, values]) =>
        values.map((value) => [key, value]),
      );
    }
    [Symbol.iterator]() {
      return this.entries[Symbol.iterator]();
    }
  }
  const fetch = async (_url, request) => {
    const entries = [...request.body.entries()];
    const values = {};
    for (const [key, value] of entries) (values[key] ??= []).push(value);
    return {
      ok: true,
      async json() {
        return renderUpdate(await handle(values));
      },
    };
  };
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, HTMLFormElement, HTMLElement, FormData, fetch);
  main.innerHTML = renderUpdate(initialView).main;
  return {
    document,
    main,
    heading,
    announcement,
    findFormByItem(itemId) {
      return main.forms.find(
        (entry) =>
          entry.hidden.action?.[0] === "unload" &&
          entry.hidden.item?.length === 1 &&
          entry.hidden.item[0] === itemId,
      );
    },
    findFormByAction(action) {
      return main.forms.find((entry) => entry.hidden.action?.[0] === action);
    },
    async submitForm(entry) {
      document.activeElement = entry.button;
      await document.submit({
        target: new HTMLFormElement(entry.hidden),
        preventDefault() {},
        submitter: entry.button,
      });
    },
  };
}

test("unload button ids are stable, unique, valid HTML ids independent of order and name", () => {
  const rowsA = [
    { id: "a-b", kind: "tool", name: "First", tokens: 900 },
    { id: "a_b", kind: "tool", name: "First", tokens: 800 },
    { id: "a/b", kind: "skill", name: "First", tokens: 700 },
    { id: "a:b", kind: "skill", name: "First", tokens: 600 },
    { id: "Alpha", kind: "tool", name: "Same", tokens: 500 },
    { id: "alpha", kind: "tool", name: "Same", tokens: 400 },
    { id: "hostile <id> & \"'", kind: "skill", name: "Quote", tokens: 300 },
    { id: "café", kind: "skill", name: "Unicode", tokens: 200 },
  ];
  const rowsB = rowsA.map((row, index) => ({
    ...row,
    name: `Renamed ${index}`,
    tokens: (index + 1) * 100,
    kind: row.kind === "tool" ? "skill" : "tool",
  }));

  const htmlA = renderNodes(
    loadedItemsView(makeSnapshot({ loaded: rowsA })).body,
  );
  const htmlB = renderNodes(
    loadedItemsView(makeSnapshot({ loaded: rowsB })).body,
  );
  const formsA = parseForms(htmlA);
  const formsB = parseForms(htmlB);

  assert.equal(formsA.length, rowsA.length);
  assert.equal(formsB.length, rowsB.length);

  const idsA = new Map();
  const seenHtmlIds = new Set();
  for (const form of formsA) {
    assert.deepEqual(form.hidden.action, ["unload"]);
    assert.equal(form.hidden.item.length, 1);
    const itemId = form.hidden.item[0];
    const buttonId = form.button.id;
    assert.match(buttonId, /^[a-z][a-z0-9-]*$/);
    assert.notEqual(buttonId, PICKER_MAIN_ID);
    assert.notEqual(buttonId, PICKER_ANNOUNCEMENT_ID);
    assert.equal(seenHtmlIds.has(buttonId), false);
    seenHtmlIds.add(buttonId);
    idsA.set(itemId, buttonId);
  }

  for (const row of rowsA) {
    assert.equal(idsA.has(row.id), true);
  }
  for (const form of formsB) {
    const itemId = form.hidden.item[0];
    assert.equal(form.button.id, idsA.get(itemId));
  }
});

test("refused unload with reordered sizes restores focus to the same item control", async () => {
  const before = makeSnapshot({
    loaded: [
      { id: "tool-big", kind: "tool", name: "Big Tool", tokens: 800 },
      { id: "tool-small", kind: "tool", name: "Small Tool", tokens: 200 },
    ],
  });
  const afterRefusal = makeSnapshot({
    loaded: [
      { id: "tool-small", kind: "tool", name: "Small Tool", tokens: 950 },
      { id: "tool-big", kind: "tool", name: "Big Tool (resized)", tokens: 150 },
    ],
    warning: makeWarning({ score: "62" }),
  });

  const calls = [];
  let readCount = 0;
  const deps = {
    async read() {
      readCount += 1;
      return readCount === 1 ? before : afterRefusal;
    },
    async unload(id) {
      calls.push(id);
      return { ok: false, message: "Still busy." };
    },
  };

  const picker = makePicker(loadedItemsView(before), (values) =>
    handleUnload(values, deps),
  );
  const bigBefore = picker.findFormByItem("tool-big");
  const smallBefore = picker.findFormByItem("tool-small");
  assert.ok(bigBefore);
  assert.ok(smallBefore);
  assert.notEqual(bigBefore.button.id, smallBefore.button.id);

  await picker.submitForm(bigBefore);

  assert.deepEqual(calls, ["tool-big"]);
  assert.equal(readCount, 2);
  assert.equal(picker.main.forms[0].hidden.item[0], "tool-small");
  assert.equal(picker.main.forms[1].hidden.item[0], "tool-big");
  assert.equal(picker.main.forms[1].button.id, bigBefore.button.id);
  assert.equal(picker.main.forms[0].button.id, smallBefore.button.id);
  assert.equal(picker.document.activeElement, picker.main.forms[1].button);
  assert.match(picker.announcement.textContent, /Big Tool was not unloaded/);
});

test("successful unload leaving an identically named sibling falls back to heading and never reuses id", async () => {
  const before = makeSnapshot({
    loaded: [
      { id: "server-a/helper", kind: "tool", name: "helper", tokens: 700 },
      { id: "server-b/helper", kind: "tool", name: "helper", tokens: 500 },
    ],
  });
  const after = makeSnapshot({
    loaded: [
      { id: "server-b/helper", kind: "tool", name: "helper", tokens: 500 },
    ],
    staying: [
      { id: "server-a/helper", kind: "tool", name: "helper", tokens: 700 },
    ],
    warning: makeWarning({
      score: "25",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
    }),
  });

  const calls = [];
  let readCount = 0;
  const deps = {
    async read() {
      readCount += 1;
      return readCount === 1 ? before : after;
    },
    async unload(id) {
      calls.push(id);
      return { ok: true };
    },
  };

  const picker = makePicker(loadedItemsView(before), (values) =>
    handleUnload(values, deps),
  );
  const removedBefore = picker.findFormByItem("server-a/helper");
  const siblingBefore = picker.findFormByItem("server-b/helper");
  assert.ok(removedBefore);
  assert.ok(siblingBefore);
  assert.notEqual(removedBefore.button.id, siblingBefore.button.id);

  await picker.submitForm(removedBefore);

  assert.deepEqual(calls, ["server-a/helper"]);
  assert.equal(picker.document.activeElement, picker.heading);
  assert.equal(picker.document.getElementById(removedBefore.button.id), null);
  const siblingAfter = picker.findFormByItem("server-b/helper");
  assert.ok(siblingAfter);
  assert.equal(siblingAfter.button.id, siblingBefore.button.id);
  assert.notEqual(siblingAfter.button.id, removedBefore.button.id);
  assert.equal(picker.main.forms.length, 1);
  assert.match(picker.main.html, /Unloaded, but still counting/);
  assert.match(picker.announcement.textContent, /helper unloaded\./);
});

test("retained rows render without unload controls in default and new-session views", () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "live-1", kind: "tool", name: "Live", tokens: 300 }],
    staying: [{ id: "old-1", kind: "skill", name: "Old", tokens: 500 }],
  });

  const defaultHtml = renderNodes(loadedItemsView(snapshot).body);
  const defaultRetained = defaultHtml.slice(
    defaultHtml.indexOf("Unloaded, but still counting"),
  );
  assert.doesNotMatch(defaultRetained, /<button\b/i);
  assert.doesNotMatch(defaultRetained, /<form\b/i);
  assert.equal(parseForms(defaultHtml).length, 1);
  assert.equal(parseForms(defaultHtml)[0].hidden.item[0], "live-1");

  const supportedHtml = renderNodes(
    loadedItemsView(snapshot, undefined, { supported: true }).body,
  );
  const supportedRetained = supportedHtml.slice(
    supportedHtml.indexOf("Still in the conversation"),
  );
  assert.doesNotMatch(supportedRetained, /name="action" value="unload"/);
  assert.doesNotMatch(supportedRetained, /id="unload-item-/);
  assert.match(supportedRetained, /Start a new session/);

  const unsupportedHtml = renderNodes(
    loadedItemsView(snapshot, undefined, {
      supported: false,
      reason: "New sessions are unavailable here.",
    }).body,
  );
  const unsupportedRetained = unsupportedHtml.slice(
    unsupportedHtml.indexOf("Still in the conversation"),
  );
  assert.doesNotMatch(unsupportedRetained, /<button\b/i);
  assert.doesNotMatch(unsupportedRetained, /<form\b/i);
});

test("refresh after failed unload and failed read restores heading focus and original item ids", async () => {
  const initial = makeSnapshot({
    loaded: [
      { id: "row-a", kind: "tool", name: "Alpha", tokens: 600 },
      { id: "row-b", kind: "skill", name: "Beta", tokens: 400 },
    ],
  });
  const recovered = makeSnapshot({
    loaded: [{ id: "row-b", kind: "skill", name: "Beta", tokens: 400 }],
    staying: [{ id: "row-a", kind: "tool", name: "Alpha", tokens: 600 }],
    warning: makeWarning({
      score: "35",
      level: "good",
      label: "Good",
      symbol: "+",
    }),
  });

  let readStep = 0;
  const deps = {
    async read() {
      readStep += 1;
      if (readStep === 1) return initial;
      if (readStep === 2) throw new Error("read unavailable after unload");
      if (readStep === 3) throw new Error("still unavailable on retry");
      return recovered;
    },
    async unload(id) {
      assert.equal(id, "row-a");
      return { ok: false, message: "Backend busy." };
    },
  };

  const picker = makePicker(loadedItemsView(initial), (values) =>
    handleUnload(values, deps),
  );
  const alphaBefore = picker.findFormByItem("row-a");
  const betaBefore = picker.findFormByItem("row-b");
  assert.ok(alphaBefore);
  assert.ok(betaBefore);

  await picker.submitForm(alphaBefore);
  assert.equal(picker.document.activeElement, picker.heading);
  const refreshAfterFailure = picker.findFormByAction(
    REFRESH_LOADED_ITEMS_ACTION,
  );
  assert.ok(refreshAfterFailure);
  assert.match(picker.announcement.textContent, /Alpha was not unloaded/);
  assert.match(picker.announcement.textContent, /unavailable/i);

  await picker.submitForm(refreshAfterFailure);
  assert.equal(picker.document.activeElement, picker.heading);
  const refreshRetry = picker.findFormByAction(REFRESH_LOADED_ITEMS_ACTION);
  assert.ok(refreshRetry);
  assert.match(picker.announcement.textContent, /Refresh failed/);

  await picker.submitForm(refreshRetry);
  assert.equal(picker.document.activeElement, picker.heading);
  assert.equal(picker.document.getElementById(alphaBefore.button.id), null);
  const betaAfter = picker.findFormByItem("row-b");
  assert.ok(betaAfter);
  assert.equal(betaAfter.button.id, betaBefore.button.id);
  assert.notEqual(betaAfter.button.id, alphaBefore.button.id);
  assert.match(
    picker.announcement.textContent,
    /Loaded items and score refreshed\./,
  );
});
