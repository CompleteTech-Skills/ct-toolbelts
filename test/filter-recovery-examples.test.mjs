import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryExamples,
  DEFAULT_RECOVERY_SAMPLE_SIZE,
  filterRecoveryExamplesSection,
} from "../packages/picker/src/filter-recovery-examples.ts";
import {
  applyIndexFilters,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { actionForm, renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, options = {}) {
  return {
    id,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.category === undefined ? {} : { category: options.category }),
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function formValues(form) {
  // HTML normalizes line endings before decoding references in attributes.
  const html = renderNodes([form]).replace(/\r\n?/g, "\n");
  const data = new FormData();
  for (const [input] of html.matchAll(/<input\b[^>]*>/g)) {
    const attrs = {};
    for (const [, name, raw] of input.matchAll(/(\w+)="([^"]*)"/g)) {
      // The HTML tokenizer replaces nulls in quoted attributes.
      attrs[name] = raw
        .replaceAll("\0", "\uFFFD")
        .replaceAll("&#13;", "\r")
        .replaceAll("&#39;", "'")
        .replaceAll("&quot;", '"')
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
    }
    assert.equal(attrs.type, "hidden");
    data.append(attrs.name, attrs.value);
  }
  const params = new URLSearchParams(new URLSearchParams(data).toString());
  assert.deepEqual(params.getAll("action"), ["filter-index"]);
  const values = {};
  for (const [name, value] of params) (values[name] ??= []).push(value);
  return values;
}

test("returns no suggestions and no section when current filters already match", () => {
  const entries = [
    makeEntry("skill-1", "Secret scan", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];
  const filters = { task: "find secrets", category: "security", kind: "skill" };

  assert.deepEqual(buildFilterRecoveryExamples(entries, filters), {
    hasEmptyResults: false,
    currentCount: 1,
    sampleSize: DEFAULT_RECOVERY_SAMPLE_SIZE,
    suggestions: [],
  });
  assert.equal(filterRecoveryExamplesSection(entries, filters), null);
});

test("rejects invalid sampleSize values", () => {
  const entries = [];
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => buildFilterRecoveryExamples(entries, {}, { sampleSize: bad }),
      RangeError,
    );
    assert.throws(
      () => filterRecoveryExamplesSection(entries, {}, { sampleSize: bad }),
      RangeError,
    );
  }
});

test("composes suggestRemoval and applyIndexFilters, preserves other filters, caps sample, and matches submission", () => {
  const entries = [
    makeEntry("skill-1", "Scan Alpha", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [
          { verb: "find", object: "secrets" },
          { verb: "audit", object: "tokens" },
        ],
        origin: "stated",
      },
    }),
    makeEntry("tool-2", "Scan Beta", {
      kind: { value: "tool", origin: "worked-out" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("skill-3", "Scan Gamma", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("tool-4", "Scan Delta", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("skill-5", "Scan Epsilon", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("belt-other-cat", "Release Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("belt-other-task", "Audit Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = {
    task: "find secrets",
    category: "security",
    kind: "belt",
  };

  assert.equal(applyIndexFilters(entries, filters).length, 0);

  const expectedRanking = suggestRemoval(entries, filters);
  const result = buildFilterRecoveryExamples(entries, filters, {
    sampleSize: 3,
  });

  assert.equal(result.hasEmptyResults, true);
  assert.equal(result.currentCount, 0);
  assert.equal(result.sampleSize, 3);
  assert.deepEqual(
    result.suggestions.map((item) => ({
      filter: item.filter,
      found: item.found,
    })),
    expectedRanking,
  );

  const removeKind = result.suggestions.find((item) => item.filter === "kind");
  assert.ok(removeKind);
  assert.equal(removeKind.found, 5);
  assert.deepEqual(removeKind.preservedFilters, {
    task: "find secrets",
    category: "security",
  });
  assert.equal(removeKind.examples.length, 3);
  assert.equal(removeKind.remainingCount, 2);
  assert.deepEqual(removeKind.examples[0], {
    id: "skill-1",
    name: "Scan Alpha",
    duplicateName: false,
    kind: "skill",
    kindOrigin: "stated",
    category: "security",
    categoryOrigin: "worked-out",
    tasks: ["find secrets", "audit tokens"],
    taskOrigin: "stated",
    inferredFields: ["category"],
  });
  assert.deepEqual(removeKind.examples[1], {
    id: "tool-2",
    name: "Scan Beta",
    duplicateName: false,
    kind: "tool",
    kindOrigin: "worked-out",
    category: "security",
    categoryOrigin: "stated",
    tasks: ["find secrets"],
    taskOrigin: "worked-out",
    inferredFields: ["task", "kind"],
  });

  const section = filterRecoveryExamplesSection(entries, filters, {
    sampleSize: 3,
  });
  assert.ok(section);
  const html = renderNodes([section]);

  assert.match(html, /Scan Alpha/);
  assert.match(html, /<li>find secrets \(stated by the source\)<\/li>/);
  assert.match(html, /<li>audit tokens \(stated by the source\)<\/li>/);
  assert.match(
    html,
    /<li>find secrets \(inferred \(worked out by Tool Belts\)\)<\/li>/,
  );
  assert.match(html, /Scan Beta/);
  assert.match(html, /inferred \(worked out by Tool Belts\)/);
  assert.match(html, /stated by the source/);
  assert.match(html, /2 additional matches beyond this sample/);
  assert.doesNotMatch(html, /Scan Delta|Scan Epsilon/);

  // Verify each form submission reproduces the previewed matches in exact order
  const forms = findElements([section], (node) => node.tag === "form");
  assert.equal(forms.length, expectedRanking.length);
  for (let index = 0; index < forms.length; index += 1) {
    const suggestion = result.suggestions[index];
    const parsed = readIndexFilters(formValues(forms[index]));
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.filters, suggestion.preservedFilters);
    assert.deepEqual(
      keptFilterItems(section, suggestion.filter).map(visibleText),
      Object.entries(parsed.filters).map(([name, value]) =>
        name === "task" ? `task: "${value}"` : `${name}: ${value}`,
      ),
    );
    const submittedMatches = applyIndexFilters(entries, parsed.filters);
    assert.equal(submittedMatches.length, suggestion.found);
    assert.deepEqual(
      submittedMatches.slice(0, suggestion.examples.length).map((e) => e.id),
      suggestion.examples.map((e) => e.id),
    );
  }

  // Verify keyboard order and accessibility
  const problems = accessibilityProblems({
    title: "Browse index",
    body: [section],
    announcement: null,
  });
  assert.deepEqual(problems, []);
  const buttons = findElements([section], (node) => node.tag === "button");
  assert.equal(buttons.length, expectedRanking.length);
  assert.deepEqual(
    buttons.map((button) => button.children.join("")),
    expectedRanking.map(
      (s) =>
        `Remove the ${s.filter} filter (${s.found} ${s.found === 1 ? "result" : "results"})`,
    ),
  );
});

function keptFilterItems(section, removed) {
  const lists = findElements(
    [section],
    (node) =>
      node.tag === "ul" &&
      node.attrs["aria-labelledby"] ===
        "filter-recovery-examples-kept-" + removed,
  );
  assert.equal(lists.length, 1);
  const items = lists[0].children;
  assert.ok(items.every((item) => item.tag === "li"));
  return items;
}

test("removing category keeps a category-like phrase inside the submitted task", () => {
  const object = "logs, category: security";
  const task = "review " + object;
  const entries = Array.from({ length: 4 }, (_, index) =>
    checkIndexEntry(
      makeEntry(String(index), "Review " + index, {
        category: { value: "other", origin: "stated" },
        tasks: { value: [{ verb: "review", object }], origin: "stated" },
      }),
    ),
  );
  const filters = { task, category: "security", kind: "skill" };
  assert.deepEqual(applyIndexFilters(entries, filters), []);
  const section = filterRecoveryExamplesSection(entries, filters);
  const forms = findElements([section], (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  assert.equal(visibleText(forms[0]), "Remove the category filter (4 results)");
  const submitted = readIndexFilters(formValues(forms[0]));
  assert.deepEqual(submitted, { ok: true, filters: { task, kind: "skill" } });
  assert.deepEqual(applyIndexFilters(entries, submitted.filters), entries);
  assert.deepEqual(keptFilterItems(section, "category").map(visibleText), [
    'task: "' + submitted.filters.task + '"',
    "kind: " + submitted.filters.kind,
  ]);
});

test("quotes inside a kept task cannot end its label before a kind-like phrase", () => {
  const object = 'logs", kind: "belt';
  const task = "review " + object;
  const entry = checkIndexEntry(
    makeEntry("logs", "Review", {
      category: { value: "other", origin: "stated" },
      tasks: { value: [{ verb: "review", object }], origin: "stated" },
    }),
  );
  const section = filterRecoveryExamplesSection([entry], {
    task,
    category: "other",
    kind: "belt",
  });
  const [form] = findElements([section], (node) => node.tag === "form");
  assert.deepEqual(readIndexFilters(formValues(form)), {
    ok: true,
    filters: { task, category: "other" },
  });
  assert.deepEqual(keptFilterItems(section, "kind").map(visibleText), [
    'task: "review logs\\", kind: \\"belt"',
    "category: other",
  ]);
});

test("submitting a rendered removal form preserves the exact task and previewed ID", () => {
  for (const object of [
    "log\uFFFDfiles",
    "log\\u0000files",
    "log📄files",
    "log\r\nfiles",
    "log\rfiles",
    "log\nfiles",
    'log&#13;\r&"files"',
  ]) {
    const entries = [
      makeEntry("logs", "Log review", {
        tasks: { value: [{ verb: "review", object }], origin: "stated" },
      }),
    ].map(checkIndexEntry);
    const current = readIndexFilters({
      task: ["review " + object],
      kind: ["belt"],
    });
    assert.equal(current.ok, true);
    const { suggestions } = buildFilterRecoveryExamples(
      entries,
      current.filters,
    );
    const [preview] = suggestions;
    assert.equal(preview.filter, "kind");
    assert.deepEqual(
      preview.examples.map(({ id }) => id),
      ["logs"],
    );

    const section = filterRecoveryExamplesSection(entries, current.filters);
    const [form] = findElements([section], (node) => node.tag === "form");
    const submitted = readIndexFilters(formValues(form));
    assert.equal(submitted.ok, true);
    assert.deepEqual(submitted.filters, preview.preservedFilters);
    assert.deepEqual(
      applyIndexFilters(entries, submitted.filters).map(({ id }) => id),
      ["logs"],
    );
  }
});

test("direct recovery calls enforce the submitted task length before preview", () => {
  const object = "İ".repeat(120);
  const entries = [
    checkIndexEntry(
      makeEntry("case", "Investigation", {
        tasks: { value: [{ verb: "investigate", object }], origin: "stated" },
      }),
    ),
  ];
  // Each lowercased dotted I adds a combining dot but still matches.
  for (const extra of [0, 118, 119, 120]) {
    const task =
      "investigate " +
      object.slice(0, extra).toLowerCase() +
      object.slice(extra);
    assert.equal(task.length, 132 + extra);
    assert.deepEqual(applyIndexFilters(entries, { task }), entries);
    const filters = { task, kind: "belt" };
    const parsed = readIndexFilters({ task: [task], kind: ["belt"] });
    if (task.length > 250) {
      assert.equal(parsed.ok, false);
      for (const preview of [
        buildFilterRecoveryExamples,
        filterRecoveryExamplesSection,
      ]) {
        assert.throws(() => preview(entries, filters), {
          name: "RangeError",
          message: parsed.message,
        });
      }
    } else {
      assert.equal(parsed.ok, true);
      const [preview] = buildFilterRecoveryExamples(
        entries,
        filters,
      ).suggestions;
      assert.equal(preview.filter, "kind");
      assert.equal(preview.found, 1);
      const section = filterRecoveryExamplesSection(entries, filters);
      const [form] = findElements([section], (node) => node.tag === "form");
      assert.deepEqual(readIndexFilters(formValues(form)), {
        ok: true,
        filters: { task },
      });
    }
  }
});

test("direct calls treat an empty task as absent just like a submitted filter", () => {
  const entries = [checkIndexEntry(makeEntry("one", "One"))];
  assert.equal(
    buildFilterRecoveryExamples(entries, { task: "" }).currentCount,
    1,
  );
  assert.equal(filterRecoveryExamplesSection(entries, { task: "" }), null);
  const section = filterRecoveryExamplesSection([], { task: "" });
  assert.equal(
    findElements([section], (node) => node.tag === "form").length,
    0,
  );
});

test("rejects tasks that would change during HTML or form submission before preview", () => {
  for (const object of ["a\0b", "a\ud800b", "a\udc00b"]) {
    const entries = [
      checkIndexEntry(
        makeEntry("logs", "Log review", {
          tasks: { value: [{ verb: "review", object }], origin: "stated" },
        }),
      ),
    ];
    const task = "review " + object;
    const current = readIndexFilters({ task: [task], kind: ["belt"] });
    assert.equal(current.ok, true);
    assert.deepEqual(applyIndexFilters(entries, { task }), entries);

    // A raw hidden field would silently submit a different filter.
    const raw = actionForm("filter-index", { task });
    const submitted = readIndexFilters(formValues(raw));
    assert.deepEqual(submitted, {
      ok: true,
      filters: { task: "review a\uFFFDb" },
    });
    assert.deepEqual(applyIndexFilters(entries, submitted.filters), []);

    for (const preview of [
      buildFilterRecoveryExamples,
      filterRecoveryExamplesSection,
    ]) {
      assert.throws(() => preview(entries, current.filters), /task filter/i);
    }
  }
});

function visibleText(node) {
  return renderNodes([node])
    .replace(/<[^>]*>/g, "")
    .replaceAll("&quot;", '"')
    .replace(/[ \t\n\f\r]+/g, " ")
    .trim();
}

test("detects canonically equivalent and case-folded names before sampling", () => {
  const filters = { kind: "belt" };
  for (const names of [
    ["ΟΣ", "οσ"],
    ["Café", "Cafe\u0301"],
    ["Straße", "STRASSE"],
    ["STRAẞE", "strasse"],
    ["\u13A0", "\uAB70"], // Cherokee A
  ]) {
    const entries = names.map((name, i) =>
      checkIndexEntry(makeEntry(String(i), name)),
    );
    for (const sampleSize of [1, 3]) {
      const { suggestions } = buildFilterRecoveryExamples(entries, filters, {
        sampleSize,
      });
      assert.deepEqual(
        suggestions[0].examples.map(({ name, duplicateName }) => [
          name,
          duplicateName,
        ]),
        names.slice(0, sampleSize).map((name) => [name, true]),
      );
      const section = filterRecoveryExamplesSection(entries, filters, {
        sampleSize,
      });
      assert.deepEqual(
        findElements([section], (node) => node.tag === "li").map(
          (row) => visibleText(row).split(" — ")[0],
        ),
        names.slice(0, sampleSize).map((name, i) => name + " [id: " + i + "]"),
      );
    }
  }
  const distinct = ["I", "ı", "İ"].map((name) =>
    checkIndexEntry(makeEntry(name, name)),
  );
  const { suggestions } = buildFilterRecoveryExamples(distinct, filters);
  assert.ok(suggestions[0].examples.every((example) => !example.duplicateName));
});

test("a literal name resembling an ID label cannot impersonate another row", () => {
  const entries = ["Audit", "Audit", "Audit [id: 0]"].map((name, i) =>
    checkIndexEntry(makeEntry(String(i), name)),
  );
  const section = filterRecoveryExamplesSection(entries, { kind: "belt" });
  const rows = findElements([section], (node) => node.tag === "li");
  assert.equal(new Set(rows.map(visibleText)).size, 3);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(
      findElements([row], (node) => node.tag === "code").map(visibleText),
      ["[id: " + index + "]"],
    );
  }
});

test("an ID containing a label delimiter cannot absorb part of the name", () => {
  for (const prefix of ["0]", "0"]) {
    const entries = [
      makeEntry(prefix + " [id: 1", "Audit"),
      makeEntry("1", "Audit [id: " + prefix),
    ].map(checkIndexEntry);
    const section = filterRecoveryExamplesSection(entries, { kind: "belt" });
    const rows = findElements([section], (node) => node.tag === "li");
    assert.equal(new Set(rows.map(visibleText)).size, 2);
    assert.ok(rows.every((row) => visibleText(row).includes("[id: ")));
  }
});

test("adds IDs to names that read alike after HTML whitespace collapse", () => {
  const entries = [
    makeEntry("a", "Log review"),
    makeEntry("b", "Log  review"),
    makeEntry("c", " LOG\t\r\n\freview "),
  ].map(checkIndexEntry);
  const { suggestions } = buildFilterRecoveryExamples(entries, {
    kind: "belt",
  });
  assert.ok(suggestions[0].examples.every((example) => example.duplicateName));
  const section = filterRecoveryExamplesSection(entries, { kind: "belt" });
  const rows = findElements([section], (node) => node.tag === "li");
  assert.deepEqual(
    rows.map((row) => visibleText(row).split(" — ")[0]),
    ["Log review [id: a]", "Log review [id: b]", "LOG review [id: c]"],
  );
});

test("duplicate names stay distinct when IDs contain whitespace or literal escapes", () => {
  const ids = [
    "audit one",
    "audit  one",
    "audit\tone",
    "audit\r\none",
    "audit\\u0020\\u0020one",
    " audit one",
    "audit\0one",
    "audit\ud800one",
    "audit\uFFFDone",
    "audit\\u0000one",
  ];
  const entries = ids.map((id) => checkIndexEntry(makeEntry(id, "Audit")));
  const section = filterRecoveryExamplesSection(
    entries,
    { kind: "belt" },
    { sampleSize: ids.length },
  );
  const rows = findElements([section], (node) => node.tag === "li");
  assert.doesNotMatch(renderNodes([section]), /[\0\p{Surrogate}]/u);
  const labels = rows.map(visibleText);
  for (const label of labels) assert.match(label, /^Audit \[id: /);
  assert.equal(new Set(labels).size, ids.length);
});

test("duplicate names keep visibly distinct IDs after NFC and zero-width space removal", () => {
  const ids = ["audit", "au\u200bdit", "caf\u00e9", "cafe\u0301"];
  const entries = ids.map((id) => checkIndexEntry(makeEntry(id, "Audit")));
  const filters = { kind: "belt" };
  const options = { sampleSize: ids.length };
  const { suggestions } = buildFilterRecoveryExamples(
    entries,
    filters,
    options,
  );
  assert.deepEqual(
    suggestions[0].examples.map(({ id }) => id),
    ids,
  );

  const section = filterRecoveryExamplesSection(entries, filters, options);
  const labels = findElements([section], (node) => node.tag === "code").map(
    (node) => visibleText(node).normalize("NFC").replaceAll("\u200b", ""),
  );
  assert.deepEqual(labels, [
    "[id: audit]",
    "[id: au\\u200bdit]",
    "[id: caf\\u00e9]",
    "[id: cafe\\u0301]",
  ]);
});

test("ID escapes preserve controls, both halves of supplementary characters and literal escapes", () => {
  const ids = ["a\u0001\u007fb", "a📄b", "a📅b", "a\\ud83d\\udcc4b"];
  const entries = ids.map((id) => checkIndexEntry(makeEntry(id, "Audit")));
  const section = filterRecoveryExamplesSection(
    entries,
    { kind: "belt" },
    { sampleSize: ids.length },
  );
  assert.deepEqual(
    findElements([section], (node) => node.tag === "code").map(visibleText),
    [
      "[id: a\\u0001\\u007fb]",
      "[id: a\\ud83d\\udcc4b]",
      "[id: a\\ud83d\\udcc5b]",
      "[id: a\\\\ud83d\\\\udcc4b]",
    ],
  );
});

function sampleTaskItems(section) {
  const examples = findElements([section], (node) =>
    node.attrs.id?.startsWith("filter-recovery-examples-item-"),
  );
  return findElements(
    examples.flatMap((example) => example.children),
    (node) => node.tag === "li",
  );
}

test("shows nulls and unpaired surrogates in recovered task text without losing them", () => {
  const objects = ["a\0b", "a\udc00b", "a\uFFFDb", "a\\u0000b"];
  const entry = checkIndexEntry(
    makeEntry("logs", "Logs\0\udc00", {
      tasks: {
        value: objects.map((object) => ({ verb: "review", object })),
        origin: "stated",
      },
    }),
  );
  const section = filterRecoveryExamplesSection([entry], {
    task: "review other",
  });
  assert.doesNotMatch(renderNodes([section]), /[\0\p{Surrogate}]/u);
  const tasks = sampleTaskItems(section);
  assert.equal(new Set(tasks.map(visibleText)).size, objects.length);
});

test("distinguishes exact task labels and kept filters despite whitespace collapse", () => {
  const entries = ["log files", "log  files"].map((object, index) =>
    checkIndexEntry(
      makeEntry(String(index), "Review", {
        tasks: { value: [{ verb: "review", object }], origin: "stated" },
      }),
    ),
  );
  const sections = entries.map((entry) =>
    filterRecoveryExamplesSection(entries, {
      task: "review " + entry.tasks.value[0].object,
      kind: "belt",
    }),
  );
  const tasks = sections.map((section) =>
    visibleText(sampleTaskItems(section)[0]),
  );
  const summaries = sections.map((section) =>
    visibleText(keptFilterItems(section, "kind")[0]),
  );
  assert.notEqual(tasks[0], tasks[1]);
  assert.notEqual(summaries[0], summaries[1]);
});

for (const [difference, objects, escape] of [
  ["zero-width space", ["logs", "lo\u200bgs", "lo\\u200bgs"], "\\u200b"],
  ["canonical spelling", ["café", "cafe\u0301"], "\\u0301"],
  [
    "direction and control characters",
    ["logs", "lo\u202egs", "lo\u0001gs"],
    "\\u202e",
  ],
  [
    "supplementary variation selector",
    ["logs", "logs\u{e0100}", "logs\u{e0101}"],
    "\\udb40\\udd00",
  ],
]) {
  test(`kept task and sample distinguish ${difference} when the other match is hidden`, () => {
    const entries = [objects, ...objects.map((object) => [object])].map(
      (values, index) =>
        checkIndexEntry(
          makeEntry(String(index), "Review", {
            tasks: {
              value: values.map((object) => ({ verb: "review", object })),
              origin: "stated",
            },
          }),
        ),
    );
    const visible = (node) =>
      visibleText(node)
        .normalize("NFC")
        .replace(/\p{Default_Ignorable_Code_Point}/gu, "");
    const labels = objects.map((object, index) => {
      const task = "review " + object;
      const section = filterRecoveryExamplesSection(
        entries,
        { task, kind: "belt" },
        { sampleSize: 1 },
      );
      const [form] = findElements([section], (node) => node.tag === "form");
      const submitted = readIndexFilters(formValues(form));
      assert.deepEqual(submitted, { ok: true, filters: { task } });
      assert.deepEqual(
        applyIndexFilters(entries, submitted.filters).map(({ id }) => id),
        ["0", String(index + 1)],
      );

      const tasks = sampleTaskItems(section).map((node) =>
        visible(node).replace(/ \(stated by the source\)$/, ""),
      );
      assert.equal(new Set(tasks).size, objects.length);
      assert.ok(tasks[1].includes(escape));
      assert.doesNotMatch(visibleText(section), /[\p{Bidi_Control}\p{Cc}]/u);
      const summary = keptFilterItems(section, "kind").map(visible);
      assert.deepEqual(summary, [`task: "${tasks[index]}"`]);
      return summary[0];
    });
    assert.equal(new Set(labels).size, objects.length);
  });
}

test("distinguishes identical names including matches beyond the sample", () => {
  const entries = [
    makeEntry("skill-a", "Shared Name", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("skill-b", "shared name", {
      kind: { value: "tool", origin: "worked-out" },
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("skill-c", "Shared Name", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];
  const filters = {
    task: "find secrets",
    category: "security",
    kind: "belt",
  };

  const result = buildFilterRecoveryExamples(entries, filters, {
    sampleSize: 2,
  });
  assert.equal(result.suggestions.length, 1);
  assert.equal(result.suggestions[0].remainingCount, 1);
  assert.equal(result.suggestions[0].examples[0].duplicateName, true);
  assert.equal(result.suggestions[0].examples[1].duplicateName, true);

  const section = filterRecoveryExamplesSection(entries, filters, {
    sampleSize: 2,
  });
  assert.ok(section);
  const html = renderNodes([section]);
  const text = visibleText(section);
  assert.match(text, /Shared Name \[id: skill-a\]/);
  assert.match(text, /shared name \[id: skill-b\]/);
  assert.match(html, /1 additional match beyond this sample/);

  const problems = accessibilityProblems({
    title: "Browse index",
    body: [section],
    announcement: null,
  });
  assert.deepEqual(problems, []);
});

test("shows IDs for names shared across different filter removals before sampling", () => {
  const entries = [
    makeEntry("logs", "Audit", {
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "review", object: "logs" }], origin: "stated" },
    }),
    makeEntry("links", "AUDIT", {
      category: { value: "other", origin: "stated" },
      tasks: { value: [{ verb: "check", object: "links" }], origin: "stated" },
    }),
  ].map(checkIndexEntry);
  const filters = { task: "check links", category: "security" };
  const { suggestions } = buildFilterRecoveryExamples(entries, filters);
  assert.deepEqual(
    suggestions.flatMap(({ filter, examples }) =>
      examples.map(({ id, duplicateName }) => [filter, id, duplicateName]),
    ),
    [
      ["task", "logs", true],
      ["category", "links", true],
    ],
  );
  const text = visibleText(filterRecoveryExamplesSection(entries, filters));
  assert.match(text, /Audit \[id: logs\]/);
  assert.match(text, /AUDIT \[id: links\]/);

  // Move the second namesake beyond the category sample.
  const first = { ...entries[1], id: "other", name: "Link checker" };
  const combined = [first, ...entries];
  const options = { sampleSize: 1 };
  const result = buildFilterRecoveryExamples(combined, filters, options);
  assert.deepEqual(
    result.suggestions.flatMap(({ examples }) =>
      examples.map(({ id, duplicateName }) => [id, duplicateName]),
    ),
    [
      ["other", false],
      ["logs", true],
    ],
  );
  const capped = filterRecoveryExamplesSection(combined, filters, options);
  const cappedText = visibleText(capped);
  assert.match(cappedText, /Audit \[id: logs\]/);
  assert.match(cappedText, /Link checker \[id: other\]/);
  assert.doesNotMatch(cappedText, /AUDIT|\[id: links\]/);
});

test("keeps a task containing a comma distinct from two separate tasks", () => {
  const entries = [
    makeEntry("one", "Combined", {
      tasks: {
        value: [{ verb: "review", object: "logs, check links" }],
        origin: "stated",
      },
    }),
    makeEntry("two", "Separate", {
      tasks: {
        value: [
          { verb: "review", object: "logs" },
          { verb: "check", object: "links" },
        ],
        origin: "stated",
      },
    }),
  ].map(checkIndexEntry);
  assert.deepEqual(applyIndexFilters(entries, { task: "check links" }), [
    entries[1],
  ]);
  const section = filterRecoveryExamplesSection(entries, {
    task: "check files",
  });
  const examples = findElements([section], (node) =>
    node.attrs.id?.startsWith("filter-recovery-examples-item-"),
  );
  assert.deepEqual(
    examples.map((example) =>
      findElements(example.children, (node) => node.tag === "li").map((item) =>
        renderNodes(item.children),
      ),
    ),
    [
      ["review logs, check links (stated by the source)"],
      [
        "review logs (stated by the source)",
        "check links (stated by the source)",
      ],
    ],
  );
});

test("handles entries without tasks or category cleanly", () => {
  const entries = [
    makeEntry("tool-bare", "Minimal Tool", {
      kind: { value: "tool", origin: "stated" },
    }),
  ];
  const filters = {
    kind: "belt",
  };

  const result = buildFilterRecoveryExamples(entries, filters);
  assert.equal(result.suggestions.length, 1);
  assert.deepEqual(result.suggestions[0].examples[0], {
    id: "tool-bare",
    name: "Minimal Tool",
    duplicateName: false,
    kind: "tool",
    kindOrigin: "stated",
    category: null,
    categoryOrigin: null,
    tasks: [],
    taskOrigin: null,
    inferredFields: [],
  });

  const section = filterRecoveryExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /No other filters remain active\./);
  assert.match(html, /Minimal Tool/);
  assert.match(html, /tasks: none listed/);
  assert.doesNotMatch(html, /inferred/);
});

test("does not promise results when dropping a single filter cannot recover anything", () => {
  const entries = [
    makeEntry("skill-1", "Format code", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "software-development", origin: "stated" },
      tasks: { value: [{ verb: "format", object: "code" }], origin: "stated" },
    }),
  ];
  const filters = {
    category: "other",
    kind: "belt",
  };

  assert.deepEqual(suggestRemoval(entries, filters), []);
  assert.deepEqual(buildFilterRecoveryExamples(entries, filters), {
    hasEmptyResults: true,
    currentCount: 0,
    sampleSize: DEFAULT_RECOVERY_SAMPLE_SIZE,
    suggestions: [],
  });

  const section = filterRecoveryExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /No single filter removal returns any results/);
  assert.match(html, /Remove all filters/);
  assert.doesNotMatch(html, /<li\b/);
  assert.doesNotMatch(html, /additional match/);

  const forms = findElements([section], (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  assert.deepEqual(readIndexFilters(formValues(forms[0])), {
    ok: true,
    filters: {},
  });

  const problems = accessibilityProblems({
    title: "Browse index",
    body: [section],
    announcement: null,
  });
  assert.deepEqual(problems, []);
});

test("omits remove-all button when no filters are active and index is empty", () => {
  const section = filterRecoveryExamplesSection([], {});
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Removing filters will not return any results/);
  assert.equal(
    findElements([section], (node) => node.tag === "form").length,
    0,
  );
  assert.deepEqual(
    accessibilityProblems({
      title: "Browse index",
      body: [section],
      announcement: null,
    }),
    [],
  );
});

test("escapes hostile entry names, IDs, and task text", () => {
  const entries = [
    makeEntry('xss"id<1>', '<img src=x onerror="bad">', {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "<script>bad</script>" }],
        origin: "stated",
      },
    }),
    makeEntry("xss-2", '<img src=x onerror="bad">', {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "<script>bad</script>" }],
        origin: "stated",
      },
    }),
  ];
  const filters = {
    task: "check <script>bad</script>",
    category: "security",
    kind: "belt",
  };

  const section = filterRecoveryExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /&lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.match(html, /xss&quot;id&lt;1&gt;/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img|<script>/);
});

test("does not mutate caller entries or filters", () => {
  const entries = [
    makeEntry("tool-1", "Lint Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "lint", object: "files" }], origin: "stated" },
    }),
  ];
  const filters = {
    task: "lint files",
    category: "testing-and-quality",
    kind: "belt",
  };
  const entriesBefore = structuredClone(entries);
  const filtersBefore = structuredClone(filters);

  buildFilterRecoveryExamples(entries, filters);
  filterRecoveryExamplesSection(entries, filters);

  assert.deepEqual(entries, entriesBefore);
  assert.deepEqual(filters, filtersBefore);
});
