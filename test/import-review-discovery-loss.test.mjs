import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function fileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called for a file preview");
    },
  };
}

function beltYaml({ name, tasks, category, description } = {}) {
  return [
    "format_version: 1",
    `name: ${name ?? "discovery-belt"}`,
    "version: 1.0.0",
    ...(description === undefined
      ? []
      : [`description: ${JSON.stringify(description)}`]),
    ...(tasks === undefined
      ? []
      : ["tasks:", ...tasks.map((task) => `  - ${JSON.stringify(task)}`)]),
    ...(category === undefined
      ? []
      : [`category: ${JSON.stringify(category)}`]),
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example/sample-skills",
    "    path: skills/sample",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function preview(options) {
  const result = await previewImport(
    { kind: "file", path: "fixture.yaml" },
    fileDeps(beltYaml(options)),
  );
  assert.equal(result.status, "preview");
  return result;
}

async function actualLibraryEntry(result) {
  const snapshot = await readLibrarySearchSnapshot({
    async list() {
      return {
        entries: [
          {
            id: "in-memory-import",
            origin: "imported",
            storedAt: "2026-12-30T00:00:00.000Z",
            name: result.belt.name,
            version: result.belt.version,
            text: result.text,
          },
        ],
        unreadable: [],
      };
    },
  });
  assert.equal(snapshot.unreadable.length, 0);
  return snapshot.candidates[0].entry;
}

test("shows the real local task and category conversion while preserving source labels", async () => {
  const labels = ["Check websites", "Coordinate with maintainers", "review"];
  const result = await preview({
    tasks: labels,
    category: "future-category",
    description: "Details stay visible",
  });
  const html = renderPage(importReviewView(result));
  const entry = await actualLibraryEntry(result);

  assert.match(html, /Local search fields after saving/);
  assert.match(
    html,
    /Check websites<\/span><span> — searchable task: check websites/,
  );
  assert.match(
    html,
    /Coordinate with maintainers<\/span><span> — searchable task: coordinate with maintainers/,
  );
  assert.match(
    html,
    /review<\/span><span> — kept as belt text; not a structured task filter/,
  );
  assert.match(
    html,
    /future-category<\/span> — kept as belt text; not a structured category filter/,
  );
  assert.match(html, /Details stay visible/);
  assert.match(html, /Continue to review/);
  assert.match(html, /Cancel import/);
  assert.deepEqual(entry.tasks.value, [
    { verb: "check", object: "websites" },
    { verb: "coordinate", object: "with maintainers" },
  ]);
  assert.equal(entry.category, undefined);
  assert.deepEqual(result.belt.tasks, labels);
  assert.equal(result.belt.category, "future-category");
  assert.ok(result.text.includes('"Coordinate with maintainers"'));
});

test("shows missing optional fields and follows a replacement preview", async () => {
  const first = await preview({
    tasks: ["Audit packages"],
    category: "security",
  });
  const replacement = await preview({
    name: "replacement-belt",
    tasks: ["Plan release"],
    category: "writing-and-content",
  });
  const missing = await preview({ name: "bare-belt" });

  const firstHtml = renderPage(importReviewView(first));
  const replacementHtml = renderPage(importReviewView(replacement));
  const missingHtml = renderPage(importReviewView(missing));
  const firstEntry = await actualLibraryEntry(first);
  const replacementEntry = await actualLibraryEntry(replacement);
  const missingEntry = await actualLibraryEntry(missing);

  assert.match(
    firstHtml,
    /Audit packages<\/span><span> — searchable task: audit packages/,
  );
  assert.match(
    firstHtml,
    /<span>security<\/span> — searchable category filter/,
  );
  assert.match(replacementHtml, /replacement-belt/);
  assert.match(
    replacementHtml,
    /Plan release<\/span><span> — searchable task: plan release/,
  );
  assert.match(
    replacementHtml,
    /<span>writing-and-content<\/span> — searchable category filter/,
  );
  assert.doesNotMatch(replacementHtml, /Audit packages/);
  assert.match(missingHtml, /No task labels provided\./);
  assert.match(missingHtml, /No category provided\./);
  assert.deepEqual(firstEntry.tasks.value, [
    { verb: "audit", object: "packages" },
  ]);
  assert.equal(firstEntry.category.value, "security");
  assert.deepEqual(replacementEntry.tasks.value, [
    { verb: "plan", object: "release" },
  ]);
  assert.equal(replacementEntry.category.value, "writing-and-content");
  assert.equal(missingEntry.tasks, undefined);
  assert.equal(missingEntry.category, undefined);
});

test("cleans unsafe characters from displayed labels, categories, and derived tasks only", async () => {
  const label = "Check sites\u0007";
  const bidiLabel = "Review\u202e";
  const category = "writing\u202e-and-content\u0007";
  const result = await preview({ tasks: [label, bidiLabel], category });
  const html = renderPage(importReviewView(result));
  const entry = await actualLibraryEntry(result);

  assert.match(html, /Check sites/);
  assert.match(html, /searchable task: check sites/);
  assert.match(html, /Review/);
  assert.match(html, /writing-and-content/);
  assert.doesNotMatch(html, /\u202e|\u0007/);
  assert.deepEqual(result.belt.tasks, [label, bidiLabel]);
  assert.equal(result.belt.category, category);
  assert.deepEqual(entry.tasks.value, [
    { verb: "check", object: "sites\u0007" },
  ]);
});
