import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryRevisionText } from "../packages/picker/src/library-revision-text-review.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function text({ order = ["alpha", "beta"], alphaCommit = COMMIT_A } = {}) {
  const items = {
    alpha: [
      "  - kind: skill",
      "    name: alpha",
      "    repo: github.com/example/skills",
      "    path: skills/alpha",
      `    commit: ${alphaCommit}`,
    ],
    beta: [
      "  - kind: skill",
      "    name: beta",
      "    repo: github.com/example/skills",
      "    path: skills/beta",
      `    commit: ${COMMIT_A}`,
    ],
  };
  return [
    "format_version: 1",
    "name: sample",
    "version: 1.0.0",
    "description: Sample belt",
    "items:",
    ...order.flatMap((name) => items[name]),
    "",
  ].join("\n");
}

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-revision-text-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
  const stored = await library.put(text(), "saved");
  assert.equal(stored.status, "stored");
  return { root, library, selected: stored.entry };
}

async function replace(library, entry, contents, origin = "saved") {
  const result = await library.replaceIfUnchanged(
    entry.id,
    entry.text,
    contents,
    origin,
  );
  assert.equal(result.status, "stored");
  return result.entry;
}

test("comments and mapping-key order are text-only, using one snapshot without writes", async (t) => {
  const { root, library, selected } = await fixture(t);
  const rewritten = `# personal note\n${text().replace(
    "    name: alpha\n    repo: github.com/example/skills",
    "    repo: github.com/example/skills\n    name: alpha",
  )}`;
  const current = await replace(library, selected, rewritten);
  let listings = 0;
  const snapshotReader = {
    async list() {
      listings += 1;
      return library.list();
    },
  };
  const before = (await readdir(root)).sort();
  const review = await reviewLibraryRevisionText(selected, snapshotReader);
  const after = (await readdir(root)).sort();
  assert.equal(listings, 1);
  assert.deepEqual(after, before);
  assert.equal(review.status, "text-only");
  assert.equal(review.current.id, current.id);
  assert.match(
    review.view.body.map((node) => node.children?.join("") ?? node).join(" "),
    /same belt definition/,
  );
});

test("changed item order and changed pins are definition changes at the same version", async (t) => {
  const { library, selected } = await fixture(t);
  const reordered = await replace(
    library,
    selected,
    text({ order: ["beta", "alpha"] }),
  );
  const reorderReview = await reviewLibraryRevisionText(selected, library);
  assert.equal(reorderReview.status, "definition-changed");
  assert.equal(reorderReview.current.version, selected.version);

  await replace(library, reordered, text({ alphaCommit: COMMIT_B }));
  const pinReview = await reviewLibraryRevisionText(selected, library);
  assert.equal(pinReview.status, "definition-changed");
  assert.match(
    pinReview.view.body
      .map((node) => node.children?.join("") ?? node)
      .join(" "),
    /definition changed/,
  );
});

test("reports alternative, missing and incomplete reads explicitly without substituting an imported twin", async (t) => {
  const { library, selected } = await fixture(t);
  const imported = await library.put(selected.text, "imported");
  assert.equal(imported.status, "stored");
  const alternative = await reviewLibraryRevisionText(selected, {
    async list() {
      return { entries: [imported.entry], unreadable: [] };
    },
  });
  assert.equal(alternative.status, "alternative");
  assert.equal(alternative.alternative.origin, "imported");
  assert.match(alternative.view.body[1].children[0], /alternative/);

  const missing = await reviewLibraryRevisionText(selected, {
    async list() {
      return { entries: [], unreadable: [] };
    },
  });
  assert.equal(missing.status, "missing");
  assert.match(missing.view.body[1].children[0], /missing/);

  const incomplete = await reviewLibraryRevisionText(selected, {
    async list() {
      return { entries: [selected], unreadable: ["broken.json"] };
    },
  });
  assert.equal(incomplete.status, "incomplete");
  assert.match(incomplete.view.body[1].children[0], /broken.json/);
});

test("does not call invalid belt data equivalent", async (t) => {
  const { selected } = await fixture(t);
  const invalid = { ...selected, text: "not: [valid yaml" };
  const review = await reviewLibraryRevisionText(selected, {
    async list() {
      return { entries: [invalid], unreadable: [] };
    },
  });
  assert.equal(review.status, "invalid-comparison");
  assert.match(
    review.view.body[1].children[0],
    /equivalence cannot be determined/,
  );
});
