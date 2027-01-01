import test from "node:test";
import assert from "node:assert/strict";
import { PICKER_SCRIPT } from "../packages/picker/src/picker-view.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createPicker(fetchImpl) {
  const focusCalls = [];
  class HTMLElementDouble {
    constructor(id = "") {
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
  class HTMLFormElementDouble extends HTMLElementDouble {}
  class FormDataDouble {
    constructor() {}
  }

  const body = new HTMLElementDouble("body");
  const heading = new HTMLElementDouble("heading");
  const announcement = { textContent: "" };
  const controls = new Map();
  let inMain = false;
  const main = {
    _innerHTML: '<input id="submitted-control"><input id="pending-field">',
    set innerHTML(html) {
      this._innerHTML = html;
      for (const control of controls.values()) control.isConnected = false;
      controls.clear();
      for (const match of html.matchAll(
        /<(?:input|button|select|textarea)\b[^>]*\bid="([^"]+)"/g,
      )) {
        controls.set(match[1], new HTMLElementDouble(match[1]));
      }
      if (inMain) document.activeElement = body;
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };
  for (const id of ["submitted-control", "pending-field"]) {
    controls.set(id, new HTMLElementDouble(id));
  }
  const document = {
    title: "Before update",
    activeElement: body,
    listener: null,
    addEventListener(type, listener) {
      if (type === "submit") this.listener = listener;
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
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(
    document,
    HTMLFormElementDouble,
    HTMLElementDouble,
    FormDataDouble,
    fetchImpl,
  );

  return {
    document,
    heading,
    main,
    announcement,
    focusCalls,
    control(id) {
      const control = controls.get(id);
      assert.ok(control, `expected control ${id}`);
      return control;
    },
    submit() {
      inMain = true;
      return document.listener({
        target: new HTMLFormElementDouble("form"),
        preventDefault() {},
        submitter: null,
      });
    },
  };
}

function response(title, main, announcement) {
  return {
    ok: true,
    json: async () => ({ title, main, announcement }),
  };
}

test("focus during pending submits follows the captured control and only the latest update", async (t) => {
  await t.test(
    "restores the submitted control when focus moved to another surviving field",
    async () => {
      const pending = deferred();
      const picker = createPicker(() => pending.promise);
      const submitted = picker.control("submitted-control");
      const pendingField = picker.control("pending-field");
      picker.document.activeElement = submitted;

      const submission = picker.submit();
      pendingField.focus();
      pending.resolve(
        response(
          "Updated results",
          '<input id="submitted-control"><input id="pending-field">',
          "Results updated.",
        ),
      );
      await submission;

      assert.equal(picker.document.activeElement.id, "submitted-control");
      assert.deepEqual(picker.focusCalls, [
        "pending-field",
        "submitted-control",
      ]);
      assert.equal(picker.announcement.textContent, "Results updated.");
    },
  );

  await t.test(
    "falls back to the heading when the submitted control disappeared",
    async () => {
      const pending = deferred();
      const picker = createPicker(() => pending.promise);
      picker.document.activeElement = picker.control("submitted-control");

      const submission = picker.submit();
      picker.control("pending-field").focus();
      pending.resolve(
        response(
          "No matching results",
          '<p id="empty">No results</p>',
          "No results found.",
        ),
      );
      await submission;

      assert.equal(picker.document.activeElement, picker.heading);
      assert.deepEqual(picker.focusCalls, ["pending-field", "heading"]);
      assert.equal(picker.announcement.textContent, "No results found.");
    },
  );

  await t.test(
    "keeps the field focused at failure and reports the failure",
    async () => {
      const pending = deferred();
      const picker = createPicker(() => pending.promise);
      picker.document.activeElement = picker.control("submitted-control");

      const submission = picker.submit();
      const pendingField = picker.control("pending-field");
      pendingField.focus();
      pending.reject(new Error("offline response failed"));
      await submission;

      assert.equal(picker.document.activeElement, pendingField);
      assert.equal(
        picker.main.innerHTML,
        '<input id="submitted-control"><input id="pending-field">',
      );
      assert.deepEqual(picker.focusCalls, ["pending-field"]);
      assert.equal(
        picker.announcement.textContent,
        "The request failed. Reopen the picker from the agent.",
      );
    },
  );

  await t.test(
    "ignores an older response that finishes after the latest response",
    async () => {
      const requests = [deferred(), deferred()];
      let requestIndex = 0;
      const picker = createPicker(() => requests[requestIndex++].promise);
      picker.document.activeElement = picker.control("submitted-control");

      const older = picker.submit();
      picker.control("pending-field").focus();
      const newer = picker.submit();
      requests[1].resolve(
        response(
          "Latest view",
          '<input id="pending-field">',
          "Latest response announced.",
        ),
      );
      await newer;

      requests[0].resolve(
        response(
          "Stale view",
          '<input id="submitted-control">',
          "Stale response announced.",
        ),
      );
      await older;

      assert.equal(picker.document.title, "Latest view");
      assert.equal(picker.heading.textContent, "Latest view");
      assert.equal(picker.main.innerHTML, '<input id="pending-field">');
      assert.equal(
        picker.announcement.textContent,
        "Latest response announced.",
      );
      assert.equal(picker.document.activeElement.id, "pending-field");
      assert.deepEqual(picker.focusCalls, ["pending-field", "pending-field"]);
    },
  );
});
