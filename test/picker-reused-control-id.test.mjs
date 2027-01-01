import test from "node:test";
import assert from "node:assert/strict";
import { PICKER_SCRIPT } from "../packages/picker/src/picker-view.ts";

function createFixture(fetchImpl) {
  const focusCalls = [];
  class Element {
    constructor({
      id = "",
      tagName = "INPUT",
      type = "text",
      name = "",
      value = "",
      disabled = false,
      form = null,
    } = {}) {
      Object.assign(this, {
        id,
        tagName,
        type,
        name,
        value,
        disabled,
        form,
        hidden: false,
        isConnected: true,
      });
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
  class Form extends Element {
    constructor(action = "", targets = {}) {
      super({ tagName: "FORM" });
      this.actionValue = action;
      this.targets = Object.entries(targets).map(([name, value]) => ({
        name,
        value,
      }));
      this.elements = [];
    }
    querySelector(selector) {
      return selector === 'input[name="action"]'
        ? { value: this.actionValue }
        : null;
    }
    querySelectorAll(selector) {
      return selector === 'input[type="hidden"][name]'
        ? [{ name: "action", value: this.actionValue }, ...this.targets]
        : [];
    }
  }
  class FormDataDouble {
    constructor() {}
  }

  const heading = new Element({ id: "heading", tagName: "H1" });
  const main = { innerHTML: "initial" };
  const announcement = { textContent: "" };
  let controls = {};
  const document = {
    title: "Initial",
    activeElement: null,
    addEventListener(type, listener) {
      if (type === "submit") this.submitListener = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return controls[id] ?? null;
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
  )(document, Form, Element, FormDataDouble, fetchImpl);

  return {
    Element,
    Form,
    document,
    heading,
    main,
    announcement,
    focusCalls,
    setControls(next) {
      controls = next;
    },
    submit(form = new Form()) {
      return document.submitListener({
        target: form,
        submitter: null,
        preventDefault() {},
      });
    },
  };
}

function response(main, announcement = "Updated.", title = "Updated") {
  return { ok: true, json: async () => ({ title, main, announcement }) };
}

test("a reused button id with a different value falls back to the heading", async () => {
  let fixture;
  fixture = createFixture(async () => {
    fixture.setControls({
      save: new fixture.Element({
        id: "save",
        tagName: "BUTTON",
        type: "submit",
        name: "intent",
        value: "delete",
      }),
    });
    return response(
      '<button id="save" name="intent" value="delete">Delete</button>',
    );
  });
  fixture.document.activeElement = new fixture.Element({
    id: "save",
    tagName: "BUTTON",
    type: "submit",
    name: "intent",
    value: "save",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["heading"]);
  assert.equal(fixture.announcement.textContent, "Updated.");
});

test("a text field replaced by a button with the same id falls back to the heading", async () => {
  let fixture;
  fixture = createFixture(async () => {
    fixture.setControls({
      query: new fixture.Element({
        id: "query",
        tagName: "BUTTON",
        type: "submit",
        name: "intent",
        value: "delete",
      }),
    });
    return response(
      '<button id="query" name="intent" value="delete">Delete</button>',
    );
  });
  fixture.document.activeElement = new fixture.Element({
    id: "query",
    value: "typed",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["heading"]);
});

test("a reused id in a different action form falls back to the heading", async () => {
  let fixture;
  fixture = createFixture(async () => {
    const form = new fixture.Form("remove-item");
    fixture.setControls({
      control: new fixture.Element({
        id: "control",
        tagName: "BUTTON",
        type: "submit",
        name: "confirm",
        value: "yes",
        form,
      }),
    });
    return response(
      '<button id="control" name="confirm" value="yes">Remove</button>',
    );
  });
  const oldForm = new fixture.Form("save-item");
  fixture.document.activeElement = new fixture.Element({
    id: "control",
    tagName: "BUTTON",
    type: "submit",
    name: "confirm",
    value: "yes",
    form: oldForm,
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["heading"]);
});

test("a reused id with a different hidden action target falls back to the heading", async () => {
  let fixture;
  fixture = createFixture(async () => {
    const form = new fixture.Form("view-belt", { belt: "belt-b" });
    fixture.setControls({
      "view-belt-0": new fixture.Element({
        id: "view-belt-0",
        tagName: "BUTTON",
        type: "submit",
        form,
      }),
    });
    return response(
      '<form><input type="hidden" name="action" value="view-belt"><input type="hidden" name="belt" value="belt-b"><button id="view-belt-0">View belt: B</button></form>',
    );
  });
  const oldForm = new fixture.Form("view-belt", { belt: "belt-a" });
  fixture.document.activeElement = new fixture.Element({
    id: "view-belt-0",
    tagName: "BUTTON",
    type: "submit",
    form: oldForm,
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["heading"]);
});

test("a page button keeps focus when its hidden offset changes", async () => {
  let fixture;
  fixture = createFixture(async () => {
    const form = new fixture.Form("filtered-results", { offset: "50" });
    fixture.setControls({
      "page-next": new fixture.Element({
        id: "page-next",
        tagName: "BUTTON",
        type: "submit",
        name: "direction",
        value: "next",
        form,
      }),
    });
    return response(
      '<form><input type="hidden" name="action" value="filtered-results"><input type="hidden" name="offset" value="50"><button id="page-next" name="direction" value="next">Next page</button></form>',
    );
  });
  const oldForm = new fixture.Form("filtered-results", { offset: "25" });
  fixture.document.activeElement = new fixture.Element({
    id: "page-next",
    tagName: "BUTTON",
    type: "submit",
    name: "direction",
    value: "next",
    form: oldForm,
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement.id, "page-next");
  assert.deepEqual(fixture.focusCalls, ["page-next"]);
});

test("a typed text field stays focused when its value changes and a replacement is enabled", async () => {
  let fixture;
  fixture = createFixture(async () => {
    fixture.setControls({
      query: new fixture.Element({ id: "query", value: "server-normalized" }),
    });
    return response('<input id="query" type="text" value="server-normalized">');
  });
  fixture.document.activeElement = new fixture.Element({
    id: "query",
    value: "typed locally",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement.id, "query");
  assert.deepEqual(fixture.focusCalls, ["query"]);
});

test("a disabled replacement uses the heading fallback", async () => {
  let fixture;
  fixture = createFixture(async () => {
    fixture.setControls({
      query: new fixture.Element({ id: "query", disabled: true }),
    });
    return response('<input id="query" type="text" disabled>');
  });
  fixture.document.activeElement = new fixture.Element({ id: "query" });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["heading"]);
});

test("out-of-order responses keep the latest view, focus, and announcement", async () => {
  const pending = [];
  let fixture;
  fixture = createFixture(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  fixture.document.activeElement = new fixture.Element({ id: "query" });

  const older = fixture.submit();
  const newer = fixture.submit();
  fixture.setControls({ query: new fixture.Element({ id: "query" }) });
  pending[1](
    response(
      '<input id="query" type="text" value="latest">',
      "Latest.",
      "Latest",
    ),
  );
  await newer;
  pending[0](response("<p>Stale</p>", "Stale.", "Stale"));
  await older;

  assert.equal(fixture.document.title, "Latest");
  assert.equal(
    fixture.main.innerHTML,
    '<input id="query" type="text" value="latest">',
  );
  assert.equal(fixture.announcement.textContent, "Latest.");
  assert.equal(fixture.document.activeElement.id, "query");
  assert.deepEqual(fixture.focusCalls, ["query"]);
});

test("a failed request preserves focus and reports the failure", async () => {
  const fixture = createFixture(async () => ({
    ok: false,
    json: async () => ({}),
  }));
  const active = new fixture.Element({ id: "query" });
  fixture.document.activeElement = active;

  await fixture.submit();

  assert.equal(fixture.document.activeElement, active);
  assert.deepEqual(fixture.focusCalls, []);
  assert.equal(
    fixture.announcement.textContent,
    "The request failed. Reopen the picker from the agent.",
  );
});
