import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryReplacement } from "../packages/core/src/library-replacement-review.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function belt({ version = "1.0.0", skills = [], tools = [] } = {}) {
  const lines = [
    "format_version: 1",
    "name: work-belt",
    `version: ${version}`,
    "items:",
  ];
  for (const skill of skills) {
    lines.push(
      "  - kind: skill",
      `    name: ${skill.name}`,
      `    repo: ${skill.repo}`,
      `    path: ${skill.path}`,
      `    commit: ${skill.commit}`,
    );
  }
  for (const [server, entries] of tools) {
    lines.push(
      "  - kind: tool",
      `    server: ${server}`,
      `    package: npm:${server}@1.0.0`,
      "    tools:",
    );
    for (const tool of entries) {
      lines.push(
        `      - name: ${tool.name}`,
        `        fingerprint: ${tool.fingerprint}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

const skill = (path, commit = COMMIT_A, name = "same-skill") => ({
  name,
  repo: "github.com/example/skills",
  path,
  commit,
});
const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function sampleMembers() {
  return {
    skills: [skill("folder-one"), skill("folder-two")],
    tools: [
      [
        "build-server",
        [
          { name: "compile", fingerprint: FP_A },
          { name: "lint", fingerprint: FP_A },
        ],
      ],
    ],
  };
}

test("reports pinned member changes by identity and ignores tool ordering", () => {
  const oldText = belt(sampleMembers());
  const reordered = belt({
    version: "2.0.0",
    skills: [
      skill("folder-two"),
      skill("folder-one", COMMIT_B),
      skill("new-folder", COMMIT_B),
    ],
    tools: [
      [
        "build-server",
        [
          { name: "compile", fingerprint: FP_B },
          { name: "test", fingerprint: FP_B },
        ],
      ],
    ],
  });
  const old = {
    id: "old-id",
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: "work-belt",
    version: "1.0.0",
    text: oldText,
  };
  const result = reviewLibraryReplacement(old, reordered, "saved");
  assert.equal(result.status, "preview");
  assert.equal(result.oldVersion, "1.0.0");
  assert.equal(result.proposedVersion, "2.0.0");
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.changedSkills, [
    {
      repo: "github.com/example/skills",
      path: "folder-one",
      name: "same-skill",
      from: COMMIT_A,
      to: COMMIT_B,
    },
  ]);
  assert.deepEqual(result.changedTools, [
    { server: "build-server", name: "compile", from: FP_A, to: FP_B },
  ]);
  assert.deepEqual(result.added, [
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "new-folder",
      name: "same-skill",
      commit: COMMIT_B,
    },
    { kind: "tool", server: "build-server", name: "test", fingerprint: FP_B },
  ]);
  assert.deepEqual(result.removed, [
    { kind: "tool", server: "build-server", name: "lint", fingerprint: FP_A },
  ]);
});

test("marks text-only formatting changes and shows equal versions", () => {
  const original = belt(sampleMembers());
  const formatted = original.replaceAll("\n", "\r\n");
  const entry = {
    id: "format-id",
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: "work-belt",
    version: "1.0.0",
    text: original,
  };
  const result = reviewLibraryReplacement(entry, formatted, "saved");
  assert.equal(result.status, "preview");
  assert.equal(result.oldVersion, "1.0.0");
  assert.equal(result.proposedVersion, "1.0.0");
  assert.equal(result.formattingOnly, true);
  assert.deepEqual(result.changedSkills, []);
  assert.deepEqual(result.changedTools, []);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
});

test("keeps a same-name entry with a different origin distinct", () => {
  const text = belt(sampleMembers());
  const entry = {
    id: "saved-id",
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: "work-belt",
    version: "1.0.0",
    text,
  };
  const result = reviewLibraryReplacement(entry, text, "imported");
  assert.equal(result.status, "different-origin");
  assert.equal(result.oldOrigin, "saved");
  assert.equal(result.proposedOrigin, "imported");
  assert.equal(result.oldVersion, "1.0.0");
  assert.equal(result.proposedVersion, "1.0.0");
});

test("rejects invalid proposed text", () => {
  const entry = {
    id: "saved-id",
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: "work-belt",
    version: "1.0.0",
    text: belt(sampleMembers()),
  };
  const result = reviewLibraryReplacement(
    entry,
    "format_version: 1\nname: work-belt\n",
    "saved",
  );
  assert.equal(result.status, "invalid");
  assert.ok(result.problems.length > 0);
});

test("preview does not write: a reopened disposable library retains its entry", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "replacement-review-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  const stored = await library.put(belt(sampleMembers()), "saved");
  assert.equal(stored.status, "stored");
  const beforeFiles = (await readdir(root)).sort();
  const proposal = belt({ ...sampleMembers(), version: "2.0.0" });
  reviewLibraryReplacement(stored.entry, proposal, "saved");
  const reopened = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  assert.deepEqual(await reopened.get(stored.entry.id), stored.entry);
  assert.deepEqual((await readdir(root)).sort(), beforeFiles);
});
