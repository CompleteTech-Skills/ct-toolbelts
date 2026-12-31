import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { createFilterShortlistDisplacementView } from "../packages/picker/src/filter-shortlist-displacement-view.ts";
import { startFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { checkDisabledFocusReturn } from "../packages/picker/src/picker-disabled-focus-return.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const category = "testing-and-quality";
const text = "Broken links";
const filters = { category, kind: "belt" };

function entry(id, fields = {}) {
  return {
    id,
    name: `Links ${id}`,
    kind: marked("belt"),
    category: marked(category),
    sources: marked(["Sample"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

function sample() {
  return [
    ...["a", "b", "c", "d", "e", "f"].map((id) => entry(id)),
    entry("best", {
      name: "Check broken links & files",
      category: undefined,
      sourceTags: ["PDF", "documents"],
    }),
    entry("extra", {
      name: "Manual review",
      description: "Links",
      category: marked("other"),
    }),
  ];
}

function open(entries, options = {}) {
  return createFilterShortlistDisplacementView(
    { all: () => entries },
    { text, filters, ...options },
  );
}

// Find the native submit button by its accessible name and post the fields
// actually rendered in its form. The preview controls carry no query data.
function control(view, pattern) {
  assert.deepEqual(accessibilityProblems(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.equal(order.hasPositiveTabindex, false);
  const matches = order.keyboardOrder.filter(
    (item) => item.tag === "button" && pattern.test(item.label),
  );
  assert.equal(matches.length, 1, String(pattern));
  const [{ id }] = matches;
  assert.ok(id);
  const forms = renderUpdate(view).main.match(/<form\b[^>]*>.*?<\/form>/gs);
  const form = forms.find((html) => html.includes(`id="${id}"`));
  assert.match(form, /<form method="post" action="\/action">/);
  assert.match(form, /<button [^>]*type="submit"/);
  const values = {};
  for (const [, key, value] of form.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
  )) {
    (values[key] ??= []).push(value);
  }
  return { id, values };
}

function press(picker, pattern) {
  const before = picker.view;
  const { id, values } = control(before, pattern);
  assert.equal(picker.handle(values), true);
  return checkDisabledFocusReturn(before, picker.view, id).destination;
}

function live(view) {
  const html = renderPage(view);
  const match = html.match(
    /<div id="announcement" aria-live="polite" aria-atomic="true">(.*?)<\/div>/s,
  );
  assert.ok(match);
  return match[1];
}

test("preview a better inferred hit, a displaced selection and only newly eligible later matches", () => {
  const entries = sample();
  const selectedIds = ["e", "absent"];
  const before = structuredClone({ entries, filters, selectedIds });
  const picker = open(entries, { selectedIds });
  const original = picker.state;
  assert.deepEqual(original.resultIds, ["a", "b", "c", "d", "e"]);
  assert.match(live(picker.view), /Preview/i);
  const preview = /^Preview removing category “testing-and-quality”/;
  const focus = press(picker, preview);
  assert.deepEqual(picker.state, original);
  const { main } = renderUpdate(picker.view);
  assert.match(main, /Broken links.*type “belt”/s);
  assert.match(
    main,
    /New in the first five.*Rank 1.*Check broken links &amp; files.*documents-and-files \(inferred by Tool Belts\).*check broken links &amp; files \(inferred by Tool Belts\)/s,
  );
  assert.match(
    main,
    /Displaced.*Links e.*selected.*rank 5 to 6.*testing-and-quality \(stated by the source\)/is,
  );
  assert.match(main, /Additional matches below rank 5.*Rank 8.*Manual review/s);
  assert.doesNotMatch(main, /Links f/);
  assert.match(
    live(picker.view),
    /category.*1 new.*Check broken links &amp; files.*1 displaced.*Links e.*1 additional.*below rank 5.*unchanged/i,
  );
  const cancel = /^Back to unchanged results/;
  assert.deepEqual(focus, {
    kind: "match",
    id: control(picker.view, cancel).id,
  });
  assert.deepEqual(press(picker, cancel), focus);
  assert.deepEqual(picker.state, original);
  press(picker, preview);
  press(picker, /^Apply.*category/);
  assert.deepEqual(picker.state.filters, { kind: "belt" });
  assert.equal(picker.state.text, text);
  assert.deepEqual(picker.state.selectedIds, selectedIds);
  assert.deepEqual(picker.state.resultIds, ["best", "a", "b", "c", "d"]);
  assert.match(live(picker.view), /Removed category.*5 of 8 results/i);
  assert.deepEqual({ entries, filters, selectedIds }, before);
});

test("type removal leaves page one alone and reveals even matches beyond the hidden sample", () => {
  const entries = sample().slice(0, 6);
  for (let i = 0; i < 6; i++) {
    entries.push(entry(`z${i}`, { kind: marked("tool", "worked-out") }));
  }
  const picker = open(entries);
  const original = picker.state.resultIds;
  press(picker, /^Preview removing type “belt”/);
  assert.match(
    live(picker.view),
    /first five.*unchanged.*6 additional.*below rank 5/i,
  );
  const { main } = renderUpdate(picker.view);
  assert.match(
    main,
    /Rank 7.*Links z0.*tool \(inferred by Tool Belts\).*Rank 12.*Links z5/s,
  );
  assert.doesNotMatch(main, /Links f/);
  press(picker, /^Apply.*type/);
  assert.deepEqual(picker.state.resultIds, original);
  assert.deepEqual(picker.state.filters, { category });
  assert.match(live(picker.view), /5 of 12 results/);
});

test("each preview retains the other two filters and excludes a match blocked by both", () => {
  const task = "check pages";
  const common = { tasks: marked([{ verb: "check", object: "pages" }]) };
  const entries = [
    entry("one", common),
    entry("two", { name: "Links by task", description: "Scan notes." }),
    entry("three", { ...common, name: "Links by type", kind: marked("skill") }),
    entry("four", { name: "Links by both", kind: marked("skill") }),
  ];
  const picker = open(entries, { filters: { ...filters, task } });
  press(picker, /^Preview removing category/);
  assert.match(live(picker.view), /first five.*unchanged.*0 additional/i);
  press(picker, /^Back/);
  press(picker, /^Preview removing type/);
  assert.match(live(picker.view), /Links by type/);
  assert.doesNotMatch(renderPage(picker.view), /Links by (task|both)/);
  press(picker, /^Back/);
  press(picker, /^Preview removing task/);
  assert.match(
    renderPage(picker.view),
    /Rank 2.*Links by task.*scan notes \(inferred by Tool Belts\)/s,
  );
  assert.doesNotMatch(renderPage(picker.view), /Links by (type|both)/);
  press(picker, /^Apply.*task/);
  assert.deepEqual(picker.state.filters, filters);
  assert.deepEqual(picker.state.resultIds, ["one", "two"]);
});

test("an in-place index change requires fresh review, even when ranks and IDs stay the same", () => {
  const entries = sample();
  let reads = 0;
  const picker = createFilterShortlistDisplacementView(
    {
      all() {
        reads++;
        return entries;
      },
    },
    { text, filters, selectedIds: ["e"] },
  );
  entries[6].name = "Broken links revised";
  press(picker, /^Preview removing category/);
  assert.equal(reads, 1);
  assert.doesNotMatch(renderPage(picker.view), /revised/);
  const old = control(picker.view, /^Apply/).values;
  assert.equal(picker.handle(old), true);
  assert.equal(reads, 2);
  assert.match(
    live(picker.view),
    /index changed.*review.*Broken links revised/i,
  );
  assert.doesNotMatch(renderPage(picker.view), /Check broken links/);
  assert.deepEqual(picker.state.filters, filters);
  assert.deepEqual(picker.state.selectedIds, ["e"]);
  assert.equal(picker.handle(old), false);
  assert.equal(reads, 2);
  entries.reverse();
  press(picker, /^Apply/);
  assert.equal(reads, 3);
  assert.deepEqual(picker.state.filters, { kind: "belt" });
  assert.match(renderPage(picker.view), /Broken links revised/);
});

for (const [field, before, after] of [
  ["category", "other", "documents-and-files"],
  [
    "tasks",
    [{ verb: "check", object: "links" }],
    [{ verb: "check", object: "files" }],
  ],
  ["useCases", ["checking links"], ["checking files"]],
]) {
  test(`a change to stored worked-out ${field} requires review even when inference gives the same result`, async () => {
    let saved;
    const index = await openLocalIndex({
      async read() {
        return saved;
      },
      async replace(next) {
        saved = next;
      },
    });
    const refresh = (value) =>
      index.refresh("sample", [
        entry("a", { name: "Links" }),
        entry("b", {
          name: "Links report",
          kind: marked("tool"),
          [field]: marked(value, "worked-out"),
        }),
      ]);
    await refresh(before);
    const picker = createFilterShortlistDisplacementView(index, {
      text: "Links",
      filters: { kind: "belt" },
    });
    const original = picker.state;
    press(picker, /^Preview removing type/);
    await refresh(after);
    assert.deepEqual(index.get("b")[field], marked(after, "worked-out"));

    press(picker, /^Apply/);
    assert.deepEqual(picker.state, original);
    assert.match(live(picker.view), /index changed.*review.*Links report/i);
    assert.doesNotMatch(
      renderPage(picker.view),
      /documents-and-files|check files|checking files/,
    );

    press(picker, /^Apply/);
    assert.deepEqual(picker.state.filters, {});
    assert.deepEqual(picker.state.resultIds, ["a", "b"]);
    assert.match(live(picker.view), /Removed type “belt”/);
  });
}

test("when the current results disappear, retain the original empty advice and working recovery form", () => {
  const entries = sample();
  const picker = open(entries);
  press(picker, /^Preview removing category/);
  entries.splice(0, 6);
  press(picker, /^Apply/);
  assert.deepEqual(picker.state.filters, filters);
  assert.match(
    live(picker.view),
    /index changed.*0 results.*Clear the category filter/i,
  );
  assert.doesNotMatch(
    renderPage(picker.view),
    /Preview removing|Apply removal/,
  );
  const empty = open(entries);
  assert.deepEqual(
    empty.view,
    startFilteredNavigation({ all: () => entries }, { text, filters }).view,
  );
  press(picker, /^Clear the category filter/);
  assert.deepEqual(picker.state.resultIds, ["best", "extra"]);
  for (const options of [{ text: "" }, { filters: {} }, { text: "absent" }]) {
    assert.doesNotMatch(
      renderPage(open(entries, options).view),
      /Preview removing/,
    );
  }
});

test("invalid, stale and out-of-sequence submissions leave the review untouched", () => {
  const picker = open(sample());
  const preview = control(picker.view, /^Preview removing category/).values;
  const reject = (values) => {
    const before = picker.view;
    const state = picker.state;
    assert.equal(picker.handle(values), false);
    assert.equal(picker.view, before);
    assert.deepEqual(picker.state, state);
  };
  reject({ ...preview, action: ["preview-shortlist-task"] });
  reject({ ...preview, action: ["apply-shortlist-category"] });
  reject({ ...preview, version: [] });
  reject({ ...preview, text: ["different"] });
  assert.equal(picker.handle(preview), true);
  const apply = control(picker.view, /^Apply/).values;
  reject(preview);
  reject({ ...apply, action: ["apply-shortlist-kind"] });
  reject({ ...apply, version: [...apply.version, ...apply.version] });
  reject({ ...apply, action: [...apply.action, ...apply.action] });
  reject({ ...apply, selectedIds: ["other"] });
  reject({ action: ["filter-index"] });
  press(picker, /^Back/);
  press(picker, /^Preview removing category/);
  reject(apply);
  const current = control(picker.view, /^Apply/).values;
  assert.equal(picker.handle(current), true);
  reject(current);
});

test("a failed index read cannot commit a removal or lose the pending review", () => {
  const entries = sample();
  let failed = false;
  const picker = createFilterShortlistDisplacementView(
    {
      all() {
        if (failed) throw new Error("Index unavailable");
        return entries;
      },
    },
    { text, filters },
  );
  press(picker, /^Preview removing category/);
  const apply = control(picker.view, /^Apply/).values;
  const before = picker.view;
  failed = true;
  assert.throws(() => picker.handle(apply), /Index unavailable/);
  assert.equal(picker.view, before);
  assert.deepEqual(picker.state.filters, filters);
  failed = false;
  assert.equal(picker.handle(apply), true);
  assert.deepEqual(picker.state.filters, { kind: "belt" });
});

test("a later page still previews the first five and returns to the same page on cancel", () => {
  const picker = open(sample());
  press(picker, /^Next page/);
  const before = picker.state;
  assert.deepEqual(before.resultIds, ["f"]);
  press(picker, /^Preview removing category/);
  assert.match(live(picker.view), /Links e/);
  press(picker, /^Back/);
  assert.deepEqual(picker.state, before);
  press(picker, /^Preview removing category/);
  press(picker, /^Apply/);
  assert.deepEqual(picker.state.resultIds, ["best", "a", "b", "c", "d"]);
});

test("replacing a namesake changes the preview without transferring selection by name or rank", () => {
  const entries = sample().slice(0, 5);
  entries.push(
    entry("incoming", { name: "Broken links", category: marked("other") }),
  );
  const picker = open(entries, { selectedIds: ["incoming"] });
  press(picker, /^Preview removing category/);
  assert.match(live(picker.view), /Broken links \(selected\)/);
  entries[5] = entry("replacement", {
    name: "Broken links",
    category: marked("other"),
  });
  entries.push(
    entry("also-new", {
      name: "Another broken links match",
      category: marked("other"),
    }),
  );
  press(picker, /^Apply/);
  assert.match(live(picker.view), /index changed.*2 new.*2 displaced/i);
  assert.doesNotMatch(renderPage(picker.view), /Broken links \(selected\)/);
  assert.deepEqual(picker.state.filters, filters);
  press(picker, /^Apply/);
  assert.deepEqual(picker.state.resultIds, [
    "also-new",
    "replacement",
    "a",
    "b",
    "c",
  ]);
  assert.deepEqual(picker.state.selectedIds, ["incoming"]);
});

test("existing result details and the return control keep the same search", () => {
  const picker = open(sample(), { selectedIds: ["b"] });
  const before = picker.state;
  const preview = control(picker.view, /^Preview removing category/).values;
  press(picker, /^View details for Links a/);
  assert.match(live(picker.view), /Selected Links a/);
  assert.doesNotMatch(renderPage(picker.view), /Preview removing/);
  assert.equal(picker.handle(preview), false);
  press(picker, /^Back to results/);
  assert.deepEqual(picker.state, before);
  assert.equal(picker.handle(preview), false);
  press(picker, /^Preview removing category/);
  assert.deepEqual(picker.state, before);
});
