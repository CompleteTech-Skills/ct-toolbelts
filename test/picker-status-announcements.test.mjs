import test from "node:test";
import assert from "node:assert/strict";
import {
  el,
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  PICKER_SCRIPT,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUpdate(title, bodyText, announcement, bodyNodes) {
  return renderUpdate({
    title,
    body: bodyNodes ?? [el("p", {}, bodyText)],
    announcement,
  });
}

function createPickerDom({
  title = "Search belts",
  initialMain = '<button id="search-submit" type="submit">Search</button>',
  initialAnnouncement = "",
  elements = {},
} = {}) {
  const listeners = new Map();
  const focusCalls = [];
  const mutations = [];
  const scheduled = [];
  const cancelledIds = [];
  let nextTimerId = 1;

  class FakeHTMLElement {
    constructor(props = {}) {
      this.id = props.id ?? "";
      this.disabled = Boolean(props.disabled);
      this.hidden = Boolean(props.hidden);
      this.isConnected = props.isConnected ?? true;
      this.attributes = new Map(Object.entries(props.attributes ?? {}));
      this._matchesDisabled = Boolean(props._matchesDisabled);
      this._ancestorHidden = Boolean(props._ancestorHidden);
      this._onFocus = props.onFocus ?? null;
      this.focusCount = 0;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    matches(selector) {
      if (selector === ":disabled") {
        return (
          this._matchesDisabled ||
          this.disabled ||
          this.attributes.has("disabled")
        );
      }
      return false;
    }

    closest(selector) {
      if (
        this._ancestorHidden &&
        selector.includes("[hidden]") &&
        selector.includes("[inert]")
      ) {
        return {};
      }
      return null;
    }

    focus() {
      focusCalls.push(this.id || "element");
      if (this._onFocus) {
        this._onFocus(this, document);
        return;
      }
      this.focusCount += 1;
      document.activeElement = this;
    }
  }

  class FakeHTMLFormElement extends FakeHTMLElement {}
  class FakeFormData {
    constructor(form, submitter) {
      this.form = form;
      this.submitter = submitter;
    }
  }

  const heading = new FakeHTMLElement({ id: "page-heading" });
  heading.textContent = title;
  heading.dir = "";

  const main = { innerHTML: initialMain };
  const announcement = {
    id: PICKER_ANNOUNCEMENT_ID,
    dir: "",
    _textContent: initialAnnouncement,
    get textContent() {
      return this._textContent;
    },
    set textContent(value) {
      mutations.push({ oldValue: this._textContent, value });
      this._textContent = value;
    },
  };

  let byId = { ...elements };
  const pending = [];

  const document = {
    defaultView: { setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn },
    title,
    activeElement: byId["search-submit"] ?? null,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    getElementById(id) {
      if (id === PICKER_MAIN_ID) return main;
      if (id === PICKER_ANNOUNCEMENT_ID) return announcement;
      return Object.hasOwn(byId, id) ? byId[id] : null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };

  function setTimeoutFn(callback, delay) {
    const id = nextTimerId++;
    scheduled.push({ id, callback, delay, cancelled: false, ran: false });
    return id;
  }

  function clearTimeoutFn(id) {
    cancelledIds.push(id);
    const entry = scheduled.find((item) => item.id === id);
    if (entry) entry.cancelled = true;
  }

  const fetchImpl = (url, options) => {
    const request = deferred();
    pending.push({ url, options, ...request });
    return request.promise;
  };

  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, FakeHTMLFormElement, FakeHTMLElement, FakeFormData, fetchImpl);

  const submit = (submitter = null) => {
    const listener = listeners.get("submit");
    assert.equal(typeof listener, "function");
    return listener({
      target: new FakeHTMLFormElement({ id: "picker-form" }),
      preventDefault() {},
      submitter,
    });
  };

  const flushNextTimer = () => {
    const next = scheduled.find((item) => !item.cancelled && !item.ran);
    if (!next) return false;
    next.ran = true;
    next.callback();
    return true;
  };

  const flushAllTimers = () => {
    let count = 0;
    while (flushNextTimer()) count += 1;
    return count;
  };

  const answerOk = (index, update) => {
    pending[index].resolve({ ok: true, json: async () => update });
  };

  const answerError = (index, status = 500) => {
    pending[index].resolve({ ok: false, status, json: async () => ({}) });
  };

  const rejectRequest = (index, error = new Error("offline")) => {
    pending[index].reject(error);
  };

  const setElements = (next) => {
    byId = { ...next };
  };

  return {
    FakeHTMLElement,
    listeners,
    document,
    heading,
    main,
    announcement,
    focusCalls,
    mutations,
    scheduled,
    cancelledIds,
    pending,
    submit,
    flushNextTimer,
    flushAllTimers,
    answerOk,
    answerError,
    rejectRequest,
    setElements,
  };
}

test("re-announces identical result counts and identical warnings via clear and schedule", async () => {
  const dom = createPickerDom();
  const searchButton = new dom.FakeHTMLElement({ id: "search-submit" });
  dom.setElements({ "search-submit": searchButton });
  dom.document.activeElement = searchButton;

  const firstSearch = dom.submit();
  dom.answerOk(0, makeUpdate("Search belts", "Alpha and beta", "2 results."));
  await firstSearch;
  assert.equal(dom.announcement.textContent, "2 results.");
  assert.deepEqual(
    dom.mutations.map((m) => m.value),
    ["2 results."],
  );
  assert.equal(dom.scheduled.length, 0);

  const secondSearch = dom.submit();
  dom.answerOk(1, makeUpdate("Search belts", "Gamma and delta", "2 results."));
  await secondSearch;
  assert.equal(dom.main.innerHTML, "<p>Gamma and delta</p>");
  assert.equal(dom.announcement.textContent, "");
  assert.equal(dom.scheduled.length, 1);
  assert.equal(dom.flushNextTimer(), true);
  assert.equal(dom.announcement.textContent, "2 results.");
  assert.deepEqual(
    dom.mutations.map((m) => m.value),
    ["2 results.", "", "2 results."],
  );

  // Two different selections yielding the exact same warning text.
  const firstWarning = dom.submit();
  dom.answerOk(
    2,
    makeUpdate(
      "Review belt",
      "Selection A: alpha and beta",
      "2 items need approval.",
    ),
  );
  await firstWarning;
  assert.equal(dom.announcement.textContent, "2 items need approval.");

  const secondWarning = dom.submit();
  dom.answerOk(
    3,
    makeUpdate(
      "Review belt",
      "Selection B: gamma and delta",
      "2 items need approval.",
    ),
  );
  await secondWarning;
  assert.equal(dom.main.innerHTML, "<p>Selection B: gamma and delta</p>");
  assert.equal(dom.announcement.textContent, "");
  assert.equal(dom.flushNextTimer(), true);
  assert.equal(dom.announcement.textContent, "2 items need approval.");
  assert.deepEqual(
    dom.mutations.slice(-2).map((m) => m.value),
    ["", "2 items need approval."],
  );
  assert.equal(dom.document.activeElement, searchButton);
  assert.equal(searchButton.focusCount, 4);
});

test("changed warning cancels a pending repeat callback and updates immediately", async () => {
  const dom = createPickerDom({
    initialAnnouncement: "2 items need approval.",
  });

  const repeated = dom.submit();
  dom.answerOk(
    0,
    makeUpdate("Review belt", "Selection B", "2 items need approval."),
  );
  await repeated;
  assert.equal(dom.scheduled.length, 1);
  assert.equal(dom.announcement.textContent, "");

  const changed = dom.submit();
  dom.answerOk(
    1,
    makeUpdate("Review belt", "Selection C", "3 items need approval."),
  );
  await changed;
  assert.equal(dom.scheduled[0].cancelled, true);
  assert.equal(dom.announcement.textContent, "3 items need approval.");

  // Even if a harness manually invokes the stale callback, it must not overwrite.
  dom.scheduled[0].callback();
  assert.equal(dom.announcement.textContent, "3 items need approval.");
});

test("clearing with null empties the live region and cancels any pending announcement", async () => {
  const dom = createPickerDom({ initialAnnouncement: "2 results." });

  const repeated = dom.submit();
  dom.answerOk(0, makeUpdate("Search belts", "Same count", "2 results."));
  await repeated;
  assert.equal(dom.scheduled.length, 1);
  assert.equal(dom.scheduled[0].cancelled, false);

  const cleared = dom.submit();
  dom.answerOk(1, makeUpdate("Search belts", "No query entered", null));
  await cleared;
  assert.equal(dom.scheduled[0].cancelled, true);
  assert.equal(dom.announcement.textContent, "");

  dom.scheduled[0].callback();
  assert.equal(dom.announcement.textContent, "");
});

test("superseded requests cannot overwrite newer content, announcements, or focus", async () => {
  const dom = createPickerDom();
  const field = new dom.FakeHTMLElement({ id: "filter-query" });
  dom.setElements({ "filter-query": field });
  dom.document.activeElement = field;

  const older = dom.submit();
  const newer = dom.submit();

  dom.answerOk(1, makeUpdate("Search belts", "Newest view", "3 results."));
  await newer;

  dom.answerOk(0, makeUpdate("Search belts", "Stale view", "1 result."));
  await older;

  assert.equal(dom.main.innerHTML, "<p>Newest view</p>");
  assert.equal(dom.announcement.textContent, "3 results.");
  assert.equal(dom.scheduled.length, 0);
  assert.equal(dom.document.activeElement, field);
  assert.equal(field.focusCount, 1);
});

function oneResult(name) {
  const view = searchView({
    state: "results",
    text: name,
    rows: [
      {
        id: name,
        kind: "skill",
        name,
        provider: null,
        sources: [],
        trust: "Unknown",
        scores: [],
      },
    ],
    skipped: [],
  });
  // Distinguish stale titles even though both searches have the same count.
  return renderUpdate({ ...view, title: `${view.title} — ${name}` });
}

for (const timing of ["before", "after"]) {
  test(`a late failure cannot change the latest search ${timing} the repeated count returns`, async () => {
    const initial = oneResult("Original");
    const latest = oneResult("Oak");
    const count = "1 result, 0 skipped sources.";
    assert.equal(initial.announcement, count);
    assert.equal(latest.announcement, count);
    const dom = createPickerDom({
      title: initial.title,
      initialMain: initial.main,
      initialAnnouncement: initial.announcement,
    });
    const original = new dom.FakeHTMLElement({ id: "search-text" });
    dom.document.activeElement = original;
    const older = dom.submit();
    const newer = dom.submit();
    const search = new dom.FakeHTMLElement({ id: original.id });
    dom.setElements({ "search-text": search });
    dom.answerOk(1, latest);
    await newer;

    function checkPage(messages) {
      assert.equal(dom.document.title, latest.title);
      assert.equal(dom.heading.textContent, latest.title);
      assert.equal(dom.main.innerHTML, latest.main);
      assert.equal(
        dom.main.innerHTML.match(/<li id="result-\d+">/g)?.length,
        1,
      );
      assert.equal(dom.document.activeElement, search);
      assert.deepEqual(dom.focusCalls, [search.id]);
      assert.equal(dom.announcement.textContent, messages.at(-1));
      assert.deepEqual(
        dom.mutations.map(({ value }) => value),
        messages,
      );
    }

    async function failOlder(messages) {
      dom.rejectRequest(0);
      await older;
      checkPage(messages);
    }

    checkPage([""]);
    assert.equal(dom.scheduled.length, 1);
    assert.equal(dom.scheduled[0].delay, 0);
    if (timing === "before") await failOlder([""]);
    assert.equal(dom.flushNextTimer(), true);
    checkPage(["", count]);
    if (timing === "after") await failOlder(["", count]);
    assert.equal(dom.flushNextTimer(), false);
  });
}

test("a stale callback cannot prevent cancellation of a newer repeat", async () => {
  const dom = createPickerDom({ initialAnnouncement: "1 result." });
  const first = dom.submit();
  dom.answerOk(0, makeUpdate("Search", "Oak", "1 result."));
  await first;

  const changed = dom.submit();
  dom.answerOk(1, makeUpdate("Search", "Oak and ash", "2 results."));
  await changed;
  const repeated = dom.submit();
  dom.answerOk(2, makeUpdate("Search", "Elm and ash", "2 results."));
  await repeated;
  assert.equal(dom.announcement.textContent, "");

  // Simulate a cancelled callback arriving while the new timer is pending.
  dom.scheduled[0].callback();
  assert.equal(dom.announcement.textContent, "");
  const next = dom.submit();
  assert.equal(dom.scheduled[1].cancelled, true);
  dom.answerOk(3, makeUpdate("Search", "No query", null));
  await next;
  assert.equal(dom.flushAllTimers(), 0);
  assert.equal(dom.announcement.textContent, "");
});

test("failed submissions preserve content and focus and re-announce repeated failures", async () => {
  const dom = createPickerDom({
    title: "Search belts",
    initialMain: '<input id="filter-query" type="text">',
    initialAnnouncement: "2 results.",
  });
  const field = new dom.FakeHTMLElement({ id: "filter-query" });
  dom.setElements({ "filter-query": field });
  dom.document.activeElement = field;

  const firstFailure = dom.submit();
  dom.answerError(0, 500);
  await firstFailure;

  assert.equal(dom.main.innerHTML, '<input id="filter-query" type="text">');
  assert.equal(dom.document.activeElement, field);
  assert.deepEqual(dom.focusCalls, []);
  assert.equal(
    dom.announcement.textContent,
    "The request failed. Reopen the picker from the agent.",
  );

  const secondFailure = dom.submit();
  dom.rejectRequest(1, new Error("network down"));
  await secondFailure;

  assert.equal(dom.announcement.textContent, "");
  assert.equal(dom.flushNextTimer(), true);
  assert.equal(
    dom.announcement.textContent,
    "The request failed. Reopen the picker from the agent.",
  );

  // A stale failure finishing after a newer success must not disturb the newer state.
  const staleFailure = dom.submit();
  const freshSuccess = dom.submit();
  dom.answerOk(3, makeUpdate("Search belts", "Recovered", "1 result."));
  await freshSuccess;
  dom.rejectRequest(2, new Error("late failure"));
  await staleFailure;

  assert.equal(dom.main.innerHTML, "<p>Recovered</p>");
  assert.equal(dom.announcement.textContent, "1 result.");
});

test("recovers focus to the page heading when replacement control is gone, disabled, or hidden", async () => {
  const dom = createPickerDom();
  const original = new dom.FakeHTMLElement({ id: "filter-query" });
  dom.setElements({ "filter-query": original });
  dom.document.activeElement = original;

  // Removed control
  dom.setElements({});
  const removed = dom.submit();
  dom.answerOk(0, makeUpdate("Search belts", "Empty results", "0 results."));
  await removed;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.announcement.textContent, "0 results.");

  // Disabled control
  dom.document.activeElement = original;
  dom.setElements({
    "filter-query": new dom.FakeHTMLElement({
      id: "filter-query",
      disabled: true,
      attributes: { disabled: "" },
    }),
  });
  const disabled = dom.submit();
  dom.answerOk(1, makeUpdate("Approve belt", "Locked", "Belt saved."));
  await disabled;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.announcement.textContent, "Belt saved.");

  // aria-hidden control
  dom.document.activeElement = original;
  dom.setElements({
    "filter-query": new dom.FakeHTMLElement({
      id: "filter-query",
      attributes: { "aria-hidden": "true" },
    }),
  });
  const hidden = dom.submit();
  dom.answerOk(2, makeUpdate("Search belts", "Hidden", "Hidden."));
  await hidden;
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.announcement.textContent, "Hidden.");
});

test("preserves native keyboard activation and existing page/update boundaries", () => {
  const dom = createPickerDom();
  assert.equal(dom.listeners.has("keydown"), false);
  assert.equal(dom.listeners.has("keyup"), false);
  assert.equal(dom.listeners.has("keypress"), false);
  assert.equal(dom.listeners.has("click"), false);
  assert.equal(dom.listeners.has("submit"), true);
  assert.equal(dom.listeners.has("change"), true);

  const page = renderPage({
    title: "Search belts",
    body: [el("button", { type: "submit" }, "Search")],
    announcement: "Ready",
  });
  assert.match(page, /<h1 tabindex="-1">Search belts<\/h1>/);
  assert.match(
    page,
    /<div id="announcement" aria-live="polite" aria-atomic="true">Ready<\/div>/,
  );
  assert.deepEqual(makeUpdate("Search belts", "Results", "2 results."), {
    title: "Search belts",
    main: "<p>Results</p>",
    announcement: "2 results.",
  });
});
