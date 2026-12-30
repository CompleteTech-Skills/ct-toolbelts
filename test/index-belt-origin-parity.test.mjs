import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml({ name, description, tasks, category }) {
  const lines = ["format_version: 1", `name: ${name}`, "version: 1.2.3"];
  if (description !== undefined)
    lines.push(`description: ${JSON.stringify(description)}`);
  if (tasks !== undefined) {
    lines.push("tasks:", ...tasks.map((task) => `  - ${JSON.stringify(task)}`));
  }
  if (category !== undefined) lines.push(`category: ${category}`);
  lines.push(
    "license: CC-BY-4.0",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/parity-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
  );
  return `${lines.join("\n")}\n`;
}

test("library and public belt producers retain equivalent searchable metadata", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-parity-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const examples = [
    {
      name: "recognized-category",
      description: "A synthetic belt with stated metadata.",
      tasks: ["review pull requests", "publish release notes"],
      category: "writing-and-content",
    },
    {
      name: "unrecognized-category",
      description: "A synthetic belt with a source-only category.",
      tasks: ["calibrate a telescope"],
      category: "astronomy",
    },
    { name: "omitted-optional-values" },
  ];
  const files = examples.map((example) => ({
    name: `${example.name}.yaml`,
    text: beltYaml(example),
  }));

  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  for (const file of files) {
    const stored = await library.put(file.text, "saved");
    assert.equal(stored.status, "stored");
  }
  const snapshot = await readLibrarySearchSnapshot(library);
  assert.deepEqual(snapshot.unreadable, []);

  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  const publicEntries = parsePublicBeltList(built.text);
  assert.equal(snapshot.candidates.length, examples.length);
  assert.equal(publicEntries.length, examples.length);

  const byName = (entries, name) =>
    entries.find((entry) => entry.name === name);
  for (const example of examples) {
    const local = byName(
      snapshot.candidates.map(({ entry }) => entry),
      example.name,
    );
    const listed = byName(publicEntries, example.name);
    assert.ok(local, example.name);
    assert.ok(listed, example.name);

    const expectedTasks = example.tasks?.map((raw) => {
      const [verb, ...object] = raw.split(/\s+/);
      return { verb, object: object.join(" ") };
    });
    for (const entry of [local, listed]) {
      assert.equal(entry.version, "1.2.3", example.name);
      assert.equal(entry.description, example.description, example.name);
      if (expectedTasks) {
        assert.deepEqual(
          entry.tasks,
          {
            value: expectedTasks,
            origin: "stated",
          },
          example.name,
        );
      } else {
        assert.equal("tasks" in entry, false, example.name);
      }
      if (example.category === "writing-and-content") {
        assert.deepEqual(entry.category, {
          value: "writing-and-content",
          origin: "stated",
        });
      } else {
        assert.equal("category" in entry, false, example.name);
      }
      assert.deepEqual(entry.kind, { value: "belt", origin: "stated" });
      assert.deepEqual(checkIndexEntry(entry), entry);
    }

    assert.notEqual(local.id, listed.id, example.name);
    assert.deepEqual(local.sources, { value: ["saved"], origin: "stated" });
    assert.deepEqual(listed.sources, {
      value: ["public-belt-list"],
      origin: "stated",
    });
    assert.equal(local.private, true);
    assert.equal(local.mayBeSaved, false);
    assert.equal(listed.private, false);
    assert.equal(listed.mayBeSaved, true);
  }

  const localUnknown = byName(
    snapshot.candidates.map(({ entry }) => entry),
    "unrecognized-category",
  );
  const publicUnknown = byName(publicEntries, "unrecognized-category");
  assert.equal("sourceCategories" in localUnknown, false);
  assert.deepEqual(publicUnknown.sourceCategories, ["astronomy"]);
});
