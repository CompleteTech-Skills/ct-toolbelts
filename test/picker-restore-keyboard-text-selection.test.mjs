import test from "node:test";
import assert from "node:assert/strict";
import { PICKER_SCRIPT } from "../packages/picker/src/picker-view.ts";

function createDomFixture({
  title = "Search belts",
  activeElement = null,
  elements = {},
  fetchImpl,
}) {
  const focusCalls = [];
  const selectionCalls = [];

  class FakeHTMLElement {
    constructor(props = {}) {
      this.id = props.id ?? "";
      this.tagName = props.tagName ?? "INPUT";
      this.type = props.type ?? "text";
      this.name = props.name ?? "query";
      this.value = props.value ?? "";
      this.disabled = Boolean(props.disabled);
      this.hidden = Boolean(props.hidden);
      this.isConnected = props.isConnected ?? true;
      this.attributes = new Map(Object.entries(props.attributes ?? {}));
      this._form = props.form ?? null;
      this._matchesDisabled = Boolean(props.matchesDisabled);
      this._ancestorHidden = Boolean(props.ancestorHidden);
      this._onFocus = props.onFocus ?? null;
      this._onSetSelectionRange = props.onSetSelectionRange ?? null;
      this.focused = false;
      this.selectionCalls = [];

      if (props.hasSelectionRange !== false) {
        if (props.selectionStartGetter) {
          Object.defineProperty(this, "selectionStart", {
            get: props.selectionStartGetter,
            configurable: true,
          });
        } else {
          this.selectionStart = props.selectionStart;
        }
        if (props.selectionEndGetter) {
          Object.defineProperty(this, "selectionEnd", {
            get: props.selectionEndGetter,
            configurable: true,
          });
        } else {
          this.selectionEnd = props.selectionEnd;
        }
        if ("selectionDirection" in props) {
          this.selectionDirection = props.selectionDirection;
        }
      }

      if (props.omitSetSelectionRange) {
        this.setSelectionRange = undefined;
      } else {
        this.setSelectionRange = (...args) => {
          const entry = { id: this.id, args };
          this.selectionCalls.push(entry);
          selectionCalls.push(entry);
          if (this._onSetSelectionRange) {
            this._onSetSelectionRange(...args);
          }
          this.selectionStart = args[0];
          this.selectionEnd = args[1];
          if (args.length >= 3) {
            this.selectionDirection = args[2];
          }
        };
      }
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
      if (selector === "form") return this._form;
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
      this.focused = true;
      document.activeElement = this;
    }
  }

  class FakeHTMLFormElement extends FakeHTMLElement {
    constructor(props = {}) {
      super({ tagName: "FORM", type: "", name: "", ...props });
      this._action = props.action ?? "search";
      this._targets = props.targets ?? [];
    }
    querySelector(selector) {
      if (selector === 'input[name="action"]') {
        return this._action === null ? null : { value: this._action };
      }
      return null;
    }
    querySelectorAll(selector) {
      if (selector === 'input[type="hidden"][name]') {
        return this._targets;
      }
      return [];
    }
  }

  class FakeFormData {
    constructor() {}
  }

  const heading = new FakeHTMLElement({
    id: "page-heading",
    tagName: "H1",
    type: "",
    name: "",
    hasSelectionRange: false,
    omitSetSelectionRange: true,
  });
  heading.textContent = title;
  const main = { innerHTML: "<p>Initial</p>" };
  const announcement = { textContent: "" };
  let byId = { ...elements };

  const document = {
    title,
    activeElement,
    listener: null,
    addEventListener(type, listener) {
      if (type === "submit") this.listener = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return Object.hasOwn(byId, id) ? byId[id] : null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };

  const setElements = (next) => {
    byId = { ...next };
  };

  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, FakeHTMLFormElement, FakeHTMLElement, FakeFormData, fetchImpl);

  const submit = (submitter = null) =>
    document.listener({
      target: new FakeHTMLFormElement({ id: "action-form" }),
      preventDefault() {},
      submitter,
    });

  return {
    FakeHTMLElement,
    FakeHTMLFormElement,
    document,
    heading,
    main,
    announcement,
    focusCalls,
    selectionCalls,
    setElements,
    submit,
  };
}

test("restores collapsed caret on unchanged text input and preserves announcement", async () => {
  let fixture;
  let replacement;
  const form = () =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
  fixture = createDomFixture({
    fetchImpl: async () => {
      replacement = new fixture.FakeHTMLElement({
        id: "filter-query",
        type: "text",
        name: "q",
        value: "lint rules",
        form: form(),
        selectionStart: 0,
        selectionEnd: 0,
        selectionDirection: "none",
      });
      fixture.setElements({ "filter-query": replacement });
      return {
        ok: true,
        json: async () => ({
          title: "Search belts",
          main: '<input id="filter-query" type="text" name="q" value="lint rules">',
          announcement: "2 results found.",
        }),
      };
    },
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "lint rules",
    form: form(),
    selectionStart: 5,
    selectionEnd: 5,
    selectionDirection: "none",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, replacement);
  assert.deepEqual(fixture.focusCalls, ["filter-query"]);
  assert.deepEqual(replacement.selectionCalls, [
    { id: "filter-query", args: [5, 5, "none"] },
  ]);
  assert.equal(fixture.heading.focused, false);
  assert.equal(fixture.announcement.textContent, "2 results found.");
});

test("restores backward selection range and direction on unchanged search input", async () => {
  let fixture;
  let replacement;
  const form = () =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
  fixture = createDomFixture({
    fetchImpl: async () => {
      replacement = new fixture.FakeHTMLElement({
        id: "search-text",
        type: "search",
        name: "query",
        value: "accessibility check",
        form: form(),
        selectionStart: 0,
        selectionEnd: 0,
        selectionDirection: "none",
      });
      fixture.setElements({ "search-text": replacement });
      return {
        ok: true,
        json: async () => ({
          title: "Search belts",
          main: '<input id="search-text" type="search" name="query" value="accessibility check">',
          announcement: "1 result found.",
        }),
      };
    },
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "search-text",
    type: "search",
    name: "query",
    value: "accessibility check",
    form: form(),
    selectionStart: 3,
    selectionEnd: 11,
    selectionDirection: "backward",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, replacement);
  assert.deepEqual(replacement.selectionCalls, [
    { id: "search-text", args: [3, 11, "backward"] },
  ]);
  assert.equal(replacement.selectionDirection, "backward");
  assert.equal(fixture.announcement.textContent, "1 result found.");
});

test("restores forward selection using two arguments when direction is unavailable", async () => {
  let fixture;
  let replacement;
  const form = () =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
  fixture = createDomFixture({
    fetchImpl: async () => {
      replacement = new fixture.FakeHTMLElement({
        id: "search-text",
        type: "search",
        name: "query",
        value: "belt tools",
        form: form(),
        selectionStart: 0,
        selectionEnd: 0,
      });
      fixture.setElements({ "search-text": replacement });
      return {
        ok: true,
        json: async () => ({
          title: "Search belts",
          main: '<input id="search-text" type="search" name="query" value="belt tools">',
          announcement: "3 results found.",
        }),
      };
    },
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "search-text",
    type: "search",
    name: "query",
    value: "belt tools",
    form: form(),
    selectionStart: 0,
    selectionEnd: 4,
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, replacement);
  assert.deepEqual(replacement.selectionCalls, [
    { id: "search-text", args: [0, 4] },
  ]);
  assert.equal(fixture.announcement.textContent, "3 results found.");
});

test("preserves exact UTF-16 offsets around supplementary characters", async () => {
  const value = "a😀b🚀c";
  // "a" (1) + "😀" (2) + "b" (1) + "🚀" (2) + "c" (1) = 7 UTF-16 code units
  assert.equal(value.length, 7);
  let fixture;
  let replacement;
  const form = () =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
  fixture = createDomFixture({
    fetchImpl: async () => {
      replacement = new fixture.FakeHTMLElement({
        id: "filter-query",
        type: "text",
        name: "q",
        value,
        form: form(),
        selectionStart: 7,
        selectionEnd: 7,
        selectionDirection: "forward",
      });
      fixture.setElements({ "filter-query": replacement });
      return {
        ok: true,
        json: async () => ({
          title: "Search belts",
          main: `<input id="filter-query" type="text" name="q" value="${value}">`,
          announcement: "Emoji query refreshed.",
        }),
      };
    },
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value,
    form: form(),
    selectionStart: 1,
    selectionEnd: 6,
    selectionDirection: "backward",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, replacement);
  assert.deepEqual(replacement.selectionCalls, [
    { id: "filter-query", args: [1, 6, "backward"] },
  ]);
  assert.equal(fixture.announcement.textContent, "Emoji query refreshed.");
});

test("does not restore selection when the replacement input value changed", async () => {
  let fixture;
  let replacement;
  const form = () =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
  fixture = createDomFixture({
    fetchImpl: async () => {
      replacement = new fixture.FakeHTMLElement({
        id: "filter-query",
        type: "text",
        name: "q",
        value: "lint rules updated",
        form: form(),
        selectionStart: 18,
        selectionEnd: 18,
        selectionDirection: "none",
      });
      fixture.setElements({ "filter-query": replacement });
      return {
        ok: true,
        json: async () => ({
          title: "Search belts",
          main: '<input id="filter-query" type="text" name="q" value="lint rules updated">',
          announcement: "Query normalized.",
        }),
      };
    },
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "lint rules",
    form: form(),
    selectionStart: 2,
    selectionEnd: 6,
    selectionDirection: "forward",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, replacement);
  assert.deepEqual(fixture.selectionCalls, []);
  assert.equal(fixture.announcement.textContent, "Query normalized.");
});

test("falls back to heading without applying selection when replacement is a different field", async () => {
  let fixture;
  let different;
  const form = (action = "search") =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action });
  fixture = createDomFixture({
    fetchImpl: async () => {
      different = new fixture.FakeHTMLElement({
        id: "filter-query",
        type: "text",
        name: "other",
        value: "lint",
        form: form("search"),
        selectionStart: 0,
        selectionEnd: 0,
      });
      fixture.setElements({ "filter-query": different });
      return {
        ok: true,
        json: async () => ({
          title: "Other screen",
          main: '<input id="filter-query" type="text" name="other" value="lint">',
          announcement: "Switched field.",
        }),
      };
    },
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "lint",
    form: form("search"),
    selectionStart: 1,
    selectionEnd: 3,
    selectionDirection: "forward",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["page-heading"]);
  assert.deepEqual(fixture.selectionCalls, []);
  assert.equal(fixture.announcement.textContent, "Switched field.");
});

test("does not capture or apply selection for input types that cannot accept it", async () => {
  for (const type of ["email", "number", "checkbox", "hidden"]) {
    let fixture;
    let replacement;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        replacement = new fixture.FakeHTMLElement({
          id: "field",
          type,
          name: "val",
          value: "42",
          form: form(),
          selectionStart: 0,
          selectionEnd: 0,
        });
        fixture.setElements({ field: replacement });
        return {
          ok: true,
          json: async () => ({
            title: "Form",
            main: `<input id="field" type="${type}" name="val" value="42">`,
            announcement: "Updated.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "field",
      type,
      name: "val",
      value: "42",
      form: form(),
      selectionStart: 0,
      selectionEnd: 2,
      selectionDirection: "forward",
    });

    await fixture.submit();

    assert.deepEqual(fixture.selectionCalls, [], `type=${type}`);
    assert.equal(fixture.announcement.textContent, "Updated.");
  }
});

test("handles unavailable or throwing selection APIs without losing focus or announcement", async () => {
  // Missing setSelectionRange on replacement
  {
    let fixture;
    let replacement;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        replacement = new fixture.FakeHTMLElement({
          id: "filter-query",
          type: "text",
          name: "q",
          value: "abc",
          form: form(),
          omitSetSelectionRange: true,
        });
        fixture.setElements({ "filter-query": replacement });
        return {
          ok: true,
          json: async () => ({
            title: "Search belts",
            main: '<input id="filter-query" type="text" name="q" value="abc">',
            announcement: "No API.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "filter-query",
      type: "text",
      name: "q",
      value: "abc",
      form: form(),
      selectionStart: 1,
      selectionEnd: 2,
      selectionDirection: "forward",
    });

    await fixture.submit();

    assert.equal(fixture.document.activeElement, replacement);
    assert.equal(fixture.announcement.textContent, "No API.");
  }

  // Throwing setSelectionRange on replacement
  {
    let fixture;
    let replacement;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        replacement = new fixture.FakeHTMLElement({
          id: "filter-query",
          type: "text",
          name: "q",
          value: "abc",
          form: form(),
          selectionStart: 0,
          selectionEnd: 0,
          onSetSelectionRange() {
            throw new Error("selection not supported");
          },
        });
        fixture.setElements({ "filter-query": replacement });
        return {
          ok: true,
          json: async () => ({
            title: "Search belts",
            main: '<input id="filter-query" type="text" name="q" value="abc">',
            announcement: "Kept focus.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "filter-query",
      type: "text",
      name: "q",
      value: "abc",
      form: form(),
      selectionStart: 1,
      selectionEnd: 2,
      selectionDirection: "forward",
    });

    await fixture.submit();

    assert.equal(fixture.document.activeElement, replacement);
    assert.equal(fixture.announcement.textContent, "Kept focus.");
  }

  // Throwing selectionStart getter on source element
  {
    let fixture;
    let replacement;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        replacement = new fixture.FakeHTMLElement({
          id: "filter-query",
          type: "text",
          name: "q",
          value: "abc",
          form: form(),
          selectionStart: 0,
          selectionEnd: 0,
        });
        fixture.setElements({ "filter-query": replacement });
        return {
          ok: true,
          json: async () => ({
            title: "Search belts",
            main: '<input id="filter-query" type="text" name="q" value="abc">',
            announcement: "Source unreadable.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "filter-query",
      type: "text",
      name: "q",
      value: "abc",
      form: form(),
      selectionStartGetter() {
        throw new Error("unreadable");
      },
      selectionEnd: 2,
    });

    await fixture.submit();

    assert.equal(fixture.document.activeElement, replacement);
    assert.deepEqual(fixture.selectionCalls, []);
    assert.equal(fixture.announcement.textContent, "Source unreadable.");
  }

  // Null selection offsets on source element
  {
    let fixture;
    let replacement;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        replacement = new fixture.FakeHTMLElement({
          id: "filter-query",
          type: "text",
          name: "q",
          value: "abc",
          form: form(),
          selectionStart: 0,
          selectionEnd: 0,
        });
        fixture.setElements({ "filter-query": replacement });
        return {
          ok: true,
          json: async () => ({
            title: "Search belts",
            main: '<input id="filter-query" type="text" name="q" value="abc">',
            announcement: "Null offsets.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "filter-query",
      type: "text",
      name: "q",
      value: "abc",
      form: form(),
      selectionStart: null,
      selectionEnd: null,
    });

    await fixture.submit();

    assert.equal(fixture.document.activeElement, replacement);
    assert.deepEqual(fixture.selectionCalls, []);
    assert.equal(fixture.announcement.textContent, "Null offsets.");
  }
});

test("falls back to heading when control is removed or focus fails without applying selection", async () => {
  // Removed control
  {
    let fixture;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        fixture.setElements({});
        return {
          ok: true,
          json: async () => ({
            title: "Search belts",
            main: "<p>Done</p>",
            announcement: "Control removed.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "filter-query",
      type: "text",
      name: "q",
      value: "abc",
      form: form(),
      selectionStart: 1,
      selectionEnd: 3,
      selectionDirection: "backward",
    });

    await fixture.submit();

    assert.equal(fixture.document.activeElement, fixture.heading);
    assert.deepEqual(fixture.focusCalls, ["page-heading"]);
    assert.deepEqual(fixture.selectionCalls, []);
    assert.equal(fixture.announcement.textContent, "Control removed.");
  }

  // Silent focus failure
  {
    let fixture;
    let replacement;
    const form = () =>
      new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
    fixture = createDomFixture({
      fetchImpl: async () => {
        replacement = new fixture.FakeHTMLElement({
          id: "filter-query",
          type: "text",
          name: "q",
          value: "abc",
          form: form(),
          selectionStart: 0,
          selectionEnd: 0,
          onFocus() {
            // Focus refused without throwing.
          },
        });
        fixture.setElements({ "filter-query": replacement });
        return {
          ok: true,
          json: async () => ({
            title: "Search belts",
            main: '<input id="filter-query" type="text" name="q" value="abc">',
            announcement: "Focus refused.",
          }),
        };
      },
    });
    fixture.document.activeElement = new fixture.FakeHTMLElement({
      id: "filter-query",
      type: "text",
      name: "q",
      value: "abc",
      form: form(),
      selectionStart: 1,
      selectionEnd: 3,
      selectionDirection: "forward",
    });

    await fixture.submit();

    assert.equal(fixture.document.activeElement, fixture.heading);
    assert.deepEqual(fixture.focusCalls, ["filter-query", "page-heading"]);
    assert.deepEqual(fixture.selectionCalls, []);
    assert.equal(fixture.announcement.textContent, "Focus refused.");
  }
});

test("ignores delayed older response and restores only the newer submission selection", async () => {
  const pending = [];
  let fixture;
  const form = () =>
    new fixture.FakeHTMLFormElement({ id: "search-form", action: "search" });
  fixture = createDomFixture({
    fetchImpl: () => new Promise((resolve) => pending.push(resolve)),
  });

  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "older",
    form: form(),
    selectionStart: 0,
    selectionEnd: 2,
    selectionDirection: "forward",
  });
  const older = fixture.submit();

  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "newer",
    form: form(),
    selectionStart: 1,
    selectionEnd: 4,
    selectionDirection: "backward",
  });
  const newer = fixture.submit();

  const newerInput = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "newer",
    form: form(),
    selectionStart: 0,
    selectionEnd: 0,
    selectionDirection: "none",
  });
  fixture.setElements({ "filter-query": newerInput });
  pending[1]({
    ok: true,
    json: async () => ({
      title: "Newer view",
      main: '<input id="filter-query" type="text" name="q" value="newer">',
      announcement: "Newer done.",
    }),
  });
  await newer;

  const olderInput = new fixture.FakeHTMLElement({
    id: "filter-query",
    type: "text",
    name: "q",
    value: "older",
    form: form(),
    selectionStart: 0,
    selectionEnd: 0,
    selectionDirection: "none",
  });
  fixture.setElements({ "filter-query": olderInput });
  pending[0]({
    ok: true,
    json: async () => ({
      title: "Older view",
      main: '<input id="filter-query" type="text" name="q" value="older">',
      announcement: "Older done.",
    }),
  });
  await older;

  assert.equal(fixture.document.title, "Newer view");
  assert.equal(fixture.document.activeElement, newerInput);
  assert.deepEqual(fixture.selectionCalls, [
    { id: "filter-query", args: [1, 4, "backward"] },
  ]);
  assert.deepEqual(olderInput.selectionCalls, []);
  assert.equal(fixture.announcement.textContent, "Newer done.");
});
