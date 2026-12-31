import test from "node:test";
import assert from "node:assert/strict";
import {
  PICKER_SCRIPT,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

function decodeHtml(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function stripTags(value) {
  return decodeHtml(value.replace(/<[^>]+>/g, "")).trim();
}

function attrValue(tagHtml, name) {
  const match = tagHtml.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? decodeHtml(match[1]) : null;
}

function makeRow(id, name, provider, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources: ["skills.sh"],
    trust: "verified",
    scores: [{ source: "skills.sh", label: "Stars", value: 10, max: 100 }],
    ...overrides,
  };
}

function renderResults(rows, text = "helper", selectedIds) {
  return renderUpdate(
    searchView({
      state: "results",
      text,
      rows,
      skipped: [],
      ...(selectedIds === undefined ? {} : { selectedIds }),
    }),
  );
}

/** Parse rendered search result controls with their action value, accessible name, and owning row provider. */
function parseControls(html) {
  const labels = new Map();
  for (const match of html.matchAll(
    /<label\b[^>]*\bfor="([^"]+)"[^>]*>([\s\S]*?)<\/label>/g,
  )) {
    labels.set(decodeHtml(match[1]), stripTags(match[2]));
  }

  const controls = new Map();
  for (const rowMatch of html.matchAll(
    /<li\b[^>]*\bid="(result-\d+)"[^>]*>([\s\S]*?)<\/li>(?=<li\b|<\/ol>)/g,
  )) {
    const rowId = rowMatch[1];
    const rowHtml = rowMatch[2];
    const providerMatch = rowHtml.match(
      /<dt>Provider<\/dt><dd>([\s\S]*?)<\/dd>/,
    );
    const provider = providerMatch ? stripTags(providerMatch[1]) : null;

    for (const inputMatch of rowHtml.matchAll(
      /<input\b[^>]*\btype="checkbox"[^>]*>/g,
    )) {
      const id = attrValue(inputMatch[0], "id");
      if (!id) continue;
      controls.set(id, {
        id,
        rowId,
        kind: "checkbox",
        name: attrValue(inputMatch[0], "name"),
        value: attrValue(inputMatch[0], "value"),
        form: attrValue(inputMatch[0], "form"),
        accessibleName: labels.get(id) ?? "",
        provider,
      });
    }

    for (const formMatch of rowHtml.matchAll(
      /<form\b[^>]*>([\s\S]*?)<\/form>/g,
    )) {
      const formHtml = formMatch[1];
      const actionMatch = formHtml.match(
        /<input\b[^>]*\btype="hidden"[^>]*\bname="action"[^>]*\bvalue="([^"]*)"[^>]*>/,
      );
      const beltMatch = formHtml.match(
        /<input\b[^>]*\btype="hidden"[^>]*\bname="belt"[^>]*\bvalue="([^"]*)"[^>]*>/,
      );
      const buttonMatch = formHtml.match(/<button\b[^>]*>([\s\S]*?)<\/button>/);
      if (!buttonMatch) continue;
      const id = attrValue(buttonMatch[0], "id");
      if (!id) continue;
      controls.set(id, {
        id,
        rowId,
        kind: "button",
        action: actionMatch ? decodeHtml(actionMatch[1]) : null,
        value: beltMatch ? decodeHtml(beltMatch[1]) : null,
        accessibleName: stripTags(buttonMatch[1]),
        provider,
      });
    }
  }

  // Also include the search input for fallback reachability checks.
  for (const inputMatch of html.matchAll(
    /<input\b[^>]*\bid="search-text"[^>]*>/g,
  )) {
    const id = "search-text";
    controls.set(id, {
      id,
      rowId: null,
      kind: "search",
      name: attrValue(inputMatch[0], "name"),
      value: attrValue(inputMatch[0], "value"),
      accessibleName: labels.get(id) ?? "",
      provider: null,
    });
  }

  return controls;
}

function pickerHarness() {
  class Element {
    constructor(meta) {
      Object.assign(this, meta);
      this.focusCount = 0;
    }

    focus() {
      document.activeElement = this;
      this.focusCount++;
    }
  }

  class Form {}
  class Data {
    constructor() {}
  }

  const heading = new Element({ id: "", kind: "heading", value: null });
  const body = new Element({ id: "", kind: "body", value: null });
  let controls = new Map();
  const announcement = {
    _textContent: "",
    mutations: [],
    set textContent(value) {
      this._textContent = value;
      this.mutations.push(value);
    },
    get textContent() {
      return this._textContent;
    },
  };
  const main = {
    _innerHTML: "",
    set innerHTML(html) {
      this._innerHTML = html;
      controls = new Map();
      for (const [id, meta] of parseControls(html)) {
        controls.set(id, new Element(meta));
      }
      if (
        document.activeElement?.id &&
        !controls.has(document.activeElement.id)
      ) {
        document.activeElement = body;
      }
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };
  const document = {
    title: "Search skills, tools and belts",
    activeElement: body,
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

  return {
    document,
    heading,
    main,
    announcement,
    controlByValue(value) {
      for (const control of controls.values()) {
        if (control.value === value) return control;
      }
      return null;
    },
    controlById(id) {
      return controls.get(id) ?? null;
    },
    listControls() {
      return [...controls.values()].filter((c) => c.rowId !== null);
    },
    async applyUpdate(update) {
      const idx = pending.length;
      const done = document.listener({
        target: new Form(),
        preventDefault() {},
        submitter: null,
      });
      pending[idx]({ ok: true, json: async () => update });
      await done;
    },
    submit() {
      return document.listener({
        target: new Form(),
        preventDefault() {},
        submitter: null,
      });
    },
    answer(index, update) {
      pending[index]({ ok: true, json: async () => update });
    },
  };
}

function detectSilentFocusMove(before, after) {
  if (!before || !after) return false;
  return (
    after.id === before.id &&
    (after.value !== before.value ||
      after.accessibleName !== before.accessibleName ||
      after.provider !== before.provider)
  );
}

test("focus stays bound to the same item across insert-first, same-name provider swap, and falls back when removed", async () => {
  const topRow = makeRow("skill-top", "Top helper", "Provider Top");
  const alphaRow = makeRow("skill-alpha", "Alpha helper", "Provider Alpha");
  const sharedOne = makeRow(
    "skill-shared-one",
    "Shared helper",
    "Provider One",
  );
  const sharedTwo = makeRow(
    "skill-shared-two",
    "Shared helper",
    "Provider Two",
  );

  const dom = pickerHarness();
  dom.main.innerHTML = renderResults([alphaRow, sharedOne, sharedTwo]).main;

  // Start with focus on the middle result (sharedOne).
  const initial = dom.controlByValue("skill-shared-one");
  assert.ok(initial, "expected checkbox for middle result");
  assert.equal(initial.accessibleName, "Select Shared helper");
  assert.equal(initial.provider, "Provider One");
  assert.notEqual(
    initial.id,
    "result-item-1",
    "control id must be bound to item identity, not positional index",
  );
  initial.focus();
  const initialSnapshot = {
    id: initial.id,
    value: initial.value,
    accessibleName: initial.accessibleName,
    provider: initial.provider,
  };

  // Update 1: insert a new first row.
  await dom.applyUpdate(
    renderResults([topRow, alphaRow, sharedOne, sharedTwo]),
  );
  const afterInsert = dom.document.activeElement;
  assert.equal(detectSilentFocusMove(initialSnapshot, afterInsert), false);
  assert.equal(afterInsert.id, initialSnapshot.id);
  assert.equal(afterInsert.value, "skill-shared-one");
  assert.equal(afterInsert.accessibleName, "Select Shared helper");
  assert.equal(afterInsert.provider, "Provider One");

  // Update 2: swap the two same-name items from different providers.
  await dom.applyUpdate(
    renderResults([topRow, alphaRow, sharedTwo, sharedOne]),
  );
  const afterSwap = dom.document.activeElement;
  assert.equal(detectSilentFocusMove(initialSnapshot, afterSwap), false);
  assert.equal(afterSwap.id, initialSnapshot.id);
  assert.equal(afterSwap.value, "skill-shared-one");
  assert.equal(afterSwap.accessibleName, "Select Shared helper");
  assert.equal(afterSwap.provider, "Provider One");

  // Update 3: remove the focused item; focus must fall back to the heading.
  const headingFocusBefore = dom.heading.focusCount;
  await dom.applyUpdate(renderResults([topRow, alphaRow, sharedTwo]));
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.heading.focusCount, headingFocusBefore + 1);
  assert.equal(dom.controlByValue("skill-shared-one"), null);
  assert.equal(dom.controlById("search-text")?.id, "search-text");
  assert.equal(dom.announcement.textContent, "3 results, 0 skipped sources.");
});

test("belt buttons follow the same stable identity across reorder, same-name swap, and removal", async () => {
  const topBelt = makeRow("belt-top", "Top belt", "Provider Top", {
    kind: "belt",
  });
  const firstBelt = makeRow("belt-first", "Shared belt", "Provider One", {
    kind: "belt",
  });
  const secondBelt = makeRow("belt-second", "Shared belt", "Provider Two", {
    kind: "belt",
  });

  const dom = pickerHarness();
  dom.main.innerHTML = renderResults([topBelt, firstBelt, secondBelt]).main;

  const initial = dom.controlByValue("belt-first");
  assert.ok(initial, "expected button for middle belt");
  assert.equal(initial.kind, "button");
  assert.equal(initial.action, "view-belt");
  assert.equal(initial.accessibleName, "View belt");
  assert.equal(initial.provider, "Provider One");
  assert.notEqual(
    initial.id,
    "view-belt-1",
    "belt button id must be bound to item identity, not positional index",
  );
  initial.focus();
  const initialSnapshot = {
    id: initial.id,
    value: initial.value,
    accessibleName: initial.accessibleName,
    provider: initial.provider,
  };

  // Swap the two same-name belts from different providers.
  await dom.applyUpdate(renderResults([topBelt, secondBelt, firstBelt]));
  const afterSwap = dom.document.activeElement;
  assert.equal(detectSilentFocusMove(initialSnapshot, afterSwap), false);
  assert.equal(afterSwap.id, initialSnapshot.id);
  assert.equal(afterSwap.value, "belt-first");
  assert.equal(afterSwap.accessibleName, "View belt");
  assert.equal(afterSwap.provider, "Provider One");

  // Remove the focused belt; focus falls back to heading.
  const headingFocusBefore = dom.heading.focusCount;
  await dom.applyUpdate(renderResults([topBelt, secondBelt]));
  assert.equal(dom.document.activeElement, dom.heading);
  assert.equal(dom.heading.focusCount, headingFocusBefore + 1);
  assert.equal(dom.announcement.textContent, "2 results, 0 skipped sources.");
});

test("detects silent movement if a positional ID is reused for a different item", () => {
  const before = {
    id: "result-item-1",
    value: "skill-shared-one",
    accessibleName: "Select Shared helper",
    provider: "Provider One",
  };
  const afterInsertWithPositionalId = {
    id: "result-item-1",
    value: "skill-alpha",
    accessibleName: "Select Alpha helper",
    provider: "Provider Alpha",
  };
  const afterSameNameSwapWithPositionalId = {
    id: "result-item-1",
    value: "skill-shared-two",
    accessibleName: "Select Shared helper",
    provider: "Provider Two",
  };
  assert.equal(
    detectSilentFocusMove(before, afterInsertWithPositionalId),
    true,
  );
  assert.equal(
    detectSilentFocusMove(before, afterSameNameSwapWithPositionalId),
    true,
  );
});

test("keeps pick-items form submissions compatible and control IDs unique for tricky item IDs", () => {
  const rows = [
    makeRow("org/tool:v1?a=1&b=2", "Same name", "Provider A"),
    makeRow("org/tool:v1?a=1&b=3", "Same name", "Provider A"),
    makeRow("shared-id", "Shared item", "Provider B", { kind: "skill" }),
    makeRow("shared-id", "Shared belt", "Provider C", { kind: "belt" }),
    makeRow('unicode-\u00e9-"quoted"-<tag>', "Unicode", "Provider D"),
  ];

  const html = renderResults(rows).main;
  const controls = [...parseControls(html).values()].filter(
    (c) => c.rowId !== null,
  );
  assert.equal(controls.length, rows.length);

  const ids = new Set(controls.map((c) => c.id));
  assert.equal(ids.size, rows.length, "every control must have a unique id");
  for (const control of controls) {
    assert.match(control.id, /^(result-item|view-belt)-[a-z0-9-]+$/);
    if (control.kind === "checkbox") {
      assert.equal(control.name, "item");
      assert.equal(control.form, "pick-items-form");
    } else {
      assert.equal(control.action, "view-belt");
    }
  }

  const pickableRows = rows.filter((r) => r.kind !== "belt");
  const picked = readPicks(
    { item: pickableRows.map((r) => r.id) },
    pickableRows,
  );
  assert.deepEqual(picked, {
    ok: true,
    ids: pickableRows.map((r) => r.id),
  });
});

test("stale responses do not overwrite focus on a newer ranked list", async () => {
  const first = makeRow("skill-first", "First", "Provider A");
  const second = makeRow("skill-second", "Second", "Provider B");
  const dom = pickerHarness();
  dom.main.innerHTML = renderResults([first, second]).main;

  const focused = dom.controlByValue("skill-second");
  assert.ok(focused);
  focused.focus();

  const stale = dom.submit();
  const fresh = dom.submit();
  dom.answer(1, renderResults([second, first]));
  await fresh;
  dom.answer(0, renderResults([first]));
  await stale;

  assert.equal(dom.document.activeElement.id, focused.id);
  assert.equal(dom.document.activeElement.value, "skill-second");
  assert.equal(dom.document.activeElement.provider, "Provider B");
});
