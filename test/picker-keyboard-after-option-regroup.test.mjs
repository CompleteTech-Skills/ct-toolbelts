import assert from "node:assert/strict";
import test from "node:test";
import {
  PICKER_SCRIPT,
  actionForm,
  el,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function decodeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#13;", "\r")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseAttr(source, name) {
  const match = source.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? decodeHtml(match[1]) : null;
}

function hasBoolAttr(source, name) {
  return new RegExp(`(?:^|\\s)${name}(?=[\\s>/=]|$)`).test(source);
}

function regroupUpdate({
  title,
  announcement,
  options,
  action = "filter-group",
  group = "shared",
  selectId = "regroup-select",
  selectName = "choice",
  disabled = false,
}) {
  const selectAttrs = {
    id: selectId,
    name: selectName,
    ...(disabled ? { disabled: true } : {}),
  };
  const optionNodes = options.map((option) =>
    el(
      "option",
      {
        value: option.value,
        ...(option.selected ? { selected: true } : {}),
        ...(option.disabled ? { disabled: true } : {}),
      },
      option.label,
    ),
  );
  return renderUpdate({
    title,
    announcement,
    body: [
      actionForm(
        action,
        { group },
        el("label", { for: selectId }, "Group choice"),
        el("select", selectAttrs, ...optionNodes),
        el("button", { type: "submit", id: "apply-btn" }, "Apply"),
      ),
    ],
  });
}

function createSelectDomFixture(initialUpdate) {
  const focusCalls = [];
  const announcements = [];
  const requests = [];
  const controls = new Map();
  let currentForm = null;

  class ElementDouble {
    constructor({
      id = "",
      tagName = "DIV",
      type = "",
      name = "",
      value = "",
      disabled = false,
      form = null,
    } = {}) {
      this.id = id;
      this.tagName = tagName;
      this.type = type;
      this.name = name;
      this.value = value;
      this.disabled = disabled;
      this.hidden = false;
      this.isConnected = true;
      this.form = form;
      this.textContent = "";
      this.dir = "";
    }

    hasAttribute(name) {
      return name === "disabled" && this.disabled;
    }

    getAttribute() {
      return null;
    }

    matches(selector) {
      return selector === ":disabled" && this.disabled;
    }

    closest(selector) {
      return selector === "form" ? this.form : null;
    }

    focus() {
      focusCalls.push(this.id || "heading");
      document.activeElement = this;
    }
  }

  class SelectDouble extends ElementDouble {
    constructor({ id, name, disabled, form, options }) {
      super({
        id,
        tagName: "SELECT",
        type: "select-one",
        name,
        disabled,
        form,
      });
      this.options = options;
      const selected =
        options.find((opt) => opt.selected && !opt.disabled) ??
        options.find((opt) => !opt.disabled) ??
        null;
      this._value = selected ? selected.value : "";
      for (const opt of this.options) {
        opt.selected = opt === selected;
      }
    }

    get value() {
      return this._value;
    }

    set value(next) {
      if (!this.options) {
        this._value = next;
        return;
      }
      const target = this.options.find(
        (opt) => opt.value === next && !opt.disabled,
      );
      if (!target) {
        this._value = "";
        for (const opt of this.options) opt.selected = false;
        return;
      }
      this._value = target.value;
      for (const opt of this.options) opt.selected = opt === target;
    }
  }

  class FormDouble extends ElementDouble {
    constructor(hiddenInputs = []) {
      super({ tagName: "FORM" });
      this.hiddenInputs = hiddenInputs;
      this.elements = [];
    }

    querySelector(selector) {
      if (selector === 'input[name="action"]') {
        return (
          this.hiddenInputs.find((input) => input.name === "action") ?? null
        );
      }
      return null;
    }

    querySelectorAll(selector) {
      if (selector === 'input[type="hidden"][name]') {
        return this.hiddenInputs;
      }
      return [];
    }
  }

  class FormDataDouble {
    constructor(form) {
      this.entries = [];
      for (const hidden of form.hiddenInputs) {
        this.entries.push([hidden.name, hidden.value]);
      }
      for (const control of form.elements) {
        if (control.disabled || !control.name) continue;
        if (control.tagName === "SELECT") {
          if (control.value !== "") {
            this.entries.push([control.name, control.value]);
          }
        }
      }
    }

    [Symbol.iterator]() {
      return this.entries[Symbol.iterator]();
    }
  }

  const heading = new ElementDouble({ id: "page-heading", tagName: "H1" });
  heading.textContent = initialUpdate.title;

  const announcement = {
    _textContent: initialUpdate.announcement ?? "",
    dir: "",
    set textContent(value) {
      this._textContent = value;
      announcements.push(value);
    },
    get textContent() {
      return this._textContent;
    },
  };

  function mountHtml(html) {
    for (const control of controls.values()) {
      control.isConnected = false;
    }
    controls.clear();
    document.activeElement = null;

    const formMatch = html.match(/<form\b[^>]*>([\s\S]*?)<\/form>/);
    const formInner = formMatch ? formMatch[1] : "";
    const hiddenInputs = [];
    for (const match of formInner.matchAll(/<input\b([^>]*)>/g)) {
      const attrs = match[1];
      if (parseAttr(attrs, "type") === "hidden") {
        const name = parseAttr(attrs, "name");
        const value = parseAttr(attrs, "value") ?? "";
        if (name !== null) hiddenInputs.push({ name, value });
      }
    }

    const form = new FormDouble(hiddenInputs);
    currentForm = form;

    for (const match of formInner.matchAll(
      /<select\b([^>]*)>([\s\S]*?)<\/select>/g,
    )) {
      const attrs = match[1];
      const optionsHtml = match[2];
      const options = [];
      for (const optMatch of optionsHtml.matchAll(
        /<option\b([^>]*)>([\s\S]*?)<\/option>/g,
      )) {
        const optAttrs = optMatch[1];
        options.push({
          value: parseAttr(optAttrs, "value") ?? "",
          label: decodeHtml(optMatch[2]),
          selected: hasBoolAttr(optAttrs, "selected"),
          disabled: hasBoolAttr(optAttrs, "disabled"),
        });
      }
      const select = new SelectDouble({
        id: parseAttr(attrs, "id") ?? "",
        name: parseAttr(attrs, "name") ?? "",
        disabled: hasBoolAttr(attrs, "disabled"),
        form,
        options,
      });
      form.elements.push(select);
      if (select.id) controls.set(select.id, select);
    }

    for (const match of formInner.matchAll(
      /<button\b([^>]*)>([\s\S]*?)<\/button>/g,
    )) {
      const attrs = match[1];
      const button = new ElementDouble({
        id: parseAttr(attrs, "id") ?? "",
        tagName: "BUTTON",
        type: parseAttr(attrs, "type") ?? "submit",
        name: parseAttr(attrs, "name") ?? "",
        value: parseAttr(attrs, "value") ?? "",
        disabled: hasBoolAttr(attrs, "disabled"),
        form,
      });
      form.elements.push(button);
      if (button.id) controls.set(button.id, button);
    }
  }

  const main = {
    _innerHTML: "",
    set innerHTML(html) {
      this._innerHTML = html;
      mountHtml(html);
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };

  let submitListener = null;
  const document = {
    defaultView: globalThis,
    title: initialUpdate.title,
    activeElement: null,
    addEventListener(type, listener) {
      if (type === "submit") submitListener = listener;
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
  function fetchDouble(url, init) {
    const bodyParams = new URLSearchParams(init?.body ?? "");
    const deferred = Promise.withResolvers();
    const record = {
      url,
      params: Object.fromEntries(bodyParams.entries()),
      hasParam: (key) => bodyParams.has(key),
      deferred,
    };
    requests.push(record);
    pending.push(record);
    return deferred.promise;
  }

  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, FormDouble, ElementDouble, FormDataDouble, fetchDouble);

  assert.equal(typeof submitListener, "function");
  main.innerHTML = initialUpdate.main;

  function control(id) {
    const found = controls.get(id);
    assert.ok(found, `missing control ${id}`);
    return found;
  }

  function submitByKeyboard(focusedId = "regroup-select") {
    const targetControl = controls.get(focusedId);
    if (targetControl) {
      document.activeElement = targetControl;
    }
    const done = submitListener({
      target: currentForm,
      submitter: null,
      preventDefault() {},
    });
    const request = pending.shift();
    assert.ok(request, "expected fetch request");
    return {
      params: request.params,
      hasParam: request.hasParam,
      succeed(update) {
        request.deferred.resolve({
          ok: true,
          json: async () => update,
        });
        return done;
      },
    };
  }

  return {
    document,
    heading,
    main,
    announcement,
    announcements,
    focusCalls,
    requests,
    control,
    submitByKeyboard,
  };
}

test("keyboard focus restoration across reordered options, unavailable previous option, and disabled select", async () => {
  const initial = regroupUpdate({
    title: "Group options",
    announcement: null,
    options: [
      { value: "alpha-v1", label: "Shared label" },
      { value: "beta-v1", label: "Beta" },
      { value: "alpha-v2", label: "Shared label", selected: true },
    ],
  });
  const dom = createSelectDomFixture(initial);
  const initialSelect = dom.control("regroup-select");
  assert.equal(initialSelect.value, "alpha-v2");

  // 1. Submit by keyboard, then replace view with reordered options.
  const firstSubmit = dom.submitByKeyboard("regroup-select");
  assert.deepEqual(firstSubmit.params, {
    action: "filter-group",
    group: "shared",
    choice: "alpha-v2",
  });

  const reordered = regroupUpdate({
    title: "Group options — reordered",
    announcement: "Options reordered. Selection kept.",
    options: [
      { value: "alpha-v2", label: "Shared label", selected: true },
      { value: "gamma-v1", label: "Gamma" },
      { value: "alpha-v1", label: "Shared label" },
      { value: "beta-v1", label: "Beta" },
    ],
  });
  await firstSubmit.succeed(reordered);

  const reorderedSelect = dom.control("regroup-select");
  assert.notEqual(reorderedSelect, initialSelect);
  assert.equal(initialSelect.isConnected, false);
  assert.equal(dom.document.activeElement, reorderedSelect);
  assert.deepEqual(dom.focusCalls, ["regroup-select"]);
  assert.equal(reorderedSelect.value, "alpha-v2");
  assert.deepEqual(dom.announcements, ["Options reordered. Selection kept."]);

  // 2. Submit again and verify the distinct value of the duplicated visible label is sent.
  //    Replace view with the previous option unavailable.
  const secondSubmit = dom.submitByKeyboard("regroup-select");
  assert.deepEqual(secondSubmit.params, {
    action: "filter-group",
    group: "shared",
    choice: "alpha-v2",
  });

  const unavailablePrevious = regroupUpdate({
    title: "Group options — updated",
    announcement: "Previous option unavailable. Showing current options.",
    options: [
      { value: "alpha-v1", label: "Shared label", selected: true },
      { value: "beta-v1", label: "Beta" },
      { value: "alpha-v3", label: "Shared label" },
    ],
  });
  await secondSubmit.succeed(unavailablePrevious);

  const updatedSelect = dom.control("regroup-select");
  assert.equal(dom.document.activeElement, updatedSelect);
  assert.deepEqual(dom.focusCalls, ["regroup-select", "regroup-select"]);
  assert.equal(
    updatedSelect.options.some((opt) => opt.value === "alpha-v2"),
    false,
  );
  assert.equal(updatedSelect.value, "alpha-v1");
  assert.deepEqual(dom.announcements, [
    "Options reordered. Selection kept.",
    "Previous option unavailable. Showing current options.",
  ]);

  // Select the other duplicated-label option and verify the next submission uses its distinct value.
  updatedSelect.value = "alpha-v3";
  assert.equal(updatedSelect.value, "alpha-v3");
  const thirdSubmit = dom.submitByKeyboard("regroup-select");
  assert.deepEqual(thirdSubmit.params, {
    action: "filter-group",
    group: "shared",
    choice: "alpha-v3",
  });

  // 3. Replace view with a disabled select: focus falls back to heading.
  const disabledView = regroupUpdate({
    title: "Group options — locked",
    announcement: "Selection is now disabled.",
    disabled: true,
    options: [
      { value: "alpha-v1", label: "Shared label" },
      { value: "alpha-v3", label: "Shared label", selected: true },
    ],
  });
  await thirdSubmit.succeed(disabledView);

  const disabledSelect = dom.control("regroup-select");
  assert.equal(disabledSelect.disabled, true);
  assert.equal(dom.document.activeElement, dom.heading);
  assert.deepEqual(dom.focusCalls, [
    "regroup-select",
    "regroup-select",
    "page-heading",
  ]);
  assert.deepEqual(dom.announcements, [
    "Options reordered. Selection kept.",
    "Previous option unavailable. Showing current options.",
    "Selection is now disabled.",
  ]);

  // Next submit from the form omits the disabled select value.
  const fourthSubmit = dom.submitByKeyboard("page-heading");
  assert.equal(fourthSubmit.hasParam("choice"), false);
  assert.deepEqual(fourthSubmit.params, {
    action: "filter-group",
    group: "shared",
  });
  await fourthSubmit.succeed(
    regroupUpdate({
      title: "Group options — locked",
      announcement: "No editable choice submitted.",
      disabled: true,
      options: [{ value: "alpha-v3", label: "Shared label", selected: true }],
    }),
  );
  assert.equal(dom.document.activeElement, dom.heading);
  assert.deepEqual(dom.announcements.at(-1), "No editable choice submitted.");
});

test("late response from an earlier submission cannot overwrite focus, current option, or latest announcement", async () => {
  const initial = regroupUpdate({
    title: "Group options",
    announcement: null,
    options: [
      { value: "alpha-v1", label: "Shared label", selected: true },
      { value: "alpha-v2", label: "Shared label" },
    ],
  });
  const dom = createSelectDomFixture(initial);
  const select = dom.control("regroup-select");

  // Earlier keyboard submission with first duplicate-label value.
  const older = dom.submitByKeyboard("regroup-select");
  assert.equal(older.params.choice, "alpha-v1");

  // Switch to the second duplicate-label value and submit again before the first resolves.
  select.value = "alpha-v2";
  const newer = dom.submitByKeyboard("regroup-select");
  assert.equal(newer.params.choice, "alpha-v2");

  const newerView = regroupUpdate({
    title: "Group options — latest",
    announcement: "Latest result ready.",
    options: [
      { value: "alpha-v2", label: "Shared label", selected: true },
      { value: "alpha-v1", label: "Shared label" },
    ],
  });
  await newer.succeed(newerView);

  const currentSelect = dom.control("regroup-select");
  assert.equal(dom.document.activeElement, currentSelect);
  assert.equal(currentSelect.value, "alpha-v2");
  assert.deepEqual(dom.focusCalls, ["regroup-select"]);
  assert.deepEqual(dom.announcements, ["Latest result ready."]);

  // Earlier response arrives late with stale options and stale announcement.
  const staleView = regroupUpdate({
    title: "Group options — stale",
    announcement: "Stale result.",
    options: [{ value: "stale-v9", label: "Shared label", selected: true }],
  });
  await older.succeed(staleView);

  assert.equal(dom.document.title, "Group options — latest");
  assert.equal(dom.heading.textContent, "Group options — latest");
  assert.equal(dom.main.innerHTML, newerView.main);
  assert.equal(dom.document.activeElement, currentSelect);
  assert.equal(currentSelect.value, "alpha-v2");
  assert.deepEqual(dom.focusCalls, ["regroup-select"]);
  assert.deepEqual(dom.announcements, ["Latest result ready."]);

  // Next submission reflects the current selection, not the discarded stale option.
  const next = dom.submitByKeyboard("regroup-select");
  assert.deepEqual(next.params, {
    action: "filter-group",
    group: "shared",
    choice: "alpha-v2",
  });
  await next.succeed(
    regroupUpdate({
      title: "Group options — confirmed",
      announcement: "Confirmed alpha-v2.",
      options: [{ value: "alpha-v2", label: "Shared label", selected: true }],
    }),
  );
  assert.deepEqual(dom.announcements, [
    "Latest result ready.",
    "Confirmed alpha-v2.",
  ]);
});
