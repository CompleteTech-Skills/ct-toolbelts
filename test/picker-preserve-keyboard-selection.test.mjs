import test from "node:test";
import assert from "node:assert/strict";
import { PICKER_SCRIPT } from "../packages/picker/src/picker-view.ts";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createPicker(fetchImpl) {
  class ElementDouble {
    constructor(id = "") {
      this.id = id;
      this.disabled = false;
      this.hidden = false;
      this.isConnected = true;
      this.value = "";
      this.selectionStart = null;
      this.selectionEnd = null;
      this.selectionDirection = "none";
      this.selectionCalls = [];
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
      document.activeElement = this;
    }
    setSelectionRange(start, end, direction) {
      this.selectionCalls.push([start, end, direction]);
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    }
  }
  class InputDouble extends ElementDouble {}
  class HTMLFormElementDouble extends ElementDouble {}
  class FormDataDouble {
    constructor() {}
  }

  const body = new ElementDouble("body");
  const heading = new ElementDouble("heading");
  const announcement = { textContent: "" };
  const controls = new Map();
  let replacingMain = false;
  const main = {
    set innerHTML(html) {
      this._innerHTML = html;
      for (const field of controls.values()) field.isConnected = false;
      controls.clear();
      const match = html.match(/<input\b[^>]*id="search-text"[^>]*>/);
      if (match) {
        const field = new InputDouble("search-text");
        field.value = match[0].match(/\bvalue="([^"]*)"/)?.[1] ?? "";
        controls.set(field.id, field);
      }
      if (replacingMain) document.activeElement = body;
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };
  const field = new InputDouble("search-text");
  field.value = "alpha😀omega";
  field.selectionStart = 5;
  field.selectionEnd = 5;
  controls.set(field.id, field);

  const document = {
    title: "Search",
    activeElement: body,
    defaultView: null,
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
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLInputElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(
    document,
    HTMLFormElementDouble,
    InputDouble,
    ElementDouble,
    FormDataDouble,
    fetchImpl,
  );
  return {
    document,
    main,
    heading,
    announcement,
    field,
    get replacementField() {
      return controls.get("search-text") ?? null;
    },
    submit() {
      replacingMain = true;
      return document.listener({
        target: new HTMLFormElementDouble("form"),
        preventDefault() {},
        submitter: null,
      });
    },
  };
}

function response(value, announcement = `Showing ${value}`) {
  return {
    ok: true,
    json: async () => ({
      title: "Search results",
      main: `<input id="search-text" value="${value}"><p>Latest result</p>`,
      announcement,
    }),
  };
}

async function runCase(
  t,
  {
    beforeResolve,
    start = "alpha😀omega",
    end = start,
    direction = "none",
    returned = start,
    removed = false,
  },
) {
  const pending = deferred();
  const picker = createPicker(() => pending.promise);
  picker.field.value = start;
  picker.field.selectionStart = 2;
  picker.field.selectionEnd = 2;
  picker.field.selectionDirection = "none";
  picker.document.activeElement = picker.field;
  const submission = picker.submit();
  beforeResolve?.(picker);
  const update = removed
    ? {
        ok: true,
        json: async () => ({
          title: "Search results",
          main: "<p>No search field</p>",
          announcement: "Latest result: none",
        }),
      }
    : response(returned, "Latest results announced");
  pending.resolve(update);
  await submission;
  assert.equal(picker.document.title, "Search results");
  assert.match(picker.main.innerHTML, /Latest result|No search field/);
  assert.equal(
    picker.announcement.textContent,
    removed ? "Latest result: none" : "Latest results announced",
  );
  return { picker, direction, end };
}

test("preserves keyboard selection for unchanged search results across deferred responses", async (t) => {
  await t.test("restores a mid-query caret", async () => {
    const { picker } = await runCase(t, {});
    assert.deepEqual(picker.replacementField.selectionCalls, [[2, 2, "none"]]);
  });

  await t.test(
    "restores a backward selection across supplementary characters",
    async () => {
      const pending = deferred();
      const picker = createPicker(() => pending.promise);
      picker.field.selectionStart = 8;
      picker.field.selectionEnd = 2;
      picker.field.selectionDirection = "backward";
      picker.document.activeElement = picker.field;
      const submission = picker.submit();
      pending.resolve(response(picker.field.value, "Latest results announced"));
      await submission;
      assert.deepEqual(picker.replacementField.selectionCalls, [
        [8, 2, "backward"],
      ]);
      assert.equal(
        picker.main.innerHTML,
        `<input id="search-text" value="${picker.field.value}"><p>Latest result</p>`,
      );
      assert.equal(picker.announcement.textContent, "Latest results announced");
    },
  );

  await t.test(
    "does not restore a selection when the returned query changed",
    async () => {
      const { picker } = await runCase(t, { returned: "different query" });
      assert.deepEqual(picker.replacementField.selectionCalls, []);
    },
  );

  await t.test(
    "keeps the existing heading fallback when the search field was removed",
    async () => {
      const { picker } = await runCase(t, { removed: true });
      assert.equal(picker.document.activeElement, picker.heading);
    },
  );

  await t.test(
    "does not restore selection after focus moved while waiting",
    async () => {
      const elsewhere = {
        id: "elsewhere",
        focus() {
          picker.document.activeElement = this;
        },
      };
      const { picker } = await runCase(t, {
        beforeResolve(current) {
          elsewhere.focus = () => {
            current.document.activeElement = elsewhere;
          };
          elsewhere.focus();
        },
      });
      assert.deepEqual(picker.replacementField.selectionCalls, []);
      assert.equal(picker.document.activeElement, picker.replacementField);
    },
  );

  await t.test(
    "ignores reversed stale responses and keeps the latest announcement",
    async () => {
      const requests = [deferred(), deferred()];
      let index = 0;
      const picker = createPicker(() => requests[index++].promise);
      picker.document.activeElement = picker.field;
      const older = picker.submit();
      picker.document.activeElement = picker.field;
      const newer = picker.submit();
      requests[1].resolve(
        response(picker.field.value, "Latest results announced"),
      );
      await newer;
      requests[0].resolve(response("stale", "Stale announcement"));
      await older;
      assert.equal(picker.document.title, "Search results");
      assert.equal(
        picker.main.innerHTML,
        `<input id="search-text" value="${picker.field.value}"><p>Latest result</p>`,
      );
      assert.equal(picker.announcement.textContent, "Latest results announced");
      assert.deepEqual(picker.replacementField.selectionCalls, [
        [5, 5, "none"],
      ]);
    },
  );

  await t.test(
    "selection API failures do not fail a successful search",
    async () => {
      const pending = deferred();
      const picker = createPicker(() => pending.promise);
      Object.defineProperty(picker.field, "selectionStart", {
        get() {
          throw new Error("unavailable");
        },
      });
      picker.document.activeElement = picker.field;
      const submission = picker.submit();
      pending.resolve(response(picker.field.value, "Latest results announced"));
      await submission;
      assert.match(picker.main.innerHTML, /Latest result/);
      assert.equal(picker.announcement.textContent, "Latest results announced");
      assert.deepEqual(picker.replacementField.selectionCalls, []);
    },
  );
});
