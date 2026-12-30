import test from "node:test";
import assert from "node:assert/strict";
import {
  actionForm,
  el,
  PICKER_COLOURS,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

test("escapes text and attribute values", () => {
  assert.equal(
    renderNodes([el("p", { title: `&<>"'` }, `&<>"'`)]),
    '<p title="&amp;&lt;&gt;&quot;&#39;">&amp;&lt;&gt;&quot;&#39;</p>',
  );
});

test("rejects unsafe tags, attributes, and links", () => {
  assert.throws(() => renderNodes([el("script", {}, "bad")]), TypeError);
  for (const name of [
    "onclick",
    "Onload",
    "style",
    "src",
    "action",
    "formaction",
  ]) {
    assert.throws(() => renderNodes([el("p", { [name]: "bad" })]), TypeError);
  }
  assert.throws(
    () => renderNodes([el("a", { href: "javascript:alert(1)" }, "bad")]),
    TypeError,
  );
  assert.throws(
    () =>
      renderNodes([el("a", { href: "https://user:pass@example.com/" }, "bad")]),
    TypeError,
  );
  assert.equal(
    renderNodes([el("a", { href: "https://example.com/?q=1&x=2" }, "safe")]),
    '<a href="https://example.com/?q=1&amp;x=2" rel="noopener noreferrer" target="_blank">safe</a>',
  );
});

test("posts forms to the fixed action endpoint and adds action value", () => {
  assert.equal(
    renderNodes([
      actionForm(
        "save&go",
        { item: "one" },
        el("button", { type: "submit" }, "Save"),
      ),
    ]),
    '<form method="post" action="/action"><input type="hidden" name="action" value="save&amp;go"><input type="hidden" name="item" value="one"><button type="submit">Save</button></form>',
  );
  assert.throws(() => actionForm("x", { action: "override" }), TypeError);
  assert.equal(
    renderNodes([el("form", { method: "get" })]),
    '<form method="post" action="/action"></form>',
  );
});

test("renders the page shell and update", () => {
  const view = {
    title: "Picker",
    body: [el("h2", {}, "Choose")],
    announcement: "Ready",
  };
  const page = renderPage(view);
  assert.match(page, /^<!doctype html>/i);
  assert.match(page, /<html lang="en">/);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
  assert.match(page, /<h1 tabindex="-1">Picker<\/h1>/);
  assert.match(page, /<main id="main"><h2>Choose<\/h2><\/main>/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /<noscript>/);
  assert.match(page, /href="\/picker\.css"/);
  assert.match(page, /src="\/picker\.js"/);
  assert.doesNotMatch(page, /https?:\/\//);
  assert.deepEqual(renderUpdate(view), {
    title: "Picker",
    main: "<h2>Choose</h2>",
    announcement: "Ready",
  });
  assert.equal(PICKER_COLOURS.length, 6);
  assert.match(PICKER_STYLE, /:focus-visible/);
});

test("picker script parses and implements fetch submission", () => {
  assert.doesNotThrow(() => new Function(PICKER_SCRIPT));
  assert.match(PICKER_SCRIPT, /new FormData\(form, event\.submitter\)/);
  assert.match(PICKER_SCRIPT, /fetch\("\/action"/);
  assert.match(PICKER_SCRIPT, /reopen the picker from the agent/i);
});

test("updates and focuses the heading when a response changes the title", async () => {
  const heading = {
    textContent: "Search belts",
    focus() {
      this.focused = true;
    },
  };
  const main = { innerHTML: "" };
  const announcement = { textContent: "" };
  const document = {
    title: "Search belts",
    activeElement: null,
    addEventListener(_type, listener) {
      this.listener = listener;
    },
    getElementById(id) {
      return id === "main" ? main : announcement;
    },
    querySelector() {
      return heading;
    },
  };
  class Form {}
  class Element {}
  class Data {
    constructor() {}
  }
  const fetch = async () => ({
    ok: true,
    json: async () => ({
      title: "Approve belt",
      main: "<p>Review</p>",
      announcement: "Review items",
    }),
  });
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, Form, Element, Data, fetch);
  await document.listener({
    target: new Form(),
    preventDefault() {},
    submitter: null,
  });
  assert.equal(document.title, "Approve belt");
  assert.equal(heading.textContent, "Approve belt");
  assert.equal(heading.focused, true);
  assert.equal(main.innerHTML, "<p>Review</p>");
  assert.equal(announcement.textContent, "Review items");
});

test("ignores an older response that arrives after a newer submission", async () => {
  const heading = { textContent: "Search belts", focus() {} };
  const main = { innerHTML: "" };
  const announcement = { textContent: "" };
  const document = {
    title: "Search belts",
    activeElement: null,
    addEventListener(_type, listener) {
      this.listener = listener;
    },
    getElementById(id) {
      return id === "main" ? main : announcement;
    },
    querySelector() {
      return heading;
    },
  };
  class Form {}
  class Element {}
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
  const submit = () =>
    document.listener({
      target: new Form(),
      preventDefault() {},
      submitter: null,
    });
  const older = submit();
  const newer = submit();
  pending[1]({
    ok: true,
    json: async () => ({
      title: "Newer",
      main: "new",
      announcement: "new done",
    }),
  });
  await newer;
  pending[0]({
    ok: true,
    json: async () => ({
      title: "Older",
      main: "old",
      announcement: "old done",
    }),
  });
  await older;
  assert.equal(document.title, "Newer");
  assert.equal(heading.textContent, "Newer");
  assert.equal(main.innerHTML, "new");
  assert.equal(announcement.textContent, "new done");
});
