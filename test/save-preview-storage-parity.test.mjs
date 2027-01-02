import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import { previewSaveChoiceFileFromValues } from "../packages/picker/src/save-choice-file-preview.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const usedSkill = {
  kind: "skill",
  name: "shared-label",
  repo: "github.com/example/first-origin",
  path: "skills/shared-label",
  commit: "a".repeat(40),
  found_on: ["skills.sh"],
};
const secondOriginSkill = {
  kind: "skill",
  name: "shared-label",
  repo: "github.com/example/second-origin",
  path: "skills/shared-label",
  commit: "b".repeat(40),
  found_on: ["skillsmp"],
};
const firstTool = {
  kind: "tool",
  server: "docs-server",
  url: "https://example.com/docs-mcp",
  tools: [{ name: "read_doc", fingerprint: `sha256:${"1".repeat(64)}` }],
};
const secondTool = {
  kind: "tool",
  server: "docs-server",
  url: "https://example.com/docs-mcp",
  tools: [{ name: "search_doc", fingerprint: `sha256:${"2".repeat(64)}` }],
};
const refs = [
  { kind: "skill", id: "skill:used" },
  { kind: "tool", id: "tool:read" },
  { kind: "tool", id: "tool:search" },
  { kind: "skill", id: "skill:second-origin" },
];
const candidates = [usedSkill, firstTool, secondTool, secondOriginSkill].map(
  (item, index) => ({ ref: refs[index], item }),
);

function question(takenNames = []) {
  return buildSaveQuestion({
    candidates,
    events: [{ type: "use", item: refs[0], time: TIME, round: 1 }],
    job: "Docs check",
    takenNames,
  });
}

function values(name, selected = ["1", "2", "3"], choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected,
  };
}

async function withLibrary(run) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "save-parity-")));
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date(TIME),
  });
  try {
    await run(library, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("form preview matches submitted and reopened storage across retries", async () => {
  await withLibrary(async (library, root) => {
    const collisionText = JSON.stringify({
      format_version: 1,
      name: "site-bundle",
      version: "1.0.0",
      items: [usedSkill],
    });
    assert.equal((await library.put(collisionText, "saved")).status, "stored");

    const q = question(["site-bundle"]);
    const submittedValues = [
      values("site-bundle"),
      values("site-bundle-revised"),
    ];
    const previews = [];
    const dialog = createRoundSaveDialog({
      library,
      async prompt(_view, promptQuestion) {
        const form = submittedValues.shift();
        previews.push(
          await previewSaveChoiceFileFromValues(promptQuestion, form),
        );
        return form;
      },
    });

    const initialPreview = await previewSaveChoiceFileFromValues(
      q,
      values("site-bundle"),
    );
    assert.equal(initialPreview.status, "ready");
    assert.equal(initialPreview.name, "site-bundle");
    assert.deepEqual(initialPreview.selected, [refs[1], refs[2], refs[3]]);
    const beforeSubmit = await library.list();
    assert.equal(beforeSubmit.entries.length, 1);

    const answer = await dialog.present(q, refs);
    assert.deepEqual(answer, {
      choice: "save",
      name: "site-bundle-revised",
      selected: [refs[1], refs[2], refs[3]],
    });
    assert.equal(previews.length, 2);
    assert.equal(previews[0].name, "site-bundle");
    assert.equal(previews[1].name, "site-bundle-revised");
    const savedListing = await library.list();
    const revisedEntry = savedListing.entries.find(
      ({ name }) => name === "site-bundle-revised",
    );
    assert.ok(revisedEntry);
    assert.equal(previews[1].text, (await library.get(revisedEntry.id)).text);

    const reopened = openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(TIME),
    });
    const listing = await reopened.list();
    assert.deepEqual(listing.entries.map(({ name }) => name).sort(), [
      "site-bundle",
      "site-bundle-revised",
    ]);
    const saved = await reopened.get(
      listing.entries.find(({ name }) => name === "site-bundle-revised").id,
    );
    assert.ok(saved);
    assert.equal(previews[1].text, saved.text);
    const decoded = readBelt(saved.text, "local");
    assert.equal(decoded.ok, true);
    assert.deepEqual(decoded.belt.items, [
      {
        kind: "tool",
        server: "docs-server",
        url: "https://example.com/docs-mcp",
        tools: [firstTool.tools[0], secondTool.tools[0]],
      },
      secondOriginSkill,
    ]);
    assert.deepEqual(decoded.belt.items[1].found_on, ["skillsmp"]);
    assert.ok(
      !decoded.belt.items.some(
        (item) => item.kind === "skill" && item.repo === usedSkill.repo,
      ),
    );
    assert.deepEqual(previews[1].selected, [refs[1], refs[2], refs[3]]);
  });
});

test("preview, cancellation, and project suppression create no library entries", async () => {
  await withLibrary(async (library) => {
    const q = question();
    const preview = await previewSaveChoiceFileFromValues(
      q,
      values("preview-only"),
    );
    assert.equal(preview.status, "ready");
    assert.equal((await library.list()).entries.length, 0);

    const cancelled = createRoundSaveDialog({ library, prompt: () => null });
    assert.deepEqual(await cancelled.present(q, refs), { choice: "not-now" });
    assert.equal((await library.list()).entries.length, 0);

    const suppressed = createRoundSaveDialog({
      library,
      prompt: () => values("ignored", ["1"], "never-in-project"),
    });
    assert.deepEqual(await suppressed.present(q, refs), {
      choice: "never-in-project",
    });
    assert.equal((await library.list()).entries.length, 0);
  });
});
