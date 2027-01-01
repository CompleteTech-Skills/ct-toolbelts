import assert from "node:assert/strict";
import test from "node:test";
import {
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const FAILURE_MESSAGE = "The request failed. Reopen the picker from the agent.";

function resultsUpdate(text, names) {
  const view = searchView({
    state: "results",
    text,
    rows: names.map((name) => ({
      id: name,
      kind: "skill",
      name,
      provider: null,
      sources: [],
      trust: "Unknown",
      scores: [],
    })),
    skipped: [],
  });
  // Distinguish search views so stale title or heading writes cannot hide.
  return renderUpdate({ ...view, title: `${view.title} — ${text}` });
}

const initialUpdate = resultsUpdate("initial", ["Alpha", "Beta"]);

function createPickerFixture() {
  const focusCalls = [];
  const announcements = [];
  const controls = new Map();

  class ElementDouble {
    constructor(id) {
      this.id = id;
      this.disabled = false;
      this.hidden = false;
      this.isConnected = true;
    }

    hasAttribute() {
      return false;
    }

    getAttribute() {
      return null;
    }

    closest() {
      return null;
    }

    matches() {
      return false;
    }

    focus() {
      focusCalls.push(this.id);
      document.activeElement = this;
    }
  }

  class FormDouble extends URLSearchParams {}
  class InputDouble extends ElementDouble {}

  const heading = new ElementDouble("heading");
  heading.textContent = initialUpdate.title;

  const announcement = {
    set textContent(value) {
      announcements.push(value);
    },
    get textContent() {
      return announcements.at(-1) ?? initialUpdate.announcement;
    },
  };

  const main = {
    html: "",
    set innerHTML(html) {
      this.html = html;
      for (const element of controls.values()) {
        element.isConnected = false;
      }
      controls.clear();
      document.activeElement = null;
      for (const [, id] of html.matchAll(
        /<(?:input|button|select|textarea)\b[^>]*\sid="([^"]+)"/g,
      )) {
        controls.set(id, new ElementDouble(id));
      }
    },
    get innerHTML() {
      return this.html;
    },
  };

  const listeners = new Map();
  const document = {
    title: initialUpdate.title,
    activeElement: null,
    addEventListener(type, listener) {
      listeners.set(type, listener);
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

  main.innerHTML = initialUpdate.main;
  document.activeElement = controls.get("search-text") ?? null;

  const pendingRequests = [];
  function fetchDouble() {
    const deferred = Promise.withResolvers();
    pendingRequests.push(deferred);
    return deferred.promise;
  }

  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "HTMLInputElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(
    document,
    FormDouble,
    ElementDouble,
    InputDouble,
    URLSearchParams,
    fetchDouble,
  );

  const submitListener = listeners.get("submit");
  assert.equal(typeof submitListener, "function");

  function control(id) {
    const element = controls.get(id);
    assert.ok(element, `missing control ${id}`);
    return element;
  }

  function submit(text, focusedId = "search-text") {
    const focused = control(focusedId);
    document.activeElement = focused;
    const done = submitListener({
      target: new FormDouble({ action: "search", text }),
      submitter: null,
      preventDefault() {},
    });
    const request = pendingRequests.shift();
    assert.ok(request, "expected fetch request");

    return {
      focused,
      done,
      respond(response) {
        request.resolve(response);
        return done;
      },
      succeed(update) {
        request.resolve({
          ok: true,
          json: async () => update,
        });
        return done;
      },
      failNetwork(error = new Error("Network failure")) {
        request.reject(error);
        return done;
      },
      failHttp() {
        request.resolve({
          ok: false,
          json: async () => {
            throw new Error("Should not read body on non-ok response");
          },
        });
        return done;
      },
    };
  }

  function assertState({ update, focused, messages, calls }) {
    assert.equal(document.title, update.title);
    assert.equal(heading.textContent, update.title);
    assert.equal(main.innerHTML, update.main);
    assert.equal(document.activeElement, focused);
    assert.equal(announcement.textContent, messages.at(-1));
    assert.deepEqual(announcements, messages);
    assert.deepEqual(focusCalls, calls);
  }

  return {
    document,
    heading,
    control,
    hasControl: (id) => controls.has(id),
    submit,
    assertState,
  };
}

test("earlier failed submission cannot interrupt keyboard use of a newer search result", async () => {
  const page = createPickerFixture();
  const older = page.submit("older");
  const newer = page.submit("newer");
  const newerUpdate = resultsUpdate("newer", ["Oak", "Ash"]);

  await newer.succeed(newerUpdate);
  const movedFocus = page.control("result-item-1");
  movedFocus.focus();

  const expected = {
    update: newerUpdate,
    focused: movedFocus,
    messages: ["2 results, 0 skipped sources."],
    calls: ["search-text", "result-item-1"],
  };
  page.assertState(expected);

  await older.failNetwork();
  page.assertState(expected);
});

test("earlier non-ok HTTP failure cannot interrupt keyboard use of a newer search result", async () => {
  const page = createPickerFixture();
  const older = page.submit("older");
  const newer = page.submit("newer");
  const newerUpdate = resultsUpdate("newer", ["Cedar", "Pine"]);

  await newer.succeed(newerUpdate);
  const movedFocus = page.control("result-item-0");
  movedFocus.focus();

  const expected = {
    update: newerUpdate,
    focused: movedFocus,
    messages: ["2 results, 0 skipped sources."],
    calls: ["search-text", "result-item-0"],
  };
  page.assertState(expected);

  await older.failHttp();
  page.assertState(expected);
});

test("stale successful response cannot overwrite a current failure or move focus", async () => {
  const page = createPickerFixture();
  const older = page.submit("older");
  const newer = page.submit("newer");

  await newer.failNetwork();
  const afterFailure = {
    update: initialUpdate,
    focused: newer.focused,
    messages: [FAILURE_MESSAGE],
    calls: [],
  };
  page.assertState(afterFailure);

  const movedFocus = page.control("result-item-0");
  movedFocus.focus();
  const afterMove = {
    ...afterFailure,
    focused: movedFocus,
    calls: ["result-item-0"],
  };
  page.assertState(afterMove);

  await older.succeed(resultsUpdate("older", ["Elm", "Birch", "Maple"]));
  page.assertState(afterMove);
});

test("older response whose body resolves late cannot replace newer results or focus", async () => {
  const page = createPickerFixture();
  const older = page.submit("older");
  const reading = Promise.withResolvers();
  const body = Promise.withResolvers();

  const olderDone = older.respond({
    ok: true,
    json() {
      reading.resolve();
      return body.promise;
    },
  });
  await reading.promise;

  const newer = page.submit("newer");
  const newerUpdate = resultsUpdate("newer", ["Willow", "Alder"]);
  await newer.succeed(newerUpdate);

  const movedFocus = page.control("result-item-1");
  movedFocus.focus();
  const expected = {
    update: newerUpdate,
    focused: movedFocus,
    messages: ["2 results, 0 skipped sources."],
    calls: ["search-text", "result-item-1"],
  };
  page.assertState(expected);

  body.resolve(resultsUpdate("older", ["Stale"]));
  await olderDone;
  page.assertState(expected);
});

test("older response whose body rejects late cannot announce an error over newer results", async () => {
  const page = createPickerFixture();
  const older = page.submit("older");
  const reading = Promise.withResolvers();
  const body = Promise.withResolvers();

  const olderDone = older.respond({
    ok: true,
    json() {
      reading.resolve();
      return body.promise;
    },
  });
  await reading.promise;

  const newer = page.submit("newer");
  const newerUpdate = resultsUpdate("newer", ["Rowan", "Hazel"]);
  await newer.succeed(newerUpdate);

  const movedFocus = page.control("result-item-0");
  movedFocus.focus();
  const expected = {
    update: newerUpdate,
    focused: movedFocus,
    messages: ["2 results, 0 skipped sources."],
    calls: ["search-text", "result-item-0"],
  };
  page.assertState(expected);

  body.reject(new Error("Truncated JSON body"));
  await olderDone;
  page.assertState(expected);
});

test("genuine current failure is announced and a later success restores normal navigation", async () => {
  const page = createPickerFixture();
  const failed = page.submit("broken", "result-item-0");
  await failed.failNetwork();

  page.assertState({
    update: initialUpdate,
    focused: failed.focused,
    messages: [FAILURE_MESSAGE],
    calls: [],
  });

  const retryControl = page.control("result-item-1");
  retryControl.focus();
  const emptyUpdate = resultsUpdate("none", []);
  const emptySearch = page.submit("none", "result-item-1");
  await emptySearch.succeed(emptyUpdate);

  assert.equal(page.hasControl("result-item-1"), false);
  page.assertState({
    update: emptyUpdate,
    focused: page.heading,
    messages: [FAILURE_MESSAGE, "0 results, 0 skipped sources."],
    calls: ["result-item-1", "heading"],
  });

  const recoveredUpdate = resultsUpdate("recovered", ["Spruce", "Larch"]);
  const recoveredSearch = page.submit("recovered", "search-text");
  await recoveredSearch.succeed(recoveredUpdate);

  const searchAfterRecovery = page.control("search-text");
  const resultAfterRecovery = page.control("result-item-0");
  page.assertState({
    update: recoveredUpdate,
    focused: searchAfterRecovery,
    messages: [
      FAILURE_MESSAGE,
      "0 results, 0 skipped sources.",
      "2 results, 0 skipped sources.",
    ],
    calls: ["result-item-1", "heading", "search-text"],
  });

  resultAfterRecovery.focus();
  page.assertState({
    update: recoveredUpdate,
    focused: resultAfterRecovery,
    messages: [
      FAILURE_MESSAGE,
      "0 results, 0 skipped sources.",
      "2 results, 0 skipped sources.",
    ],
    calls: ["result-item-1", "heading", "search-text", "result-item-0"],
  });
});
