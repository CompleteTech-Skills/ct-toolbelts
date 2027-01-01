import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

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

function record({ id, name, provider, task, useCase, category }) {
  return {
    id,
    name,
    description:
      id === "skill:control"
        ? "Unrelated control item"
        : `Catalog entry for ${id}`,
    kind: marked("skill"),
    category: marked(category),
    provider: marked(provider),
    tasks: marked([{ verb: "index", object: task }]),
    useCases: marked([useCase]),
    sources: marked([`https://${provider}.example.test`]),
    private: false,
    mayBeSaved: true,
  };
}

test("equivalent Unicode queries agree from the index through local details", async () => {
  const index = await openLocalIndex(memoryFile());
  const records = [
    record({
      id: "skill:cafe-composed",
      name: "Café Index",
      provider: "publisher-composed",
      task: "résumé",
      useCase: "ＦＩＮＤＩＮＧ",
      category: "documents-and-files",
    }),
    record({
      id: "skill:cafe-decomposed",
      name: "Cafe\u0301 Index",
      provider: "publisher-decomposed",
      task: "re\u0301sume\u0301",
      useCase: "finding",
      category: "documents-and-files",
    }),
    record({
      id: "skill:fullwidth",
      name: "Ｃａｆé Index",
      provider: "publisher-fullwidth",
      task: "ＲＥ́ＳＵＭÉ",
      useCase: "finding",
      category: "documents-and-files",
    }),
    record({
      id: "skill:control",
      name: "Unrelated Control",
      provider: "publisher-control",
      task: "archive",
      useCase: "archiving",
      category: "documents-and-files",
    }),
  ];
  await index.add("saved", records);
  const entries = index.all();

  const equivalentQueries = [
    ["text", { text: "Café", limit: 1 }, { text: "Cafe\u0301", limit: 1 }],
    [
      "task",
      { filters: { task: "résumé" }, limit: 1 },
      { filters: { task: "re\u0301sume\u0301" }, limit: 1 },
    ],
    [
      "use case",
      { filters: { useCase: "finding" }, limit: 1 },
      { filters: { useCase: "ＦＩＮＤＩＮＧ" }, limit: 1 },
    ],
  ];

  for (const [label, firstQuery, equivalentQuery] of equivalentQueries) {
    const firstRaw = searchIndex(entries, firstQuery);
    const equivalentRaw = searchIndex(entries, equivalentQuery);
    assert.deepEqual(equivalentRaw, firstRaw, `${label}: index result`);

    const firstLocal = startLocalQuery(index, firstQuery);
    const equivalentLocal = startLocalQuery(index, equivalentQuery);
    assert.deepEqual(
      equivalentLocal.result,
      firstLocal.result,
      `${label}: first page`,
    );
    assert.deepEqual(
      firstLocal.result.hits.map(({ id }) => id),
      ["skill:cafe-composed"],
    );
    assert.equal(firstLocal.result.total, 3);
    assert.equal(firstLocal.result.hidden.total, 0);

    const firstMore = firstLocal.nextPage();
    const equivalentMore = equivalentLocal.nextPage();
    assert.deepEqual(equivalentMore, firstMore, `${label}: continuation`);
    assert.deepEqual(
      firstMore?.hits.map(({ id }) => id),
      ["skill:cafe-decomposed"],
    );
    assert.equal(firstMore?.total, 3);
    assert.deepEqual(
      firstLocal.nextPage(firstMore)?.hits.map(({ id }) => id),
      ["skill:fullwidth"],
    );
    assert.equal(firstLocal.nextPage(), undefined);

    if (label === "text") {
      assert.deepEqual(
        firstRaw.hits.map(({ matched }) => matched.map(({ field }) => field)),
        [["name"]],
      );
    } else {
      const expectedField = label === "task" ? "task" : "useCase";
      assert.ok(
        firstRaw.hits.every((hit) =>
          hit.matched.some(({ field }) => field === expectedField),
        ),
      );
    }

    const filtered = startLocalQuery(index, {
      ...firstQuery,
      text: "catalog",
      filters: { ...firstQuery.filters, category: "security" },
    });
    const equivalentFiltered = startLocalQuery(index, {
      ...equivalentQuery,
      text: "catalog",
      filters: { ...equivalentQuery.filters, category: "security" },
    });
    assert.deepEqual(
      equivalentFiltered.result,
      filtered.result,
      `${label}: hidden page`,
    );
    assert.equal(filtered.result.total, 0);
    assert.equal(filtered.result.hidden.total, 3);
    assert.ok(
      filtered.result.hidden.best.every((hit) =>
        hit.hiddenBy.includes("category"),
      ),
    );
    assert.deepEqual(equivalentFiltered.nextPage(), filtered.nextPage());
  }

  const session = startAgentQuery(index, { text: "Ｃａｆｅ́", limit: 3 });
  assert.deepEqual(session.firstPage.refs, [
    "skill:cafe-composed",
    "skill:cafe-decomposed",
    "skill:fullwidth",
  ]);
  for (const item of records.slice(0, 3)) {
    const details = session.details(item.id, "raw");
    assert.match(details, new RegExp(`^Name: ${item.name}$`, "m"));
    assert.match(
      details,
      new RegExp(`^Provider: ${item.provider.value}$`, "m"),
    );
    assert.match(
      details,
      new RegExp(
        `^Tasks: ${item.tasks.value[0].verb} ${item.tasks.value[0].object}$`,
        "m",
      ),
    );
  }
  assert.notEqual(records[0].name, records[1].name);
  assert.equal(
    records[0].name.normalize("NFKC").toLowerCase(),
    records[1].name.normalize("NFKC").toLowerCase(),
  );
});
