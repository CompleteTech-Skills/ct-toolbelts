import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  LibraryClaimReadError,
  openBeltLibrary,
} from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

function beltText(version) {
  return JSON.stringify({
    format_version: 1,
    name: "report-review",
    version,
    description: "Review reports — résumé 日本語 \uFFFD",
    items: [
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/sample-skills",
        path: "skills/review",
        commit: "a".repeat(40),
      },
    ],
  });
}

for (const origin of ["saved", "imported"]) {
  test(`reopening the library rejects damaged UTF-8 in the ${origin} description`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "belt-utf8-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const options = {
      root,
      read: (text, source) =>
        readBelt(text, source === "saved" ? "local" : "portable"),
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    };
    const writer = openBeltLibrary(options);
    const text = beltText("1.0.0");
    const other = origin === "saved" ? "imported" : "saved";
    const target = await writer.put(text, origin);
    const sibling = await writer.put(text, other);
    assert.equal(target.status, "stored");
    assert.equal(sibling.status, "stored");
    const { id } = target.entry;
    const file = `${id}.json`;
    const path = join(root, file);
    const original = await readFile(path);

    // Replace a real U+FFFD with an invalid byte. Lossy decoding would still
    // match the original text and allow a conditional overwrite.
    const offset = original.indexOf("\uFFFD");
    assert.notEqual(offset, -1);
    const damaged = Buffer.concat([
      original.subarray(0, offset),
      Buffer.of(0xff),
      original.subarray(offset + Buffer.byteLength("\uFFFD")),
    ]);
    assert.equal(damaged.toString("utf8"), original.toString("utf8"));
    await writeFile(path, damaged);

    const reader = openBeltLibrary(options);
    assert.equal(await reader.get(id), undefined);
    await assert.rejects(
      reader.readOrThrow(id),
      /Existing library entry is unreadable/,
    );
    assert.deepEqual(await reader.get(sibling.entry.id), sibling.entry);
    assert.deepEqual(await reader.list(), {
      entries: [sibling.entry],
      unreadable: [file],
    });
    const { text: _, ...metadata } = sibling.entry;
    assert.deepEqual(await reader.listDetailed(), {
      entries: [metadata],
      unreadable: [{ file }],
      rejected: [],
    });

    const snapshot = await readLibrarySearchSnapshot(reader);
    assert.deepEqual(snapshot.unreadable, [{ kind: "library", name: file }]);
    const result = await searchBelts({
      needs: ["review reports"],
      local: async () => snapshot.candidates,
      publicBelts: async () => [],
    });
    assert.deepEqual(
      result.matches.map(({ candidate }) => [
        candidate.entry.id,
        candidate.source,
      ]),
      [[sibling.entry.id, other]],
    );

    const next = beltText("2.0.0");
    assert.deepEqual(await reader.replaceIfUnchanged(id, text, next, origin), {
      status: "changed",
    });
    await assert.rejects(reader.put(next, origin), LibraryClaimReadError);
    assert.deepEqual(await readFile(path), damaged);

    await writeFile(path, original);
    assert.deepEqual(await reader.get(id), target.entry);
    assert.deepEqual(await reader.readOrThrow(id), target.entry);
    assert.deepEqual((await reader.listDetailed()).unreadable, []);
    const restored = await readLibrarySearchSnapshot(reader);
    assert.deepEqual(restored.unreadable, []);
    assert.deepEqual(restored.candidates.map(({ source }) => source).sort(), [
      "imported",
      "saved",
    ]);
  });
}
