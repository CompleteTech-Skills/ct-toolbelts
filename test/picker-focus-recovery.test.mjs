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
  class FakeHTMLElement {
    constructor(props = {}) {
      this.id = props.id ?? "";
      this.disabled = Boolean(props.disabled);
      this.hidden = Boolean(props.hidden);
      this.isConnected = props.isConnected ?? true;
      this.attributes = new Map(Object.entries(props.attributes ?? {}));
      this._matchesDisabled = Boolean(props.matchesDisabled);
      this._ancestorHidden = Boolean(props.ancestorHidden);
      this._onFocus = props.onFocus ?? null;
      this.focused = false;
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
      this.focused = true;
      document.activeElement = this;
    }
  }
  class FakeHTMLFormElement extends FakeHTMLElement {}
  class FakeFormData {
    constructor() {}
  }

  const heading = new FakeHTMLElement({ id: "page-heading" });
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
    document,
    heading,
    main,
    announcement,
    focusCalls,
    setElements,
    submit,
  };
}

test("restores focus to a usable surviving text field after redraw", async () => {
  let fixture;
  const fetchImpl = async () => {
    const surviving = new fixture.FakeHTMLElement({ id: "filter-query" });
    fixture.setElements({ "filter-query": surviving });
    return {
      ok: true,
      json: async () => ({
        title: "Search belts",
        main: '<input id="filter-query" type="text">',
        announcement: "2 results found; 0 items skipped.",
      }),
    };
  };
  fixture = createDomFixture({ fetchImpl });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement.id, "filter-query");
  assert.deepEqual(fixture.focusCalls, ["filter-query"]);
  assert.equal(fixture.heading.focused, false);
  assert.equal(
    fixture.announcement.textContent,
    "2 results found; 0 items skipped.",
  );
});

test("falls back to the page heading when the replacement submit button is disabled", async () => {
  let fixture;
  const fetchImpl = async () => {
    const disabledButton = new fixture.FakeHTMLElement({
      id: "save-btn",
      disabled: true,
      attributes: { disabled: "" },
    });
    fixture.setElements({ "save-btn": disabledButton });
    return {
      ok: true,
      json: async () => ({
        title: "Approve belt",
        main: '<button id="save-btn" disabled>Save</button>',
        announcement: "Belt saved.",
      }),
    };
  };
  fixture = createDomFixture({ fetchImpl });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "save-btn",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["page-heading"]);
  assert.equal(fixture.heading.focused, true);
  assert.equal(fixture.announcement.textContent, "Belt saved.");
});

test("falls back to the page heading when the focused filter control disappears", async () => {
  let fixture;
  const fetchImpl = async () => {
    fixture.setElements({});
    return {
      ok: true,
      json: async () => ({
        title: "Search belts",
        main: "<p>No filters active</p>",
        announcement: "1 result found; 0 items skipped.",
      }),
    };
  };
  fixture = createDomFixture({ fetchImpl });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "category-filter",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["page-heading"]);
  assert.equal(
    fixture.announcement.textContent,
    "1 result found; 0 items skipped.",
  );
});

test("falls back to the page heading when replacement focus throws without overwriting the announcement", async () => {
  let fixture;
  const fetchImpl = async () => {
    const throwingControl = new fixture.FakeHTMLElement({
      id: "filter-query",
      onFocus() {
        throw new Error("cannot focus");
      },
    });
    fixture.setElements({ "filter-query": throwingControl });
    return {
      ok: true,
      json: async () => ({
        title: "Search belts",
        main: '<input id="filter-query">',
        announcement: "3 results found; 0 items skipped.",
      }),
    };
  };
  fixture = createDomFixture({ fetchImpl });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["filter-query", "page-heading"]);
  assert.equal(
    fixture.announcement.textContent,
    "3 results found; 0 items skipped.",
  );
});

test("falls back to the page heading when replacement focus silently fails or control is hidden", async () => {
  let fixture;
  const fetchImpl = async () => {
    const inertFocus = new fixture.FakeHTMLElement({
      id: "filter-query",
      onFocus() {
        // Simulates a browser refusing focus without throwing.
      },
    });
    fixture.setElements({ "filter-query": inertFocus });
    return {
      ok: true,
      json: async () => ({
        title: "Search belts",
        main: '<input id="filter-query">',
        announcement: "Updated.",
      }),
    };
  };
  fixture = createDomFixture({ fetchImpl });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
  });

  await fixture.submit();

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["filter-query", "page-heading"]);
  assert.equal(fixture.announcement.textContent, "Updated.");

  let hiddenFixture;
  hiddenFixture = createDomFixture({
    fetchImpl: async () => {
      hiddenFixture.setElements({
        "filter-query": new hiddenFixture.FakeHTMLElement({
          id: "filter-query",
          attributes: { "aria-hidden": "true" },
        }),
      });
      return {
        ok: true,
        json: async () => ({
          title: "Search belts",
          main: '<input id="filter-query" aria-hidden="true">',
          announcement: "Hidden.",
        }),
      };
    },
  });
  hiddenFixture.document.activeElement = new hiddenFixture.FakeHTMLElement({
    id: "filter-query",
  });

  await hiddenFixture.submit();

  assert.equal(hiddenFixture.document.activeElement, hiddenFixture.heading);
  assert.deepEqual(hiddenFixture.focusCalls, ["page-heading"]);
});

test("keeps existing DOM and focus and announces error on rejected update", async () => {
  const fixture = createDomFixture({
    fetchImpl: async () => ({
      ok: false,
      json: async () => ({
        title: "Should not apply",
        main: "<p>Bad</p>",
        announcement: "Bad",
      }),
    }),
  });
  const active = new fixture.FakeHTMLElement({ id: "filter-query" });
  fixture.document.activeElement = active;

  await fixture.submit();

  assert.equal(fixture.document.title, "Search belts");
  assert.equal(fixture.main.innerHTML, "<p>Initial</p>");
  assert.equal(fixture.document.activeElement, active);
  assert.deepEqual(fixture.focusCalls, []);
  assert.equal(
    fixture.announcement.textContent,
    "The request failed. Reopen the picker from the agent.",
  );
});

test("ignores late response and preserves latest response focus and announcement", async () => {
  const pending = [];
  let fixture;
  fixture = createDomFixture({
    fetchImpl: () => new Promise((resolve) => pending.push(resolve)),
  });
  fixture.document.activeElement = new fixture.FakeHTMLElement({
    id: "filter-query",
  });

  const older = fixture.submit();
  const newer = fixture.submit();

  fixture.setElements({
    "filter-query": new fixture.FakeHTMLElement({ id: "filter-query" }),
  });
  pending[1]({
    ok: true,
    json: async () => ({
      title: "Newer view",
      main: '<input id="filter-query" value="new">',
      announcement: "Newer done.",
    }),
  });
  await newer;

  fixture.setElements({});
  pending[0]({
    ok: true,
    json: async () => ({
      title: "Older view",
      main: "<p>Old</p>",
      announcement: "Older done.",
    }),
  });
  await older;

  assert.equal(fixture.document.title, "Newer view");
  assert.equal(fixture.heading.textContent, "Newer view");
  assert.equal(fixture.main.innerHTML, '<input id="filter-query" value="new">');
  assert.equal(fixture.announcement.textContent, "Newer done.");
  assert.equal(fixture.document.activeElement.id, "filter-query");
  assert.deepEqual(fixture.focusCalls, ["filter-query"]);
});
