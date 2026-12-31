import test from "node:test";
import assert from "node:assert/strict";
import {
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function row(id, name = id) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources: [],
    trust: "Trust not known",
    scores: [],
  };
}

function searchState(state) {
  return renderUpdate(searchView(state));
}

function pickerDom() {
  class Element {
    constructor(id = "") {
      this.id = id;
      this.focusCount = 0;
    }

    focus() {
      document.activeElement = this;
      this.focusCount++;
    }
  }

  class Form {}
  class Data {
    constructor() {}
  }

  const heading = new Element();
  const body = new Element();
  const controls = new Map();
  const announcement = {
    textContent: "",
    mutations: [],
    set textContent(value) {
      this._textContent = value;
      this.mutations.push(value);
    },
    get textContent() {
      return this._textContent ?? "";
    },
  };
  const main = {
    _innerHTML: "",
    set innerHTML(html) {
      this._innerHTML = html;
      controls.clear();
      for (const match of html.matchAll(/<input\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
        const control = new Element(match[1]);
        control.value = match[0].match(/\bvalue="([^"]*)"/)?.[1] ?? "";
        controls.set(match[1], control);
      }
      for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
        if (!controls.has(match[1]))
          controls.set(match[1], new Element(match[1]));
      }
      if (
        document.activeElement?.id &&
        !controls.has(document.activeElement.id)
      ) {
        document.activeElement = body;
      }
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };
  const document = {
    defaultView: globalThis,
    title: "Search skills, tools and belts",
    activeElement: body,
    addEventListener(_type, listener) {
      this.listener = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return controls.get(id) ?? null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };
  const pending = [];
  const fetch = () => new Promise((resolve) => pending.push(resolve));
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, Form, Element, Data, fetch);

  return {
    document,
    heading,
    main,
    announcement,
    pending,
    control(id) {
      const control = controls.get(id);
      assert.ok(control, `expected rendered control ${id}`);
      return control;
    },
    submit() {
      return document.listener({
        target: new Form(),
        preventDefault() {},
        submitter: null,
      });
    },
    answer(index, update) {
      pending[index]({ ok: true, json: async () => update });
    },
  };
}

function assertSearchControl(html, label) {
  assert.match(html, /<label for="search-text">Search<\/label>/);
  assert.match(html, /<input id="search-text" type="search"/);
  assert.match(html, /<button type="submit">Search<\/button>/);
  assert.match(html, new RegExp(label));
}

test("focus recovers when the last result disappears and returns with new IDs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dom = pickerDom();
  dom.main.innerHTML = searchState({
    state: "results",
    text: "first query",
    rows: [row("old-id", "Old result")],
    skipped: [],
  }).main;
  const oldResult = dom.control("result-item-0");
  assert.equal(oldResult.value, "old-id");
  oldResult.focus();

  const loading = dom.submit();
  dom.answer(0, searchState({ state: "loading", text: "first query" }));
  await loading;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.announcement.textContent, "Searching for first query.");
  assertSearchControl(dom.main.innerHTML, /Searching for first query/);

  const empty = dom.submit();
  dom.answer(
    1,
    searchState({
      state: "results",
      text: "first query",
      rows: [],
      skipped: [],
    }),
  );
  await empty;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.main.innerHTML.includes("No results"), true);
  assert.equal(dom.announcement.textContent, "0 results, 0 skipped sources.");
  assertSearchControl(dom.main.innerHTML, /No results/);

  const repeatedEmpty = dom.submit();
  dom.answer(
    2,
    searchState({
      state: "results",
      text: "first query",
      rows: [],
      skipped: [],
    }),
  );
  await repeatedEmpty;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.announcement.textContent, "");
  t.mock.timers.runAll();
  assert.deepEqual(dom.announcement.mutations.slice(-2), [
    "",
    "0 results, 0 skipped sources.",
  ]);
  assert.equal(dom.document.activeElement, dom.heading);

  const error = dom.submit();
  dom.answer(
    3,
    searchState({
      state: "error",
      text: "first query",
      message: "Search service unavailable.",
    }),
  );
  await error;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(
    dom.announcement.textContent,
    "Search failed: Search service unavailable.",
  );
  assertSearchControl(
    dom.main.innerHTML,
    /Search failed: Search service unavailable/,
  );

  const offline = dom.submit();
  dom.answer(
    4,
    searchState({
      state: "offline",
      text: "first query",
      rows: [],
      skipped: [{ source: "local", reason: "offline", message: "Offline." }],
    }),
  );
  await offline;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(
    dom.announcement.textContent,
    "Offline. 0 results, 1 skipped source.",
  );
  assertSearchControl(dom.main.innerHTML, /You are offline/);

  const restored = dom.submit();
  dom.answer(
    5,
    searchState({
      state: "results",
      text: "second query",
      rows: [row("new-id", "New result")],
      skipped: [],
    }),
  );
  await restored;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.match(dom.main.innerHTML, /New result/);
  assert.doesNotMatch(dom.main.innerHTML, /Old result/);
  assert.equal(dom.control("result-item-0").value, "new-id");
  assert.equal(dom.announcement.textContent, "1 result, 0 skipped sources.");

  const searchField = dom.control("search-text");
  searchField.focus();
  const nextSearch = dom.submit();
  dom.answer(
    6,
    searchState({
      state: "results",
      text: "third query",
      rows: [row("newer-id", "Newest result")],
      skipped: [],
    }),
  );
  await nextSearch;
  const newSearchField = dom.control("search-text");
  assert.equal(dom.document.activeElement, newSearchField);
  assert.equal(dom.announcement.textContent, "");
  t.mock.timers.runAll();
  assert.equal(dom.announcement.textContent, "1 result, 0 skipped sources.");
  assert.equal(dom.document.activeElement, newSearchField);
});

test("a missing prior focus ID falls back to the heading and keeps search reachable", async () => {
  const dom = pickerDom();
  dom.main.innerHTML = searchState({
    state: "results",
    text: "query",
    rows: [row("result-id")],
    skipped: [],
  }).main;
  dom.document.activeElement = { id: "removed-result-control" };

  const request = dom.submit();
  dom.answer(
    0,
    searchState({ state: "results", text: "query", rows: [], skipped: [] }),
  );
  await request;

  assert.equal(dom.document.activeElement, dom.heading);
  assertSearchControl(dom.main.innerHTML, /No results/);
  assert.equal(dom.control("search-text").id, "search-text");
  assert.equal(dom.announcement.textContent, "0 results, 0 skipped sources.");
});
