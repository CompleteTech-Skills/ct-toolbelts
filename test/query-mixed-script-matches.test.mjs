import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const QUERY = "PDF 文档 日本語 ภาษาไทย";

function makeEntry({
  id,
  name,
  kind,
  category,
  description,
  task,
  useCase,
  sourceTags,
}) {
  return {
    id,
    name,
    kind: marked(kind),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    category: marked(category),
    description,
    tasks: marked([{ verb: "process", object: task }]),
    useCases: marked([useCase]),
    sourceTags,
  };
}

const entries = [
  makeEntry({
    id: "belt:alpha",
    name: "PDF workflow",
    kind: "belt",
    category: "documents-and-files",
    task: "文档 processing",
    useCase: "日本語 workflow",
    description: "ภาษาไทย support",
    sourceTags: [],
  }),
  makeEntry({
    id: "skill:bravo",
    name: "PDF workflow",
    kind: "skill",
    category: "testing-and-quality",
    task: "日本語 processing",
    useCase: "ภาษาไทย workflow",
    description: "文档 support",
    sourceTags: [],
  }),
  makeEntry({
    id: "tool:charlie",
    name: "PDF workflow",
    kind: "tool",
    category: "documents-and-files",
    task: "ภาษาไทย processing",
    useCase: "文档 workflow",
    description: "日本語 support",
    sourceTags: [],
  }),
  makeEntry({
    id: "skill:latin-near-miss",
    name: "PDFish helper",
    kind: "skill",
    category: "testing-and-quality",
    task: "routine processing",
    useCase: "normal workflow",
    description: "unrelated support",
    sourceTags: [],
  }),
  makeEntry({
    id: "tool:script-near-miss",
    name: "Script helper",
    kind: "tool",
    category: "testing-and-quality",
    task: "文档 processing",
    useCase: "routine workflow",
    description: "unrelated support",
    sourceTags: [],
  }),
  makeEntry({
    id: "skill:compound-script",
    name: "PDF helper",
    kind: "skill",
    category: "testing-and-quality",
    task: "简体中文文档 processing",
    useCase: "日本語 workflow",
    description: "ภาษาไทย support",
    sourceTags: [],
  }),
];

function memoryFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  };
}

async function buildIndex(inserted) {
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", inserted);
  return index;
}

test("mixed-script job queries match expected words across fields and page ties stably", async () => {
  for (const inserted of [entries, [...entries].reverse()]) {
    const index = await buildIndex(inserted);
    const direct = searchIndex(index.all(), { text: QUERY, limit: 1 });

    assert.equal(direct.total, 5);
    assert.deepEqual(
      direct.hits.map((hit) => hit.id),
      ["belt:alpha"],
    );
    assert.equal(direct.nextOffset, 1);
    assert.deepEqual(direct.hits[0].matched, [
      { field: "name", word: "pdf" },
      { field: "task", word: "文档" },
      { field: "useCase", word: "日本語" },
      { field: "description", word: "ภาษาไทย" },
    ]);

    const session = startLocalQuery(index, { text: QUERY, limit: 1 });
    const pages = [session.result];
    while (pages.at(-1).nextOffset !== undefined) {
      pages.push(session.nextPage(pages.at(-1)));
    }
    assert.deepEqual(
      pages.flatMap((page) => page.hits.map((hit) => hit.id)),
      [
        "belt:alpha",
        "skill:bravo",
        "skill:compound-script",
        "tool:charlie",
        "tool:script-near-miss",
      ],
    );
    assert.equal(session.nextPage(pages.at(-1)), undefined);
    assert.deepEqual(pages[1].hits[0].matched, [
      { field: "name", word: "pdf" },
      { field: "description", word: "文档" },
      { field: "task", word: "日本語" },
      { field: "useCase", word: "ภาษาไทย" },
    ]);

    const filtered = startLocalQuery(index, {
      text: QUERY,
      filters: { category: "testing-and-quality" },
      limit: 1,
    });
    assert.equal(filtered.result.total, 3);
    assert.deepEqual(
      filtered.result.hits.map((hit) => hit.id),
      ["skill:bravo"],
    );
    assert.equal(filtered.result.hidden.total, 2);
    assert.deepEqual(
      filtered.result.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
      [
        { id: "belt:alpha", hiddenBy: ["category"] },
        { id: "tool:charlie", hiddenBy: ["category"] },
      ],
    );
    assert.deepEqual(filtered.result.hits[0].matched, [
      {
        field: "category",
        word: "testing-and-quality",
        filterOnly: true,
      },
      { field: "name", word: "pdf" },
      { field: "description", word: "文档" },
      { field: "task", word: "日本語" },
      { field: "useCase", word: "ภาษาไทย" },
    ]);
    assert.deepEqual(
      filtered
        .page({ limit: 10 })
        .hits.map(({ id, matched }) => ({ id, matched })),
      [
        {
          id: "skill:bravo",
          matched: [
            {
              field: "category",
              word: "testing-and-quality",
              filterOnly: true,
            },
            { field: "name", word: "pdf" },
            { field: "description", word: "文档" },
            { field: "task", word: "日本語" },
            { field: "useCase", word: "ภาษาไทย" },
          ],
        },
        {
          id: "skill:compound-script",
          matched: [
            {
              field: "category",
              word: "testing-and-quality",
              filterOnly: true,
            },
            { field: "name", word: "pdf" },
            { field: "task", word: "文档" },
            { field: "useCase", word: "日本語" },
            { field: "description", word: "ภาษาไทย" },
          ],
        },
        {
          id: "tool:script-near-miss",
          matched: [
            {
              field: "category",
              word: "testing-and-quality",
              filterOnly: true,
            },
            { field: "task", word: "文档" },
          ],
        },
      ],
    );

    const detail = filtered.details("skill:bravo");
    assert.equal(detail.name, "PDF workflow");
    assert.deepEqual(detail.tasks.value, [
      { verb: "process", object: "日本語 processing" },
    ]);
    assert.equal(detail.category.value, "testing-and-quality");
    assert.equal(filtered.details("missing:item"), undefined);

    const wholeWord = searchIndex(index.all(), { text: "PDF" });
    assert.ok(wholeWord.hits.some((hit) => hit.id === "skill:compound-script"));
    assert.ok(
      !wholeWord.hits.some((hit) => hit.id === "skill:latin-near-miss"),
    );
    assert.deepEqual(
      searchIndex(index.all(), { text: "文档" }).hits.map((hit) => hit.id),
      [
        "belt:alpha",
        "skill:compound-script",
        "tool:script-near-miss",
        "tool:charlie",
        "skill:bravo",
      ],
    );

    assert.deepEqual(
      direct,
      searchIndex(index.all().reverse(), { text: QUERY, limit: 1 }),
    );
  }
});
