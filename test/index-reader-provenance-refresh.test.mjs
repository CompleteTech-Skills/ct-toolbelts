import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const task = { verb: "convert", object: "a PDF to text" };

function fixture(name, { private: isPrivate, statedTask }) {
  const entry = entryFromListing(
    {
      name,
      listingUrl: `https://fixtures.invalid/${name}`,
      sources: ["local-fixture"],
      description: "Converts a PDF to text.",
    },
    { mayBeSaved: true, private: isPrivate },
  );
  if (statedTask) entry.tasks = { value: [task], origin: "stated" };
  return inferFields(entry);
}

test("open reader snapshots retain task provenance across index refreshes", async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "index-provenance-"));
  const root = await realpath(temporary);
  t.after(async () => rm(root, { recursive: true, force: true }));

  const file = nodeIndexFile(path.join(root, "index.json"));
  const writer = await openLocalIndex(file);
  const privateEntry = fixture("private-converter", {
    private: true,
    statedTask: false,
  });
  const publicEntry = fixture("public-converter", {
    private: false,
    statedTask: true,
  });
  assert.deepEqual(privateEntry.tasks, { value: [task], origin: "worked-out" });
  assert.deepEqual(publicEntry.tasks, { value: [task], origin: "stated" });
  await writer.replaceScope("fixtures", [privateEntry, publicEntry]);

  const reader = await createIndexReader(file);
  const inferredSnapshot = reader.snapshot();
  assert.deepEqual(inferredSnapshot.get(privateEntry.id)?.tasks, {
    value: [task],
    origin: "worked-out",
  });
  assert.deepEqual(inferredSnapshot.get(publicEntry.id)?.tasks, {
    value: [task],
    origin: "stated",
  });

  const statedPrivateEntry = fixture("private-converter", {
    private: true,
    statedTask: true,
  });
  await writer.replaceScope("fixtures", [statedPrivateEntry, publicEntry]);
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });

  const statedSnapshot = reader.snapshot();
  assert.deepEqual(statedSnapshot.get(privateEntry.id)?.tasks?.value, [task]);
  assert.deepEqual(
    statedSnapshot.get(privateEntry.id)?.tasks?.origin,
    "stated",
  );
  assert.deepEqual(statedSnapshot.get(publicEntry.id)?.tasks?.value, [task]);
  assert.deepEqual(statedSnapshot.get(publicEntry.id)?.tasks?.origin, "stated");
  assert.deepEqual(
    diffIndexEntryProvenance(
      inferredSnapshot.get(privateEntry.id),
      statedSnapshot.get(privateEntry.id),
    ),
    {
      id: privateEntry.id,
      values: {},
      origins: { tasks: { from: "worked-out", to: "stated" } },
    },
  );
  assert.deepEqual(inferredSnapshot.get(privateEntry.id)?.tasks?.value, [task]);
  assert.equal(
    inferredSnapshot.get(privateEntry.id)?.tasks?.origin,
    "worked-out",
  );
  assert.deepEqual(
    inferredSnapshot
      .shareable()
      .map(({ id }) => [id])
      .flat(),
    [publicEntry.id],
  );
  assert.deepEqual(
    statedSnapshot.shareable().map(({ id }) => id),
    [publicEntry.id],
  );

  const rebuiltPrivateEntry = fixture("private-converter", {
    private: true,
    statedTask: false,
  });
  const rebuiltPublicEntry = fixture("public-converter", {
    private: false,
    statedTask: false,
  });
  await writer.replaceScope("fixtures", [
    rebuiltPrivateEntry,
    rebuiltPublicEntry,
  ]);
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });

  const rebuiltSnapshot = reader.snapshot();
  assert.deepEqual(rebuiltSnapshot.get(privateEntry.id)?.tasks, {
    value: [task],
    origin: "worked-out",
  });
  assert.deepEqual(rebuiltSnapshot.get(publicEntry.id)?.tasks, {
    value: [task],
    origin: "worked-out",
  });
  assert.deepEqual(
    diffIndexEntryProvenance(
      statedSnapshot.get(publicEntry.id),
      rebuiltSnapshot.get(publicEntry.id),
    ),
    {
      id: publicEntry.id,
      values: {},
      origins: { tasks: { from: "stated", to: "worked-out" } },
    },
  );
  assert.equal(statedSnapshot.get(publicEntry.id)?.tasks?.origin, "stated");
  assert.deepEqual(
    inferredSnapshot.shareable().map(({ id }) => id),
    [publicEntry.id],
  );
  assert.deepEqual(
    statedSnapshot.shareable().map(({ id }) => id),
    [publicEntry.id],
  );
  assert.deepEqual(
    rebuiltSnapshot.shareable().map(({ id }) => id),
    [publicEntry.id],
  );

  const reopened = await createIndexReader(file);
  assert.deepEqual(reopened.snapshot().all(), rebuiltSnapshot.all());
  assert.deepEqual(
    reopened.snapshot().shareable(),
    rebuiltSnapshot.shareable(),
  );
});
