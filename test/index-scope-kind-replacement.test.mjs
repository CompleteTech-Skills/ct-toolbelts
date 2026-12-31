import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry({
  kind,
  private: isPrivate = false,
  mayBeSaved = true,
  name,
  description,
  source,
  task,
}) {
  return {
    id: "item:shared",
    name,
    description,
    version: kind === "skill" ? "skill-v1" : "tool-v2",
    kind: marked(kind),
    tasks: marked([{ verb: "inspect", object: task }], "worked-out"),
    category: marked(
      kind === "skill" ? "research-and-search" : "software-development",
    ),
    useCases: marked([`${kind} use case`], "worked-out"),
    provider: marked(`${kind}-provider`),
    sources: marked([source]),
    sourceTags: [`${kind}-tag`],
    sourceCategories: [`${kind}-category`],
    private: isPrivate,
    mayBeSaved,
  };
}

function memoryIndexFile() {
  let text;
  let shouldFail = false;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("synthetic publication failure");
      }
      text = next;
    },
    failNextReplace() {
      shouldFail = true;
    },
  };
}

async function seed(index, oldEntries) {
  await index.add("scope:replaced", [oldEntries[0]]);
  await index.add("scope:withdrawn", [oldEntries[1]]);
  await index.add("scope:stable", [
    {
      ...entry({
        kind: "skill",
        name: "stable item",
        description: "This unrelated entry remains indexed.",
        source: "stable-source",
        task: "stable task",
      }),
      id: "item:stable",
    },
  ]);
}

function assertViewsMatch(actual, expected) {
  assert.deepEqual(actual.get("item:shared"), expected.get("item:shared"));
  for (const scope of ["scope:replaced", "scope:withdrawn", "scope:stable"]) {
    assert.deepEqual(
      actual.getOutsideScope(scope, "item:shared"),
      expected.getOutsideScope(scope, "item:shared"),
      `getOutsideScope(${scope})`,
    );
  }
  assert.deepEqual(actual.all(), expected.all());
  assert.deepEqual(actual.shareable(), expected.shareable());
}

for (const reverse of [false, true]) {
  for (const isPrivate of [false, true]) {
    for (const mayBeSaved of [true, false]) {
      test(`kind replacement reverse=${reverse}, private=${isPrivate}, saveable=${mayBeSaved}`, async () => {
        const file = memoryIndexFile();
        const index = await openLocalIndex(file);
        const oldEntries = [
          entry({
            kind: "skill",
            name: "old skill",
            description: "stale skill description",
            source: "stale-replaced-source",
            task: "stale replaced task",
          }),
          entry({
            kind: "skill",
            name: "old skill copy",
            description: "stale withdrawn description",
            source: "stale-withdrawn-source",
            task: "stale withdrawn task",
          }),
        ];
        await seed(index, oldEntries);

        const replacement = entry({
          kind: "tool",
          private: isPrivate,
          mayBeSaved,
          name: "replacement tool",
          description: "current tool description",
          source: "current-tool-source",
          task: "current tool task",
        });
        const replacements = [
          { scope: "scope:replaced", entries: [replacement] },
          { scope: "scope:withdrawn", entries: [] },
        ];
        if (reverse) replacements.reverse();

        const beforeFailure = await openLocalIndex(file);
        const failingFile = memoryIndexFile();
        const failingIndex = await openLocalIndex(failingFile);
        await seed(failingIndex, oldEntries);
        failingFile.failNextReplace();
        await assert.rejects(
          failingIndex.replaceScopes(replacements),
          /synthetic publication failure/,
        );
        assertViewsMatch(await openLocalIndex(failingFile), beforeFailure);
        assertViewsMatch(failingIndex, beforeFailure);

        await index.replaceScopes(replacements);
        const reopened = await openLocalIndex(file);

        const cleanFile = memoryIndexFile();
        const clean = await openLocalIndex(cleanFile);
        await clean.add("scope:stable", [
          {
            ...entry({
              kind: "skill",
              name: "stable item",
              description: "This unrelated entry remains indexed.",
              source: "stable-source",
              task: "stable task",
            }),
            id: "item:stable",
          },
        ]);
        await clean.replaceScopes(replacements);
        const cleanReopened = await openLocalIndex(cleanFile);
        assertViewsMatch(reopened, cleanReopened);

        const current = reopened.get("item:shared");
        if (mayBeSaved) {
          assert.deepEqual(current, replacement);
          assert.equal(current.kind.value, "tool");
          assert.equal(current.private, isPrivate);
          assert.deepEqual(
            reopened.getOutsideScope("scope:withdrawn", "item:shared"),
            replacement,
          );
          assert.deepEqual(
            reopened.shareable().map((item) => item.id),
            isPrivate ? ["item:stable"] : ["item:shared", "item:stable"],
          );
        } else {
          assert.equal(current, undefined);
        }
        const serialized = JSON.stringify(await file.read());
        for (const stale of [
          "stale skill description",
          "stale-replaced-source",
          "stale-withdrawn-source",
          "stale replaced task",
          "stale withdrawn task",
        ]) {
          assert.equal(
            serialized.includes(stale),
            false,
            `stale value persisted: ${stale}`,
          );
        }
      });
    }
  }
}
