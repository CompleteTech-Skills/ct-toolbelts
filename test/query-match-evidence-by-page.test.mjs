import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value) => ({ value, origin: "stated" });

function memoryFile(initial = "") {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry({
  id,
  name = "Security shared listing",
  category,
  tags = [],
  task,
  useCase,
  description,
}) {
  return {
    id,
    name,
    kind: marked("belt"),
    category: marked(category),
    tasks: marked([{ verb: "review", object: task }]),
    useCases: marked([useCase]),
    description,
    sourceTags: tags,
    sources: marked(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

const corpus = [
  makeEntry({
    id: "entry:alpha",
    category: "security",
    tags: ["security amber"],
    task: "security amber",
    useCase: "security amber",
    description: "security amber overview",
  }),
  makeEntry({
    id: "entry:bravo",
    category: "infrastructure",
    tags: ["security"],
    task: "security amber",
    useCase: "amber rollout",
    description: "security amber deployment",
  }),
  makeEntry({
    id: "entry:charlie",
    category: "security",
    tags: ["amber"],
    task: "amber records",
    useCase: "security review",
    description: "amber reports",
  }),
  makeEntry({
    id: "entry:delta",
    category: "infrastructure",
    tags: ["security"],
    task: "records",
    useCase: "rollout",
    description: "amber only description marker",
  }),
];

function collectPages(session) {
  const pages = [session.result];
  while (pages.at(-1).nextOffset !== undefined) {
    pages.push(session.nextPage(pages.at(-1)));
  }
  return pages;
}

function expectedMatches(entry, categoryFilter) {
  const fieldValues = {
    name: [entry.name],
    task: entry.tasks.value.map(({ verb, object }) => `${verb} ${object}`),
    useCase: entry.useCases.value,
    category: [entry.category.value],
    tag: entry.sourceTags,
    description: [entry.description],
  };
  const expected =
    categoryFilter === undefined
      ? []
      : [{ field: "category", word: categoryFilter }];
  for (const word of ["security", "amber"]) {
    for (const [field, values] of Object.entries(fieldValues)) {
      if (values.some((value) => value.toLowerCase().includes(word))) {
        if (!(field === "category" && word === categoryFilter)) {
          expected.push({ field, word });
        }
      }
    }
  }
  return expected;
}

test("paged query evidence stays attached to each id through filtering and restore", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", corpus);

  const original = startLocalQuery(index, { text: "security amber", limit: 2 });
  const originalPages = collectPages(original);
  assert.equal(originalPages.length, 2);
  const originalHits = originalPages.flatMap((page) => page.hits);
  assert.deepEqual(
    originalHits.map(({ id }) => id),
    corpus.map(({ id }) => id),
  );
  assert.equal(new Set(corpus.map(({ name }) => name)).size, 1);

  for (const entry of corpus) {
    const hit = originalHits.find(({ id }) => id === entry.id);
    assert.deepEqual(hit.matched, expectedMatches(entry), entry.id);
    assert.deepEqual(original.details(entry.id), entry, entry.id);
  }

  // "amber" occurs in only the description field for this entry.
  assert.deepEqual(
    originalHits
      .find(({ id }) => id === "entry:delta")
      .matched.filter(({ word }) => word === "amber"),
    [{ field: "description", word: "amber" }],
  );

  const filtered = startLocalQuery(index, {
    text: "security amber",
    filters: { category: "security" },
    limit: 1,
  });
  const filteredPages = collectPages(filtered);
  const filteredHits = filteredPages.flatMap((page) => page.hits);
  assert.deepEqual(
    filteredHits.map(({ id }) => id),
    ["entry:alpha", "entry:charlie"],
  );
  for (const hit of filteredHits) {
    const entry = corpus.find(({ id }) => id === hit.id);
    assert.deepEqual(hit.matched, expectedMatches(entry, "security"), hit.id);
  }
  assert.equal(filtered.result.hidden.total, 2);
  assert.deepEqual(
    filtered.result.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [
      { id: "entry:bravo", hiddenBy: ["category"] },
      { id: "entry:delta", hiddenBy: ["category"] },
    ],
  );
  for (const id of ["entry:bravo", "entry:delta"]) {
    const entry = corpus.find((candidate) => candidate.id === id);
    assert.deepEqual(filtered.details(id), entry, id);
    assert.notEqual(filtered.details(id).category.value, "security");
  }

  const restored = startLocalQuery(index, { text: "security amber", limit: 2 });
  const restoredHits = collectPages(restored).flatMap((page) => page.hits);
  assert.deepEqual(
    restoredHits.map(({ id }) => id),
    originalHits.map(({ id }) => id),
  );
  for (const entry of corpus) {
    assert.deepEqual(
      restoredHits.find(({ id }) => id === entry.id).matched,
      expectedMatches(entry),
      entry.id,
    );
  }
});
