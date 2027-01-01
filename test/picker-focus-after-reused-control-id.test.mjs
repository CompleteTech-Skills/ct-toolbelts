import assert from "node:assert/strict";
import test from "node:test";
import {
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function decodeAttr(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseAttributes(source) {
  const attrs = new Map();
  for (const match of source.matchAll(
    /([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
  )) {
    const name = match[1].toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, decodeAttr(raw));
  }
  return attrs;
}

function createDomFixture({
  title = "Search skills, tools and belts",
  html,
  fetchImpl,
}) {
  const focusCalls = [];
  const announcements = [];

  class FakeHTMLElement {
    constructor(tagName, attrs = new Map(), parent = null) {
      this.tagName = tagName.toUpperCase();
      this.attributes = attrs;
      this.parentNode = parent;
      this.children = [];
      this.id = attrs.get("id") ?? "";
      this.name = attrs.get("name") ?? "";
      this.type = attrs.get("type") ?? "";
      this.value = attrs.get("value") ?? "";
      this.disabled = attrs.has("disabled");
      this.hidden = attrs.has("hidden");
      this.isConnected = true;
      this.focused = false;
    }

    hasAttribute(name) {
      return this.attributes.has(name.toLowerCase());
    }

    getAttribute(name) {
      const key = name.toLowerCase();
      return this.attributes.has(key) ? this.attributes.get(key) : null;
    }

    get form() {
      const formAttr = this.getAttribute("form");
      if (formAttr !== null && formAttr !== "") {
        return byId.get(formAttr) ?? null;
      }
      return this.closest("form");
    }

    matches(selector) {
      if (selector === ":disabled") {
        return this.disabled || this.hasAttribute("disabled");
      }
      return false;
    }

    closest(selector) {
      const lower = selector.toLowerCase();
      let current = this.parentNode;
      while (current) {
        if (lower === "form" && current.tagName === "FORM") return current;
        if (
          lower.includes("[hidden]") &&
          (current.hasAttribute?.("hidden") ||
            current.hasAttribute?.("inert") ||
            current.getAttribute?.("aria-hidden") === "true")
        ) {
          return current;
        }
        current = current.parentNode ?? null;
      }
      return null;
    }

    querySelectorAll(selector) {
      const tag = selector.toLowerCase();
      const found = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.tagName.toLowerCase() === tag) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }

    focus() {
      focusCalls.push(this.id || this.tagName.toLowerCase());
      this.focused = true;
      document.activeElement = this;
    }
  }

  class FakeHTMLFormElement extends FakeHTMLElement {
    constructor(attrs = new Map(), parent = null) {
      super("form", attrs, parent);
    }

    get elements() {
      return this.querySelectorAll("input").concat(
        this.querySelectorAll("button"),
        this.querySelectorAll("select"),
        this.querySelectorAll("textarea"),
      );
    }
  }

  class FakeFormData {
    constructor() {}
  }

  const voidTags = new Set(["input", "br", "hr"]);
  let byId = new Map();
  let root = null;

  function parseHtml(markup) {
    const nextById = new Map();
    const nextRoot = { tagName: "MAIN", children: [], parentNode: null };
    const stack = [nextRoot];
    const tokenPattern =
      /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*)>/g;

    for (const match of markup.matchAll(tokenPattern)) {
      if (match[0].startsWith("<!--")) continue;
      if (match[1]) {
        const closing = match[1].toUpperCase();
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName === closing) {
            stack.length = i;
            break;
          }
        }
        continue;
      }
      const tag = match[2].toLowerCase();
      const attrs = parseAttributes(match[3] ?? "");
      const parent = stack[stack.length - 1];
      const node =
        tag === "form"
          ? new FakeHTMLFormElement(attrs, parent)
          : new FakeHTMLElement(tag, attrs, parent);
      parent.children.push(node);
      if (node.id) nextById.set(node.id, node);
      if (!voidTags.has(tag)) stack.push(node);
    }

    return { root: nextRoot, byId: nextById };
  }

  const heading = new FakeHTMLElement(
    "h1",
    new Map([
      ["id", "page-heading"],
      ["tabindex", "-1"],
    ]),
  );
  heading.textContent = title;

  const announcement = {
    _text: "",
    dir: "auto",
    set textContent(value) {
      this._text = value;
      announcements.push(value);
    },
    get textContent() {
      return this._text;
    },
  };

  const main = {
    _html: "",
    set innerHTML(value) {
      for (const node of byId.values()) node.isConnected = false;
      this._html = value;
      const parsed = parseHtml(value);
      root = parsed.root;
      byId = parsed.byId;
      document.activeElement = null;
    },
    get innerHTML() {
      return this._html;
    },
  };

  const document = {
    title,
    activeElement: null,
    listener: null,
    addEventListener(type, listener) {
      if (type === "submit") this.listener = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return byId.get(id) ?? null;
    },
    querySelector(selector) {
      if (selector === "h1") return heading;
      return null;
    },
  };

  main.innerHTML = html;

  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, FakeHTMLFormElement, FakeHTMLElement, FakeFormData, fetchImpl);

  const submit = (form, submitter = null) =>
    document.listener({
      target: form ?? new FakeHTMLFormElement(),
      preventDefault() {},
      submitter,
    });

  return {
    document,
    heading,
    main,
    announcement,
    announcements,
    focusCalls,
    get root() {
      return root;
    },
    control(id) {
      const node = byId.get(id);
      assert.ok(node, `expected element #${id}`);
      return node;
    },
    submit,
  };
}

function makeResultsUpdate(rows, text = "lint") {
  return renderUpdate(
    searchView({
      state: "results",
      text,
      rows,
      skipped: [],
    }),
  );
}

const skillAlpha = (scoreValue) => ({
  id: "skill-alpha",
  kind: "skill",
  name: "Alpha skill",
  provider: "Example",
  sources: ["local"],
  trust: "local",
  scores: [{ source: "local", label: "Rating", value: scoreValue, max: 5 }],
});

const skillBeta = (scoreValue) => ({
  id: "skill-beta",
  kind: "skill",
  name: "Beta skill",
  provider: "Example",
  sources: ["local"],
  trust: "local",
  scores: [{ source: "local", label: "Rating", value: scoreValue, max: 5 }],
});

const beltOne = (scoreValue) => ({
  id: "belt-one",
  kind: "belt",
  name: "One belt",
  provider: "Example",
  sources: ["local"],
  trust: "local",
  scores: [{ source: "local", label: "Rating", value: scoreValue, max: 5 }],
});

const beltTwo = (scoreValue) => ({
  id: "belt-two",
  kind: "belt",
  name: "Two belt",
  provider: "Example",
  sources: ["local"],
  trust: "local",
  scores: [{ source: "local", label: "Rating", value: scoreValue, max: 5 }],
});

test("falls back to heading when reordered results reuse checkbox ID for a different item", async () => {
  const initial = makeResultsUpdate([skillAlpha(4), skillBeta(3)]);
  const reordered = makeResultsUpdate([skillBeta(5), skillAlpha(4)]);

  const fixture = createDomFixture({
    title: initial.title,
    html: initial.main,
    fetchImpl: async () => ({
      ok: true,
      json: async () => reordered,
    }),
  });

  const beforeControl = fixture.control("result-item-0");
  assert.equal(beforeControl.getAttribute("value"), "skill-alpha");
  fixture.document.activeElement = beforeControl;

  await fixture.submit(beforeControl.form, beforeControl);

  assert.equal(
    fixture.control("result-item-0").getAttribute("value"),
    "skill-beta",
  );
  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["page-heading"]);
  assert.deepEqual(fixture.announcements, [reordered.announcement]);
});

test("falls back to heading when reordered results reuse view-belt button ID for a different belt", async () => {
  const initial = makeResultsUpdate([beltOne(4), beltTwo(3)]);
  const reordered = makeResultsUpdate([beltTwo(5), beltOne(4)]);

  const fixture = createDomFixture({
    title: initial.title,
    html: initial.main,
    fetchImpl: async () => ({
      ok: true,
      json: async () => reordered,
    }),
  });

  const beforeButton = fixture.control("view-belt-0");
  fixture.document.activeElement = beforeButton;

  await fixture.submit(beforeButton.form, beforeButton);

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["page-heading"]);
  assert.deepEqual(fixture.announcements, [reordered.announcement]);
});

test("preserves focus on equivalent controls when only score text changes", async (t) => {
  await t.test(
    "checkbox result control keeps focus when score changes",
    async () => {
      const initial = makeResultsUpdate([skillAlpha(3.2)]);
      const refreshed = makeResultsUpdate([skillAlpha(4.9)]);

      const fixture = createDomFixture({
        title: initial.title,
        html: initial.main,
        fetchImpl: async () => ({
          ok: true,
          json: async () => refreshed,
        }),
      });

      const beforeControl = fixture.control("result-item-0");
      fixture.document.activeElement = beforeControl;

      await fixture.submit(beforeControl.form, beforeControl);

      assert.equal(fixture.document.activeElement.id, "result-item-0");
      assert.equal(
        fixture.document.activeElement.getAttribute("value"),
        "skill-alpha",
      );
      assert.deepEqual(fixture.focusCalls, ["result-item-0"]);
      assert.deepEqual(fixture.announcements, [refreshed.announcement]);
    },
  );

  await t.test("view-belt button keeps focus when score changes", async () => {
    const initial = makeResultsUpdate([beltOne(2.5)]);
    const refreshed = makeResultsUpdate([beltOne(4.7)]);

    const fixture = createDomFixture({
      title: initial.title,
      html: initial.main,
      fetchImpl: async () => ({
        ok: true,
        json: async () => refreshed,
      }),
    });

    const beforeButton = fixture.control("view-belt-0");
    fixture.document.activeElement = beforeButton;

    await fixture.submit(beforeButton.form, beforeButton);

    assert.equal(fixture.document.activeElement.id, "view-belt-0");
    assert.deepEqual(fixture.focusCalls, ["view-belt-0"]);
    assert.deepEqual(fixture.announcements, [refreshed.announcement]);
  });
});

test("falls back to heading when a submitter button reuses its ID with a changed value", async () => {
  const initialHtml =
    '<form id="row-form" method="post" action="/action"><input type="hidden" name="action" value="item-op"><button id="row-action-0" type="submit" name="item" value="skill-alpha">Inspect</button></form>';
  const updatedHtml =
    '<form id="row-form" method="post" action="/action"><input type="hidden" name="action" value="item-op"><button id="row-action-0" type="submit" name="item" value="skill-beta">Inspect</button></form>';

  const fixture = createDomFixture({
    title: "Inspect",
    html: initialHtml,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        title: "Inspect",
        main: updatedHtml,
        announcement: "Updated list.",
      }),
    }),
  });

  const button = fixture.control("row-action-0");
  fixture.document.activeElement = button;

  await fixture.submit(button.form, button);

  assert.equal(fixture.document.activeElement, fixture.heading);
  assert.deepEqual(fixture.focusCalls, ["page-heading"]);
  assert.deepEqual(fixture.announcements, ["Updated list."]);
});

test("handles externally associated button focus recovery by checking its form and action", async (t) => {
  await t.test(
    "restores focus when externally associated button keeps the same form, action, and value",
    async () => {
      const initialHtml =
        '<form id="pick-items-form" method="post" action="/action"><input type="hidden" name="action" value="pick-items"></form>' +
        '<p id="score-0">Score: 3 / 5</p>' +
        '<button id="ext-submit" type="submit" form="pick-items-form" name="item" value="skill-alpha" aria-describedby="score-0">Pick Alpha</button>';
      const updatedHtml =
        '<form id="pick-items-form" method="post" action="/action"><input type="hidden" name="action" value="pick-items"></form>' +
        '<p id="score-0">Score: 5 / 5</p>' +
        '<button id="ext-submit" type="submit" form="pick-items-form" name="item" value="skill-alpha" aria-describedby="score-0">Pick Alpha</button>';

      const fixture = createDomFixture({
        title: "Results",
        html: initialHtml,
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            title: "Results",
            main: updatedHtml,
            announcement: "Scores refreshed.",
          }),
        }),
      });

      const button = fixture.control("ext-submit");
      fixture.document.activeElement = button;

      await fixture.submit(button.form, button);

      assert.equal(fixture.document.activeElement.id, "ext-submit");
      assert.deepEqual(fixture.focusCalls, ["ext-submit"]);
      assert.deepEqual(fixture.announcements, ["Scores refreshed."]);
    },
  );

  await t.test(
    "falls back to heading when externally associated form action changes",
    async () => {
      const initialHtml =
        '<form id="pick-items-form" method="post" action="/action"><input type="hidden" name="action" value="pick-items"></form>' +
        '<button id="ext-submit" type="submit" form="pick-items-form" name="item" value="skill-alpha">Pick</button>';
      const updatedHtml =
        '<form id="pick-items-form" method="post" action="/action"><input type="hidden" name="action" value="remove-items"></form>' +
        '<button id="ext-submit" type="submit" form="pick-items-form" name="item" value="skill-alpha">Remove</button>';

      const fixture = createDomFixture({
        title: "Results",
        html: initialHtml,
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            title: "Results",
            main: updatedHtml,
            announcement: "Action changed.",
          }),
        }),
      });

      const button = fixture.control("ext-submit");
      fixture.document.activeElement = button;

      await fixture.submit(button.form, button);

      assert.equal(fixture.document.activeElement, fixture.heading);
      assert.deepEqual(fixture.focusCalls, ["page-heading"]);
      assert.deepEqual(fixture.announcements, ["Action changed."]);
    },
  );

  await t.test(
    "falls back to heading when button form attribute switches to a different form",
    async () => {
      const initialHtml =
        '<form id="form-a" method="post" action="/action"><input type="hidden" name="action" value="pick-items"></form>' +
        '<button id="ext-submit" type="submit" form="form-a" name="item" value="skill-alpha">Pick</button>';
      const updatedHtml =
        '<form id="form-b" method="post" action="/action"><input type="hidden" name="action" value="pick-items"></form>' +
        '<button id="ext-submit" type="submit" form="form-b" name="item" value="skill-alpha">Pick</button>';

      const fixture = createDomFixture({
        title: "Results",
        html: initialHtml,
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            title: "Results",
            main: updatedHtml,
            announcement: "Form changed.",
          }),
        }),
      });

      const button = fixture.control("ext-submit");
      fixture.document.activeElement = button;

      await fixture.submit(button.form, button);

      assert.equal(fixture.document.activeElement, fixture.heading);
      assert.deepEqual(fixture.focusCalls, ["page-heading"]);
      assert.deepEqual(fixture.announcements, ["Form changed."]);
    },
  );
});

test("ignores late response that reuses control ID for a different item and delivers current announcement once", async () => {
  const initial = makeResultsUpdate([skillAlpha(3), skillBeta(4)]);
  const newerUpdate = makeResultsUpdate([skillAlpha(5)], "alpha");
  const olderUpdate = makeResultsUpdate([skillBeta(2)], "beta");

  const pending = [];
  const fixture = createDomFixture({
    title: initial.title,
    html: initial.main,
    fetchImpl: () => new Promise((resolve) => pending.push(resolve)),
  });

  const beforeControl = fixture.control("result-item-0");
  fixture.document.activeElement = beforeControl;

  const older = fixture.submit(beforeControl.form, beforeControl);
  const newer = fixture.submit(beforeControl.form, beforeControl);

  pending[1]({
    ok: true,
    json: async () => newerUpdate,
  });
  await newer;

  pending[0]({
    ok: true,
    json: async () => olderUpdate,
  });
  await older;

  assert.equal(fixture.main.innerHTML, newerUpdate.main);
  assert.equal(fixture.document.activeElement.id, "result-item-0");
  assert.equal(
    fixture.document.activeElement.getAttribute("value"),
    "skill-alpha",
  );
  assert.deepEqual(fixture.focusCalls, ["result-item-0"]);
  assert.deepEqual(fixture.announcements, [newerUpdate.announcement]);
});

test("preserves focus on search input when only its value changes", async () => {
  const initial = makeResultsUpdate([skillAlpha(3)], "lin");
  const refreshed = makeResultsUpdate([skillAlpha(4)], "lint");

  const fixture = createDomFixture({
    title: initial.title,
    html: initial.main,
    fetchImpl: async () => ({
      ok: true,
      json: async () => refreshed,
    }),
  });

  const searchInput = fixture.control("search-text");
  fixture.document.activeElement = searchInput;

  await fixture.submit(searchInput.form, null);

  assert.equal(fixture.document.activeElement.id, "search-text");
  assert.deepEqual(fixture.focusCalls, ["search-text"]);
  assert.deepEqual(fixture.announcements, [refreshed.announcement]);
});
