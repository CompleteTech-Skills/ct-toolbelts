import test from "node:test";
import assert from "node:assert/strict";
import {
  el,
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function pickerDom(initialAnnouncement = "", defaultView = globalThis) {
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
    _textContent: initialAnnouncement,
    get textContent() {
      return this._textContent;
    },
    set textContent(value) {
      mutations.push({ oldValue: this._textContent, value });
      this._textContent = value;
    },
  };
  const document = {
    defaultView,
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

test("repeats live region updates for equal messages and preserves keyboard focus", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dom = pickerDom();

  function assertRepeat(message) {
    assert.equal(dom.announcement.textContent, "");
    assert.equal(dom.document.activeElement, dom.keyboardTarget);
    t.mock.timers.runAll();
    assert.equal(dom.announcement.textContent, message);
    assert.equal(dom.document.activeElement, dom.keyboardTarget);
  }

  const firstSearch = dom.submit();
  answer(
    dom.pending,
    0,
    update("Search belts", "Alpha and beta", "2 results."),
  );
  await firstSearch;
  assert.equal(dom.announcement.textContent, "2 results.");
  const secondSearch = dom.submit();
  answer(
    dom.pending,
    1,
    update("Search belts", "Gamma and delta", "2 results."),
  );
  await secondSearch;
  assert.equal(dom.main.innerHTML, "<p>Gamma and delta</p>");
  assertRepeat("2 results.");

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
  assert.equal(dom.announcement.textContent, "2 items need approval.");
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
  assertRepeat("2 items need approval.");

  const clear = dom.submit();
  answer(dom.pending, 4, update("Search belts", "No query entered", null));
  await clear;
  assert.equal(dom.announcement.textContent, "");
  t.mock.timers.runAll();
  assert.equal(dom.announcement.textContent, "");

  const repeated = dom.submit();
  answer(
    dom.pending,
    5,
    update("Review belt", "Two items again", "2 items need approval."),
  );
  await repeated;
  assert.equal(dom.announcement.textContent, "2 items need approval.");
  assert.deepEqual(
    dom.mutations.map(({ value }) => value),
    [
      "2 results.",
      "",
      "2 results.",
      "2 items need approval.",
      "",
      "2 items need approval.",
      "",
      "2 items need approval.",
    ],
  );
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

test("late responses leave the repeated count and focus intact across the timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const count = "1 result, 0 skipped sources.";
  const dom = pickerDom(count);
  const staleSearch = dom.submit();
  const staleFailure = dom.submit();
  const latest = dom.submit();
  const oak = update("Search for Oak", "Oak", count);
  answer(dom.pending, 2, oak);
  await latest;

  function checkPage(messages) {
    assert.equal(dom.document.title, oak.title);
    assert.equal(dom.heading.textContent, oak.title);
    assert.equal(dom.main.innerHTML, oak.main);
    assert.equal(dom.document.activeElement, dom.keyboardTarget);
    assert.equal(dom.keyboardTarget.focusCount, 1);
    assert.equal(dom.announcement.textContent, messages.at(-1));
    assert.deepEqual(
      dom.mutations.map(({ value }) => value),
      messages,
    );
  }

  checkPage([""]);
  answer(dom.pending, 0, update("Earlier search", "Elm and ash", "2 results."));
  await staleSearch;
  checkPage([""]);
  t.mock.timers.runAll();
  checkPage(["", count]);
  dom.pending[1]({ ok: false, status: 500 });
  await staleFailure;
  checkPage(["", count]);
});

test("a document without a window keeps the repeated count through a late failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const count = "1 result, 0 skipped sources.";
  const dom = pickerDom(count, null);
  const older = dom.submit();
  const newer = dom.submit();
  const latest = update("Search for Oak", "Oak", count);
  answer(dom.pending, 1, latest);
  await newer;

  function checkPage() {
    assert.equal(dom.document.title, latest.title);
    assert.equal(dom.heading.textContent, latest.title);
    assert.equal(dom.main.innerHTML, latest.main);
    assert.equal(dom.document.activeElement, dom.keyboardTarget);
    assert.equal(dom.keyboardTarget.focusCount, 1);
    assert.equal(dom.announcement.textContent, count);
    assert.deepEqual(dom.mutations, [{ oldValue: count, value: count }]);
  }

  checkPage();
  dom.pending[0]({ ok: false, status: 500 });
  await older;
  t.mock.timers.runAll();
  checkPage();
});
