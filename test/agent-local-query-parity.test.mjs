import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function entry(id, name, options = {}) {
  return {
    id,
    name,
    description: options.description ?? "A short ledger helper.",
    kind: marked(options.kind ?? "skill"),
    ...(options.category === undefined
      ? {}
      : { category: marked(options.category) }),
    tasks: marked(options.tasks ?? [{ verb: "review", object: "ledger" }]),
    useCases: marked(options.useCases ?? ["monthly ledger review"]),
    sources: marked(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

const entries = [
  entry("skill:ledger-a", "Ledger helper", {
    category: "business-and-finance",
    kind: "skill",
    tasks: [{ verb: "reconcile", object: "ledger accounts" }],
    useCases: ["quarterly ledger books"],
  }),
  entry("belt:ledger-b", "Ledger helper", {
    category: "business-and-finance",
    kind: "belt",
    tasks: [{ verb: "reconcile", object: "ledger totals" }],
    useCases: ["monthly ledger review"],
  }),
  entry("tool:ledger-c", "Ledger tool", {
    category: "business-and-finance",
    kind: "tool",
    tasks: [{ verb: "export", object: "ledger rows" }],
    useCases: ["monthly ledger review"],
  }),
  entry("skill:ledger-d", "Ledger security audit", {
    kind: "skill",
    tasks: [{ verb: "audit", object: "ledger access" }],
    useCases: ["checking ledger permissions"],
  }),
  entry("belt:ledger-e", "Ledger archive", {
    category: "documents-and-files",
    kind: "belt",
    tasks: [{ verb: "archive", object: "ledger copies" }],
    useCases: ["filing ledger copies"],
  }),
];

const queries = [
  { name: "plain text", query: { text: "ledger", limit: 1 } },
  {
    name: "task filter",
    query: {
      text: "ledger",
      filters: { task: "reconcile ledger" },
      limit: 1,
    },
  },
  {
    name: "type filter",
    query: { text: "ledger", filters: { kind: "belt" }, limit: 1 },
  },
  {
    name: "category filter",
    query: {
      text: "ledger",
      filters: { category: "business-and-finance" },
      limit: 1,
    },
  },
  {
    name: "use-case filter",
    query: {
      text: "ledger",
      filters: { useCase: "monthly ledger review" },
      limit: 1,
    },
  },
];

async function buildIndex(order) {
  const index = await openLocalIndex(memoryFile());
  for (const item of order) await index.add(item.kind.value, [item]);
  return index;
}

function walkLocal(session) {
  const pages = [session.result];
  while (pages.at(-1).nextOffset !== undefined) {
    pages.push(session.nextPage(pages.at(-1)));
  }
  return pages;
}

function walkAgent(session) {
  const pages = [session.firstPage];
  while (pages.at(-1).hasMore) {
    pages.push(session.nextPage(pages.at(-1)));
  }
  return pages;
}

test("local and agent queries stay in parity across filters, pages, and insertion order", async () => {
  let baseline;

  for (const order of [entries, [...entries].reverse()]) {
    const index = await buildIndex(order);
    for (const { name, query } of queries) {
      const local = startLocalQuery(index, query);
      const agent = startAgentQuery(index, query);
      const localPages = walkLocal(local);
      const agentPages = walkAgent(agent);
      const hits = localPages.flatMap((page) => page.hits);
      const refs = agentPages.flatMap((page) => page.refs);

      assert.deepEqual(
        refs,
        hits.map((hit) => hit.id),
        `${name}: identities`,
      );
      assert.equal(
        new Set(refs).size,
        refs.length,
        `${name}: no repeated refs`,
      );
      assert.equal(refs.length, local.result.total, `${name}: complete walk`);
      assert.equal(agent.firstPage.total, local.result.total, `${name}: count`);
      assert.deepEqual(
        agentPages.map(({ offset, count, hasMore, nextOffset }) => ({
          offset,
          count,
          hasMore,
          nextOffset,
        })),
        localPages.map((page, i) => ({
          offset: i * query.limit,
          count: page.hits.length,
          hasMore: page.nextOffset !== undefined,
          nextOffset: page.nextOffset,
        })),
        `${name}: page boundaries`,
      );
      assert.ok(
        agentPages.every(
          (page) => page.hiddenTotal === local.result.hidden.total,
        ),
        `${name}: hidden totals`,
      );

      for (const hit of hits) {
        const detail = local.details(hit.id);
        assert.equal(detail?.id, hit.id, `${name}: local detail ${hit.id}`);
        assert.match(
          agent.details(hit.id, "raw"),
          new RegExp(`^Ref: ${JSON.stringify(hit.id)}$`, "m"),
          `${name}: raw detail ${hit.id}`,
        );
        assert.match(
          agent.details(JSON.stringify(hit.id), "printed"),
          new RegExp(`^Ref: ${JSON.stringify(hit.id)}$`, "m"),
          `${name}: printed detail ${hit.id}`,
        );
      }

      if (name === "category filter") {
        assert.equal(local.result.hidden.total, 2);
        assert.ok(
          local.result.hidden.best.some(
            (hidden) =>
              hidden.id === "skill:ledger-d" &&
              hidden.hiddenBy.includes("category"),
          ),
          "the inferred security category hides a matching ledger word",
        );
      }

      const snapshot = {
        localPages,
        agentPages,
        hiddenTotal: local.result.hidden.total,
        hiddenBest: local.result.hidden.best,
      };
      if (baseline === undefined) baseline = new Map();
      if (!baseline.has(name)) baseline.set(name, snapshot);
      else
        assert.deepEqual(
          snapshot,
          baseline.get(name),
          `${name}: reverse insertion`,
        );
    }
  }
});
