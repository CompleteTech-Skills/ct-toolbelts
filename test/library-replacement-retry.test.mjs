import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const beltText = (version, portable) =>
  [
    "format_version: 1",
    "name: retry-check",
    `version: ${version}`,
    "description: Synthetic belt for library replacement retry tests.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a synthetic fixture",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-tools",
    ...(portable ? ["    package: npm:@example/synthetic-tools@1.0.0"] : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${"a".repeat(64)}`,
    "",
  ].join("\n");

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

async function makeRoot(t) {
  const raw = await mkdtemp(join(await realpath(tmpdir()), "library-retry-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: readForLibrary,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  ...extra,
});

async function startWithStagedFailure(t, origin, portable) {
  const root = await makeRoot(t);
  const initialText = beltText("1.0.0", portable);
  const updateText = beltText("2.0.0", portable);
  const library = openBeltLibrary(options(root));
  const stored = await library.put(initialText, origin);
  assert.equal(stored.status, "stored");

  let staged = false;
  const failing = openBeltLibrary(
    options(root, {
      fs: {
        async rename() {
          staged = (await readdir(root)).some((name) => name.endsWith(".tmp"));
          throw new Error("synthetic publication failure");
        },
      },
    }),
  );
  await assert.rejects(
    failing.replaceIfUnchanged(
      stored.entry.id,
      initialText,
      updateText,
      origin,
    ),
    /synthetic publication failure/,
  );
  assert.equal(
    staged,
    true,
    "failure happens after the replacement was staged",
  );

  const reopened = openBeltLibrary(options(root));
  const retained = await reopened.get(stored.entry.id);
  assert.ok(retained);
  assert.equal(retained.text, initialText);
  assert.equal(retained.origin, origin);
  assert.equal(retained.version, "1.0.0");
  assert.deepEqual(await readdir(root), [`${stored.entry.id}.json`]);
  return { root, stored, initialText, updateText };
}

for (const { origin, portable } of [
  { origin: "saved", portable: false },
  { origin: "imported", portable: true },
]) {
  test(`${origin} belt can retry after a staged replacement failure`, async (t) => {
    const { root, stored, initialText, updateText } =
      await startWithStagedFailure(t, origin, portable);
    const reopened = openBeltLibrary(options(root));
    const result = await reopened.replaceIfUnchanged(
      stored.entry.id,
      initialText,
      updateText,
      origin,
    );
    assert.equal(result.status, "stored");
    const current = await openBeltLibrary(options(root)).get(stored.entry.id);
    assert.ok(current);
    assert.equal(current.text, updateText);
    assert.equal(current.origin, origin);
    assert.equal(current.version, "2.0.0");
    assert.deepEqual(await readdir(root), [`${stored.entry.id}.json`]);
  });

  test(`${origin} belt rejects a delayed retry after another editor publishes`, async (t) => {
    const { root, stored, initialText, updateText } =
      await startWithStagedFailure(t, origin, portable);
    const competingText = beltText("3.0.0", portable);
    const otherEditor = openBeltLibrary(options(root));
    assert.equal(
      (await otherEditor.put(competingText, origin, { replace: true })).status,
      "stored",
    );

    const delayed = await openBeltLibrary(options(root)).replaceIfUnchanged(
      stored.entry.id,
      initialText,
      updateText,
      origin,
    );
    assert.deepEqual(delayed, { status: "changed" });
    const current = await openBeltLibrary(options(root)).get(stored.entry.id);
    assert.ok(current);
    assert.equal(current.text, competingText);
    assert.equal(current.origin, origin);
    assert.equal(current.version, "3.0.0");
    assert.deepEqual(await readdir(root), [`${stored.entry.id}.json`]);
  });
}
