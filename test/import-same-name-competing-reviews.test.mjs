import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const NAME = "shared-portable-belt";
const VERSION = "1.0.0";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "abcdef0123456789abcdef0123456789abcdef01";
const FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"2".repeat(64)}`;

function makeBeltText({ skill, commit, server, tool, fingerprint }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    "description: Competing portable review fixture.",
    "items:",
    "  - kind: skill",
    `    name: ${skill}`,
    "    repo: github.com/example/review-fixtures",
    `    path: skills/${skill}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${server}`,
    `    package: npm:@example/${server}@1.2.3`,
    "    tools:",
    `      - name: ${tool}`,
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "competing-reviews-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T15:00:00.000Z"),
  });
}

function createFileReader(files) {
  const calls = [];
  return {
    calls,
    deps: {
      async openFile(path) {
        calls.push({ kind: "openFile", path });
        const text = files[path];
        assert.notEqual(text, undefined, `unexpected local file: ${path}`);
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      async fetch() {
        calls.push({ kind: "fetch" });
        throw new Error("remote input is outside this local-file test");
      },
    },
  };
}

function trackLibrary(library, calls, handle) {
  return {
    async put(text, origin) {
      calls.push({ handle, text, origin });
      return library.put(text, origin);
    },
  };
}

async function verifyWinnerOrder(t, winnerLabel) {
  const root = await createRoot(t);
  const libraryA = openLibrary(root);
  const libraryB = openLibrary(root);
  const storageCalls = [];
  const handles = {
    A: trackLibrary(libraryA, storageCalls, "A"),
    B: trackLibrary(libraryB, storageCalls, "B"),
  };
  const files = {
    "memory://review-a.yaml": makeBeltText({
      skill: "skill-alpha",
      commit: COMMIT_A,
      server: "alpha-tools",
      tool: "inspect_alpha",
      fingerprint: FINGERPRINT_A,
    }),
    "memory://review-b.yaml": makeBeltText({
      skill: "skill-beta",
      commit: COMMIT_B,
      server: "beta-tools",
      tool: "inspect_beta",
      fingerprint: FINGERPRINT_B,
    }),
  };
  const reader = createFileReader(files);

  const [previewA, previewB] = await Promise.all([
    previewImport(
      { kind: "file", path: "memory://review-a.yaml" },
      reader.deps,
    ),
    previewImport(
      { kind: "file", path: "memory://review-b.yaml" },
      reader.deps,
    ),
  ]);
  assert.equal(previewA.status, "preview");
  assert.equal(previewB.status, "preview");
  if (previewA.status !== "preview" || previewB.status !== "preview") return;

  assert.equal(previewA.belt.name, NAME);
  assert.equal(previewB.belt.name, NAME);
  assert.equal(previewA.belt.version, VERSION);
  assert.equal(previewB.belt.version, VERSION);
  assert.equal(previewA.text, files["memory://review-a.yaml"]);
  assert.equal(previewB.text, files["memory://review-b.yaml"]);
  assert.deepEqual(
    previewA.rows.map((row) => row.name ?? row.tool),
    ["skill-alpha", "inspect_alpha"],
  );
  assert.deepEqual(
    previewB.rows.map((row) => row.name ?? row.tool),
    ["skill-beta", "inspect_beta"],
  );
  assert.equal(previewA.rows[0].commit, COMMIT_A);
  assert.equal(previewB.rows[0].commit, COMMIT_B);
  assert.equal(previewA.rows[1].fingerprint, FINGERPRINT_A);
  assert.equal(previewB.rows[1].fingerprint, FINGERPRINT_B);

  const htmlA = renderPage(importReviewView(previewA));
  const htmlB = renderPage(importReviewView(previewB));
  assert.ok(htmlA.includes("skill-alpha"));
  assert.ok(htmlA.includes(COMMIT_A));
  assert.ok(htmlA.includes("inspect_alpha"));
  assert.ok(htmlA.includes(FINGERPRINT_A));
  assert.ok(!htmlA.includes("skill-beta"));
  assert.ok(htmlB.includes("skill-beta"));
  assert.ok(htmlB.includes(COMMIT_B));
  assert.ok(htmlB.includes("inspect_beta"));
  assert.ok(htmlB.includes(FINGERPRINT_B));
  assert.ok(!htmlB.includes("skill-alpha"));

  // Opening and rendering both previews do not call either library handle.
  assert.deepEqual(storageCalls, []);
  assert.deepEqual(reader.calls, [
    { kind: "openFile", path: "memory://review-a.yaml" },
    { kind: "openFile", path: "memory://review-b.yaml" },
  ]);

  const previews = { A: previewA, B: previewB };
  const loserLabel = winnerLabel === "A" ? "B" : "A";
  const winnerSave = await storeReviewedImport({
    preview: previews[winnerLabel],
    choice: "save",
    library: handles[winnerLabel],
  });
  assert.equal(winnerSave.status, "stored");
  if (winnerSave.status !== "stored") return;
  assert.equal(winnerSave.entry.origin, "imported");
  assert.equal(
    winnerSave.entry.text,
    files[`memory://review-${winnerLabel.toLowerCase()}.yaml`],
  );
  assert.deepEqual(storageCalls, [
    {
      handle: winnerLabel,
      text: previews[winnerLabel].text,
      origin: "imported",
    },
  ]);

  const losingSave = await storeReviewedImport({
    preview: previews[loserLabel],
    choice: "save",
    library: handles[loserLabel],
  });
  assert.equal(losingSave.status, "conflict");
  if (losingSave.status !== "conflict") return;
  assert.deepEqual(losingSave.entry, winnerSave.entry);
  assert.equal(losingSave.entry.id, winnerSave.entry.id);
  assert.equal(losingSave.entry.text, winnerSave.entry.text);
  assert.equal(losingSave.entry.origin, "imported");
  assert.equal(
    previews[loserLabel].text,
    files[`memory://review-${loserLabel.toLowerCase()}.yaml`],
  );
  assert.equal(
    previews[loserLabel].belt.items[0].name,
    `skill-${loserLabel === "A" ? "alpha" : "beta"}`,
  );

  const beforeCancel = await openLibrary(root).get(winnerSave.entry.id);
  const cancelled = await storeReviewedImport({
    preview: previews[loserLabel],
    choice: "cancel",
    library: handles[loserLabel],
  });
  assert.deepEqual(cancelled, { status: "cancelled" });
  assert.deepEqual(
    await openLibrary(root).get(winnerSave.entry.id),
    beforeCancel,
  );
  assert.deepEqual(
    await openLibrary(root)
      .list()
      .then((result) => result.entries),
    [winnerSave.entry],
  );
  assert.deepEqual(storageCalls, [
    {
      handle: winnerLabel,
      text: previews[winnerLabel].text,
      origin: "imported",
    },
    {
      handle: loserLabel,
      text: previews[loserLabel].text,
      origin: "imported",
    },
  ]);
  assert.equal(reader.calls.length, 2);
}

test("same-name portable reviews keep their own previews while either handle can win", async (t) => {
  await t.test("A wins before B conflicts and cancels", async (subtest) => {
    await verifyWinnerOrder(subtest, "A");
  });
  await t.test("B wins before A conflicts and cancels", async (subtest) => {
    await verifyWinnerOrder(subtest, "B");
  });
});
