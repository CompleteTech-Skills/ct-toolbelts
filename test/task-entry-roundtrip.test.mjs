import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry, taskText } from "../packages/core/src/index-entry.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile(initial) {
  let text = initial;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        text = value;
      },
    },
    getText() {
      return text;
    },
  };
}

const marked = (value, origin = "stated") => ({ value, origin });

const baseEntry = (id, overrides = {}) => ({
  id,
  name: overrides.name ?? id,
  kind: marked(overrides.kind ?? "skill", overrides.kindOrigin ?? "stated"),
  sources: marked(
    overrides.sources ?? ["https://catalog.test/source"],
    overrides.sourcesOrigin ?? "stated",
  ),
  private: overrides.private ?? false,
  mayBeSaved: overrides.mayBeSaved ?? true,
  ...overrides.extra,
});

test("round-trips each kind with multiword objects, punctuation, repeated verbs, non-English text, and distinct origins", async () => {
  const entries = [
    baseEntry("skill:demo/pdf-helper", {
      kind: "skill",
      kindOrigin: "stated",
      sourcesOrigin: "stated",
      extra: {
        category: marked("documents-and-files", "worked-out"),
        provider: marked("Example Org", "stated"),
        useCases: marked(
          ["turn scanned PDFs into searchable text"],
          "worked-out",
        ),
        tasks: marked(
          [
            { verb: "convert", object: "a PDF to text" },
            {
              verb: "convert",
              object: 'tables (CSV; semicolon-delimited) to JSON: "v2"',
            },
            { verb: "extract", object: "un résumé en français" },
            { verb: "extract", object: "契約書と請求書の比較" },
            { verb: "check", object: "данные в таблицу CSV — 100%" },
          ],
          "stated",
        ),
      },
    }),
    baseEntry("tool:demo/text-inspector", {
      kind: "tool",
      kindOrigin: "worked-out",
      sourcesOrigin: "stated",
      extra: {
        category: marked("testing-and-quality", "stated"),
        provider: marked("Tooling Guild", "worked-out"),
        useCases: marked(
          ["validate multilingual docs before publish"],
          "stated",
        ),
        tasks: marked(
          [
            { verb: "check", object: "μετάφραση κειμένου & punctuation" },
            { verb: "check", object: "key=value pairs / paths [a-z]+" },
            { verb: "summarize", object: "ملفات التقرير النهائية" },
          ],
          "worked-out",
        ),
      },
    }),
    baseEntry("belt:demo/release-kit", {
      kind: "belt",
      kindOrigin: "stated",
      sourcesOrigin: "worked-out",
      extra: {
        category: marked("software-development", "worked-out"),
        provider: marked("Belt Maintainers", "stated"),
        useCases: marked(["run pre-release checks & notes"], "worked-out"),
        tasks: marked(
          [
            { verb: "audit", object: "release notes: v1.0 → v1.1" },
            { verb: "audit", object: "package dependencies (direct & dev)" },
            { verb: "write", object: "a short summary for café owners" },
          ],
          "worked-out",
        ),
      },
    }),
  ];

  const expectedById = new Map(entries.map((entry) => [entry.id, entry]));
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("catalog", entries);

  const reopened = await openLocalIndex(stored.file);
  const actual = reopened.all();
  assert.equal(actual.length, entries.length);

  for (const item of actual) {
    const expected = expectedById.get(item.id);
    assert.ok(expected, `unexpected entry ${item.id}`);

    // Ordered task pairs round-trip verbatim.
    assert.deepEqual(item.tasks?.value, expected.tasks.value);
    // Display strings match taskText over the ordered task pairs.
    assert.deepEqual(
      item.tasks?.value.map(taskText),
      expected.tasks.value.map(taskText),
    );
    // Stated versus worked-out origins stay distinct for every marked field.
    assert.equal(item.kind.origin, expected.kind.origin);
    assert.equal(item.sources.origin, expected.sources.origin);
    assert.equal(item.tasks?.origin, expected.tasks.origin);
    assert.equal(item.category?.origin, expected.category.origin);
    assert.equal(item.provider?.origin, expected.provider.origin);
    assert.equal(item.useCases?.origin, expected.useCases.origin);
    assert.deepEqual(item, expected);
  }
});

test("checks task field boundaries and round-trips maximum valid lengths", async () => {
  const minVerb = "a";
  const maxVerb = "v".repeat(120);
  const minObject = "x";
  const maxObjectAscii = "o".repeat(120);
  const maxObjectUnicode = "é".repeat(120);
  assert.equal(maxObjectUnicode.length, 120);

  const maxTasks = Array.from({ length: 20 }, (_, i) => ({
    verb: i === 0 ? minVerb : i === 1 ? maxVerb : "run",
    object:
      i === 0
        ? minObject
        : i === 1
          ? maxObjectAscii
          : i === 2
            ? maxObjectUnicode
            : `task number ${i + 1}`,
  }));

  const boundaryEntry = baseEntry("skill:demo/boundaries", {
    extra: { tasks: marked(maxTasks, "stated") },
  });

  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("bounds", [boundaryEntry]);

  const reopened = await openLocalIndex(stored.file);
  const loaded = reopened.get("skill:demo/boundaries");
  assert.ok(loaded);
  assert.equal(loaded.tasks?.value.length, 20);
  assert.deepEqual(loaded.tasks?.value, maxTasks);
  assert.deepEqual(loaded.tasks?.value.map(taskText), maxTasks.map(taskText));
  assert.equal(loaded.tasks?.origin, "stated");
  assert.equal(taskText(loaded.tasks.value[0]), `${minVerb} ${minObject}`);
  assert.equal(taskText(loaded.tasks.value[1]), `${maxVerb} ${maxObjectAscii}`);
  assert.equal(taskText(loaded.tasks.value[2]), `run ${maxObjectUnicode}`);

  // Just past each boundary is rejected with the offending field named.
  const overVerb = baseEntry("skill:demo/over-verb", {
    extra: { tasks: marked([{ verb: "v".repeat(121), object: "ok" }]) },
  });
  assert.throws(() => checkIndexEntry(overVerb), /tasks\.value\[0\]\.verb/);

  const overObject = baseEntry("skill:demo/over-object", {
    extra: { tasks: marked([{ verb: "run", object: "o".repeat(121) }]) },
  });
  assert.throws(() => checkIndexEntry(overObject), /tasks\.value\[0\]\.object/);

  const overCount = baseEntry("skill:demo/over-count", {
    extra: {
      tasks: marked(
        Array.from({ length: 21 }, (_, i) => ({
          verb: "run",
          object: `item ${i}`,
        })),
      ),
    },
  });
  assert.throws(() => checkIndexEntry(overCount), /tasks\.value/);
});

test("rejects malformed task pairs with identifiable fields without losing previously stored records", async () => {
  const saved = baseEntry("skill:demo/saved", {
    extra: {
      tasks: marked(
        [
          { verb: "convert", object: "a PDF to text" },
          { verb: "check", object: "links & anchors" },
        ],
        "stated",
      ),
    },
  });
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("saved", [saved]);
  const snapshotBefore = stored.getText();

  const validCompanion = baseEntry("skill:demo/companion", {
    extra: {
      tasks: marked([{ verb: "read", object: "a CSV file" }], "worked-out"),
    },
  });

  const invalidCases = [
    [
      "uppercase verb",
      marked([{ verb: "Convert", object: "PDF" }]),
      /tasks\.value\[0\]\.verb/,
    ],
    [
      "multiword verb",
      marked([{ verb: "convert pdf", object: "to text" }]),
      /tasks\.value\[0\]\.verb/,
    ],
    [
      "verb with digits",
      marked([{ verb: "v2check", object: "file" }]),
      /tasks\.value\[0\]\.verb/,
    ],
    [
      "verb with non-English letters",
      marked([{ verb: "écrire", object: "un texte" }]),
      /tasks\.value\[0\]\.verb/,
    ],
    [
      "empty verb",
      marked([{ verb: "", object: "file" }]),
      /tasks\.value\[0\]\.verb/,
    ],
    ["missing verb", marked([{ object: "file" }]), /tasks\.value\[0\]\.verb/],
    [
      "whitespace-only object at second index",
      marked([
        { verb: "read", object: "ok" },
        { verb: "write", object: "   " },
      ]),
      /tasks\.value\[1\]\.object/,
    ],
    ["missing object", marked([{ verb: "read" }]), /tasks\.value\[0\]\.object/],
    [
      "unknown key on task item",
      marked([{ verb: "read", object: "file", extra: true }]),
      /tasks\.value\[0\].*extra/,
    ],
    ["non-object task item", marked(["read file"]), /tasks\.value\[0\]/],
    [
      "sparse array hole in tasks",
      marked([
        { verb: "read", object: "file" },
        ,
        { verb: "write", object: "file" },
      ]),
      /tasks\.value\[1\]/,
    ],
    ["empty tasks list", marked([]), /tasks\.value/],
    [
      "invalid tasks origin",
      { value: [{ verb: "read", object: "file" }], origin: "inferred" },
      /tasks\.origin/,
    ],
    ["missing tasks value", { origin: "stated" }, /tasks\.value/],
    [
      "unknown key on tasks wrapper",
      {
        value: [{ verb: "read", object: "file" }],
        origin: "stated",
        note: "unexpected",
      },
      /tasks.*note/,
    ],
  ];

  for (const [label, tasks, pattern] of invalidCases) {
    const bad = baseEntry("skill:demo/bad", { extra: { tasks } });
    await assert.rejects(
      () => index.add("saved", [validCompanion, bad]),
      (error) => {
        assert.ok(error instanceof TypeError, label);
        assert.match(error.message, pattern, label);
        return true;
      },
    );
    // Neither the valid companion nor the malformed entry mutated stored records.
    assert.equal(stored.getText(), snapshotBefore, label);
    assert.equal(index.get("skill:demo/companion"), undefined, label);
    assert.equal(index.get("skill:demo/bad"), undefined, label);
    assert.deepEqual(index.get("skill:demo/saved"), saved, label);
  }

  // Failed refresh with a malformed entry keeps the prior saved scope intact.
  const badRefresh = baseEntry("skill:demo/bad-refresh", {
    extra: { tasks: marked([{ verb: "BAD", object: "entry" }]) },
  });
  await assert.rejects(
    () => index.refresh("saved", [validCompanion, badRefresh]),
    /tasks\.value\[0\]\.verb/,
  );
  assert.equal(stored.getText(), snapshotBefore);
  assert.deepEqual(index.all(), [saved]);

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(reopened.all(), [saved]);
  assert.deepEqual(
    reopened.get("skill:demo/saved")?.tasks?.value.map(taskText),
    ["convert a PDF to text", "check links & anchors"],
  );
});

test("skips persisted records with malformed tasks while preserving valid records on reopen", async () => {
  const validFirst = baseEntry("skill:demo/valid-first", {
    extra: {
      tasks: marked(
        [{ verb: "convert", object: "Markdown to HTML" }],
        "stated",
      ),
    },
  });
  const validLast = baseEntry("belt:demo/valid-last", {
    kind: "belt",
    extra: {
      tasks: marked(
        [{ verb: "check", object: "リンクの整合性" }],
        "worked-out",
      ),
    },
  });

  const persisted = JSON.stringify({
    version: 1,
    records: [
      { scope: "s", entry: validFirst },
      {
        scope: "s",
        entry: {
          ...baseEntry("skill:demo/damaged-verb"),
          tasks: marked([{ verb: "Convert", object: "PDF" }]),
        },
      },
      {
        scope: "s",
        entry: {
          ...baseEntry("skill:demo/damaged-object"),
          tasks: marked([{ verb: "convert", object: "x".repeat(121) }]),
        },
      },
      {
        scope: "s",
        entry: {
          ...baseEntry("skill:demo/damaged-origin"),
          tasks: {
            value: [{ verb: "convert", object: "PDF" }],
            origin: "guess",
          },
        },
      },
      { scope: "s", entry: validLast },
    ],
  });

  const reopened = await openLocalIndex(memoryFile(persisted).file);
  assert.deepEqual(
    reopened.all().map((entry) => entry.id),
    ["belt:demo/valid-last", "skill:demo/valid-first"],
  );
  assert.deepEqual(
    reopened.get("skill:demo/valid-first")?.tasks?.value.map(taskText),
    ["convert Markdown to HTML"],
  );
  assert.equal(reopened.get("skill:demo/valid-first")?.tasks?.origin, "stated");
  assert.deepEqual(
    reopened.get("belt:demo/valid-last")?.tasks?.value.map(taskText),
    ["check リンクの整合性"],
  );
  assert.equal(
    reopened.get("belt:demo/valid-last")?.tasks?.origin,
    "worked-out",
  );
});
