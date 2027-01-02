import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  readUseCaseBrowseSelection,
  useCaseBrowseView,
} from "../packages/picker/src/filter-use-case-browse.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const filters = {
  task: "edit articles",
  category: "writing-and-content",
  kind: "skill",
};
const query = "  journal  ";

function stated(value) {
  return { value, origin: "stated" };
}

function entry(id, uses, overrides = {}) {
  return {
    id,
    name: `Journal ${id}`,
    kind: stated(filters.kind),
    category: stated(filters.category),
    tasks: stated([{ verb: "edit", object: "articles" }]),
    ...(uses && { useCases: stated(uses) }),
    sources: stated(["example"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function choices(view) {
  return elements(view.body, "select").find(
    (node) => node.attrs.name === "useCase",
  ).children;
}

function submit(view, button, changes = {}) {
  const form = elements(view.body, "form").find((form) =>
    elements(form.children, "button").some((node) => button.test(text(node))),
  );
  assert.ok(form, `Missing button ${button}`);
  const values = {};
  for (const { attrs, children } of [
    ...elements(form.children, "input"),
    ...elements(form.children, "select"),
  ]) {
    const selected =
      children.find((node) => node.attrs.selected) ?? children[0];
    (values[attrs.name] ??= []).push(attrs.value ?? selected.attrs.value);
  }
  const result = readUseCaseBrowseSelection({ ...values, ...changes });
  assert.equal(result.ok, true, result.message);
  return result;
}

const multi = entry("guide", [
  "Review drafts",
  "Review drafts",
  "Check quotes",
]);
const inferred = entry("notes", undefined, {
  useCases: {
    value: ["review drafts", "Review long drafts"],
    origin: "worked-out",
  },
});
const unlabelled = entry("plain");

test("counts distinct matching items per wording within the query, task, category and type", () => {
  const entries = [
    multi,
    structuredClone(multi),
    inferred,
    unlabelled,
    entry("tool", ["Other type"], { kind: stated("tool") }),
    entry("topic", ["Other category"], { category: stated("other") }),
    entry("task", ["Other task"], {
      tasks: stated([{ verb: "read", object: "articles" }]),
    }),
    entry("outside", ["Other query"], { name: "Magazine" }),
  ];
  const before = structuredClone(entries);
  const view = useCaseBrowseView(entries, filters, query);
  assert.deepEqual(choices(view).map(text), [
    "Any use case (3 results)",
    "Check quotes (1 result, 1 stated by the source)",
    "Review drafts (2 results, 1 stated by the source, 1 worked out by Tool Belts)",
    "Review long drafts (1 result, 1 worked out by Tool Belts)",
  ]);
  assert.deepEqual(entries, before);
  assert.deepEqual(submit(view, /^other \(/), {
    ok: true,
    text: query,
    filters: { ...filters, category: "other" },
  });
});

test("lowercase lookalikes with distinct index queries stay selectable after refresh", () => {
  const upper = "Edit J\u030c";
  const lower = "Edit j\u030c";
  const entries = [
    checkIndexEntry(entry("upper", [upper])),
    checkIndexEntry(entry("lower", [lower])),
  ];
  for (const [current, remaining] of [entries, entries.toReversed()]) {
    const useCase = current.useCases.value[0];
    const other = remaining.useCases.value[0];
    const index = searchIndex(entries, { filters: { useCase } });
    assert.deepEqual(
      index.hits.map((hit) => hit.id),
      [current.id],
    );

    const initial = useCaseBrowseView([current, remaining]);
    assert.deepEqual(
      choices(initial)
        .slice(1)
        .map((node) => node.attrs.value)
        .sort(),
      [upper, lower],
    );
    const selected = submit(initial, /^Show results$/, { useCase: [useCase] });
    const view = useCaseBrowseView(entries, selected.filters);
    assert.deepEqual(elements(view.body, "h3").map(text), [current.name]);
    assert.deepEqual(submit(view, /^Show results$/), selected);

    const refreshed = useCaseBrowseView([remaining], selected.filters);
    assert.match(refreshed.announcement, /^0 results.*no longer available/);
    assert.deepEqual(choices(refreshed).map(text), [
      "Any use case (1 result)",
      `${useCase} (0 results, no longer available for these filters)`,
      `${other} (1 result, 1 stated by the source)`,
    ]);
    assert.deepEqual(submit(refreshed, /^Show results$/), selected);
  }
});

test("cleaning the displayed wording preserves the original index query and selection", () => {
  const raw = "ΕΛΕΓΧΟΣ\uFEFFΑΡΧΕΙΩΝ";
  const display = "ΕΛΕΓΧΟΣ ΑΡΧΕΙΩΝ";
  const original = checkIndexEntry(entry("original", [raw]));
  const other = checkIndexEntry(entry("other", [display]));
  const entries = [original, other];
  assert.equal(searchIndex([original], { filters: { useCase: raw } }).total, 1);
  assert.equal(
    searchIndex([original], { filters: { useCase: display } }).total,
    0,
  );

  const initial = useCaseBrowseView([original]);
  const option = choices(initial)[1];
  assert.equal(text(option), `${display} (1 result, 1 stated by the source)`);
  assert.equal(option.attrs.value, raw);
  const selected = submit(initial, /^Show results$/, {
    useCase: [option.attrs.value],
  });
  const view = useCaseBrowseView(entries, selected.filters);
  assert.deepEqual(elements(view.body, "h3").map(text), [original.name]);
  assert.ok(view.announcement.includes(`Use case “${display}”`));
  const options = choices(view).slice(1);
  assert.deepEqual(options.map((node) => node.attrs.value).sort(), [
    display,
    raw,
  ]);
  assert.equal(options.find((node) => node.attrs.selected).attrs.value, raw);
  assert.deepEqual(submit(view, /^Show results$/), selected);

  const refreshed = useCaseBrowseView([other], selected.filters);
  assert.match(refreshed.announcement, /^0 results.*no longer available/);
  assert.equal(
    text(choices(refreshed)[1]),
    `${display} (0 results, no longer available for these filters)`,
  );
  assert.equal(choices(refreshed)[2].attrs.value, display);
  assert.deepEqual(submit(refreshed, /^Show results$/), selected);
});

test("colliding cleaned labels identify each choice in the selector and live announcement", () => {
  const display = "ΕΛΕΓΧΟΣ ΑΡΧΕΙΩΝ";
  const values = ["ΕΛΕΓΧΟΣ\uFEFFΑΡΧΕΙΩΝ", display];
  for (const names of [
    ["Guide 0", "Guide 1"],
    ["Guide", "Guide"],
  ]) {
    const entries = values.map((value, i) =>
      checkIndexEntry(entry(String(i), [value], { name: names[i] })),
    );
    const initial = useCaseBrowseView(entries);
    const options = choices(initial).slice(1);
    assert.equal(options.length, 2);
    assert.notEqual(text(options[0]), text(options[1]));
    const announcements = values.map((value, i) => {
      const option = options.find((node) => node.attrs.value === value);
      assert.ok(text(option).includes(display));
      assert.ok(text(option).includes(names[i]));
      assert.ok(renderPage(initial).includes(">" + text(option) + "</option>"));
      const selected = submit(initial, /^Show results$/, {
        useCase: [option.attrs.value],
      });
      const view = useCaseBrowseView(entries.toReversed(), selected.filters);
      assert.deepEqual(choices(view).map(text), choices(initial).map(text));
      assert.equal(submit(view, /^Show results$/).filters.useCase, value);
      assert.deepEqual(elements(view.body, "h3").map(text), [names[i]]);
      const { announcement } = renderUpdate(view);
      assert.ok(announcement.includes(display));
      assert.ok(announcement.includes(names[i]));
      return announcement;
    });
    assert.notEqual(announcements[0], announcements[1]);
  }
});

test("zero-width spaces leave distinct use case variants identifiable when selected", () => {
  for (const separator of ["\u200B", "\u200B\u200B", "\u2060"]) {
    const values = ["Proofread", `Proof${separator}read`];
    const entries = values.map((value, i) =>
      checkIndexEntry(entry(String(i), [value], { name: `Guide ${i}` })),
    );
    // This wording sorts between the two raw values.
    entries.push(checkIndexEntry(entry("other", ["Proofwriting"])));
    const initial = useCaseBrowseView(entries);
    const options = choices(initial).slice(1);
    assert.equal(options.length, 3);
    const other = options.find((node) => node.attrs.value === "Proofwriting");
    assert.doesNotMatch(text(other), /variant/);
    for (const [i, value] of values.entries()) {
      const option = options.find((node) => node.attrs.value === value);
      const cue = `variant ${i + 1}, includes Guide ${i}`;
      assert.ok(text(option).includes(cue), text(option));
      const selected = submit(initial, /^Show results$/, {
        useCase: [option.attrs.value],
      });
      const view = useCaseBrowseView(entries.toReversed(), selected.filters);
      assert.equal(submit(view, /^Show results$/).filters.useCase, value);
      assert.deepEqual(elements(view.body, "h3").map(text), [`Guide ${i}`]);
      assert.ok(renderUpdate(view).announcement.includes(cue));
    }
  }
});

test("canonically equivalent visible use cases retain their own cues and searches", () => {
  for (const decomposed of ["Ca\u200Bfe\u0301", "Cafe\u200B\u0301"]) {
    const values = ["Café", decomposed];
    const entries = values.map((value, i) =>
      checkIndexEntry(entry(String(i), [value], { name: `Guide ${i}` })),
    );
    const initial = useCaseBrowseView(entries);
    const options = choices(initial).slice(1);
    assert.equal(options.length, 2);
    for (const [i, useCase] of values.entries()) {
      const option = options.find((node) => node.attrs.value === useCase);
      const cue = `variant ${options.indexOf(option) + 1}, includes Guide ${i}`;
      assert.ok(text(option).includes(cue), text(option));
      const selected = submit(initial, /^Show results$/, {
        useCase: [option.attrs.value],
      });
      const view = useCaseBrowseView(entries.toReversed(), selected.filters);
      assert.deepEqual(choices(view).map(text), choices(initial).map(text));
      assert.equal(submit(view, /^Show results$/).filters.useCase, useCase);
      assert.deepEqual(elements(view.body, "h3").map(text), [entries[i].name]);
      assert.ok(renderUpdate(view).announcement.includes(cue));
    }
  }
});

function limitedUseCaseReads(entries) {
  let reads = 0;
  return entries.map((item) => {
    const uses = item.useCases;
    // Bound repeated scans independently of the speed of the test machine.
    return {
      ...item,
      get useCases() {
        if (++reads > entries.length * 10)
          assert.fail("Repeated full use case scans");
        return uses;
      },
    };
  });
}

test("10,000 distinct options do not rescan the entries for each label", () => {
  const size = 10_000;
  const entries = Array.from({ length: size }, (_, id) =>
    checkIndexEntry(entry(String(id), [`Review article ${id}`])),
  );
  const options = choices(useCaseBrowseView(limitedUseCaseReads(entries)));
  assert.equal(options.length, size + 1);
  assert.equal(text(options[0]), "Any use case (10000 results)");
  for (const option of options.slice(1)) {
    assert.equal(
      text(option),
      `${option.attrs.value} (1 result, 1 stated by the source)`,
    );
  }
});

const formats =
  "pdf doc docx xls xlsx csv txt xml html jpg png svg gif zip tsv".split(" ");

function exportLabel(mask) {
  return ["Export", ...formats.filter((_, bit) => mask & (1 << bit))].join(" ");
}

test("overlapping format queries share block intersections and agree with the index", () => {
  const entries = Array.from({ length: 1024 }, (_, i) =>
    checkIndexEntry(
      entry(String(i), undefined, {
        kind: stated("tool"),
        useCases: {
          value: Array.from({ length: 20 }, (_, j) =>
            exportLabel(20 * i + j + 1),
          ),
          origin: i % 5 === 0 ? "worked-out" : "stated",
        },
      }),
    ),
  );
  // Each numeric lookup probes a bitmap block. Scanning even the smallest
  // term per query visits over 5.4 million blocks on this fixture.
  const get = Map.prototype.get;
  let probes = 0;
  let options;
  try {
    Map.prototype.get = function (key) {
      if (typeof key === "number") probes++;
      return get.call(this, key);
    };
    options = choices(useCaseBrowseView(entries));
  } finally {
    Map.prototype.get = get;
  }
  assert.ok(probes < 5_000_000, `${probes} block probes`);
  assert.equal(options.length, entries.length * 20 + 1);
  const sample = new Set([1, 32, 63, 513, 8191, 16384, 20480].map(exportLabel));
  const selected = options.filter((option) => sample.has(option.attrs.value));
  assert.equal(selected.length, sample.size);
  assertOptionCounts(entries, selected);
});

test("10,000 distinct queries sharing a match reuse the full origin counts", () => {
  const shared = exportLabel((1 << formats.length) - 1);
  const entries = Array.from({ length: 10_000 }, (_, i) =>
    checkIndexEntry(
      entry(String(i), undefined, {
        kind: stated("tool"),
        useCases: {
          value: [shared, exportLabel(i + 1)],
          origin: i % 4 === 0 ? "worked-out" : "stated",
        },
      }),
    ),
  );
  const options = choices(useCaseBrowseView(limitedUseCaseReads(entries)));
  assert.equal(options.length, entries.length + 2);
  for (const option of options.slice(1)) {
    assert.equal(
      text(option),
      `${option.attrs.value} (10000 results, 7500 stated by the source, 2500 worked out by Tool Belts)`,
    );
  }
});

test("distinct version suffixes do not cause repeated tokenization for each shorter query", (t) => {
  const shared = exportLabel((1 << formats.length) - 1);
  const entries = Array.from({ length: 2048 }, (_, i) =>
    checkIndexEntry(
      entry(String(i), undefined, {
        kind: stated("tool"),
        useCases: {
          value: [`${shared} v${i}`, exportLabel(i + 1)],
          origin: i % 4 === 0 ? "worked-out" : "stated",
        },
      }),
    ),
  );

  const normalize = String.prototype.normalize;
  let calls = 0;
  const spy = t.mock.method(String.prototype, "normalize", function (form) {
    if (++calls > entries.length * 10) assert.fail("Repeated tokenization");
    return normalize.call(this, form);
  });
  const options = choices(useCaseBrowseView(entries));
  spy.mock.restore();
  assert.equal(options.length, entries.length * 2 + 1);
  for (const option of options.slice(1)) {
    const label = option.attrs.value;
    const version = label.match(/ v(\d+)$/);
    const counts = !version
      ? "2048 results, 1536 stated by the source, 512 worked out by Tool Belts"
      : Number(version[1]) % 4 === 0
        ? "1 result, 1 worked out by Tool Belts"
        : "1 result, 1 stated by the source";
    assert.equal(text(option), `${label} (${counts})`);
  }
});

test("overlapping phrases count each entry once even when only part of the scope matches", () => {
  const shared = exportLabel(1023);
  const entries = Array.from({ length: 513 }, (_, i) => {
    const labels = [exportLabel(i + 1)];
    if (i % 2 === 0) labels.push(shared, shared);
    if (i % 3 === 0) labels.push(shared + " online");
    return checkIndexEntry(
      entry(String(i), undefined, {
        useCases: {
          value: labels,
          origin: i % 5 === 0 ? "worked-out" : "stated",
        },
      }),
    );
  });
  const options = choices(
    useCaseBrowseView(limitedUseCaseReads([...entries, unlabelled])),
  );
  assert.equal(options.length, entries.length + 3);
  for (const useCase of [
    exportLabel(1),
    exportLabel(2),
    exportLabel(30),
    exportLabel(512),
    shared,
    shared + " online",
  ]) {
    const option = options.find((node) => node.attrs.value === useCase);
    const { total } = searchIndex(entries, { filters: { useCase } });
    const { total: workedOut } = searchIndex(
      entries.filter((item) => item.useCases.origin === "worked-out"),
      { filters: { useCase } },
    );
    assert.equal(
      text(option),
      `${useCase} (${total} results, ${total - workedOut} stated by the source, ${workedOut} worked out by Tool Belts)`,
    );
  }
});

test("the selector includes all 20 distinct use cases per entry across 10,000 entries", () => {
  const labelsPerEntry = 20;
  const entries = Array.from({ length: 10_000 }, (_, id) => {
    const labels = Array.from(
      { length: labelsPerEntry },
      (_, index) => `Review article ${id * labelsPerEntry + index}`,
    );
    return checkIndexEntry(entry(String(id), labels));
  });
  const options = choices(useCaseBrowseView(entries));
  assert.equal(options.length, entries.length * labelsPerEntry + 1);
  assert.equal(text(options[0]), "Any use case (10000 results)");
});

function assertOptionCounts(entries, options) {
  const inferred = entries.filter(
    (item) => item.useCases.origin === "worked-out",
  );
  for (const option of options) {
    const useCase = option.attrs.value;
    const { total } = searchIndex(entries, { filters: { useCase } });
    const { total: workedOut } = searchIndex(inferred, {
      filters: { useCase },
    });
    const stated = total - workedOut;
    const counts = [`${total} ${total === 1 ? "result" : "results"}`];
    if (stated) counts.push(`${stated} stated by the source`);
    if (workedOut) counts.push(`${workedOut} worked out by Tool Belts`);
    assert.equal(text(option), `${useCase} (${counts.join(", ")})`);
  }
}

test("varied-length Han terms avoid enumerating substrings and agree with the index", (t) => {
  const phrase =
    "整理每月销售记录并对比各地区客户订单数量变化生成季度报表和趋势图表以便管理人员查看各部门的业务发展情况以及每个月的目标完成情况";
  const labels = Array.from(
    { length: 63 },
    (_, i) => phrase.slice(0, i + 1) + String(i).padStart(6, "0"),
  );
  // Include internal, overlapping and suffix matches, plus repeated hits
  // in the same entry and terms whose words must occur in a single phrase.
  const entries = labels.map((label, i) =>
    checkIndexEntry(entry(String(i), [label])),
  );
  entries.push(
    checkIndexEntry(
      entry("terms", ["整理", "整理每", "理每", "每", "整理 每", "𠮷理"]),
    ),
    checkIndexEntry(entry("split", ["整理", "每"])),
    checkIndexEntry(
      entry("mixed", undefined, {
        useCases: {
          value: ["前整理每整理每後", "整理每", "先𠮷理後", "整理", "每"],
          origin: "worked-out",
        },
      }),
    ),
  );
  const characters = entries
    .flatMap((item) => item.useCases.value)
    .reduce((sum, value) => sum + value.length, 0);
  // Bound both substring probes and character reads during construction
  // and matching, independently of the machine's speed.
  let probes = 0;
  const spies = ["slice", "charCodeAt"].map((method) => {
    const original = String.prototype[method];
    return t.mock.method(String.prototype, method, function (...args) {
      if (++probes > 3 * characters) assert.fail("Repeated substring scans");
      return original.apply(this, args);
    });
  });
  const options = choices(useCaseBrowseView(entries)).slice(1);
  for (const spy of spies) spy.mock.restore();
  assert.equal(options.length, labels.length + 8);
  assertOptionCounts(entries, options);
});

test("wordings with the same search terms share their origin counts", () => {
  let reads = 0;
  const nouns = [
    "title",
    "author",
    "date",
    "tag",
    "link",
    "image",
    "quote",
    "note",
  ];
  const ignored = ["the", "a", "an", "and", "for", "in", "of", "to"];
  const entries = Array.from({ length: 2 ** nouns.length }, (_, id) => {
    const separator = id.toString(2).replaceAll("0", "-").replaceAll("1", "/");
    const words = nouns.map((noun, bit) =>
      id & (1 << bit) ? noun + "s" : noun,
    );
    const stopWords = ignored.filter((_, bit) => id & (1 << bit));
    const uses = stated([
      `Check${separator}quotes`,
      `Check${separator}記事`,
      ["Check", "記事", ...words, ...stopWords].join(" "),
    ]);
    return {
      ...entry(String(id)),
      get useCases() {
        reads++;
        return uses;
      },
    };
  });
  const options = choices(useCaseBrowseView(entries));
  assert.equal(options.length, entries.length * 3 + 1);
  assert.ok(reads < entries.length * 10, reads + " useCases reads");
  for (const option of options.slice(1)) {
    assert.match(text(option), /256 results, 256 stated by the source/);
  }
});

test("unselected counts agree with the index for whole phrases and both origins", () => {
  const entries = [
    entry("short", ["Check quotes", "the", "記事", "記事s"]),
    entry("split", ["Check dates", "Collect quotes"]),
    entry("long", ["Check the article quote", "Quotes to check", "記事s"]),
    entry("mixed", undefined, {
      useCases: {
        value: ["ＣＨＥＣＫ quote", "Check more quotes", "新聞記事集"],
        origin: "worked-out",
      },
    }),
    entry("endings", ["glass", "us", "news", "as"]),
    entry("stems", ["glas", "u", "new", "a", "s", "is"]),
    entry("substring", ["記事is", "記事s", "glass記事", "as記事"]),
  ];
  const view = useCaseBrowseView([...entries, structuredClone(entries[3])]);
  assertOptionCounts(entries, choices(view).slice(1));
});

test("keyboard selection announces the narrowed count and clearing restores unlabelled items", () => {
  const entries = [multi, inferred, unlabelled];
  const initial = useCaseBrowseView(entries, filters, query);
  assert.deepEqual(accessibilityProblems(initial), []);
  const order = checkKeyboardReadingOrder(initial);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.slice(0, 6).map((control) => control.label),
    ["Search text", "Task", "Category", "Type", "Use case", "Show results"],
  );
  assert.match(
    renderPage(initial),
    /aria-live="polite" aria-atomic="true">3 results/,
  );

  const chosen = submit(initial, /^Show results$/, {
    useCase: ["Check quotes"],
  });
  assert.deepEqual(chosen, {
    ok: true,
    filters: { ...filters, useCase: "Check quotes" },
    text: query,
  });
  const narrowed = useCaseBrowseView(entries, chosen.filters, chosen.text);
  assert.deepEqual(accessibilityProblems(narrowed), []);
  assert.match(
    renderUpdate(narrowed).announcement,
    /^1 result\b.*Check quotes/,
  );
  assert.deepEqual(elements(narrowed.body, "h3").map(text), [multi.name]);
  assert.deepEqual(choices(narrowed).map(text), choices(initial).map(text));
  assert.deepEqual(submit(narrowed, /^Show results$/), chosen);
  const clearName = "Clear use case filter (3 results)";
  assert.ok(
    checkKeyboardReadingOrder(narrowed).keyboardOrder.some(
      (control) => control.label === clearName,
    ),
  );
  const cleared = submit(narrowed, /^Clear use case filter/);
  assert.deepEqual(cleared, { ok: true, filters, text: query });
  const restored = useCaseBrowseView(entries, cleared.filters, cleared.text);
  assert.match(restored.announcement, /^3 results/);
  assert.ok(elements(restored.body, "h3").map(text).includes(unlabelled.name));
});

test("counts and results follow the index across pages, including longer phrases and ranking", () => {
  const entries = [
    entry("z", ["Check quotes"]),
    ...Array.from({ length: 7 }, (_, i) =>
      entry(String(i), ["check article quote"], {
        name: `Article ${i}`,
        description: "Journal",
      }),
    ),
    entry("split", ["check dates", "collect quotes"]),
  ];
  const active = { ...filters, useCase: "Check quotes" };
  const expected = searchIndex(entries, {
    text: query,
    filters: active,
    limit: 50,
  });
  assert.equal(expected.total, 8);
  const view = useCaseBrowseView(entries, active, query);
  assert.match(
    text(choices(view).find((node) => node.attrs.selected)),
    /Check quotes \(8 results/,
  );
  assert.deepEqual(
    elements(view.body, "h3").map(text),
    expected.hits.map((hit) => entries.find((item) => item.id === hit.id).name),
  );
});

test("a removed use case stays visible after refresh until cleared or replaced", () => {
  const selected = submit(
    useCaseBrowseView([multi, inferred], filters, query),
    /^Show results$/,
    { useCase: ["Check quotes"] },
  );
  const refreshed = useCaseBrowseView(
    [inferred, unlabelled],
    selected.filters,
    selected.text,
  );
  assert.deepEqual(accessibilityProblems(refreshed), []);
  assert.match(
    refreshed.announcement,
    /^0 results.*Check quotes.*no longer available.*Clear use case filter.*2 results/,
  );
  assert.deepEqual(elements(refreshed.body, "h3"), []);
  assert.match(
    text(choices(refreshed).find((node) => node.attrs.selected)),
    /Check quotes.*no longer available/,
  );
  assert.deepEqual(submit(refreshed, /^Clear use case filter/), {
    ok: true,
    filters,
    text: query,
  });
  const next = submit(refreshed, /^Show results$/, {
    useCase: ["Review long drafts"],
  });
  assert.deepEqual(
    elements(
      useCaseBrowseView([inferred, unlabelled], next.filters, next.text).body,
      "h3",
    ).map(text),
    [inferred.name],
  );
});

test("zero results can recover by removing a different filter without losing the use case", () => {
  const entries = [
    multi,
    entry("tool", ["Check dates"], { kind: stated("tool") }),
  ];
  const view = useCaseBrowseView(
    entries,
    { ...filters, useCase: "Check dates" },
    query,
  );
  assert.match(view.announcement, /^0 results/);
  const retry = submit(view, /^Remove the (kind|type) filter/);
  assert.deepEqual(retry, {
    ok: true,
    text: query,
    filters: {
      task: filters.task,
      category: filters.category,
      useCase: "Check dates",
    },
  });
  assert.deepEqual(
    elements(
      useCaseBrowseView(entries, retry.filters, retry.text).body,
      "h3",
    ).map(text),
    ["Journal tool"],
  );
});

test("browsing without a query handles missing and non-searchable labels and escapes wording", () => {
  const view = useCaseBrowseView([
    unlabelled,
    entry("punctuation", ["..."]),
    entry("quotes", ['Check "A & B"']),
  ]);
  assert.deepEqual(
    choices(view).map((node) => node.attrs.value),
    ["", 'Check "A & B"'],
  );
  assert.match(renderPage(view), /Check &quot;A &amp; B&quot;/);
  assert.match(view.announcement, /^3 results/);
});

test("an empty snapshot explains there are no entries even with search text", () => {
  for (const selected of [{ useCase: "Check quotes" }, {}]) {
    for (const search of ["journal", "..."]) {
      const { main, announcement } = renderUpdate(
        useCaseBrowseView([], selected, search),
      );
      assert.match(
        announcement,
        /^0 results.*There are no entries to browse\./,
      );
      assert.match(main, /There are no entries to browse\./);
      for (const output of [main, announcement]) {
        assert.doesNotMatch(
          output,
          /No results match|Try different words|clear the search text|Remove all filters/i,
        );
      }
    }
  }
});

test("refuses invalid submissions without changing the supplied values", () => {
  for (const bad of [
    { action: ["select-result"] },
    { useCase: ["one", "two"] },
    { useCase: [2] },
    { useCase: ["x".repeat(121)] },
    { useCase: ["..."] },
    { text: ["x".repeat(201)] },
    { text: ["a", "b"] },
    { kind: ["unknown"] },
    { category: ["unknown"] },
    { task: ["a", "b"] },
    { extra: ["yes"] },
  ]) {
    const values = { action: ["filter-index"], ...bad };
    const before = structuredClone(values);
    assert.equal(readUseCaseBrowseSelection(values).ok, false);
    assert.deepEqual(values, before);
  }
  assert.deepEqual(
    readUseCaseBrowseSelection({ action: ["filter-index"], useCase: [""] }),
    { ok: true, filters: {}, text: "" },
  );
});

test("a changed label can still match the old wording through the index", () => {
  const entries = [entry("new", ["Check article quotes"]), unlabelled];
  const active = { ...filters, useCase: "Check quotes" };
  const view = useCaseBrowseView(entries, active, query);
  assert.match(
    view.announcement,
    /^1 result\b.*Check quotes.*wording.*no longer listed/,
  );
  assert.doesNotMatch(view.announcement, /no longer available/);
  assert.match(
    text(choices(view).find((option) => option.attrs.selected)),
    /Check quotes.*1 result.*stated/,
  );
  assert.deepEqual(submit(view, /^Show results$/), {
    ok: true,
    filters: active,
    text: query,
  });
  assert.deepEqual(submit(view, /^Clear category filter/), {
    ok: true,
    text: query,
    filters: {
      task: filters.task,
      kind: filters.kind,
      useCase: active.useCase,
    },
  });
});

test("an unmatched search explains how to recover without offering a filter reset", () => {
  for (const selected of [{}, { ...filters, useCase: "Check quotes" }]) {
    const view = useCaseBrowseView([multi], selected, "museum");
    const { main, announcement } = renderUpdate(view);
    assert.match(announcement, /^0 results.*search text/i);
    assert.match(main, /No results match (this|the|your) search text/i);
    assert.doesNotMatch(main, /these filters|Remove all filters/i);
    const retry = submit(view, /^Show results$/, { text: [query] });
    assert.deepEqual(retry.filters, selected);
    const restored = useCaseBrowseView([multi], retry.filters, retry.text);
    assert.deepEqual(elements(restored.body, "h3").map(text), [multi.name]);
  }
});

test("removing all filters keeps the search text when no single change would help", () => {
  const view = useCaseBrowseView(
    [multi],
    { kind: "tool", category: "other", useCase: "Check dates" },
    query,
  );
  assert.match(view.announcement, /^0 results/);
  assert.doesNotMatch(view.announcement, /Clear use case filter/);
  const retry = submit(view, /^Remove all filters$/);
  assert.deepEqual(retry, { ok: true, text: query, filters: {} });
  const restored = useCaseBrowseView([multi], retry.filters, retry.text);
  assert.deepEqual(elements(restored.body, "h3").map(text), [multi.name]);
});
