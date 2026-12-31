import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
} from "../packages/picker/src/save-belt-screen.ts";

const v1 = { package: "npm:@example/docs@1.0.0" };
const v2 = { package: "npm:@example/docs@2.0.0" };
const time = "2026-12-30T12:00:00.000Z";

function makeQuestion(first, second) {
  const candidates = ["search", "read", "list", "print"].map((name, index) => ({
    ref: { kind: "tool", id: name },
    item: {
      kind: "tool",
      server: "docs",
      ...(index === 0 ? first : second),
      tools: [{ name, fingerprint: `sha256:${String(index).repeat(64)}` }],
    },
  }));
  return buildSaveQuestion({
    job: "Review docs",
    takenNames: [],
    candidates,
    events: candidates.flatMap(({ ref }) => {
      const load = { type: "load", item: ref, cause: "user", time, round: 1 };
      return ref.id === "read"
        ? [load]
        : [load, { type: "use", item: ref, time, round: 1 }];
    }),
  });
}

function form(view) {
  const html = renderPage(view);
  const rows = [
    ...html.matchAll(
      /<label><input type="checkbox" name="selected" value="(\d+)"([^>]*)>(.*?)<\/label>/gs,
    ),
  ].map(([, value, attrs, label]) => ({
    value,
    checked: /\bchecked\b/.test(attrs),
    label,
  }));
  return {
    name: html.match(/name="name" value="([^"]*)"/)?.[1],
    rows,
    selected: rows.filter((row) => row.checked).map((row) => row.value),
  };
}

function values(choice, name, selected) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected,
  };
}

async function retryConflict(question, retry) {
  const writes = [];
  let prompts = 0;
  let initialLabels;
  const dialog = createRoundSaveDialog({
    library: {
      async put(text, origin) {
        writes.push({ text, origin });
        return { status: "stored", entry: { id: "a".repeat(64) } };
      },
    },
    prompt(view) {
      assert.equal(writes.length, 0);
      const state = form(view);
      const labels = state.rows.map((row) => row.label);
      if (++prompts === 1) {
        initialLabels = labels;
        assert.equal(state.name, "review-docs");
        assert.deepEqual(state.selected, ["0", "2", "3"]);
        return values("save", "edited-docs", ["0", "1", "2"]);
      }
      assert.equal(prompts, 2);
      assert.deepEqual(labels, initialLabels);
      assert.match(renderPage(view), /select tools from only one origin/i);
      assert.match(view.announcement, /Conflict: docs\/read/);
      assert.equal(state.name, "edited-docs");
      assert.deepEqual(state.selected, ["0", "1", "2"]);
      return retry(state);
    },
  });
  const answer = await dialog.present(
    question,
    question.items.map((row) => row.ref),
  );
  await dialog.onAnswer(question, answer);
  assert.equal(prompts, 2);
  return { answer, writes };
}

test("tools sharing one origin keep their short labels", () => {
  const view = saveQuestionView(makeQuestion(v1, v1));
  const html = renderPage(view);
  assert.match(html, /docs\/search/);
  assert.ok(!html.includes(v1.package));
  assert.doesNotMatch(html, /select tools from only one origin/i);
});

for (const [scenario, first, second, firstLabel, secondLabel] of [
  ["package versions", v1, v2, v1.package, v2.package],
  [
    "addresses on the same host",
    { url: "https://example.org/docs?edition=1&lang=en" },
    { url: "https://example.org/docs?edition=2&lang=en" },
    "https://example.org/docs?edition=1&amp;lang=en",
    "https://example.org/docs?edition=2&amp;lang=en",
  ],
  ["package and local-only server", v2, {}, v2.package, "Local only"],
  [
    "local-only server and address",
    {},
    { url: "https://example.org/docs" },
    "Local only",
    "https://example.org/docs",
  ],
]) {
  test(`correct a conflict between ${scenario} using the checkbox labels`, async () => {
    const question = makeQuestion(first, second);
    const { writes } = await retryConflict(question, ({ name, rows }) => {
      assert.equal(rows.length, 4);
      for (const [index, row] of rows.entries()) {
        assert.ok(row.label.includes(question.items[index].label));
        assert.ok(
          row.label.includes(index === 0 ? firstLabel : secondLabel),
          row.label,
        );
        assert.ok(!row.label.includes(index === 0 ? secondLabel : firstLabel));
      }
      const compatible = rows.filter(
        (row) => row.checked && row.label.includes(secondLabel),
      );
      return values(
        "save",
        name,
        compatible.map((row) => row.value),
      );
    });

    assert.equal(writes.length, 1);
    assert.equal(writes[0].origin, "saved");
    const parsed = readBelt(writes[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, "edited-docs");
    assert.deepEqual(parsed.belt.items, [
      {
        kind: "tool",
        server: "docs",
        ...second,
        tools: [
          question.items[1].item.tools[0],
          question.items[2].item.tools[0],
        ],
      },
    ]);
  });
}

for (const choice of [null, "not-now", "never-in-project"]) {
  test(`dismissing the conflict with ${choice ?? "no answer"} writes nothing`, async () => {
    const { answer, writes } = await retryConflict(
      makeQuestion({}, v1),
      ({ name, selected }) =>
        choice === null ? null : values(choice, name, selected),
    );
    assert.deepEqual(answer, { choice: choice ?? "not-now" });
    assert.deepEqual(writes, []);
  });
}
