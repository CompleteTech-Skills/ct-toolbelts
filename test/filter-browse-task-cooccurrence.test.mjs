import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  browseTaskCooccurrenceSection,
  browseTaskCooccurrenceView,
  buildBrowseTaskCooccurrence,
} from "../packages/picker/src/filter-browse-task-cooccurrence.ts";
import {
  applyIndexFilters,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function makeEntry(
  id,
  {
    category = "testing-and-quality",
    kind = "belt",
    tasks = [],
    taskOrigin = "stated",
  } = {},
) {
  return {
    id,
    name: `Entry ${id}`,
    kind: { value: kind, origin: "stated" },
    ...(category === null
      ? {}
      : { category: { value: category, origin: "stated" } }),
    ...(tasks.length === 0
      ? {}
      : {
          tasks: {
            value: tasks.map(([verb, object]) => ({ verb, object })),
            origin: taskOrigin,
          },
        }),
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function descendants(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    descendants(node.children, predicate, found);
  }
  return found;
}

function hiddenValues(form) {
  return Object.fromEntries(
    descendants(
      form.children,
      (node) => node.tag === "input" && node.attrs.type === "hidden",
    ).map((input) => [input.attrs.name, input.attrs.value]),
  );
}

function readRenderedSwitch(html) {
  // HTML normalizes newlines before decoding character references.
  const source = html.replace(/\r\n?/g, "\n").replaceAll("\0", "\uFFFD");
  const forms = [...source.matchAll(/<form\b[^>]*>(.*?)<\/form>/gs)];
  assert.equal(forms.length, 1);
  const data = new FormData();
  for (const [, name, value] of forms[0][1].matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
  )) {
    data.append(
      name,
      value
        .replaceAll("&#13;", "\r")
        .replaceAll("&#39;", "'")
        .replaceAll("&quot;", '"')
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
    );
  }
  const body = new URLSearchParams(data).toString();
  const values = {};
  for (const [name, value] of new URLSearchParams(body)) {
    (values[name] ??= []).push(value);
  }
  return readIndexFilters(values);
}

function assertCountsMatchFilteredIds(entries, filters, summary) {
  const actualCurrentIds = [
    ...new Set(applyIndexFilters(entries, filters).map((entry) => entry.id)),
  ].sort();
  assert.deepEqual(summary.currentIds, actualCurrentIds);
  assert.equal(summary.currentTotal, actualCurrentIds.length);
  const currentSet = new Set(actualCurrentIds);

  for (const option of summary.options) {
    const expectedFilters = {};
    if (filters.category !== undefined) {
      expectedFilters.category = filters.category;
    }
    if (filters.kind !== undefined) {
      expectedFilters.kind = filters.kind;
    }
    expectedFilters.task = option.task;
    assert.deepEqual(option.filters, expectedFilters);

    const actualMatchedIds = [
      ...new Set(
        applyIndexFilters(entries, option.filters).map((entry) => entry.id),
      ),
    ].sort();
    const expectedRemainingIds = actualMatchedIds.filter((id) =>
      currentSet.has(id),
    );
    const expectedAdditionalIds = actualMatchedIds.filter(
      (id) => !currentSet.has(id),
    );

    assert.deepEqual(option.matchedIds, actualMatchedIds);
    assert.deepEqual(option.remainingIds, expectedRemainingIds);
    assert.deepEqual(option.additionalIds, expectedAdditionalIds);
    assert.equal(option.total, actualMatchedIds.length);
    assert.equal(option.remaining, expectedRemainingIds.length);
    assert.equal(option.additional, expectedAdditionalIds.length);
    assert.equal(option.stated + option.workedOut, actualMatchedIds.length);
  }
}

test("tasks shared across multiple belts report exact remaining, additional and total counts", () => {
  const entries = [
    makeEntry("belt-a", {
      kind: "belt",
      tasks: [
        ["check", "links"],
        ["audit", "headings"],
        ["verify", "images"],
      ],
    }),
    makeEntry("belt-b", {
      kind: "belt",
      tasks: [
        ["check", "links"],
        ["audit", "headings"],
      ],
    }),
    makeEntry("belt-c", {
      kind: "belt",
      tasks: [
        ["audit", "headings"],
        ["test", "forms"],
      ],
    }),
    makeEntry("belt-d", {
      kind: "belt",
      category: "security",
      tasks: [
        ["audit", "headings"],
        ["scan", "secrets"],
      ],
    }),
  ];
  const filters = {
    category: "testing-and-quality",
    kind: "belt",
    task: "check links",
  };

  const summary = buildBrowseTaskCooccurrence(entries, filters);
  assert.equal(summary.hasCategory, true);
  assert.equal(summary.activeTaskMissing, false);
  assertCountsMatchFilteredIds(entries, filters, summary);

  assert.deepEqual(
    summary.options.map((option) => ({
      task: option.task,
      remaining: option.remaining,
      additional: option.additional,
      total: option.total,
    })),
    [
      { task: "audit headings", remaining: 2, additional: 1, total: 3 },
      { task: "verify images", remaining: 1, additional: 0, total: 1 },
    ],
  );

  // belt-d is in another category, so it must not be added.
  const auditOption = summary.options.find(
    (option) => option.task === "audit headings",
  );
  assert.deepEqual(auditOption.remainingIds, ["belt-a", "belt-b"]);
  assert.deepEqual(auditOption.additionalIds, ["belt-c"]);

  const view = browseTaskCooccurrenceView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);

  const forms = descendants(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 2);
  assert.deepEqual(hiddenValues(forms[0]), {
    action: "filter-index",
    category: "testing-and-quality",
    kind: "belt",
    task: "audit headings",
  });
  assert.deepEqual(hiddenValues(forms[1]), {
    action: "filter-index",
    category: "testing-and-quality",
    kind: "belt",
    task: "verify images",
  });

  const html = renderPage(view);
  assert.match(html, /2 stay, 1 added, 3 total/);
  assert.match(html, /1 stays, 0 added, 1 total/);
});

test("lookalike task switches name a distinguishing result and submit the exact spelling", () => {
  const single = ["audit", "page headings"];
  const double = ["audit", "page  headings"];
  const active = ["check", "links"];
  const entries = [
    makeEntry("a-shared", { tasks: [active, single, double] }),
    makeEntry("belt-b", { tasks: [active, single] }),
    makeEntry("belt-c", { tasks: [active, double] }),
  ].map(checkIndexEntry);
  const filters = { category: "testing-and-quality", task: "check links" };
  const view = browseTaskCooccurrenceView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const forms = descendants(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 2);
  for (const [task, id] of [
    ["audit page headings", "belt-b"],
    ["audit page  headings", "belt-c"],
  ]) {
    const form = forms.find((form) => hiddenValues(form).task === task);
    assert.ok(form);
    const [button] = descendants(
      form.children,
      (node) => node.tag === "button",
    );
    assert.ok(renderNodes(button.children).includes("Entry " + id));
    const submitted = readRenderedSwitch(renderNodes([form]));
    assert.deepEqual(submitted, { ok: true, filters: { ...filters, task } });
    assert.deepEqual(
      applyIndexFilters(entries, submitted.filters).map((entry) => entry.id),
      ["a-shared", id],
    );
  }
});

test("switches spell out differences when the results have identical names", () => {
  const objects = [
    "page headings",
    "page  headings",
    "page\theadings",
    "café",
    "cafe\u0301",
  ];
  const entries = objects.map((object, i) =>
    checkIndexEntry({
      ...makeEntry("belt-" + i, { tasks: [["audit", object]] }),
      name: "Shared name",
    }),
  );
  const view = browseTaskCooccurrenceView(entries, {
    category: "testing-and-quality",
  });
  const buttons = descendants(view.body, (node) => node.tag === "button");
  assert.equal(buttons.length, objects.length);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const labels = buttons.map((button) =>
    renderNodes(button.children).normalize("NFC").replace(/\s+/g, " "),
  );
  assert.equal(new Set(labels).size, objects.length);
  assert.ok(labels.some((label) => label.includes("2 spaces")));
  assert.ok(labels.some((label) => label.includes("tab")));
});

function renderedSwitches(view) {
  // Page text crosses UTF-8 directly. Updates carry HTML in a JSON string.
  return [
    Buffer.from(renderPage(view)).toString(),
    JSON.parse(JSON.stringify(renderUpdate(view))).main,
  ];
}

for (const [difference, first, second, firstDetail, secondDetail] of [
  [
    "spaces",
    "page links",
    "page  links",
    "page [1 space] links",
    "page [2 spaces] links",
  ],
  [
    "keyboard whitespace",
    "page links",
    "page\ufefflinks",
    "page [1 space] links",
    "page[U+FEFF]links",
  ],
  ["invisible characters", "links", "li\u200bnks", "links", "li[U+200B]nks"],
  ["Unicode composition", "café", "cafe\u0301", "caf[U+00E9]", "cafe[U+0301]"],
]) {
  test(
    "page and update distinguish the active task from its only switch in both directions for " +
      difference,
    () => {
      const a = ["check", first];
      const b = ["check", second];
      const entries = [
        makeEntry("belt-a", { tasks: [a, b] }),
        makeEntry("belt-b", { tasks: [a] }),
        makeEntry("belt-c", { tasks: [b] }),
      ].map(checkIndexEntry);
      const initial = { category: "testing-and-quality", task: a.join(" ") };
      let filters = initial;
      for (const [current, target, currentId, targetId, next] of [
        [firstDetail, secondDetail, "belt-b", "belt-c", b],
        [secondDetail, firstDetail, "belt-c", "belt-b", a],
      ]) {
        const summary = buildBrowseTaskCooccurrence(entries, filters);
        assert.deepEqual(summary.currentIds, ["belt-a", currentId]);
        assert.deepEqual(summary.options[0].matchedIds, ["belt-a", targetId]);
        const view = browseTaskCooccurrenceView(entries, filters);
        assert.deepEqual(accessibilityProblems(view), []);
        const { keyboardOrder } = checkKeyboardReadingOrder(view);
        assert.equal(keyboardOrder.length, 1);
        const activeSpelling = "spelled check [1 space] " + current;
        const targetSpelling = "spelled check [1 space] " + target;
        assert.ok(keyboardOrder[0].label.includes(targetSpelling));
        assert.ok(renderUpdate(view).announcement.includes(activeSpelling));
        assert.ok(
          renderPage(view)
            .match(/<div id="announcement"[^>]*>(.*?)<\/div>/s)[1]
            .includes(activeSpelling),
        );
        assert.deepEqual(
          browseTaskCooccurrenceSection(entries, filters),
          view.body[0],
        );
        const expected = { ...filters, task: next.join(" ") };
        for (const html of renderedSwitches(view)) {
          const [, text] = html.match(
            /<p id="task-cooccurrence-summary">(.*?)<\/p>/s,
          );
          assert.ok(text.includes(activeSpelling));
          const [, label] = html.match(/<button\b[^>]*>(.*?)<\/button>/s);
          assert.ok(label.includes(targetSpelling));
          const submitted = readRenderedSwitch(html);
          assert.deepEqual(submitted, { ok: true, filters: expected });
          assert.deepEqual(
            applyIndexFilters(entries, submitted.filters).map(({ id }) => id),
            ["belt-a", targetId],
          );
          filters = submitted.filters;
        }
      }
      assert.deepEqual(filters, initial);
    },
  );
}

test("multiple lookalikes spell out the task even with distinct result names and counts", () => {
  const single = ["check", "page links"];
  const double = ["check", "page  links"];
  const tab = ["check", "page\tlinks"];
  const entries = [
    makeEntry("belt-a", { tasks: [single, double, tab, ["audit", "images"]] }),
    makeEntry("belt-b", { tasks: [double] }),
    makeEntry("belt-c", { tasks: [tab] }),
  ].map(checkIndexEntry);
  const view = browseTaskCooccurrenceView(entries, {
    category: "testing-and-quality",
    task: "CHECK PAGE LINKS",
  });
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const labels = checkKeyboardReadingOrder(view).keyboardOrder.map(
    (control) => control.label,
  );
  assert.ok(labels.some((label) => label.includes("page [2 spaces] links")));
  assert.ok(labels.some((label) => label.includes("page [tab] links")));
  assert.doesNotMatch(
    labels.find((label) => label.includes("audit images")),
    /spelled/,
  );
});

function renderedLabelsByTask(objects, names) {
  const entries = objects.map((object, i) =>
    checkIndexEntry({
      ...makeEntry("belt-" + i, { tasks: [["check", object]] }),
      name: names[i],
    }),
  );
  const filters = { category: "testing-and-quality" };
  const view = browseTaskCooccurrenceView(entries, filters);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  return renderedSwitches(view).map((html) => {
    const labels = new Map();
    for (const [form] of html.matchAll(/<form\b[^>]*>.*?<\/form>/gs)) {
      const submitted = readRenderedSwitch(form);
      assert.equal(submitted.ok, true);
      const task = submitted.filters.task;
      const i = objects.findIndex((object) => task === "check " + object);
      assert.notEqual(i, -1);
      assert.deepEqual(submitted.filters, { ...filters, task });
      assert.deepEqual(applyIndexFilters(entries, submitted.filters), [
        entries[i],
      ]);
      const [, label] = form.match(/<button\b[^>]*>(.*?)<\/button>/s);
      labels.set(task, label);
    }
    const visible = [...labels.values()].map((label) =>
      label.replace(/[\u200b\u2060]/gu, "").replace(/\s+/g, " "),
    );
    assert.equal(new Set(visible).size, objects.length);
    return labels;
  });
}

for (const [scenario, result] of [
  ["identical", "A"],
  ["visually identical", "A\u200b"],
]) {
  test(`page and update distinguish ${scenario} labels after adding result names`, () => {
    const suffix = " (stated by the source) — 1 stays, 0 added, 1 total";
    const objects = [
      "page links",
      "page  links",
      "page links" + suffix + " — includes A",
    ];
    const names = [result + suffix, "B", "C"];
    for (const labels of renderedLabelsByTask(objects, names)) {
      assert.match(
        labels.get("check page links"),
        /^Choice 1 — Switch task .* — includes A/,
      );
      assert.match(
        labels.get("check " + objects[2]),
        /^Choice 2 — Switch task /,
      );
      assert.match(
        labels.get("check page  links"),
        /^Switch task .* — includes B$/,
      );
    }
  });
}

test("keyboard labels stay distinct when a zero-width no-break space is read as whitespace", () => {
  const entries = ["page links", "page\ufefflinks"].map((object, i) =>
    checkIndexEntry(makeEntry("belt-" + i, { tasks: [["check", object]] })),
  );
  const view = browseTaskCooccurrenceView(entries, {
    category: "testing-and-quality",
  });
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
});

for (const [scenario, names] of [
  ["distinct", ["Alpha", "Beta", "Gamma"]],
  ["identical", ["Shared", "Shared", "Shared"]],
  ["visually identical", ["Shared", "Sha\u200bred", "Shar\u2060ed"]],
]) {
  test("zero-width task differences with " + scenario + " result names", () => {
    const objects = ["links", "li\u200bnks", "li\u2060nks"];
    for (const labels of renderedLabelsByTask(objects, names)) {
      if (scenario === "distinct") {
        for (const [i, object] of objects.entries()) {
          assert.ok(
            labels.get("check " + object).endsWith("includes " + names[i]),
          );
        }
      } else {
        assert.match(labels.get("check links"), /spelled .*links$/);
        assert.match(labels.get("check li\u200bnks"), /li\[U\+200B\]nks$/);
        assert.match(labels.get("check li\u2060nks"), /li\[U\+2060\]nks$/);
      }
    }
  });
}

function renderedSummary(html) {
  return html.match(/<p id="task-cooccurrence-summary">(.*?)<\/p>/s)[1];
}

for (const [code, character] of [
  ["0000", "\0"],
  ["D800", "\ud800"],
  ["DFFF", "\udfff"],
]) {
  test(
    "a supplied active U+" + code + " is distinct from switching to U+FFFD",
    () => {
      const active = ["check", "li" + character + "nks"];
      const next = ["check", "li\uFFFDnks"];
      const entries = [
        makeEntry("belt-a", { tasks: [active, next] }),
        makeEntry("belt-b", { tasks: [active] }),
        makeEntry("belt-c", { tasks: [next] }),
      ].map(checkIndexEntry);
      const supplied = readIndexFilters({
        category: ["testing-and-quality"],
        task: [active.join(" ")],
      });
      assert.equal(supplied.ok, true);
      const { filters } = supplied;
      const summary = buildBrowseTaskCooccurrence(entries, filters);
      assert.deepEqual(summary.currentIds, ["belt-a", "belt-b"]);
      const view = browseTaskCooccurrenceView(entries, filters);
      const spelling = "spelled check [1 space] li[U+" + code + "]nks";
      const target = "spelled check [1 space] li[U+FFFD]nks";
      assert.ok(
        checkKeyboardReadingOrder(view).keyboardOrder[0].label.includes(target),
      );
      assert.ok(renderUpdate(view).announcement.includes(spelling));
      assert.ok(
        renderPage(view)
          .match(/<div id="announcement"[^>]*>(.*?)<\/div>/s)[1]
          .includes(spelling),
      );
      for (const html of renderedSwitches(view)) {
        assert.ok(renderedSummary(html).includes(spelling));
        assert.ok(
          html.match(/<button\b[^>]*>(.*?)<\/button>/s)[1].includes(target),
        );
        const submitted = readRenderedSwitch(html);
        assert.deepEqual(submitted, {
          ok: true,
          filters: { ...filters, task: next.join(" ") },
        });
        assert.deepEqual(
          applyIndexFilters(entries, submitted.filters).map(({ id }) => id),
          ["belt-a", "belt-c"],
        );
      }
    },
  );
}

test("unrepresentable active text stays explicit alone and after refresh", () => {
  const task = ["check", "li\ud800nks"];
  const filters = { category: "testing-and-quality", task: task.join(" ") };
  const entry = checkIndexEntry(makeEntry("belt", { tasks: [task] }));
  for (const entries of [[entry], []]) {
    const view = browseTaskCooccurrenceView(entries, filters);
    const spelling = "spelled check [1 space] li[U+D800]nks";
    assert.ok(view.announcement.includes(spelling));
    for (const html of renderedSwitches(view)) {
      assert.doesNotMatch(html, /[\ud800\ufffd]/u);
      assert.ok(renderedSummary(html).includes(spelling));
      if (entries.length === 0) {
        assert.ok(
          html.match(/<p>(.*?)no longer available/s)[1].includes(spelling),
        );
        assert.ok(
          html.match(/<button\b[^>]*>(.*?)<\/button>/s)[1].includes(spelling),
        );
        assert.deepEqual(readRenderedSwitch(html), {
          ok: true,
          filters: { category: filters.category },
        });
      }
    }
  }
});

test("unavailable character annotations and literal brackets stay distinct before and after switching", () => {
  const nul = ["check", "li\0nks"];
  const literal = ["check", "li[U+0000]nks"];
  const entries = [
    makeEntry("belt-a", { tasks: [nul] }),
    makeEntry("belt-b", { tasks: [literal] }),
  ].map(checkIndexEntry);
  const filters = { category: "testing-and-quality" };
  const view = browseTaskCooccurrenceView(entries, filters);
  const annotated = "spelled check [1 space] li[U+0000]nks";
  const bracketed = "spelled check [1 space] li[U+005B]U+0000[U+005D]nks";
  for (const html of renderedSwitches(view)) {
    const unavailable = html.match(/<li>(?!<form)(.*?)<\/li>/s)[1];
    assert.ok(unavailable.includes(annotated));
    assert.ok(
      html.match(/<button\b[^>]*>(.*?)<\/button>/s)[1].includes(bracketed),
    );
    const submitted = readRenderedSwitch(html);
    assert.deepEqual(submitted, {
      ok: true,
      filters: { ...filters, task: literal.join(" ") },
    });
    assert.deepEqual(applyIndexFilters(entries, submitted.filters), [
      entries[1],
    ]);
  }

  const shared = checkIndexEntry(makeEntry("both", { tasks: [literal, nul] }));
  const active = browseTaskCooccurrenceView([shared], {
    ...filters,
    task: literal.join(" "),
  });
  assert.ok(active.announcement.includes(bracketed));
  for (const html of renderedSwitches(active)) {
    assert.ok(renderedSummary(html).includes(bracketed));
    assert.ok(html.match(/<li>(.*?)<\/li>/s)[1].includes(annotated));
    assert.doesNotMatch(html, /<form\b/);
  }
});

test("two unavailable rows distinguish literal brackets even across invisible differences", () => {
  const entries = ["li\0[U+D800]nks", "li[U+0000]\u200b\ud800nks"].map(
    (object, i) =>
      checkIndexEntry(makeEntry("belt-" + i, { tasks: [["check", object]] })),
  );
  const view = browseTaskCooccurrenceView(entries, {
    category: "testing-and-quality",
  });
  for (const html of renderedSwitches(view)) {
    assert.ok(
      html.includes(
        "spelled check [1 space] li[U+0000][U+005B]U+D800[U+005D]nks",
      ),
    );
    assert.ok(
      html.includes(
        "spelled check [1 space] li[U+005B]U+0000[U+005D][U+200B][U+D800]nks",
      ),
    );
    assert.doesNotMatch(html, /<form\b/);
  }
});

test("an unavailable name containing a spelling hint cannot duplicate a completed row", () => {
  const entries = [
    "li\0nks",
    "li[U+0000]nks",
    "li\0nks — spelled check [1 space] li[U+0000]nks",
  ].map((object, i) =>
    checkIndexEntry(makeEntry("belt-" + i, { tasks: [["check", object]] })),
  );
  const view = browseTaskCooccurrenceView(entries, {
    category: "testing-and-quality",
  });
  for (const html of renderedSwitches(view)) {
    const rows = [...html.matchAll(/<li>(.*?)<\/li>/gs)].map(
      ([, text]) => text,
    );
    assert.equal(new Set(rows).size, entries.length);
    assert.ok(rows.some((row) => row.includes("li[U+005B]U+0000[U+005D]nks")));
  }
});

for (const [label, character] of [
  ["NUL", "\0"],
  ["lone high surrogate", "\ud800"],
  ["lone low surrogate", "\udfff"],
]) {
  test(
    label +
      " is unavailable on page and update without switching to the replacement character",
    () => {
      const active = ["check", "links"];
      const unsafe = ["audit", "page" + character + "headings"];
      const replacement = ["audit", "page\uFFFDheadings"];
      const entries = [
        makeEntry("current", { tasks: [active, unsafe] }),
        makeEntry("replacement", { tasks: [replacement] }),
      ].map(checkIndexEntry);
      const filters = {
        category: "testing-and-quality",
        kind: "belt",
        task: "check links",
      };
      const [preview] = buildBrowseTaskCooccurrence(entries, filters).options;
      assert.deepEqual(preview.matchedIds, ["current"]);
      const view = browseTaskCooccurrenceView(entries, filters);
      for (const html of renderedSwitches(view)) {
        assert.doesNotMatch(html, /<form\b|<button\b|name="task"/);
        assert.match(html, /audit page.*headings/i);
        assert.match(html, /unavailable.*character/i);
        assert.doesNotMatch(html, /Choose a task/);
      }
      assert.match(view.announcement, /0 other tasks available/);

      // Both spellings are now candidates. Only the real U+FFFD may be submitted.
      const candidates = [
        entries[0],
        checkIndexEntry(
          makeEntry("replacement", { tasks: [active, replacement] }),
        ),
      ];
      const both = browseTaskCooccurrenceView(candidates, filters);
      assert.deepEqual(accessibilityProblems(both), []);
      assert.match(both.announcement, /1 other task available/);
      for (const html of renderedSwitches(both)) {
        const submitted = readRenderedSwitch(html);
        assert.deepEqual(submitted, {
          ok: true,
          filters: { ...filters, task: "audit page\uFFFDheadings" },
        });
        assert.deepEqual(
          applyIndexFilters(candidates, submitted.filters).map(
            (entry) => entry.id,
          ),
          ["replacement"],
        );
      }
    },
  );
}

for (const [label, object, other] of [
  ["a valid surrogate pair", "page\u{1f4c4}headings", "page\uFFFDheadings"],
  ["CRLF", "page\r\nheadings"],
  ["lone carriage returns and literal references", 'page\r"headings"\r&#13;'],
]) {
  test("rendered task switch preserves " + label, () => {
    const entries = [
      makeEntry("current", {
        tasks: [
          ["check", "links"],
          ["audit", object],
        ],
      }),
      makeEntry("additional", { tasks: [["audit", object]] }),
      makeEntry("other", {
        tasks: [["audit", other ?? object.replace(/\r\n?/g, "\n")]],
      }),
    ].map(checkIndexEntry);
    const filters = {
      category: "testing-and-quality",
      kind: "belt",
      task: "check links",
    };
    const [preview] = buildBrowseTaskCooccurrence(entries, filters).options;
    assert.deepEqual(preview.matchedIds, ["additional", "current"]);

    for (const html of renderedSwitches(
      browseTaskCooccurrenceView(entries, filters),
    )) {
      assert.match(html, /1 stays, 1 added, 2 total/);
      const submitted = readRenderedSwitch(html);
      assert.equal(submitted.ok, true);
      const ids = applyIndexFilters(entries, submitted.filters)
        .map((entry) => entry.id)
        .sort();
      assert.deepEqual(ids, preview.matchedIds);
      assert.deepEqual(submitted.filters, preview.filters);
    }
  });
}

for (const [origins, expected] of [
  [
    ["stated", "worked-out"],
    "mixed origins: 1 stated, 1 worked out by Tool Belts",
  ],
  [["worked-out"], "worked out by Tool Belts"],
  [["stated"], "stated by the source"],
]) {
  test("single-task summary keeps " + expected + " after submission", () => {
    const tasks = [
      ["check", "links"],
      ["check", "LINKS"],
    ];
    const entries = origins.map((taskOrigin, i) =>
      checkIndexEntry(makeEntry("belt-" + i, { tasks, taskOrigin })),
    );
    entries.push(
      entries[0],
      checkIndexEntry(makeEntry("other-kind", { tasks, kind: "skill" })),
      checkIndexEntry(
        makeEntry("other-category", {
          tasks,
          category: "security",
          taskOrigin: "worked-out",
        }),
      ),
    );
    const scope = { category: "testing-and-quality", kind: "belt" };
    const initial = browseTaskCooccurrenceView(entries, scope);
    for (const html of renderedSwitches(initial)) {
      const submitted = readRenderedSwitch(html);
      assert.deepEqual(submitted, {
        ok: true,
        filters: { ...scope, task: "check links" },
      });
      const selected = browseTaskCooccurrenceView(entries, submitted.filters);
      for (const result of renderedSwitches(selected)) {
        const summary = renderedSummary(result);
        assert.ok(summary.includes(expected), summary);
        assert.match(result, /No other tasks to switch to/);
        assert.doesNotMatch(result, /<form\b/);
      }
    }
  });
}

test("mixed origins mark worked-out labels and count stated vs worked-out entries", () => {
  const entries = [
    makeEntry("belt-stated", {
      kind: "belt",
      taskOrigin: "stated",
      tasks: [
        ["check", "links"],
        ["inspect", "contrast"],
        ["review", "copy"],
      ],
    }),
    makeEntry("belt-worked", {
      kind: "belt",
      taskOrigin: "worked-out",
      tasks: [
        ["check", "links"],
        ["inspect", "contrast"],
        ["trace", "focus"],
      ],
    }),
    makeEntry("belt-extra-worked", {
      kind: "belt",
      taskOrigin: "worked-out",
      tasks: [["inspect", "contrast"]],
    }),
  ];
  const filters = {
    category: "testing-and-quality",
    kind: "belt",
    task: "check links",
  };

  const summary = buildBrowseTaskCooccurrence(entries, filters);
  assertCountsMatchFilteredIds(entries, filters, summary);

  const byTask = new Map(
    summary.options.map((option) => [option.task, option]),
  );
  const inspect = byTask.get("inspect contrast");
  const review = byTask.get("review copy");
  const trace = byTask.get("trace focus");

  assert.equal(inspect.labelOrigin, "mixed");
  assert.equal(inspect.hasWorkedOutLabel, true);
  assert.equal(inspect.stated, 1);
  assert.equal(inspect.workedOut, 2);
  assert.equal(inspect.currentStated, 1);
  assert.equal(inspect.currentWorkedOut, 1);

  assert.equal(review.labelOrigin, "stated");
  assert.equal(review.hasWorkedOutLabel, false);
  assert.equal(review.stated, 1);
  assert.equal(review.workedOut, 0);

  assert.equal(trace.labelOrigin, "worked-out");
  assert.equal(trace.hasWorkedOutLabel, true);
  assert.equal(trace.stated, 0);
  assert.equal(trace.workedOut, 1);

  const view = browseTaskCooccurrenceView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /mixed origins: 1 stated, 2 worked out by Tool Belts/);
  assert.match(html, /worked out by Tool Belts/);
  assert.match(html, /stated by the source/);
});

test("single-task result reports no other tasks to switch to", () => {
  const entries = [
    makeEntry("belt-only", {
      kind: "belt",
      tasks: [["check", "links"]],
    }),
    makeEntry("belt-duplicate", {
      kind: "belt",
      tasks: [
        ["check", "links"],
        ["CHECK", "LINKS"],
      ],
    }),
  ];
  const filters = {
    category: "testing-and-quality",
    kind: "belt",
    task: "check links",
  };

  const summary = buildBrowseTaskCooccurrence(entries, filters);
  assertCountsMatchFilteredIds(entries, filters, summary);
  assert.equal(summary.currentTotal, 2);
  assert.deepEqual(summary.options, []);

  const view = browseTaskCooccurrenceView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.equal(descendants(view.body, (node) => node.tag === "form").length, 0);
  assert.match(renderNodes(view.body), /No other tasks to switch to/);
});

test("replacement task preserves kind so matches of other kinds are excluded", () => {
  const entries = [
    makeEntry("belt-1", {
      kind: "belt",
      tasks: [
        ["check", "links"],
        ["scan", "headers"],
      ],
    }),
    makeEntry("skill-same-task", {
      kind: "skill",
      tasks: [["scan", "headers"]],
    }),
    makeEntry("tool-same-task", {
      kind: "tool",
      tasks: [["scan", "headers"]],
    }),
    makeEntry("belt-2", {
      kind: "belt",
      tasks: [["scan", "headers"]],
    }),
  ];
  const filters = {
    category: "testing-and-quality",
    kind: "belt",
    task: "check links",
  };

  const summary = buildBrowseTaskCooccurrence(entries, filters);
  assertCountsMatchFilteredIds(entries, filters, summary);

  assert.equal(summary.options.length, 1);
  const scan = summary.options[0];
  assert.equal(scan.task, "scan headers");
  assert.deepEqual(scan.matchedIds, ["belt-1", "belt-2"]);
  assert.deepEqual(scan.remainingIds, ["belt-1"]);
  assert.deepEqual(scan.additionalIds, ["belt-2"]);
  assert.equal(scan.total, 2);
  assert.equal(scan.remaining, 1);
  assert.equal(scan.additional, 1);

  // Confirm unconstrained count would have been larger.
  const withoutKind = applyIndexFilters(entries, {
    category: "testing-and-quality",
    task: "scan headers",
  });
  assert.equal(withoutKind.length, 4);
});

test("refresh removing active task flags it without changing filters automatically", () => {
  const refreshedEntries = [
    makeEntry("belt-new", {
      kind: "belt",
      tasks: [["verify", "cookies"]],
    }),
  ];
  const filters = {
    category: "testing-and-quality",
    kind: "belt",
    task: "check links",
  };
  const before = structuredClone(filters);
  const entriesBefore = structuredClone(refreshedEntries);

  const summary = buildBrowseTaskCooccurrence(refreshedEntries, filters);
  assert.equal(summary.activeTaskMissing, true);
  assert.equal(summary.currentTotal, 0);
  assert.deepEqual(summary.currentIds, []);
  assert.deepEqual(summary.options, []);
  assert.deepEqual(filters, before, "filters must not be mutated");
  assert.deepEqual(summary.activeFilters, before);
  assert.deepEqual(
    refreshedEntries,
    entriesBefore,
    "entries must not be mutated",
  );
  assertCountsMatchFilteredIds(refreshedEntries, filters, summary);

  const view = browseTaskCooccurrenceView(refreshedEntries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /no longer available after refresh/);
  assert.match(html, /Filters are never changed without your choice/);

  // Only a user-submitted form clears the missing task while keeping category & kind.
  const forms = descendants(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  assert.deepEqual(hiddenValues(forms[0]), {
    action: "filter-index",
    category: "testing-and-quality",
    kind: "belt",
  });
});

test("no category filter returns null section and accessible guidance view", () => {
  const entries = [
    makeEntry("belt-1", {
      kind: "belt",
      tasks: [
        ["check", "links"],
        ["scan", "headers"],
      ],
    }),
  ];
  const filters = { kind: "belt", task: "check links" };
  assert.equal(browseTaskCooccurrenceSection(entries, filters), null);

  const view = browseTaskCooccurrenceView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(renderNodes(view.body), /Choose a category first/);
});
