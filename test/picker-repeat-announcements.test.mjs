import test from "node:test";
import assert from "node:assert/strict";
import {
  el,
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function pickerDom() {
  const mutations = [];
  class Element {}
  const heading = Object.assign(new Element(), {
    textContent: "Search belts",
    focus() {
      document.activeElement = this;
      this.focusCount = (this.focusCount ?? 0) + 1;
    },
  });
  const keyboardTarget = Object.assign(new Element(), {
    id: "search-submit",
    focus() {
      document.activeElement = this;
      this.focusCount = (this.focusCount ?? 0) + 1;
    },
  });
  const main = { innerHTML: "" };
  const announcement = {
    id: "announcement",
    _textContent: "",
    get textContent() {
      return this._textContent;
    },
    set textContent(value) {
      mutations.push({ oldValue: this._textContent, value });
      this._textContent = value;
    },
  };
  const document = {
    title: "Search belts",
    activeElement: keyboardTarget,
    addEventListener(_type, listener) {
      this.listener = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      if (id === "search-submit") return keyboardTarget;
      return null;
    },
    querySelector() {
      return heading;
    },
  };
  class Form {}
  class Data {
    constructor() {}
  }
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
    keyboardTarget,
    main,
    announcement,
    mutations,
    pending,
    submit() {
      return document.listener({
        target: new Form(),
        preventDefault() {},
        submitter: null,
      });
    },
  };
}

function update(title, body, announcement) {
  return renderUpdate({ title, body: [el("p", {}, body)], announcement });
}

function answer(pending, index, result) {
  pending[index]({ ok: true, json: async () => result });
}

test("repeats live region updates for equal messages and preserves keyboard focus", async () => {
  const dom = pickerDom();

  const firstSearch = dom.submit();
  answer(
    dom.pending,
    0,
    update("Search belts", "Alpha and beta", "2 results."),
  );
  await firstSearch;
  const secondSearch = dom.submit();
  answer(
    dom.pending,
    1,
    update("Search belts", "Gamma and delta", "2 results."),
  );
  await secondSearch;
  assert.equal(dom.main.innerHTML, "<p>Gamma and delta</p>");
  assert.deepEqual(
    dom.mutations.slice(0, 2).map(({ value }) => value),
    ["2 results.", "2 results."],
    "both completed searches write the equal-count announcement",
  );

  const firstWarning = dom.submit();
  answer(
    dom.pending,
    2,
    update(
      "Review belt",
      "Two items: alpha and beta",
      "2 items need approval.",
    ),
  );
  await firstWarning;
  const secondWarning = dom.submit();
  answer(
    dom.pending,
    3,
    update(
      "Review belt",
      "Two items: gamma and delta",
      "2 items need approval.",
    ),
  );
  await secondWarning;
  assert.equal(dom.main.innerHTML, "<p>Two items: gamma and delta</p>");
  assert.deepEqual(
    dom.mutations.slice(2, 4).map(({ value }) => value),
    ["2 items need approval.", "2 items need approval."],
    "both two-item results write the same warning",
  );

  const clear = dom.submit();
  answer(dom.pending, 4, update("Search belts", "No query entered", null));
  await clear;
  assert.equal(dom.announcement.textContent, "");
  assert.equal(dom.mutations[4].value, "");

  const repeated = dom.submit();
  answer(
    dom.pending,
    5,
    update("Review belt", "Two items again", "2 items need approval."),
  );
  await repeated;
  assert.equal(dom.announcement.textContent, "2 items need approval.");
  assert.equal(dom.mutations[5].value, "2 items need approval.");
  assert.equal(dom.keyboardTarget.focusCount, 6);
  assert.equal(dom.document.activeElement, dom.keyboardTarget);
});

test("an older response cannot overwrite a newer announcement or keyboard target", async () => {
  const dom = pickerDom();
  const older = dom.submit();
  const newer = dom.submit();

  answer(
    dom.pending,
    1,
    update("Search belts", "Newest results", "3 results."),
  );
  await newer;
  answer(
    dom.pending,
    0,
    update("Search belts", "Outdated results", "1 result."),
  );
  await older;

  assert.equal(dom.main.innerHTML, "<p>Newest results</p>");
  assert.equal(dom.announcement.textContent, "3 results.");
  assert.equal(dom.mutations.length, 1);
  assert.equal(dom.keyboardTarget.focusCount, 1);
  assert.equal(dom.document.activeElement, dom.keyboardTarget);
});
