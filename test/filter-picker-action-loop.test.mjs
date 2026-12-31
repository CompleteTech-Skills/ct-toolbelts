import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { createFilterPickerActionLoop } from "../packages/picker/src/filter-picker-action-loop.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const documents = "documents-and-files";
const data = "data-and-analysis";
const task = "convert PDF files";
const marked = (value) => ({ value, origin: "stated" });
const reader = {
  id: "reader",
  name: "PDF reader",
  description: "Convert PDF files.",
  kind: marked("skill"),
  sources: marked(["example"]),
  private: false,
  mayBeSaved: true,
};
const table = {
  ...reader,
  id: "table",
  name: "PDF tables",
  category: marked(data),
};
const belt = {
  ...reader,
  id: "kit",
  kind: marked("belt"),
  name: "PDF kit",
  sources: marked(["saved"]),
  version: "1",
};
const tool = {
  ...reader,
  id: "extract",
  name: "PDF extractor",
  kind: marked("tool"),
};

function beltMatch(entry, source = "saved") {
  return {
    candidate: { source, entry },
    covers: true,
    matched: [],
    missing: [],
  };
}

function picker(entries, overrides = {}) {
  const resolved = [];
  const scored = [];
  const loop = createFilterPickerActionLoop({
    index: { all: () => entries },
    skillsById: new Map(
      entries
        .filter((entry) => entry.kind.value !== "belt")
        .map(({ id, name }) => [
          id,
          { id, name, origin: null, foundOn: ["example"], listings: [] },
        ]),
    ),
    beltsById: new Map([[belt.id, beltMatch(belt)]]),
    resolveItems(target) {
      resolved.push(target);
      const rows = target.kind === "belt" ? [reader] : target.rows;
      return {
        ok: true,
        value: {
          name: "Preview",
          items: rows.map((row) => ({
            id: row.id,
            name: row.name,
            kind: row.kind === "tool" ? "tool" : "skill",
            trust: "Trust not known",
            provider: null,
            tokens: 40,
          })),
        },
      };
    },
    previewScore(request) {
      scored.push(request);
      return {
        score: calculateLoadScore({
          items: request.items.map(({ kind, tokens }) => ({
            kind,
            tokens,
            loaded: true,
          })),
          totalContext: 10000,
        }),
        estimate: false,
        personPresent: true,
      };
    },
    ...overrides,
  });
  return { loop, resolved, scored };
}

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

// Read the controls that would be submitted, including the selected options
// and empty fields. Never reconstruct hidden filter or paging values.
function fields(loop, button, changes = {}) {
  const view = loop.currentView();
  assert.deepEqual(accessibilityProblems(view), []);
  const form = elements(view.body).find(
    (node) =>
      node.tag === "form" &&
      elements(node.children).some(
        (child) =>
          child.tag === "button" &&
          child.attrs.type === "submit" &&
          !child.attrs.disabled &&
          (child.attrs.id === button || child.children.join("") === button),
      ),
  );
  assert.ok(form, button);
  const values = {};
  for (const { tag, attrs, children } of elements(form.children)) {
    if (tag !== "input" && tag !== "select") continue;
    const { name } = attrs;
    let value = attrs.value;
    if (tag === "select") {
      const selected =
        children.find((option) => option.attrs.selected) ?? children[0];
      value = changes[name] ?? selected.attrs.value;
      assert.ok(
        children.some((option) => option.attrs.value === value),
        name,
      );
    } else if (attrs.type === "search") value = changes[name] ?? value;
    (values[name] ??= []).push(value);
  }
  assert.equal(values.action.length, 1);
  return values;
}

async function submit(loop, button, changes) {
  const values = fields(loop, button, changes);
  const update = await loop.actions[values.action[0]](values);
  assert.deepEqual(update, renderUpdate(loop.currentView()));
  assert.deepEqual(accessibilityProblems(loop.currentView()), []);
  return update;
}

function checkOrigins(html) {
  assert.match(html, /documents-and-files \(worked out by Tool Belts\)/);
  assert.match(html, /convert PDF files \(worked out by Tool Belts\)/);
  assert.match(html, /skill \(stated by the source\)/);
}

test("browse before typing, open the visible result and return to the same filtered page", async () => {
  const { loop, resolved, scored } = picker([table, reader]);
  const page = await loop.page();
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /Browse by category/);
  assert.deepEqual(fields(loop, "filter-submit"), {
    action: ["filter-index"],
    text: [""],
    task: [""],
    category: [""],
    kind: [""],
  });
  const browse = await submit(loop, "browse-category-" + documents);
  assert.match(browse.announcement, /1 of 1 result/);
  assert.equal(loop.currentSnapshot().text, "");
  assert.deepEqual([...loop.currentSnapshot().skillsById.keys()], [reader.id]);
  const first = await submit(loop, "filter-submit", { task, kind: "skill" });
  checkOrigins(first.main);
  const oldForm = fields(loop, "select-result-0");
  const preview = await submit(loop, "select-result-0");
  assert.match(preview.main, /Load score/);
  assert.doesNotMatch(preview.main, /value="(?:load|score)-items"/);
  checkOrigins(preview.main);
  assert.deepEqual(resolved[0].ids, [reader.id]);
  assert.equal(scored[0].target.listings[0].id, reader.id);
  const back = await submit(loop, "Back to search results");
  checkOrigins(back.main);
  assert.deepEqual(fields(loop, "filter-submit"), {
    action: ["filter-index"],
    text: [""],
    task: [task],
    category: [documents],
    kind: ["skill"],
  });
  const changed = await submit(loop, "browse-category-" + data);
  assert.match(changed.main, /PDF tables/);
  assert.deepEqual(fields(loop, "filter-submit").task, [task]);
  assert.deepEqual(fields(loop, "filter-submit").kind, ["skill"]);
  assert.deepEqual(
    loop.currentSnapshot().rows.map((row) => row.id),
    [table.id],
  );
  await loop.actions["select-result"](oldForm);
  await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [reader.id],
  });
  assert.equal(resolved.length, 1);
  assert.equal(scored.length, 1);
  await submit(loop, "select-result-0");
  assert.deepEqual(resolved[1].ids, [table.id]);
});

test("the suggested removal keeps task and category and announces the new count", async () => {
  const { loop } = picker([table, reader]);
  const empty = await submit(loop, "filter-submit", {
    category: documents,
    kind: "tool",
    task,
  });
  assert.match(
    empty.announcement,
    /0 results; remove the type filter \(1 result\)/i,
  );
  assert.deepEqual(loop.currentSnapshot().rows, []);
  assert.deepEqual(fields(loop, "remove-filter-kind"), {
    action: ["filter-index"],
    task: [task],
    category: [documents],
  });
  const found = await submit(loop, "remove-filter-kind");
  assert.match(found.announcement, /1 of 1 result, page 1/);
  assert.deepEqual(fields(loop, "filter-submit"), {
    action: ["filter-index"],
    text: [""],
    task: [task],
    category: [documents],
    kind: [""],
  });
  checkOrigins(found.main);
});

test("removing the last filter opens the promised results while clearing the form returns to browse", async () => {
  const { loop, resolved } = picker([reader]);
  const empty = await submit(loop, "filter-submit", { kind: "tool" });
  assert.match(empty.announcement, /remove the type filter \(1 result\)/i);
  const found = await submit(loop, "remove-filter-kind");
  assert.match(found.announcement, /1 of 1 result, page 1/);
  checkOrigins(found.main);
  assert.deepEqual(fields(loop, "filter-submit").kind, [""]);
  assert.deepEqual([...loop.currentSnapshot().skillsById.keys()], [reader.id]);
  const preview = await submit(loop, "select-result-0");
  checkOrigins(preview.main);
  assert.deepEqual(resolved[0].ids, [reader.id]);
  assert.deepEqual(await submit(loop, "Back to search results"), found);

  await submit(loop, "filter-submit", { kind: "tool" });
  const cleared = await submit(loop, "filter-submit", { kind: "" });
  assert.match(cleared.announcement, /Browse by category/);
  assert.equal(loop.currentSnapshot(), null);
});

test("removing the only category pages through all kinds and limits previews to the current page", async () => {
  const { loop, resolved } = picker([reader, belt, tool], { limit: 2 });
  await submit(loop, "filter-submit", { category: "security" });
  const first = await submit(loop, "remove-filter-category");
  assert.match(first.announcement, /2 of 3 results, page 1/);
  assert.deepEqual(
    loop.currentSnapshot().rows.map((row) => row.id),
    [tool.id, belt.id],
  );
  assert.deepEqual(fields(loop, "filter-submit").category, [""]);
  const old = fields(loop, "select-result-1");
  await submit(loop, "select-result-1");
  assert.equal(resolved[0].id, belt.id);
  await submit(loop, "Back to search results");
  const next = await submit(loop, "page-next");
  assert.match(next.announcement, /1 of 3 results, page 2/);
  assert.deepEqual(
    loop.currentSnapshot().rows.map((row) => row.id),
    [reader.id],
  );
  assert.equal(loop.currentSnapshot().beltsById.size, 0);
  await loop.actions["select-result"](old);
  assert.equal(resolved.length, 1);
  await submit(loop, "select-result-0");
  assert.deepEqual(resolved[1].ids, [reader.id]);
  await submit(loop, "Back to search results");
  assert.deepEqual(await submit(loop, "page-prev"), first);
});

test("clearing an obscuring category keeps search text, task and type", async () => {
  const { loop, resolved } = picker([table, tool]);
  await submit(loop, "filter-submit", {
    text: "extractor",
    category: data,
    kind: "tool",
    task,
  });
  const found = await submit(loop, "clear-hidden-category");
  assert.match(found.announcement, /1 of 1 result/);
  assert.deepEqual(fields(loop, "filter-submit"), {
    action: ["filter-index"],
    text: ["extractor"],
    task: [task],
    category: [""],
    kind: ["tool"],
  });
  await submit(loop, "select-result-0");
  assert.equal(resolved[0].rows[0].kind, "tool");
});

test("search and paging restrict item and belt actions to the visible snapshot", async () => {
  const { loop, resolved, scored } = picker([reader, belt], { limit: 1 });
  await submit(loop, "browse-category-" + documents);
  await loop.actions.search({ action: ["search"], text: ["PDF"] });
  assert.deepEqual(fields(loop, "filter-submit").category, [documents]);
  assert.deepEqual([...loop.currentSnapshot().beltsById.keys()], [belt.id]);
  assert.equal(loop.currentSnapshot().skillsById.size, 0);
  const preview = await submit(loop, "select-result-0");
  assert.match(preview.main, /belt \(stated by the source\)/);
  assert.equal(resolved[0].match.candidate.entry.id, belt.id);
  await submit(loop, "Back to search results");
  await submit(loop, "page-next");
  assert.equal(loop.currentSnapshot().beltsById.size, 0);
  for (const values of [
    { action: ["view-belt"], belt: [belt.id] },
    { action: ["pick-items"], item: [reader.id, reader.id] },
    { action: ["pick-items"], item: reader.id },
    { action: ["select-result"], id: [reader.id, reader.id] },
    { action: ["filter-index"], kind: ["skill", "belt"] },
    { action: ["filter-index"], category: ["invalid"] },
  ]) {
    const failed = await loop.actions[values.action[0]](values);
    assert.match(failed.main, /class="error"/);
    assert.equal(resolved.length, 1);
    assert.equal(scored.length, 1);
    assert.equal(loop.currentSnapshot().rows[0].id, reader.id);
  }
  await submit(loop, "select-result-0");
  const back = await submit(loop, "Back to search results");
  assert.match(back.announcement, /1 of 2 results, page 2/);
  assert.deepEqual(fields(loop, "select-result-0").offset, ["1"]);
});

test("a new saved version under the same ID requires a refresh on the current filtered page", async () => {
  const indexed = { ...belt, version: "1.0.0", category: marked(documents) };
  const replacement = {
    ...indexed,
    version: "2.0.0",
    category: marked("security"),
    description: "Scan packages.",
  };
  const { loop, resolved, scored } = picker([tool, indexed], {
    limit: 1,
    beltsById: new Map([[indexed.id, beltMatch(replacement)]]),
  });
  await submit(loop, "browse-category-" + documents);
  await submit(loop, "page-next");
  const form = fields(loop, "select-result-0");
  assert.deepEqual(form.id, [indexed.id]);
  assert.deepEqual(form.offset, ["1"]);
  const before = loop.currentSnapshot();
  const failed = await submit(loop, "select-result-0");
  assert.equal(resolved.length, 0);
  assert.equal(scored.length, 0);
  assert.equal(before.beltsById.has(indexed.id), false);
  assert.match(failed.announcement, /refresh/i);
  assert.match(failed.main, /refresh/i);
  assert.doesNotMatch(failed.main, /Load score/);
  assert.equal(loop.currentSnapshot(), before);
  assert.deepEqual(fields(loop, "filter-submit").category, [documents]);
  assert.deepEqual(fields(loop, "select-result-0"), form);
  await submit(loop, "page-prev");
  await submit(loop, "select-result-0");
  assert.deepEqual(resolved[0].ids, [tool.id]);
});

for (const [reason, indexed, candidate, source] of [
  ["wrong kind", {}, { kind: marked("tool") }],
  ["wrong ID", {}, { id: "other" }],
  ["wrong version", {}, { version: "2" }],
  ["wrong origin", {}, {}, "imported"],
  ["inconsistent candidate origin", {}, { sources: marked(["imported"]) }],
  ["unknown origin", { sources: marked(["example"]) }, belt],
  ["conflicting origins", { sources: marked(["saved", "imported"]) }, belt],
  ["missing version", { version: undefined }],
  ["blank version", { version: " " }],
]) {
  test(`direct belt preview requires a refresh for a record with ${reason}`, async () => {
    const entry = { ...belt, ...indexed };
    const match = beltMatch({ ...entry, ...candidate }, source);
    const { loop, resolved, scored } = picker([entry], {
      beltsById: new Map([[entry.id, match]]),
    });
    await submit(loop, "filter-submit", { kind: "belt" });
    const failed = await loop.actions["view-belt"]({
      action: ["view-belt"],
      belt: [entry.id],
    });
    assert.equal(loop.currentSnapshot().beltsById.size, 0);
    assert.match(failed.announcement, /refresh/i);
    assert.equal(resolved.length, 0);
    assert.equal(scored.length, 0);
  });
}

test("imported and public belts preview with their indexed origins", async () => {
  for (const [source, label] of [
    ["imported", "imported"],
    ["public", "public-belt-list"],
  ]) {
    const entry = { ...belt, sources: marked([label]) };
    const { loop, scored } = picker([entry], {
      beltsById: new Map([[entry.id, beltMatch(entry, source)]]),
    });
    await submit(loop, "filter-submit", { kind: "belt" });
    await submit(loop, "select-result-0");
    assert.equal(scored[0].target.match.candidate.source, source);
  }
});

test("a late preview cannot replace a newer category or restore an old snapshot", async () => {
  const pending = Promise.withResolvers();
  const { loop } = picker([reader, table], {
    resolveItems: () => pending.promise,
  });
  await submit(loop, "browse-category-" + documents);
  const opening = loop.actions["select-result"](
    fields(loop, "select-result-0"),
  );
  const newer = await submit(loop, "browse-category-" + data);
  pending.resolve({ ok: false, message: "Old failure" });
  assert.deepEqual(await opening, newer);
  assert.equal(loop.currentSnapshot().rows[0].id, table.id);
  await submit(loop, "filter-submit", { category: "" });
  assert.equal(loop.currentSnapshot(), null);
});

test("failed resolution keeps the filters and never scores a selection", async () => {
  const { loop, scored } = picker([reader], {
    resolveItems: () => {
      throw new Error("unavailable");
    },
  });
  await submit(loop, "browse-category-" + documents);
  const failed = await submit(loop, "select-result-0");
  assert.match(failed.announcement, /Could not resolve/);
  assert.deepEqual(fields(loop, "filter-submit").category, [documents]);
  assert.equal(scored.length, 0);
});

test("the shared item and belt actions preview only the requested visible records", async () => {
  const { loop, resolved, scored } = picker([belt, tool, reader]);
  await submit(loop, "browse-category-" + documents);
  const items = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [reader.id, tool.id],
  });
  assert.deepEqual(resolved[0].ids, [reader.id, tool.id]);
  assert.deepEqual(
    scored[0].items.map((item) => item.id),
    [reader.id, tool.id],
  );
  checkOrigins(items.main);
  assert.doesNotMatch(items.main, /PDF kit/);
  await submit(loop, "Back to search results");
  const kit = await loop.actions["view-belt"]({
    action: ["view-belt"],
    belt: [belt.id],
  });
  assert.match(kit.main, /Load score/);
  assert.equal(resolved[1].kind, "belt");
  assert.equal(scored[1].target.id, belt.id);
});

test("malformed actions and missing selection records leave the results available", async () => {
  const { loop, resolved, scored } = picker([reader, belt], {
    skillsById: new Map(),
    beltsById: new Map(),
  });
  await submit(loop, "browse-category-" + documents);
  const before = loop.currentSnapshot();
  for (const [action, values] of [
    ["search", { action: ["search", "search"], text: ["reader"] }],
    ["filter-index", { action: ["select-result"], id: [reader.id] }],
    ["select-result", { id: [reader.id] }],
    ["pick-items", { action: ["view-belt"], belt: [belt.id] }],
    ["pick-items", { action: ["pick-items"], item: [reader.id] }],
    ["view-belt", { action: ["view-belt"], belt: [belt.id] }],
  ]) {
    const failed = await loop.actions[action](values);
    assert.match(failed.main, /class="error"/);
    assert.deepEqual(fields(loop, "filter-submit").category, [documents]);
    assert.equal(loop.currentSnapshot(), before);
  }
  assert.deepEqual(resolved, []);
  assert.deepEqual(scored, []);
});

test("a two-filter suggestion retains the task and announces the full count", async () => {
  const { loop } = picker([reader, table], { limit: 1 });
  const empty = await submit(loop, "filter-submit", {
    category: "security",
    kind: "tool",
    task,
  });
  assert.match(
    empty.announcement,
    /remove the category and type filters, keeping task/i,
  );
  assert.deepEqual(fields(loop, "remove-filters-category-kind"), {
    action: ["filter-index"],
    task: [task],
  });
  const found = await submit(loop, "remove-filters-category-kind");
  assert.match(found.announcement, /1 of 2 results, page 1/);
  assert.deepEqual(fields(loop, "filter-submit").task, [task]);
});

function resolvedReader() {
  return {
    ok: true,
    value: {
      name: reader.name,
      items: [
        {
          id: reader.id,
          kind: "skill",
          name: reader.name,
          provider: null,
          trust: "Trust not known",
          tokens: 40,
        },
      ],
    },
  };
}

test("returning to browse while resolving an item discards it before scoring", async () => {
  const pending = Promise.withResolvers();
  const { loop, scored } = picker([reader], {
    resolveItems: () => pending.promise,
  });
  await submit(loop, "browse-category-" + documents);
  const open = loop.actions["select-result"](fields(loop, "select-result-0"));
  const browse = await submit(loop, "filter-submit", { category: "" });
  pending.resolve(resolvedReader());
  assert.deepEqual(await open, browse);
  assert.equal(scored.length, 0);
});

test("an off-page notice survives a pending preview without scoring it", async () => {
  const pending = Promise.withResolvers();
  let resolving;
  const { loop, scored } = picker([table, reader], {
    resolveItems(target) {
      resolving = target.ids;
      return pending.promise;
    },
  });
  await submit(loop, "browse-category-" + data);
  const oldForm = fields(loop, "select-result-0");
  await submit(loop, "browse-category-" + documents);
  const open = loop.actions["select-result"](fields(loop, "select-result-0"));
  assert.deepEqual(resolving, [reader.id]);
  const notice = await loop.actions["select-result"](oldForm);
  assert.match(notice.announcement, /not on the current page/);
  const page = await loop.page();

  pending.resolve(resolvedReader());
  const late = await open;
  assert.equal(scored.length, 0);
  assert.deepEqual(late, notice);
  assert.deepEqual(renderUpdate(loop.currentView()), notice);
  assert.equal(await loop.page(), page);
});

test("clearing the form after resolution but before scoring cancels the preview", async () => {
  const { loop, resolved, scored } = picker([reader]);
  await submit(loop, "filter-submit", { kind: "skill" });
  const open = loop.actions["select-result"](fields(loop, "select-result-0"));
  await Promise.resolve();
  assert.equal(resolved.length, 1);
  const clearing = submit(loop, "filter-submit", { kind: "" });
  assert.equal(loop.currentSnapshot(), null);
  assert.equal(scored.length, 0);
  assert.deepEqual(await open, await clearing);
  assert.equal(scored.length, 0);
});

test("a newer preview supersedes a resolved selection even with the same request ID", async () => {
  const { loop, scored } = picker([reader, belt], {
    requestId: () => "preview",
  });
  await submit(loop, "browse-category-" + documents);
  const first = loop.actions["view-belt"]({
    action: ["view-belt"],
    belt: [belt.id],
  });
  await Promise.resolve();
  const second = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [reader.id],
  });
  await Promise.all([first, second]);
  assert.deepEqual(
    scored.map(({ target }) => target.ids),
    [[reader.id]],
  );
});
