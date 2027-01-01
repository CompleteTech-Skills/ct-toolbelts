import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial) {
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

function makeEntry(id, kind, category, suffix) {
  return {
    id,
    name: `Orbit catalog ${suffix}`,
    description: "Nebula catalog lookup for synthetic rebuild ordering.",
    kind: marked(kind),
    category: marked(category),
    tasks: marked([{ verb: "catalog", object: "nebula entries" }]),
    useCases: marked(["catalog nebula references"]),
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

const entries = [
  makeEntry("skill:shared/a", "skill", "research-and-search", "Alpha"),
  makeEntry("tool:shared/a", "tool", "research-and-search", "Alpha"),
  makeEntry("belt:shared/a", "belt", "research-and-search", "Alpha"),
  makeEntry("skill:shared/b", "skill", "documents-and-files", "Beta"),
  makeEntry("tool:shared/b", "tool", "documents-and-files", "Beta"),
  makeEntry("belt:shared/b", "belt", "documents-and-files", "Beta"),
  makeEntry("skill:shared/c", "skill", "testing-and-quality", "Gamma"),
  makeEntry("tool:shared/c", "tool", "testing-and-quality", "Gamma"),
  makeEntry("belt:shared/c", "belt", "testing-and-quality", "Gamma"),
];

const rebuildOrders = [
  entries.map((entry) => entry.id),
  entries.toReversed().map((entry) => entry.id),
  [
    "tool:shared/b",
    "belt:shared/c",
    "skill:shared/a",
    "belt:shared/a",
    "tool:shared/c",
    "skill:shared/b",
    "tool:shared/a",
    "skill:shared/c",
    "belt:shared/b",
  ],
];

const queries = [
  { name: "text", query: { text: "orbit nebula", limit: 2 } },
  {
    name: "filter-only",
    query: { filters: { task: "catalog nebula" }, limit: 2 },
  },
  {
    name: "combined",
    query: {
      text: "orbit nebula",
      filters: { category: "research-and-search", task: "catalog nebula" },
      limit: 2,
    },
  },
];

async function rebuild(order) {
  const index = await openLocalIndex(memoryFile());
  for (const id of order) {
    const entry = entries.find((candidate) => candidate.id === id);
    assert.ok(entry);
    await index.add(entry.kind.value, [entry]);
  }
  return index;
}

function walkLocal(session) {
  const pages = [session.result];
  while (pages.at(-1).nextOffset !== undefined) {
    pages.push(session.nextPage());
  }
  return pages;
}

function walkAgent(session) {
  const pages = [session.firstPage];
  while (pages.at(-1).hasMore) {
    pages.push(session.nextPage());
  }
  return pages;
}

test("query order, coverage, details, and explanations survive independent rebuilds", async () => {
  const expectedByQuery = new Map();

  for (const order of rebuildOrders) {
    const index = await rebuild(order);
    for (const { name, query } of queries) {
      const local = startLocalQuery(index, query);
      const agent = startAgentQuery(index, query);
      const localPages = walkLocal(local);
      const agentPages = walkAgent(agent);

      assert.equal(localPages[0].hits.length, 2);
      assert.equal(agentPages[0].count, 2);
      assert.equal(localPages.at(-1).nextOffset, undefined);
      assert.equal(agentPages.at(-1).hasMore, false);

      const localHits = localPages.flatMap((page) => page.hits);
      const agentRefs = agentPages.flatMap((page) => page.refs);
      assert.deepEqual(
        agentRefs,
        localHits.map((hit) => hit.id),
      );
      assert.equal(new Set(agentRefs).size, agentRefs.length);
      assert.equal(agentRefs.length, localPages[0].total);
      const expectedIds =
        name === "combined"
          ? ["belt:shared/a", "skill:shared/a", "tool:shared/a"]
          : [
              "belt:shared/a",
              "belt:shared/b",
              "belt:shared/c",
              "skill:shared/a",
              "skill:shared/b",
              "skill:shared/c",
              "tool:shared/a",
              "tool:shared/b",
              "tool:shared/c",
            ];
      assert.deepEqual(agentRefs, expectedIds, `${name}: tied ID order`);

      for (const hit of localHits) {
        const detail = local.details(hit.id);
        assert.ok(detail, `${name}: local detail resolves for ${hit.id}`);
        assert.equal(detail.id, hit.id);
        assert.equal(
          detail.name,
          entries.find((entry) => entry.id === hit.id).name,
        );
        assert.equal(
          detail.kind.value,
          entries.find((entry) => entry.id === hit.id).kind.value,
        );
        const detailText = agent.details(hit.id, "raw");
        assert.match(detailText, new RegExp(`^Name: ${detail.name}$`, "m"));
        assert.match(
          detailText,
          new RegExp(`^Ref: ${JSON.stringify(hit.id)}$`, "m"),
        );
        assert.match(
          agentPages
            .flatMap((page) => page.text.split("\n"))
            .find((line) => line.startsWith(`- ${JSON.stringify(hit.id)} |`)),
          /matched: (?:name|task|useCase|category|tag|description|kind)\(/,
        );
      }

      for (const page of localPages) {
        for (const hidden of page.hidden.best) {
          assert.ok(
            local.details(hidden.id),
            `${name}: hidden detail resolves for ${hidden.id}`,
          );
          assert.match(
            agent.details(hidden.id, "raw"),
            new RegExp(`^Ref: ${JSON.stringify(hidden.id)}$`, "m"),
          );
          assert.deepEqual(hidden.hiddenBy, ["category"]);
        }
      }

      const snapshot = {
        localPages,
        agentPages,
        hiddenTotal: localPages[0].hidden.total,
      };
      if (!expectedByQuery.has(name)) {
        expectedByQuery.set(name, snapshot);
      } else {
        assert.deepEqual(
          snapshot,
          expectedByQuery.get(name),
          `${name} changed after rebuild`,
        );
      }
    }
  }

  const combined = expectedByQuery.get("combined");
  assert.equal(combined.localPages[0].hidden.total, 6);
  assert.equal(combined.localPages[0].total, 3);
});
