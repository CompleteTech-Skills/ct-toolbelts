import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile() {
  let text;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        text = value;
      },
    },
  };
}

function entry(id, sources) {
  return {
    id,
    name: id,
    kind: { value: "skill", origin: "stated" },
    sources: { value: sources, origin: "stated" },
    private: false,
    mayBeSaved: true,
    version: "1.0.0",
  };
}

test("source labels beyond the merge limit recover when a contributing scope retires", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  const sharedId = "skill:shared";
  const unaffectedId = "skill:unaffected";
  const firstLabels = Array.from({ length: 15 }, (_, i) => `label-${i}`);
  const secondLabels = [
    ...Array.from({ length: 5 }, (_, i) => `label-${i + 10}`),
    ...Array.from({ length: 10 }, (_, i) => `label-${i + 15}`),
  ];

  await index.refresh("scope:first", [entry(sharedId, firstLabels)]);
  index = await openLocalIndex(stored.file);
  await index.refresh("scope:second", [entry(sharedId, secondLabels)]);
  await index.refresh("scope:unaffected", [
    entry(unaffectedId, ["unaffected-label"]),
  ]);
  index = await openLocalIndex(stored.file);

  const initial = index.get(sharedId);
  assert.ok(initial);
  assert.equal(initial.sources.value.length, 20);
  assert.deepEqual(initial.sources.value, [
    ...firstLabels,
    ...secondLabels.slice(5, 10),
  ]);
  assert.equal(
    new Set(initial.sources.value).size,
    initial.sources.value.length,
  );
  assert.deepEqual(
    index.all().find((item) => item.id === sharedId),
    initial,
  );
  assert.deepEqual(
    index.getOutsideScope("scope:second", sharedId)?.sources.value,
    firstLabels,
  );
  assert.deepEqual(
    index.getOutsideScope("scope:first", sharedId)?.sources.value,
    [...secondLabels.slice(0, 5), ...secondLabels.slice(5)],
  );

  await index.refresh("scope:first", []);
  index = await openLocalIndex(stored.file);

  const recovered = index.get(sharedId);
  assert.ok(recovered);
  assert.deepEqual(recovered.sources.value, secondLabels);
  assert.equal(recovered.sources.value.length, 15);
  assert.equal(
    new Set(recovered.sources.value).size,
    recovered.sources.value.length,
  );
  assert.deepEqual(
    index.all().find((item) => item.id === sharedId),
    recovered,
  );
  assert.deepEqual(index.getOutsideScope("scope:first", sharedId), recovered);
  assert.equal(index.getOutsideScope("scope:second", sharedId), undefined);
  assert.deepEqual(
    index.get(unaffectedId),
    entry(unaffectedId, ["unaffected-label"]),
  );
  assert.deepEqual(
    index.all().find((item) => item.id === unaffectedId),
    entry(unaffectedId, ["unaffected-label"]),
  );

  const rebuiltStorage = memoryFile();
  const rebuilt = await openLocalIndex(rebuiltStorage.file);
  await rebuilt.refresh("scope:second", [entry(sharedId, secondLabels)]);
  await rebuilt.refresh("scope:unaffected", [
    entry(unaffectedId, ["unaffected-label"]),
  ]);
  const fresh = await openLocalIndex(rebuiltStorage.file);
  assert.deepEqual(index.get(sharedId), fresh.get(sharedId));
  assert.deepEqual(index.all(), fresh.all());
  assert.deepEqual(
    index.getOutsideScope("scope:first", sharedId),
    fresh.getOutsideScope("scope:first", sharedId),
  );
});
