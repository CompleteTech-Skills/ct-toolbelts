import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const listing = (options = {}) => ({
  id: "skill:shared",
  name: options.name ?? "shared",
  kind: marked("skill"),
  sources: marked(options.sources ?? ["durable-listing"]),
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.version === undefined ? {} : { version: options.version }),
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
  ...(options.category === undefined
    ? {}
    : { category: marked(options.category) }),
});

async function withIndex(run) {
  const folder = await realpath(
    await mkdtemp(path.join(tmpdir(), "index-shadow-")),
  );
  try {
    await run(path.join(folder, "index.json"));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function storedRecords(filename) {
  const data = JSON.parse(await readFile(filename, "utf8"));
  assert.equal(data.version, 1);
  return data.records;
}

function assertViews(index, expected, durableExpected, privateExpected) {
  assert.deepEqual(index.get("skill:shared"), expected);
  assert.deepEqual(
    index.getOutsideScope("session", "skill:shared"),
    durableExpected,
  );
  assert.equal(index.getOutsideScope("durable", "skill:shared"), undefined);
  assert.deepEqual(index.all(), [expected]);
  assert.deepEqual(index.shareable(), privateExpected ? [] : [expected]);
}

for (const order of ["durable-first", "session-first"]) {
  for (const sessionPrivate of [false, true]) {
    test(`${order}, session private=${sessionPrivate}: transient shadow cannot survive durable version change and reopen`, async () => {
      await withIndex(async (filename) => {
        const durableV1 = listing({
          version: "1",
          description: "durable description v1",
        });
        const transientV1 = listing({
          version: "1",
          description: "session-only description",
          category: "security",
          sources: ["session-only-source"],
          mayBeSaved: false,
          private: sessionPrivate,
        });
        const index = await openLocalIndex(nodeIndexFile(filename));

        if (order === "durable-first") {
          await index.add("durable", [durableV1]);
          await index.add("session", [transientV1]);
        } else {
          await index.add("session", [transientV1]);
          await index.add("durable", [durableV1]);
        }

        const privateExpected = sessionPrivate;
        const mergedV1 = {
          ...durableV1,
          description: "durable description v1",
          category: marked("security"),
          sources: marked(["session-only-source", "durable-listing"]),
          private: privateExpected,
          mayBeSaved: true,
        };
        assertViews(
          index,
          mergedV1,
          { ...durableV1, private: privateExpected },
          privateExpected,
        );

        const recordsBeforeChange = await storedRecords(filename);
        assert.equal(recordsBeforeChange.length, 1);
        assert.equal(
          recordsBeforeChange[0].entry.description,
          "durable description v1",
        );
        assert.equal("category" in recordsBeforeChange[0].entry, false);
        assert.deepEqual(recordsBeforeChange[0].entry.sources.value, [
          "durable-listing",
        ]);
        assert.ok(
          !JSON.stringify(recordsBeforeChange).includes("session-only"),
        );

        const durableV2 = listing({
          version: "2",
          description: "durable description v2",
          private: privateExpected,
        });
        const unrelated = {
          ...listing({
            version: "7",
            name: "unrelated",
            sources: ["other-list"],
          }),
          id: "skill:unrelated",
        };
        await index.replaceScopes([
          { scope: "durable", entries: [durableV2] },
          { scope: "other-durable", entries: [unrelated] },
        ]);

        const expectedV2 = { ...durableV2, private: privateExpected };
        assert.deepEqual(index.get("skill:shared"), expectedV2);
        assert.deepEqual(
          index.getOutsideScope("session", "skill:shared"),
          expectedV2,
        );
        assert.equal(
          index.getOutsideScope("durable", "skill:shared"),
          undefined,
        );
        assert.deepEqual(
          index.all(),
          [unrelated, expectedV2].sort((a, b) => (a.id < b.id ? -1 : 1)),
        );
        assert.deepEqual(
          index.shareable(),
          privateExpected
            ? [unrelated]
            : [unrelated, expectedV2].sort((a, b) => (a.id < b.id ? -1 : 1)),
        );

        const recordsAfterBatch = await storedRecords(filename);
        assert.equal(recordsAfterBatch.length, 2);
        assert.ok(!JSON.stringify(recordsAfterBatch).includes("session-only"));
        assert.ok(!JSON.stringify(recordsAfterBatch).includes('"category"'));

        const reopened = await openLocalIndex(nodeIndexFile(filename));
        assert.deepEqual(reopened.get("skill:shared"), expectedV2);
        assert.deepEqual(
          reopened.getOutsideScope("session", "skill:shared"),
          expectedV2,
        );
        assert.equal(
          reopened.getOutsideScope("durable", "skill:shared"),
          undefined,
        );
        assert.deepEqual(reopened.all(), index.all());
        assert.deepEqual(reopened.shareable(), index.shareable());

        const rebuildFilename = `${filename}.rebuild`;
        const rebuilt = await openLocalIndex(nodeIndexFile(rebuildFilename));
        await rebuilt.replaceScopes([
          { scope: "durable", entries: [durableV2] },
          { scope: "other-durable", entries: [unrelated] },
        ]);
        assert.deepEqual(
          reopened.get("skill:shared"),
          rebuilt.get("skill:shared"),
        );
        assert.deepEqual(
          reopened.getOutsideScope("session", "skill:shared"),
          rebuilt.getOutsideScope("session", "skill:shared"),
        );
        assert.deepEqual(reopened.all(), rebuilt.all());
        assert.deepEqual(reopened.shareable(), rebuilt.shareable());
      });
    });
  }
}
