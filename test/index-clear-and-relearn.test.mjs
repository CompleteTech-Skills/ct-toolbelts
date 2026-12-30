import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { refreshServerToolIndex } from "../packages/core/src/tool-index-refresh.ts";

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "",
  listingUrl,
  scores: [],
  ...overrides,
});

function searchBatch(listings) {
  return combineSearchResults({
    found: listings.map(([source, results]) => ({
      source,
      more: false,
      results,
    })),
    skipped: [],
  });
}

function outcomes(index) {
  const query = (text) =>
    startLocalQuery(index, { text }).result.hits.map((hit) => hit.id);
  return {
    pdf: query("pdf invoice"),
    release: query("release checker"),
    removed: query("retired catalog item"),
    belt: query("publish website"),
    tool: query("inspect repository").filter((id) => id.startsWith("tool:")),
  };
}

test("clearing and relearning the local index restores current search results", async () => {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-clear-relearn-")),
  );
  const filename = path.join(folder, "local-index.json");
  const file = nodeIndexFile(filename);
  try {
    const fixtureLibrary = [
      listing("alpha", "https://alpha.example/pdf", {
        name: "Invoice reader",
        repo: "github.com/example/skills",
        path: "skills/invoice-reader",
        description: "Extract text from PDF invoices.",
        sourceVersion: "1.0.0",
        tags: ["pdf", "invoice"],
        categories: ["documents-and-files"],
      }),
      listing("alpha", "https://alpha.example/retired", {
        name: "Retired catalog item",
        repo: "github.com/example/skills",
        path: "skills/retired-item",
        description: "Retired catalog item lookup.",
      }),
      listing("beta", "https://beta.example/pdf", {
        name: "Invoice reader",
        repo: "github.com/example/skills",
        path: "skills/invoice-reader",
        sourceVersion: "1.0.0",
        tags: ["forms"],
      }),
    ];
    const initialSnapshot = structuredClone(fixtureLibrary);
    const laterListings = [
      listing("alpha", "https://alpha.example/pdf", {
        name: "Invoice reader",
        repo: "github.com/example/skills",
        path: "skills/invoice-reader",
        description: "Convert PDF invoices into searchable text.",
        sourceVersion: "2.0.0",
        tags: ["pdf", "invoice", "conversion"],
        categories: ["documents-and-files"],
      }),
      listing("beta", "https://beta.example/pdf", {
        name: "Invoice reader",
        repo: "github.com/example/skills",
        path: "skills/invoice-reader",
        sourceVersion: "2.0.0",
        tags: ["forms"],
      }),
      listing("alpha", "https://alpha.example/release", {
        name: "Release checker",
        repo: "github.com/example/skills",
        path: "skills/release-checker",
        description: "Check release configuration before publishing.",
        sourceVersion: "1.1.0",
        tags: ["release", "configuration"],
        categories: ["testing-and-quality"],
      }),
    ];
    const currentSnapshot = structuredClone(laterListings);
    const toolInventory = {
      status: "complete",
      tools: [
        {
          name: "inspect_repository",
          description: "Inspect repository status and metadata.",
          fingerprint: "sha256:fixture-tool-v1",
        },
      ],
    };
    const inventorySnapshot = structuredClone(toolInventory);
    const savedBelt = {
      id: "belt:local:publish-site",
      name: "Publish website",
      description: "Build and publish a website safely.",
      version: "1.0.0",
      kind: { value: "belt", origin: "stated" },
      tasks: {
        value: [{ verb: "publish", object: "website" }],
        origin: "stated",
      },
      sources: { value: ["saved-belt"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    };

    let index = await openLocalIndex(file);
    const originalBatch = searchBatch([
      ["alpha", fixtureLibrary.slice(0, 2)],
      ["beta", [fixtureLibrary[2]]],
    ]);
    await ingestSearchBatch(index, "listings:catalog", originalBatch, {
      mayBeSaved: true,
      private: false,
    });
    assert.equal(
      index
        .get(
          "skill:" +
            JSON.stringify([
              "repo",
              "github.com/example/skills",
              "skills/invoice-reader",
            ]),
        )
        .sources.value.join(","),
      "alpha,beta",
    );

    const currentBatch = searchBatch([
      ["alpha", laterListings.filter((item) => item.source === "alpha")],
      ["beta", laterListings.filter((item) => item.source === "beta")],
    ]);
    await ingestSearchBatch(index, "listings:catalog", currentBatch, {
      mayBeSaved: true,
      private: false,
    });
    // A complete current snapshot replaces the old listing scope and retires absent IDs.
    await index.replaceScope(
      "listings:catalog",
      entriesFromSearchResults(currentBatch, {
        mayBeSaved: true,
        private: false,
      }),
    );
    await index.add("saved-belts", [savedBelt]);
    const refreshed = await refreshServerToolIndex({
      index,
      server: "fixture-server",
      inventory: toolInventory,
      mayBeSaved: true,
    });
    assert.equal(refreshed.status, "refreshed");

    const queryBeforeClear = outcomes(index);
    const identity = `skill:${JSON.stringify(["repo", "github.com/example/skills", "skills/invoice-reader"])}`;
    const detailsBeforeClear = index.get(identity);
    assert.equal(detailsBeforeClear.version, "2.0.0");
    assert.deepEqual(detailsBeforeClear.sources, {
      value: ["alpha", "beta"],
      origin: "stated",
    });
    assert.deepEqual(detailsBeforeClear.category, {
      value: "documents-and-files",
      origin: "stated",
    });
    assert.equal(detailsBeforeClear.private, false);
    assert.equal(detailsBeforeClear.mayBeSaved, true);
    assert.equal(
      index.get(
        "skill:" +
          JSON.stringify([
            "repo",
            "github.com/example/skills",
            "skills/retired-item",
          ]),
      ),
      undefined,
    );
    const recordsBeforeClear = JSON.parse(await readFile(filename, "utf8"));

    await unlink(filename);
    index = await openLocalIndex(file);
    assert.deepEqual(index.all(), []);

    const rebuiltBatch = searchBatch([
      ["alpha", laterListings.filter((item) => item.source === "alpha")],
      ["beta", laterListings.filter((item) => item.source === "beta")],
    ]);
    await ingestSearchBatch(index, "listings:catalog", rebuiltBatch, {
      mayBeSaved: true,
      private: false,
    });
    await index.add("saved-belts", [savedBelt]);
    await refreshServerToolIndex({
      index,
      server: "fixture-server",
      inventory: toolInventory,
      mayBeSaved: true,
    });

    assert.deepEqual(outcomes(index), queryBeforeClear);
    assert.deepEqual(index.get(identity), detailsBeforeClear);
    assert.equal(
      index.get(
        "skill:" +
          JSON.stringify([
            "repo",
            "github.com/example/skills",
            "skills/retired-item",
          ]),
      ),
      undefined,
    );
    assert.deepEqual(
      JSON.parse(await readFile(filename, "utf8")),
      recordsBeforeClear,
    );
    assert.deepEqual(fixtureLibrary, initialSnapshot);
    assert.deepEqual(laterListings, currentSnapshot);
    assert.deepEqual(toolInventory, inventorySnapshot);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
