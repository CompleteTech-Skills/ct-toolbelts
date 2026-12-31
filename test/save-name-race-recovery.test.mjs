import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const SERVER_URL = "https://example.com/docs-mcp";
const skillV1 = {
  kind: "skill",
  name: "docs-review",
  repo: "github.com/example/skills",
  path: "skills/docs-review",
  commit: "1".repeat(40),
};
const skillV2 = {
  ...skillV1,
  path: "skills/docs-review-v2",
  commit: "2".repeat(40),
};
const searchDocs = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "search_docs", fingerprint: `sha256:${"3".repeat(64)}` }],
};
const readSection = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "read_section", fingerprint: `sha256:${"4".repeat(64)}` }],
};

async function withLibraryHandles(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-name-race-"));
  const root = await realpath(raw);
  const open = () =>
    openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(NOW),
    });
  try {
    await run(open(), open());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function saveQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:docs-v1" }, item: skillV1 },
      { ref: { kind: "skill", id: "skill:docs-v2" }, item: skillV2 },
      { ref: { kind: "tool", id: "tool:search-docs" }, item: searchDocs },
      { ref: { kind: "tool", id: "tool:read-section" }, item: readSection },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:docs-v1" },
        time: NOW.toISOString(),
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:search-docs" },
        cause: "user",
        time: NOW.toISOString(),
        round: 1,
      },
    ],
    job: "Review docs",
    takenNames: [],
  });
}

function competitorText() {
  return JSON.stringify({
    format_version: 1,
    name: "review-docs",
    version: "9.2.0",
    description: "Stored by the competing library handle.",
    items: [skillV1],
  });
}

function answer(name) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [name],
    // Deliberately select the unchecked skill revision and the load-only tool.
    selected: ["1", "2", "3"],
  };
}

test("recovers a displayed-name collision and saves the exact explicit selection", async () => {
  await withLibraryHandles(async (first, second) => {
    const question = saveQuestion();
    assert.deepEqual(
      question.items.map(({ checked }) => checked),
      [true, false, false, false],
    );
    const rivalText = competitorText();
    let rivalEntry;
    let putCalls = 0;
    const seen = [];
    const dialog = createRoundSaveDialog({
      library: {
        async put(text, origin) {
          putCalls++;
          assert.equal(origin, "saved");
          return first.put(text, origin);
        },
      },
      async prompt(view, displayedQuestion) {
        const html = renderPage(view);
        seen.push(html);
        if (seen.length === 1) {
          assert.equal(displayedQuestion, question);
          assert.match(html, /name="name" value="review-docs"/);
          const rival = await second.put(rivalText, "saved");
          assert.equal(rival.status, "stored");
          rivalEntry = rival.entry;
          return answer("review-docs");
        }
        assert.match(html, /already taken/);
        assert.match(html, /value="review-docs"/);
        assert.match(html, /name="selected" value="1" checked/);
        assert.match(html, /name="selected" value="2" checked/);
        assert.match(html, /name="selected" value="3" checked/);
        return answer("docs-review-picked");
      },
    });

    const presented = await dialog.present(
      question,
      question.items.map((x) => x.ref),
    );
    await dialog.onAnswer(question, presented);

    assert.equal(seen.length, 2);
    assert.equal(putCalls, 2);
    // Both independent handles point at the same temporary library root.
    const listed = await second.list();
    assert.deepEqual(listed.unreadable, []);
    assert.equal(listed.entries.length, 2);
    const rival = await second.get(rivalEntry.id);
    assert.equal(rival.text, rivalText);
    const savedEntry = listed.entries.find(
      (entry) => entry.name === "docs-review-picked",
    );
    assert.ok(savedEntry);
    assert.equal((await first.get(rivalEntry.id)).text, rivalText);
    const parsed = readBelt(savedEntry.text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.version, "1.0.0");
    assert.deepEqual(parsed.belt.items, [
      skillV2,
      {
        kind: "tool",
        server: "docs-tools",
        url: SERVER_URL,
        tools: [searchDocs.tools[0], readSection.tools[0]],
      },
    ]);
    assert.equal(readBelt(rival.text, "local").belt.version, "9.2.0");
  });
});

test("cancelling after the collision makes no retry write", async () => {
  await withLibraryHandles(async (first, second) => {
    const question = saveQuestion();
    const rivalText = competitorText();
    let rivalEntry;
    let putCalls = 0;
    let prompts = 0;
    const dialog = createRoundSaveDialog({
      library: {
        async put(text, origin) {
          putCalls++;
          return first.put(text, origin);
        },
      },
      async prompt(view) {
        prompts++;
        if (prompts === 1) {
          const rival = await second.put(rivalText, "saved");
          assert.equal(rival.status, "stored");
          rivalEntry = rival.entry;
          return answer("review-docs");
        }
        assert.match(renderPage(view), /already taken/);
        return undefined;
      },
    });

    const result = await dialog.present(
      question,
      question.items.map((x) => x.ref),
    );
    assert.deepEqual(result, { choice: "not-now" });
    await dialog.onAnswer(question, result);
    assert.equal(prompts, 2);
    assert.equal(putCalls, 1);
    const listed = await second.list();
    assert.deepEqual(listed.unreadable, []);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].id, rivalEntry.id);
    assert.equal(listed.entries[0].text, rivalText);
  });
});
