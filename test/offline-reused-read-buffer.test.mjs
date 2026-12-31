import test from "node:test";
import assert from "node:assert/strict";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";

const revisions = ["1", "2", "3"].map((digit) => digit.repeat(40));
const folderContents = [
  {
    repository: "org/repo-a",
    folder: "skills/alpha",
    contents: [
      { "empty.bin": [], "fixed.txt": "stable", "mutable.bin": "AAAA" },
      { "empty.bin": [], "fixed.txt": "stable", "mutable.bin": "BBBB" },
      { "empty.bin": [], "fixed.txt": "stable", "mutable.bin": "AAAA" },
    ],
  },
  {
    repository: "org/repo-b",
    folder: "skills/beta",
    contents: [
      { "empty.bin": [], "fixed.txt": "steady", "mutable.bin": "1111" },
      { "empty.bin": [], "fixed.txt": "steady", "mutable.bin": "2222" },
      { "empty.bin": [], "fixed.txt": "steady", "mutable.bin": "3333" },
    ],
  },
];

function makeInventory() {
  return folderContents.flatMap(({ repository, folder, contents }) =>
    contents.map((files, index) => {
      const identity = { repository, folder, commit: revisions[index] };
      return {
        identity,
        result: {
          status: "available",
          folder: {
            path: `${repository}/${folder}/${identity.commit}`,
            files: Object.keys(files),
            identity,
          },
        },
      };
    }),
  );
}

function createReaders({ reusedBuffer, failure }) {
  const reads = [];
  const buffer = Buffer.alloc(32, 0xcc);
  const contentByFolder = new Map();
  for (const { repository, folder, contents } of folderContents) {
    contents.forEach((files, index) => {
      contentByFolder.set(`${repository}/${folder}/${revisions[index]}`, files);
    });
  }

  const readFile = (folderPath, relativePath) => {
    reads.push({ folderPath, relativePath });
    if (
      folderPath.endsWith(`/${revisions[1]}`) &&
      folderPath.includes("repo-b") &&
      relativePath === "mutable.bin"
    ) {
      throw failure;
    }
    const value = contentByFolder.get(folderPath)[relativePath];
    const bytes = Array.isArray(value)
      ? Buffer.from(value)
      : Buffer.from(value, "utf8");
    if (!reusedBuffer) return new Uint8Array(bytes);
    buffer.fill(0xcc);
    bytes.copy(buffer, 5);
    return buffer.subarray(5, 5 + bytes.length);
  };

  return { readFile, reads, failure };
}

test("reused Buffer subarrays preserve exact offline inventory comparisons", async () => {
  const requests = makeInventory();
  const failure = new Error("synthetic mid-revision read failure");
  const independent = createReaders({ reusedBuffer: false, failure });
  const reused = createReaders({ reusedBuffer: true, failure });
  const expected = await summarizeOfflineFolderStorage({
    requests,
    readFile: independent.readFile,
  });
  const actual = await summarizeOfflineFolderStorage({
    requests,
    readFile: reused.readFile,
  });

  assert.deepEqual(actual, expected);
  assert.equal(actual.groups.length, 2);
  for (const group of actual.groups) {
    assert.deepEqual(group.commonPaths, ["empty.bin", "fixed.txt"]);
    assert.equal(group.commonFileCount, 2);
    assert.equal(group.commonBytes, 6);
    assert.equal(group.incompleteComparison, group.repository === "org/repo-b");
  }
  assert.equal(actual.groups[0].totalLogicalBytesAcrossAvailable, 30);
  assert.equal(actual.groups[1].totalLogicalBytesAcrossAvailable, 20);
  assert.deepEqual(actual.groups[1].unreadableCommits, [revisions[1]]);
  assert.equal(actual.totals.incompleteGroupCount, 1);
  assert.equal(independent.reads.length, 18);
  assert.equal(reused.reads.length, 18);
});
