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

const time = "2026-12-30T12:00:00.000Z";

function candidates() {
  return Array.from({ length: 51 }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");
    return {
      ref: { kind: "skill", id: `skill:${number}` },
      item: {
        kind: "skill",
        name: `capacity-skill-${number}`,
        repo: "github.com/example/capacity-skills",
        path: `skills/capacity-skill-${number}`,
        commit: (index + 1).toString(16).padStart(40, "0"),
      },
    };
  });
}

function question(items) {
  return buildSaveQuestion({
    candidates: items,
    events: items.map(({ ref }) => ({
      type: "use",
      item: ref,
      time,
      round: 1,
    })),
    job: "Check item capacity",
    takenNames: [],
  });
}

async function withLibrary(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-selection-capacity-"));
  const root = await realpath(raw);
  try {
    const library = openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(time),
    });
    await fn(library, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function answer(selected) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: ["capacity-subset"],
    selected,
  };
}

test("oversized selection can be corrected and saved with only selected skills", async () => {
  await withLibrary(async (library, root) => {
    const items = candidates();
    const q = question(items);
    const views = [];
    const dialog = createRoundSaveDialog({
      library,
      prompt(view) {
        views.push(renderPage(view));
        return views.length === 1
          ? answer(items.map((_, index) => String(index)))
          : answer(items.slice(0, 50).map((_, index) => String(index)));
      },
    });

    const result = await dialog.present(
      q,
      items.map(({ ref }) => ref),
    );

    assert.equal(result.choice, "save");
    assert.equal(views.length, 2);
    assert.match(views[1], /value="capacity-subset"/);
    assert.match(views[1], /List length is outside the allowed limit/);
    assert.match(views[1], /value="0" checked/);
    assert.match(views[1], /value="49" checked/);
    assert.match(views[1], /value="50" checked/);

    const reopened = openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(time),
    });
    const listed = await reopened.list();
    assert.equal(listed.unreadable.length, 0);
    assert.equal(listed.entries.length, 1);
    const parsed = readBelt(listed.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.items.length, 50);
    assert.deepEqual(
      parsed.belt.items.map((item) => item.name),
      items.slice(0, 50).map(({ item }) => item.name),
    );
    assert.equal(
      parsed.belt.items.some(({ name }) => name === "capacity-skill-51"),
      false,
    );
  });
});

test("dismissing after the capacity message writes nothing", async () => {
  await withLibrary(async (library) => {
    const items = candidates();
    const q = question(items);
    const views = [];
    let writes = 0;
    const dialog = createRoundSaveDialog({
      library: {
        async put(text, origin) {
          writes++;
          return library.put(text, origin);
        },
      },
      prompt(view) {
        views.push(renderPage(view));
        return views.length === 1
          ? answer(items.map((_, index) => String(index)))
          : undefined;
      },
    });

    const result = await dialog.present(
      q,
      items.map(({ ref }) => ref),
    );

    assert.deepEqual(result, { choice: "not-now" });
    assert.equal(views.length, 2);
    assert.match(views[1], /value="capacity-subset"/);
    assert.match(views[1], /List length is outside the allowed limit/);
    assert.match(views[1], /value="50" checked/);
    assert.equal(writes, 1);
    const listed = await library.list();
    assert.equal(listed.entries.length, 0);
    assert.equal(listed.unreadable.length, 0);
  });
});
