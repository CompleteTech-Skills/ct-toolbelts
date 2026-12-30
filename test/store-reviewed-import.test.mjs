import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const beltText = `format_version: 1\nname: reviewed-pack\nversion: 1.4.2\nitems:\n  - kind: skill\n    name: docs-check\n    repo: github.com/example/docs\n    path: skills/docs-check\n    commit: 0123456789abcdef0123456789abcdef01234567\n`;

async function setup(t, text = beltText) {
  const root = await mkdtemp(join(tmpdir(), "reviewed-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let opens = 0;
  let fetches = 0;
  const library = openBeltLibrary({
    root,
    read: (value, origin) =>
      readBelt(value, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const preview = await previewImport(
    { kind: "file", path: "memory://reviewed-pack" },
    {
      openFile: async () => {
        opens++;
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch: async () => {
        fetches++;
        throw new Error("unexpected fetch");
      },
    },
  );
  return {
    root,
    library,
    preview,
    get opens() {
      return opens;
    },
    get fetches() {
      return fetches;
    },
  };
}

test("stores only the reviewed text as imported and reopens it without fetching again", async (t) => {
  const state = await setup(t);
  assert.equal(state.preview.status, "preview");
  const saved = await storeReviewedImport({
    preview: state.preview,
    choice: "save",
    library: state.library,
  });
  assert.equal(saved.status, "stored");
  if (saved.status !== "stored") return;
  assert.equal(saved.entry.origin, "imported");
  assert.equal(saved.entry.version, "1.4.2");
  assert.equal(saved.entry.text, beltText);
  const reopened = openBeltLibrary({
    root: state.root,
    read: (value, origin) =>
      readBelt(value, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  assert.deepEqual(await reopened.get(saved.entry.id), saved.entry);
  assert.equal(state.opens, 1);
  assert.equal(state.fetches, 0);
});

test("cancellation and invalid previews do not write", async (t) => {
  const state = await setup(t);
  assert.equal(
    (
      await storeReviewedImport({
        preview: state.preview,
        choice: "cancel",
        library: state.library,
      })
    ).status,
    "cancelled",
  );
  assert.equal(
    (
      await storeReviewedImport({
        preview: { status: "invalid", problems: [] },
        choice: "save",
        library: state.library,
      })
    ).status,
    "invalid-preview",
  );
  assert.deepEqual((await state.library.list()).entries, []);
});

test("local-only content remains reviewable but is unsuitable for portable storage", async (t) => {
  const text = beltText.replace(
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "    commit: 0123456789abcdef0123456789abcdef01234567\n  - kind: tool\n    server: local-only\n    tools:\n      - name: local-tool\n        fingerprint: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );
  const state = await setup(t, text);
  assert.equal(state.preview.status, "preview");
  const result = await storeReviewedImport({
    preview: state.preview,
    choice: "save",
    library: state.library,
  });
  assert.equal(result.status, "unsuitable");
  assert.equal(state.preview.status, "preview");
  assert.deepEqual((await state.library.list()).entries, []);
});

test("name conflicts are returned without replacing the existing import", async (t) => {
  const state = await setup(t);
  assert.equal(state.preview.status, "preview");
  const first = await storeReviewedImport({
    preview: state.preview,
    choice: "save",
    library: state.library,
  });
  const newerText = beltText.replace("1.4.2", "1.4.3");
  const newer = await previewImport(
    { kind: "file", path: "memory://reviewed-pack" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(newerText);
        })(),
      }),
      fetch: async () => {
        throw new Error("unexpected fetch");
      },
    },
  );
  const conflict = await storeReviewedImport({
    preview: newer,
    choice: "save",
    library: state.library,
  });
  assert.equal(first.status, "stored");
  assert.equal(conflict.status, "conflict");
  if (first.status === "stored")
    assert.equal((await state.library.get(first.entry.id))?.version, "1.4.2");
});

test("write failures return a useful failure result", async (t) => {
  const state = await setup(t);
  const library = {
    put: async () => {
      throw new Error("disk full");
    },
  };
  const result = await storeReviewedImport({
    preview: state.preview,
    choice: "save",
    library,
  });
  assert.equal(result.status, "failed");
  if (result.status === "failed") assert.match(result.message, /disk full/);
});
