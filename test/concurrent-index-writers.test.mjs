import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  openLocalIndex,
  nodeIndexFile,
} from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });
const entry = (id, options = {}) => ({
  id,
  name: id,
  kind: marked("skill"),
  sources: marked(["listing"]),
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
});

test("concurrent handles merge saved scopes and retain privacy boundaries", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "concurrent-index-"));
  try {
    const filename = path.join(folder, "index.json");
    const first = await openLocalIndex(nodeIndexFile(filename));
    const second = await openLocalIndex(nodeIndexFile(filename));

    await Promise.all([
      first.add("first", [entry("one", { private: true })]),
      second.add("second", [entry("two")]),
    ]);
    let reopened = await openLocalIndex(nodeIndexFile(filename));
    assert.deepEqual(
      reopened.all().map(({ id }) => id),
      ["one", "two"],
    );
    assert.equal(reopened.get("one").private, true);

    await first.refresh("first", [entry("three")]);
    reopened = await openLocalIndex(nodeIndexFile(filename));
    assert.deepEqual(
      reopened.all().map(({ id }) => id),
      ["three", "two"],
    );

    const beforeFailure = await readFile(filename, "utf8");
    const failingFile = nodeIndexFile(filename);
    const failing = await openLocalIndex({
      ...failingFile,
      async replace() {
        throw new Error("write failed");
      },
    });
    await assert.rejects(
      failing.add("failed", [entry("lost")]),
      /write failed/,
    );
    assert.equal(await readFile(filename, "utf8"), beforeFailure);

    await second.add("second", [
      entry("ephemeral", {
        private: true,
        mayBeSaved: false,
        description: "must stay in memory",
      }),
    ]);
    const disk = await readFile(filename, "utf8");
    assert.equal(disk.includes("ephemeral"), false);
    assert.equal(disk.includes("must stay in memory"), false);
    assert.equal(second.get("ephemeral").private, true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("memory-only copies do not replace entries saved by another handle", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "concurrent-index-"));
  try {
    const filename = path.join(folder, "index.json");
    const first = await openLocalIndex(nodeIndexFile(filename));
    const second = await openLocalIndex(nodeIndexFile(filename));

    await first.add("shared", [
      entry("shared-item", {
        mayBeSaved: false,
        private: true,
        description: "memory-only description",
      }),
    ]);
    await second.add("shared", [
      entry("shared-item", { description: "saved description" }),
    ]);
    await first.add("shared", [entry("later-item")]);

    const reopened = await openLocalIndex(nodeIndexFile(filename));
    assert.deepEqual(
      reopened
        .all()
        .map(({ id }) => id)
        .sort(),
      ["later-item", "shared-item"],
    );
    assert.equal(reopened.get("shared-item").description, "saved description");
    assert.equal(reopened.get("shared-item").private, true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
