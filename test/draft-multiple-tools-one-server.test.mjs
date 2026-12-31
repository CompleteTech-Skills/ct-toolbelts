import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const fingerprint = "sha256:" + "a".repeat(64);

const toolItem = (server, name) => ({
  kind: "tool",
  server,
  tools: [{ name, fingerprint }],
});

const listing = (source, name, owner = "tool-server") => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo: `github.com/example/${owner}`,
  path: `tools/${name}`,
  scores: [],
});

function saveToolNames(completion) {
  return buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check a website",
    takenNames: [],
  })
    .items.map(
      ({ item }) =>
        `${item.server}/${item.tools.map(({ name }) => name).join(",")}`,
    )
    .sort();
}

async function setup() {
  const needs = ["read pages", "write pages", "publish pages"];
  const originalBelt = {
    format_version: 1,
    name: "page-work",
    version: "1.0.0",
    items: [toolItem("shared-server", "read_pages")],
  };
  const originalSnapshot = structuredClone(originalBelt);
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id: "saved:page-work",
          kind: { value: "belt", basis: "manifest" },
          name: "page-work",
          description: "Synthetic page tools",
          useCases: { value: [needs[0]], basis: "manifest" },
          origin: {
            repo: "github.com/example/belts",
            path: "belts/page-work.yaml",
          },
          sources: [{ name: "local", url: "https://example.com/page-work" }],
        },
      },
    ],
    publicBelts: async () => [],
  });
  const searchResults = combineSearchResults({
    found: [
      {
        source: "tools-a",
        results: [listing("tools-a", "write_pages")],
        more: false,
      },
      {
        source: "tools-b",
        results: [
          listing("tools-b", "publish_pages"),
          listing("tools-b", "write_pages", "other-server"),
        ],
        more: false,
      },
    ],
    skipped: [],
  });
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:page-work", originalBelt]]),
    searchResults,
  });
  const writeHit = searchResults.results.find(
    (result) => result.name === "write_pages",
  );
  const publishHit = searchResults.results.find(
    (result) => result.name === "publish_pages",
  );
  const otherServerWriteHit = searchResults.results.find(
    (result) => result.name === "write_pages" && result.id !== writeHit?.id,
  );
  assert.ok(writeHit);
  assert.ok(publishHit);
  assert.ok(otherServerWriteHit);
  return {
    needs,
    originalBelt,
    originalSnapshot,
    completion,
    writeHit,
    publishHit,
    otherServerWriteHit,
  };
}

test("completes a partial belt with two tools from one server and removes additions in either order", async (t) => {
  for (const removeOrder of ["write-then-publish", "publish-then-write"]) {
    await t.test(removeOrder, async () => {
      const scenario = await setup();
      const {
        needs,
        originalBelt,
        originalSnapshot,
        completion,
        writeHit,
        publishHit,
        otherServerWriteHit,
      } = scenario;
      const write = {
        ref: { kind: "tool", id: "shared-server/write_pages" },
        item: toolItem("shared-server", "write_pages"),
      };
      const publish = {
        ref: { kind: "tool", id: "shared-server/publish_pages" },
        item: toolItem("shared-server", "publish_pages"),
      };
      const otherServerWrite = {
        ref: { kind: "tool", id: "other-server/write_pages" },
        item: toolItem("other-server", "write_pages"),
      };

      assert.equal(completion.startBeltId, "saved:page-work");
      assert.deepEqual(completion.offer?.missing, [needs[1], needs[2]]);
      assert.deepEqual(completion.missing(), [needs[1], needs[2]]);
      assert.deepEqual(completion.added(), []);
      assert.equal(writeHit.name, otherServerWriteHit.name);
      assert.notEqual(writeHit.id, otherServerWriteHit.id);

      let otherServerLoadCalls = 0;
      assert.deepEqual(
        await completion.addSelected({
          need: needs[1],
          resultId: otherServerWriteHit.id,
          draftItem: { ref: otherServerWrite.ref, item: otherServerWrite.item },
          load: async () => {
            otherServerLoadCalls += 1;
            return { status: "loaded" };
          },
        }),
        { status: "added" },
      );
      assert.equal(otherServerLoadCalls, 1);
      assert.deepEqual(completion.missing(), [needs[2]]);
      assert.deepEqual(saveToolNames(completion), ["other-server/write_pages"]);
      assert.equal(completion.remove(otherServerWrite.ref), true);

      let writeLoadCalls = 0;
      assert.deepEqual(
        await completion.addSelected({
          need: needs[1],
          resultId: writeHit.id,
          draftItem: { ref: write.ref, item: write.item },
          load: async () => {
            writeLoadCalls += 1;
            return {
              status: "waiting",
              message: "Connect to the server first.",
            };
          },
        }),
        { status: "waiting", message: "Connect to the server first." },
      );
      assert.equal(writeLoadCalls, 1);
      assert.deepEqual(completion.missing(), [needs[1], needs[2]]);
      assert.deepEqual(completion.added(), []);
      assert.deepEqual(saveToolNames(completion), []);

      assert.deepEqual(
        await completion.addSelected({
          need: needs[1],
          resultId: writeHit.id,
          draftItem: { ref: write.ref, item: write.item },
          load: async () => {
            writeLoadCalls += 1;
            return { status: "loaded" };
          },
        }),
        { status: "added" },
      );
      assert.equal(writeLoadCalls, 2);
      assert.deepEqual(completion.missing(), [needs[2]]);
      assert.deepEqual(saveToolNames(completion), [
        "shared-server/write_pages",
      ]);

      assert.deepEqual(
        await completion.addSelected({
          need: needs[2],
          resultId: publishHit.id,
          draftItem: { ref: publish.ref, item: publish.item },
          load: async () => ({ status: "loaded" }),
        }),
        { status: "added" },
      );
      assert.deepEqual(completion.missing(), []);
      assert.deepEqual(saveToolNames(completion), [
        "shared-server/publish_pages",
        "shared-server/write_pages",
      ]);

      const first = removeOrder === "write-then-publish" ? write : publish;
      const second = removeOrder === "write-then-publish" ? publish : write;
      assert.equal(completion.remove(first.ref), true);
      assert.deepEqual(completion.missing(), [
        first === write ? needs[1] : needs[2],
      ]);
      assert.deepEqual(saveToolNames(completion), [
        first === write
          ? "shared-server/publish_pages"
          : "shared-server/write_pages",
      ]);
      assert.equal(completion.remove(second.ref), true);
      assert.deepEqual(completion.missing(), [needs[1], needs[2]]);
      assert.deepEqual(completion.added(), []);
      assert.deepEqual(saveToolNames(completion), []);
      assert.deepEqual(originalBelt, originalSnapshot);
      assert.deepEqual(
        originalBelt.items.map(({ tools }) => tools[0].name),
        ["read_pages"],
      );
    });
  }
});
