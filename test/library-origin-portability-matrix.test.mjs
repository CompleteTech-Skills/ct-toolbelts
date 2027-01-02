import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryOriginPortabilityMatrix } from "../packages/core/src/library-origin-portability-matrix.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const text = (url) =>
  `${JSON.stringify(
    {
      format_version: 1,
      name: "same-name",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "lint",
          repo: "github.com/example/skills",
          path: "skills/lint",
          commit: "a".repeat(40),
        },
        {
          kind: "tool",
          server: "tools",
          ...(url ? { url } : {}),
          tools: [{ name: "run", fingerprint }],
        },
      ],
    },
    null,
    2,
  )}\n`;
const id = (origin) =>
  createHash("sha256").update(`${origin}\0same-name`).digest("hex");

async function libraryFor(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "origin-portability-matrix-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return openBeltLibrary({
    root,
    read: (source, origin) =>
      readBelt(source, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
}

test("joins same-name copies to each origin's portability findings", async (t) => {
  const library = await libraryFor(t);
  const saved = await library.put(text(undefined), "saved");
  const imported = await library.put(
    text("https://tools.example.org/mcp"),
    "imported",
  );
  assert.equal(saved.status, "stored", JSON.stringify(saved));
  assert.equal(imported.status, "stored");

  const result = await reviewLibraryOriginPortabilityMatrix(
    library,
    library,
    "same-name",
  );
  assert.equal(result.status, "available");
  assert.equal(result.exportCleared, false);
  assert.equal(result.byOrigin.saved.portability.formatPortable, false);
  assert.equal(result.byOrigin.saved.portability.id, saved.entry.id);
  assert.equal(result.byOrigin.imported.portability.formatPortable, true);
  assert.equal(result.byOrigin.imported.portability.id, imported.entry.id);
  assert.equal(result.byOrigin.saved.portability.exportCleared, false);
});

test("marks only the replaced copy unavailable when reads see different revisions", async (t) => {
  const library = await libraryFor(t);
  const firstText = text("https://tools.example.org/mcp");
  const saved = await library.put(firstText, "saved");
  await library.put(firstText, "imported");
  const staleReader = {
    async get(entryId) {
      const current = await library.get(entryId);
      if (entryId === saved.entry.id)
        return { ...current, text: text("https://changed.example.org/mcp") };
      return current;
    },
  };

  const result = await reviewLibraryOriginPortabilityMatrix(
    staleReader,
    library,
    "same-name",
  );
  assert.equal(result.status, "unavailable");
  assert.equal(result.byOrigin.saved.status, "unavailable");
  assert.equal(result.byOrigin.saved.reason, "revision-changed");
  assert.equal(result.byOrigin.saved.portability, undefined);
  assert.equal(result.byOrigin.imported.status, "available");
  assert.equal(result.byOrigin.imported.portability.formatPortable, true);
});

test("reports an unreadable copy as unavailable and recovers on a fresh read", async (t) => {
  const library = await libraryFor(t);
  const saved = await library.put(
    text("https://tools.example.org/mcp"),
    "saved",
  );
  await library.put(text("https://tools.example.org/mcp"), "imported");
  const unreadableReader = {
    async get(entryId) {
      if (entryId === saved.entry.id) throw new Error("synthetic read failure");
      return library.get(entryId);
    },
  };
  const first = await reviewLibraryOriginPortabilityMatrix(
    unreadableReader,
    library,
    "same-name",
  );
  assert.equal(first.byOrigin.saved.status, "unavailable");
  assert.equal(first.byOrigin.saved.reason, "unreadable");
  assert.equal(first.byOrigin.imported.status, "available");

  const recovered = await reviewLibraryOriginPortabilityMatrix(
    library,
    library,
    "same-name",
  );
  assert.equal(recovered.status, "available");
  assert.equal(recovered.byOrigin.saved.portability.formatPortable, true);
});
