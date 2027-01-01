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
const NOW = () => new Date("2026-01-01T00:00:00.000Z");

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function makeBelt({
  name = "meta-belt",
  version = "1.0.0",
  description,
  license,
  category,
  tasks,
  items = [],
} = {}) {
  const belt = {
    format_version: 1,
    name,
    version,
  };
  if (description !== undefined) belt.description = description;
  if (license !== undefined) belt.license = license;
  if (category !== undefined) belt.category = category;
  if (tasks !== undefined) belt.tasks = tasks;
  belt.items = items;
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function makeSkill({
  name = "shared-skill",
  repo = "github.com/example/skills",
  path = "skills/one",
  commit = COMMIT_A,
  found_on,
} = {}) {
  const item = { kind: "skill", name, repo, path, commit };
  if (found_on !== undefined) item.found_on = found_on;
  return item;
}

function makeToolServer({
  server = "build-server",
  pkg = "npm:@example/build-server@1.0.0",
  tools = [
    { name: "compile", fingerprint: FP_A },
    { name: "lint", fingerprint: FP_A },
  ],
} = {}) {
  const item = { kind: "tool", server, tools };
  if (pkg !== undefined) item.package = pkg;
  return item;
}

function makeEntry(
  text,
  origin = "saved",
  version = "1.0.0",
  name = "meta-belt",
) {
  return {
    id: `${origin}-id`,
    origin,
    storedAt: "2026-01-01T00:00:00.000Z",
    name,
    version,
    text,
  };
}

test("reports metadata edit combined with reordered items as non-formatting change", () => {
  const oldText = makeBelt({
    description: "Old summary",
    license: "MIT",
    category: "testing-and-quality",
    tasks: ["check links", "audit forms"],
    items: [
      makeSkill({ path: "skills/alpha", name: "alpha-skill" }),
      makeToolServer({
        tools: [
          { name: "compile", fingerprint: FP_A },
          { name: "lint", fingerprint: FP_A },
        ],
      }),
    ],
  });
  const nextText = makeBelt({
    description: "New summary",
    license: "Apache-2.0",
    category: "documents-and-files",
    tasks: ["audit forms", "check links"],
    items: [
      makeToolServer({
        tools: [
          { name: "lint", fingerprint: FP_A },
          { name: "compile", fingerprint: FP_A },
        ],
      }),
      makeSkill({ path: "skills/alpha", name: "alpha-renamed" }),
    ],
  });

  for (const origin of ["saved", "imported"]) {
    const result = reviewLibraryReplacement(
      makeEntry(oldText, origin),
      nextText,
      origin,
    );
    assert.equal(result.status, "preview");
    assert.equal(result.origin, origin);
    assert.equal(result.oldVersion, "1.0.0");
    assert.equal(result.proposedVersion, "1.0.0");
    assert.equal(result.formattingOnly, false);
    assert.deepEqual(result.changedSkills, []);
    assert.deepEqual(result.changedTools, []);
    assert.deepEqual(result.changedServerOrigins, []);
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.changedMetadata, {
      belt: [
        {
          field: "description",
          change: {
            status: "changed",
            from: "Old summary",
            to: "New summary",
          },
        },
        {
          field: "license",
          change: { status: "changed", from: "MIT", to: "Apache-2.0" },
        },
        {
          field: "category",
          change: {
            status: "changed",
            from: "testing-and-quality",
            to: "documents-and-files",
          },
        },
        {
          field: "tasks",
          change: {
            status: "changed",
            from: ["check links", "audit forms"],
            to: ["audit forms", "check links"],
          },
        },
      ],
      skills: [
        {
          repo: "github.com/example/skills",
          path: "skills/alpha",
          name: "alpha-renamed",
          changedName: { from: "alpha-skill", to: "alpha-renamed" },
        },
      ],
    });
    assert.equal(Object.isFrozen(result.changedMetadata), true);
    assert.equal(Object.isFrozen(result.changedMetadata.belt), true);
    assert.equal(Object.isFrozen(result.changedMetadata.skills), true);
    assert.throws(() => {
      result.changedMetadata.belt.push({
        field: "category",
        change: { status: "removed", from: "x" },
      });
    }, TypeError);
    assert.throws(() => {
      result.changedMetadata.belt[3].change.to.push("extra");
    }, TypeError);
  }
});

test("keys discovery site moves to actual skill folder for same-named skills", () => {
  const oldText = makeBelt({
    items: [
      makeSkill({
        name: "shared-skill",
        path: "skills/beta",
        found_on: ["example.org"],
      }),
      makeSkill({
        name: "shared-skill",
        path: "skills/alpha",
        found_on: ["github.com", "docs.example.org"],
      }),
    ],
  });
  const nextText = makeBelt({
    items: [
      makeSkill({
        name: "shared-skill",
        path: "skills/alpha",
      }),
      makeSkill({
        name: "shared-skill",
        path: "skills/beta",
        found_on: ["github.com", "docs.example.org"],
      }),
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(oldText, "imported"),
    nextText,
    "imported",
  );
  assert.equal(result.status, "preview");
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.changedSkills, []);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.changedMetadata, {
    belt: [],
    skills: [
      {
        repo: "github.com/example/skills",
        path: "skills/alpha",
        name: "shared-skill",
        foundOn: {
          status: "removed",
          from: ["github.com", "docs.example.org"],
        },
      },
      {
        repo: "github.com/example/skills",
        path: "skills/beta",
        name: "shared-skill",
        foundOn: {
          status: "changed",
          from: ["example.org"],
          to: ["github.com", "docs.example.org"],
        },
      },
    ],
  });
});

test("distinguishes removal from empty list changes for tasks and discovery sites", () => {
  const withValues = makeBelt({
    description: "Keep description",
    tasks: ["check website"],
    items: [makeSkill({ path: "skills/one", found_on: ["github.com"] })],
  });
  const removed = makeBelt({
    items: [makeSkill({ path: "skills/one" })],
  });
  const cleared = makeBelt({
    description: "Keep description",
    tasks: [],
    items: [makeSkill({ path: "skills/one", found_on: [] })],
  });

  const removalReview = reviewLibraryReplacement(
    makeEntry(withValues, "saved"),
    removed,
    "saved",
  );
  assert.equal(removalReview.status, "preview");
  assert.equal(removalReview.formattingOnly, false);
  assert.deepEqual(removalReview.changedMetadata, {
    belt: [
      {
        field: "description",
        change: { status: "removed", from: "Keep description" },
      },
      {
        field: "tasks",
        change: { status: "removed", from: ["check website"] },
      },
    ],
    skills: [
      {
        repo: "github.com/example/skills",
        path: "skills/one",
        name: "shared-skill",
        foundOn: { status: "removed", from: ["github.com"] },
      },
    ],
  });

  const emptyReview = reviewLibraryReplacement(
    makeEntry(withValues, "saved"),
    cleared,
    "saved",
  );
  assert.equal(emptyReview.status, "preview");
  assert.equal(emptyReview.formattingOnly, false);
  assert.deepEqual(emptyReview.changedMetadata, {
    belt: [
      {
        field: "tasks",
        change: { status: "changed", from: ["check website"], to: [] },
      },
    ],
    skills: [
      {
        repo: "github.com/example/skills",
        path: "skills/one",
        name: "shared-skill",
        foundOn: { status: "changed", from: ["github.com"], to: [] },
      },
    ],
  });

  const addEmptyReview = reviewLibraryReplacement(
    makeEntry(removed, "saved"),
    makeBelt({
      tasks: [],
      items: [makeSkill({ path: "skills/one", found_on: [] })],
    }),
    "saved",
  );
  assert.equal(addEmptyReview.status, "preview");
  assert.equal(addEmptyReview.formattingOnly, false);
  assert.deepEqual(addEmptyReview.changedMetadata, {
    belt: [{ field: "tasks", change: { status: "added", to: [] } }],
    skills: [
      {
        repo: "github.com/example/skills",
        path: "skills/one",
        name: "shared-skill",
        foundOn: { status: "added", to: [] },
      },
    ],
  });

  const removeEmptyReview = reviewLibraryReplacement(
    makeEntry(cleared, "saved"),
    makeBelt({
      description: "Keep description",
      items: [makeSkill({ path: "skills/one" })],
    }),
    "saved",
  );
  assert.equal(removeEmptyReview.status, "preview");
  assert.equal(removeEmptyReview.formattingOnly, false);
  assert.deepEqual(removeEmptyReview.changedMetadata, {
    belt: [{ field: "tasks", change: { status: "removed", from: [] } }],
    skills: [
      {
        repo: "github.com/example/skills",
        path: "skills/one",
        name: "shared-skill",
        foundOn: { status: "removed", from: [] },
      },
    ],
  });
});

test("marks equivalent formatting and item reordering as formattingOnly with empty metadata changes", () => {
  const original = makeBelt({
    description: "Stable description",
    license: "MIT",
    category: "testing-and-quality",
    tasks: ["check links"],
    items: [
      makeSkill({
        path: "skills/one",
        name: "one",
        found_on: ["github.com"],
      }),
      makeToolServer({
        tools: [
          { name: "compile", fingerprint: FP_A },
          { name: "lint", fingerprint: FP_A },
        ],
      }),
    ],
  });
  const reformatted = makeBelt({
    description: "Stable description",
    license: "MIT",
    category: "testing-and-quality",
    tasks: ["check links"],
    items: [
      makeToolServer({
        tools: [
          { name: "lint", fingerprint: FP_A },
          { name: "compile", fingerprint: FP_A },
        ],
      }),
      makeSkill({
        path: "skills/one",
        name: "one",
        found_on: ["github.com"],
      }),
    ],
  }).replaceAll("\n", "\r\n");

  const result = reviewLibraryReplacement(
    makeEntry(original, "saved"),
    reformatted,
    "saved",
  );
  assert.equal(result.status, "preview");
  assert.equal(result.oldVersion, "1.0.0");
  assert.equal(result.proposedVersion, "1.0.0");
  assert.equal(result.formattingOnly, true);
  assert.deepEqual(result.changedSkills, []);
  assert.deepEqual(result.changedTools, []);
  assert.deepEqual(result.changedServerOrigins, []);
  assert.deepEqual(result.changedMetadata, { belt: [], skills: [] });
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
});

test("preserves version and member reporting alongside metadata edits", () => {
  const oldText = makeBelt({
    version: "1.0.0",
    description: "Before update",
    items: [
      makeSkill({
        path: "skills/one",
        name: "one",
        commit: COMMIT_A,
        found_on: ["github.com"],
      }),
      makeToolServer({
        tools: [{ name: "compile", fingerprint: FP_A }],
      }),
    ],
  });
  const nextText = makeBelt({
    version: "2.0.0",
    description: "After update",
    items: [
      makeSkill({
        path: "skills/one",
        name: "one",
        commit: COMMIT_B,
        found_on: ["github.com", "example.org"],
      }),
      makeToolServer({
        tools: [{ name: "compile", fingerprint: FP_B }],
      }),
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(oldText, "imported"),
    nextText,
    "imported",
  );
  assert.equal(result.status, "preview");
  assert.equal(result.oldVersion, "1.0.0");
  assert.equal(result.proposedVersion, "2.0.0");
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.changedSkills, [
    {
      repo: "github.com/example/skills",
      path: "skills/one",
      name: "one",
      from: COMMIT_A,
      to: COMMIT_B,
    },
  ]);
  assert.deepEqual(result.changedTools, [
    { server: "build-server", name: "compile", from: FP_A, to: FP_B },
  ]);
  assert.deepEqual(result.changedMetadata, {
    belt: [
      {
        field: "description",
        change: {
          status: "changed",
          from: "Before update",
          to: "After update",
        },
      },
    ],
    skills: [
      {
        repo: "github.com/example/skills",
        path: "skills/one",
        name: "one",
        foundOn: {
          status: "changed",
          from: ["github.com"],
          to: ["github.com", "example.org"],
        },
      },
    ],
  });
});

test("reopening saved and imported entries in a temporary library proves preview never writes", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "metadata-replacement-review-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openBeltLibrary({ root, read: readForLibrary, now: NOW });
  const savedText = makeBelt({
    description: "Initial saved description",
    category: "testing-and-quality",
    tasks: ["verify output"],
    items: [makeSkill({ path: "skills/one", found_on: ["github.com"] })],
  });
  const importedText = makeBelt({
    description: "Initial imported description",
    category: "testing-and-quality",
    tasks: ["verify output"],
    items: [makeSkill({ path: "skills/one", found_on: ["github.com"] })],
  });

  const savedPut = await library.put(savedText, "saved");
  const importedPut = await library.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const beforeFiles = (await readdir(root)).sort();
  const proposal = makeBelt({
    description: "Updated description",
    category: "documents-and-files",
    items: [makeSkill({ path: "skills/one" })],
  });

  const savedReview = reviewLibraryReplacement(
    savedPut.entry,
    proposal,
    "saved",
  );
  const importedReview = reviewLibraryReplacement(
    importedPut.entry,
    proposal,
    "imported",
  );
  assert.equal(savedReview.status, "preview");
  assert.equal(savedReview.formattingOnly, false);
  assert.equal(importedReview.status, "preview");
  assert.equal(importedReview.formattingOnly, false);

  const reopened = openBeltLibrary({ root, read: readForLibrary, now: NOW });
  assert.deepEqual(await reopened.get(savedPut.entry.id), savedPut.entry);
  assert.deepEqual(await reopened.get(importedPut.entry.id), importedPut.entry);
  assert.deepEqual((await readdir(root)).sort(), beforeFiles);
});
