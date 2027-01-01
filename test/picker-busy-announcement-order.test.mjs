import assert from "node:assert/strict";
import test from "node:test";
import {
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const failure = "The request failed. Reopen the picker from the agent.";

function results(text, names) {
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
  // Search views share a title. Distinguish them to catch stale title-only writes.
  return renderUpdate({ ...view, title: `${view.title} — ${text}` });
}

const initial = results("first", ["Original"]);

function picker() {
  const focusCalls = [];
  const announcements = [];
  const controls = new Map();

  class Element {
    constructor(id) {
      this.id = id;
    }
    focus() {
      focusCalls.push(this.id);
      document.activeElement = this;
    }
  }
  const heading = new Element("heading");
  heading.textContent = initial.title;
  const announcement = {
    set textContent(value) {
      announcements.push(value);
    },
    get textContent() {
      return announcements.at(-1) ?? initial.announcement;
    },
  };
  const main = {
    set innerHTML(html) {
      this.html = html;
      for (const element of controls.values()) element.isConnected = false;
      controls.clear();
      document.activeElement = null;
      for (const [, id] of html.matchAll(
        /<(?:input|button)\b[^>]*\sid="([^"]+)"/g,
      )) {
        controls.set(id, new Element(id));
      }
    },
    get innerHTML() {
      return this.html;
    },
  };
  const document = {
    title: initial.title,
    addEventListener(type, listener) {
      if (type === "submit") this.submit = listener;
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
  main.innerHTML = initial.main;

  class Form extends URLSearchParams {}
  const requests = [];
  function fetch() {
    const request = Promise.withResolvers();
    requests.push(request);
    return request.promise;
  }
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, Form, Element, URLSearchParams, fetch);

  function submit(text, focusedId = "search-text") {
    const focused = controls.get(focusedId);
    assert.ok(focused, `missing control ${focusedId}`);
    document.activeElement = focused;
    const done = document.submit({
      target: new Form({ action: "search", text }),
      submitter: null,
      preventDefault() {},
    });
    const request = requests.shift();
    assert.ok(request);
    function respond(json) {
      request.resolve({ ok: true, json });
      return done;
    }
    return {
      focused,
      respond,
      succeed(update) {
        return respond(async () => update);
      },
      fail() {
        request.reject(new Error("Search unavailable"));
        return done;
      },
    };
  }

  function checkPage(update, count, focus, messages, calls = [focus.id]) {
    assert.equal(document.title, update.title);
    assert.equal(heading.textContent, update.title);
    assert.equal(main.innerHTML, update.main);
    assert.equal(
      main.innerHTML.match(/<li id="result-\d+">/g)?.length ?? 0,
      count,
    );
    assert.equal(document.activeElement, focus);
    assert.deepEqual(focusCalls, calls);
    assert.equal(announcement.textContent, messages.at(-1));
    assert.deepEqual(announcements, messages);
  }

  return { submit, checkPage, controls, heading };
}

test("a late search cannot replace the newer count, title, focus or announcement", async () => {
  const page = picker();
  const older = page.submit("old", "result-item-0");
  const newer = page.submit("new");
  const latest = results("new", ["Oak", "Ash"]);
  await newer.succeed(latest);
  const search = page.controls.get("search-text");
  assert.notEqual(search, newer.focused);
  const check = () =>
    page.checkPage(latest, 2, search, ["2 results, 0 skipped sources."]);
  check();
  await older.succeed(results("old", ["Elm"]));
  check();
});

test("a late request failure cannot announce an error over successful results", async () => {
  const page = picker();
  const older = page.submit("old");
  const newer = page.submit("new");
  const latest = results("new", ["Oak"]);
  await newer.succeed(latest);
  const search = page.controls.get("search-text");
  const check = () =>
    page.checkPage(latest, 1, search, ["1 result, 0 skipped sources."]);
  check();
  await older.fail();
  check();
});

test("a late success leaves the newest failure and the original focused field intact", async () => {
  const page = picker();
  const older = page.submit("old");
  const newer = page.submit("new");
  await newer.fail();
  const check = () => page.checkPage(initial, 1, newer.focused, [failure], []);
  check();
  await older.succeed(results("old", ["Elm", "Ash"]));
  check();
});

test("retrying after failure focuses the heading when the current result disappears", async () => {
  const page = picker();
  const older = page.submit("old");
  const failed = page.submit("retry", "result-item-0");
  await failed.fail();
  page.checkPage(initial, 1, failed.focused, [failure], []);

  const retry = page.submit("retry", "result-item-0");
  const empty = results("retry", []);
  await retry.succeed(empty);
  assert.equal(page.controls.has("result-item-0"), false);
  assert.ok(page.controls.has("search-text"));
  const check = () =>
    page.checkPage(empty, 0, page.heading, [
      failure,
      "0 results, 0 skipped sources.",
    ]);
  check();
  await older.succeed(results("old", ["Elm"]));
  check();
});

test("a superseded response with no announcement cannot clear the newest warning", async () => {
  const page = picker();
  const older = page.submit("");
  // The first response has arrived, but its JSON is still being read.
  const reading = Promise.withResolvers();
  const body = Promise.withResolvers();
  const done = older.respond(() => {
    reading.resolve();
    return body.promise;
  });
  await reading.promise;

  const newer = page.submit("offline");
  const warning = renderUpdate(
    searchView({
      state: "offline",
      text: "offline",
      rows: [],
      skipped: [{ source: "catalog", reason: "offline", message: "Offline." }],
    }),
  );
  const silent = renderUpdate(searchView({ state: "empty" }));
  assert.equal(silent.announcement, null);
  await newer.succeed(warning);
  const search = page.controls.get("search-text");
  const check = () =>
    page.checkPage(warning, 0, search, [
      "Offline. 0 results, 1 skipped source.",
    ]);
  check();
  body.resolve(silent);
  await done;
  check();
});
