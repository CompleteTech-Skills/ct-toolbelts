import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { comparePublicListDescriptionRefresh } from "../packages/core/src/public-list-description-refresh.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

function file(name, description, overrides = {}) {
  return {
    name: name + ".yaml",
    text: JSON.stringify({
      format_version: 1,
      name,
      version: "1.0.0",
      description,
      license: "CC-BY-4.0",
      items: [
        {
          kind: "skill",
          name: "review",
          repo: "github.com/example/review",
          path: "skills/review",
          commit: "a".repeat(40),
        },
      ],
      ...overrides,
    }),
  };
}

function build(...files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result.text;
}

test("rebuilding updates searchable text even at the same belt version", () => {
  const before = "Audit PDFs, pdfs and OLD-reports.";
  const after = "  Audit ＰＤＦ: charts, CHARTS\n& tables!  ";
  const previous = build(file("docs", before));
  const rebuilt = build(file("docs", after));
  assert.equal(isListCurrent(previous, rebuilt), false);
  assert.deepEqual(comparePublicListDescriptionRefresh(previous, rebuilt), {
    stale: true,
    changes: [
      {
        file: "belts/docs.yaml",
        name: "docs",
        kind: "changed",
        previous: { version: "1.0.0", description: before },
        current: { version: "1.0.0", description: after },
        descriptionOnly: true,
        itemsChanged: false,
        versionChanged: false,
        otherMetadataChanged: false,
        addedWords: ["chart", "table"],
        removedWords: ["and", "old", "report"],
      },
    ],
  });

  assert.equal(JSON.parse(rebuilt).belts[0].belt.description, after);
  const entries = parsePublicBeltList(rebuilt);
  assert.equal(entries[0].description, after);
  assert.deepEqual(searchIndex(entries, { text: "chart" }).hits[0].matched, [
    { field: "description", word: "chart" },
  ]);
  assert.equal(searchIndex(entries, { text: "report" }).total, 0);
  assert.deepEqual(
    comparePublicListDescriptionRefresh(
      rebuilt,
      rebuilt.replaceAll("\n", "\r\n"),
    ),
    {
      stale: false,
      changes: [],
    },
  );
});

test("description changes preserve distinct Greek search matches after lowercasing", () => {
  const before = "ΜΑΪ\u0301ΟΥ";
  const after = "Μα\u0390ου";
  const previous = build(file("docs", before));
  const rebuilt = build(file("docs", after));
  const oldEntries = parsePublicBeltList(previous);
  const newEntries = parsePublicBeltList(rebuilt);

  const removed = "μαϊ\u0301ου";
  const added = "μα\u0390ου";
  assert.deepEqual(searchIndex(oldEntries, { text: before }).hits[0].matched, [
    { field: "description", word: removed },
  ]);
  assert.equal(searchIndex(newEntries, { text: before }).total, 0);
  assert.equal(searchIndex(oldEntries, { text: after }).total, 0);
  assert.deepEqual(searchIndex(newEntries, { text: after }).hits[0].matched, [
    { field: "description", word: added },
  ]);

  const [change] = comparePublicListDescriptionRefresh(
    previous,
    rebuilt,
  ).changes;
  assert.deepEqual(change.removedWords, [removed]);
  assert.deepEqual(change.addedWords, [added]);
});

test("stop words remain searchable beside other description words", () => {
  const both = build(file("docs", "To print"));
  const print = build(file("docs", "Print"));
  const to = build(file("docs", "To"));
  for (const [list, expected] of [
    [both, 1],
    [print, 0],
    [to, 1],
  ]) {
    assert.equal(
      searchIndex(parsePublicBeltList(list), { text: "to" }).total,
      expected,
    );
  }
  const [removed] = comparePublicListDescriptionRefresh(both, print).changes;
  assert.deepEqual(removed.removedWords, ["to"]);
  const [kept] = comparePublicListDescriptionRefresh(both, to).changes;
  assert.deepEqual(kept.addedWords, []);
  assert.deepEqual(kept.removedWords, ["print"]);
});

test("literal substring terms change only when the description gains or loses a match", () => {
  const longer = build(file("docs", "東京ＰＤＦs 東京PDFs"));
  const shorter = build(file("docs", "東京PDF"));
  for (const [list, expected] of [
    [longer, 1],
    [shorter, 0],
  ]) {
    const entries = parsePublicBeltList(list);
    assert.equal(searchIndex(entries, { text: "東京PDFs" }).total, expected);
    assert.equal(searchIndex(entries, { text: "東京PDF" }).total, 1);
  }
  const [loss] = comparePublicListDescriptionRefresh(longer, shorter).changes;
  assert.deepEqual(loss.removedWords, ["東京pdfs"]);
  assert.deepEqual(loss.addedWords, []);
  const [gain] = comparePublicListDescriptionRefresh(shorter, longer).changes;
  assert.deepEqual(gain.addedWords, ["東京pdfs"]);
  assert.deepEqual(gain.removedWords, []);
});

test("editorial changes survive identical search keys and unchanged digests", () => {
  for (const [from, to] of [
    ["Read files", " Read\t files  "],
    [" ", "  "],
    ["Read files", "FILES... read!"],
    ["?!", "!!!"],
  ]) {
    const rebuilt = build(file("docs", to));
    const previous = JSON.parse(rebuilt);
    previous.belts[0].belt.description = from;
    const item = previous.belts[0].belt.items[0];
    previous.belts[0].belt.items[0] = Object.fromEntries(
      Object.entries(item).reverse(),
    );
    const { changes } = comparePublicListDescriptionRefresh(
      JSON.stringify(previous),
      rebuilt,
    );
    assert.equal(changes.length, 1);
    assert.equal(changes[0].descriptionOnly, true);
    assert.equal(changes[0].previous.description, from);
    assert.equal(changes[0].current.description, to);
    assert.deepEqual(changes[0].addedWords, []);
    assert.deepEqual(changes[0].removedWords, []);
  }
});

test("item, version and other metadata edits are distinguished from description-only edits", () => {
  const previous = build(file("docs", "Read"));
  const items = JSON.parse(file("docs").text).items;
  items[0].commit = "b".repeat(40);
  const version = "2.0.0";
  for (const [overrides, expected] of [
    [{ items }, [true, false, false]],
    [{ version }, [false, true, false]],
    [{ items, version }, [true, true, false]],
    [{ tasks: ["edit files"] }, [false, false, true]],
  ]) {
    const rebuilt = build(file("docs", "Edit", overrides));
    const { changes } = comparePublicListDescriptionRefresh(previous, rebuilt);
    assert.equal(changes.length, 1);
    const change = changes[0];
    assert.equal(change.descriptionOnly, false);
    assert.deepEqual(
      [change.itemsChanged, change.versionChanged, change.otherMetadataChanged],
      expected,
    );
    assert.equal(change.current.version, overrides.version ?? "1.0.0");
  }
  const sameText = build(file("docs", "Read", { items, version }));
  assert.deepEqual(comparePublicListDescriptionRefresh(previous, sameText), {
    stale: true,
    changes: [],
  });
});

test("YAML comments and quoting alone can stale the list without editing the description", () => {
  const original = `format_version: 1
name: docs
version: 1.0.0
description: Read files
license: CC-BY-4.0
items:
  - kind: skill
    name: review
    repo: github.com/example/review
    path: skills/review
    commit: ${"a".repeat(40)}
`;
  const formatted = original.replace(
    "Read files",
    '"Read files" # same wording',
  );
  const previous = build({ name: "docs.yaml", text: original });
  const rebuilt = build({ name: "docs.yaml", text: formatted });
  assert.deepEqual(comparePublicListDescriptionRefresh(previous, rebuilt), {
    stale: true,
    changes: [],
  });
});

test("file additions and removals stay separate from optional description edits in file order", () => {
  const previous = build(
    file("gone", "Read PDFs"),
    file("alpha"),
    file("beta", "To"),
    file("same"),
  );
  const rebuilt = build(
    file("new", "Edit PDFs"),
    file("beta"),
    file("alpha", "Check"),
    file("same"),
  );
  const reversed = JSON.parse(previous);
  reversed.belts.reverse();
  const result = comparePublicListDescriptionRefresh(previous, rebuilt);
  assert.deepEqual(
    comparePublicListDescriptionRefresh(JSON.stringify(reversed), rebuilt),
    result,
  );
  assert.deepEqual(
    result.changes.map(({ name, kind, addedWords, removedWords }) => [
      name,
      kind,
      addedWords,
      removedWords,
    ]),
    [
      ["alpha", "changed", ["check"], []],
      ["beta", "changed", [], ["to"]],
      ["gone", "removed", [], ["pdf", "read"]],
      ["new", "added", ["edit", "pdf"], []],
    ],
  );
  const [alpha, beta, gone, added] = result.changes;
  assert.deepEqual(alpha.previous, { version: "1.0.0" });
  assert.deepEqual(beta.current, { version: "1.0.0" });
  assert.equal(gone.previous.description, "Read PDFs");
  assert.equal(added.current.description, "Edit PDFs");
  assert.deepEqual(comparePublicListDescriptionRefresh(build(), build()), {
    stale: false,
    changes: [],
  });
});

test("both snapshots must pass public list validation before comparison", () => {
  const valid = build(file("docs", "Read"));
  const [entry] = JSON.parse(valid).belts;
  const list = (...belts) => JSON.stringify({ list_version: 1, belts });
  for (const invalid of [
    null,
    [valid],
    "{",
    '{"list_version":2,"belts":[]}',
    list(entry, entry),
    list({ ...entry, sha256: "bad" }),
    list({ ...entry, belt: { ...entry.belt, description: 42 } }),
    list({ ...entry, belt: { ...entry.belt, items: [] } }),
    list({ ...entry, belt: { ...entry.belt, license: "MIT" } }),
    valid + " ".repeat(PUBLIC_LIST_MAX_BYTES),
  ]) {
    assert.throws(
      () => comparePublicListDescriptionRefresh(invalid, valid),
      /previous/i,
    );
    assert.throws(
      () => comparePublicListDescriptionRefresh(valid, invalid),
      /rebuilt/i,
    );
  }
});
