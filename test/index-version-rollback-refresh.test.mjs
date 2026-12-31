import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function sourceEntry(version, description, task, useCase) {
  return {
    id: "skill:source/rollback",
    name: "Rollback Helper",
    description,
    version,
    kind: marked("skill"),
    tasks: marked([{ verb: "handle", object: task }]),
    useCases: marked([useCase]),
    sources: marked(["synthetic-source"]),
    private: false,
    mayBeSaved: true,
  };
}

function searchIds(index, text) {
  return searchIndex(index.all(), { text }).hits.map((hit) => hit.id);
}

test("a complete refresh wins when a source returns to a previous version", async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "index-version-rollback-"),
  );
  const folder = await realpath(temporary);
  const filename = path.join(folder, "index.json");
  const file = nodeIndexFile(filename);
  const scope = "synthetic-source:rollback";
  const targetId = "skill:source/rollback";
  const neighbourId = "skill:source/neighbour";

  try {
    let index = await openLocalIndex(file);
    const first = sourceEntry(
      "version-a",
      "Original description",
      "archive records",
      "archive research",
    );
    const neighbour = {
      id: neighbourId,
      name: "Neighbour Helper",
      description: "Preserved neighbour description",
      kind: marked("skill"),
      tasks: marked([{ verb: "check", object: "neighbour records" }]),
      useCases: marked(["review neighbour records"]),
      sources: marked(["neighbour-source"]),
      private: false,
      mayBeSaved: true,
    };

    await index.refresh(scope, [first, neighbour]);
    await index.add(scope, [
      {
        id: "skill:session/temporary",
        name: "Temporary Session Helper",
        description: "ephemeral session phrase",
        kind: marked("skill"),
        tasks: marked([{ verb: "inspect", object: "ephemeral samples" }]),
        useCases: marked(["ephemeral session review"]),
        sources: marked(["current-session"]),
        private: false,
        mayBeSaved: false,
      },
    ]);

    assert.equal(index.get(targetId).description, "Original description");
    assert.deepEqual(searchIds(index, "archive research"), [targetId]);
    assert.deepEqual(searchIds(index, "ephemeral phrase"), [
      "skill:session/temporary",
    ]);
    let records = JSON.parse(await readFile(filename, "utf8")).records;
    assert.deepEqual(records.map(({ entry }) => entry.id).sort(), [
      neighbourId,
      targetId,
    ]);
    assert.equal(
      JSON.stringify(records).includes("ephemeral session phrase"),
      false,
    );

    index = await openLocalIndex(file);
    assert.equal(index.get("skill:session/temporary"), undefined);
    assert.deepEqual(searchIds(index, "ephemeral phrase"), []);
    assert.equal(
      index.get(neighbourId).description,
      "Preserved neighbour description",
    );

    await index.refresh(scope, [
      sourceEntry(
        "version-b",
        "Second version description",
        "transcode parcels",
        "ship parcel manifests",
      ),
      neighbour,
    ]);
    index = await openLocalIndex(file);
    assert.equal(index.get(targetId).version, "version-b");
    assert.equal(index.get(targetId).description, "Second version description");
    assert.deepEqual(searchIds(index, "transcode parcels"), [targetId]);
    assert.deepEqual(searchIds(index, "archive research"), []);
    assert.equal(
      index.get(neighbourId).description,
      "Preserved neighbour description",
    );
    records = JSON.parse(await readFile(filename, "utf8")).records;
    assert.deepEqual(records.map(({ entry }) => entry.id).sort(), [
      neighbourId,
      targetId,
    ]);

    await index.refresh(scope, [
      sourceEntry(
        "version-a",
        "Corrected original description",
        "archive records",
        "archive research",
      ),
      neighbour,
    ]);
    index = await openLocalIndex(file);
    assert.equal(index.get(targetId).version, "version-a");
    assert.equal(
      index.get(targetId).description,
      "Corrected original description",
    );
    assert.deepEqual(searchIds(index, "archive research"), [targetId]);
    assert.deepEqual(searchIds(index, "transcode parcels"), []);
    assert.deepEqual(searchIds(index, "ship manifest"), []);
    assert.equal(
      index.get(neighbourId).description,
      "Preserved neighbour description",
    );
    assert.deepEqual(index.get(neighbourId).tasks.value, [
      { verb: "check", object: "neighbour records" },
    ]);
    records = JSON.parse(await readFile(filename, "utf8")).records;
    const savedTarget = records.find(
      ({ entry }) => entry.id === targetId,
    )?.entry;
    assert.equal(savedTarget.version, "version-a");
    assert.equal(savedTarget.description, "Corrected original description");
    assert.equal(JSON.stringify(records).includes("transcode parcels"), false);
    assert.equal(
      JSON.stringify(records).includes("Second version description"),
      false,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
