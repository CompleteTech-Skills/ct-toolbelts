import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  createPartialDefaultsEditor,
  previewPartialDefaultsReset,
} from "../packages/picker/src/score-settings-partial-defaults.ts";

function createMemoryStore(initial) {
  let content = initial === undefined ? undefined : JSON.stringify(initial);
  let reads = 0;
  let writes = 0;
  return {
    file: {
      async read() {
        reads += 1;
        return content;
      },
      async replace(text) {
        writes += 1;
        content = text;
      },
    },
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    parsed() {
      return content === undefined ? undefined : JSON.parse(content);
    },
  };
}

function inputValue(html, name) {
  const match = html.match(
    new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`),
  );
  assert.ok(match, `Expected input named ${name}`);
  return match[1];
}

function submitRenderedForm(html, action, edits = {}) {
  const forms = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)];
  const form = forms.find((match) =>
    match[1].includes(`name="action" value="${action}"`),
  );
  assert.ok(form, `Expected a form with submitter ${action}`);

  const values = {};
  for (const match of form[1].matchAll(
    /<input\b[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g,
  )) {
    values[match[1]] ??= [];
    values[match[1]].push(edits[match[1]] ?? match[2]);
  }
  values.action = [action];
  return values;
}

test("restore default levels keeps custom multiplier in draft with no store write", async () => {
  const custom = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 8,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  const opened = await editor.open();
  assert.deepEqual(opened.saved, custom);
  assert.equal(opened.dirty, false);
  assert.equal(store.writes, 0);

  const reset = await editor.handle({
    action: ["restore-default-levels"],
    warning: ["15"],
    slowDown: ["35"],
    strongWarning: ["65"],
    multiplier: ["8"],
  });

  assert.equal(store.writes, 0);
  assert.deepEqual(store.parsed(), custom);
  assert.deepEqual(reset.saved, custom);
  assert.equal(reset.dirty, true);
  assert.deepEqual(reset.restoredFields, [
    "warning",
    "slowDown",
    "strongWarning",
  ]);
  assert.deepEqual(reset.problems, []);
  assert.deepEqual(reset.draft, {
    warning: [String(DEFAULT_SCORE_SETTINGS.warning)],
    slowDown: [String(DEFAULT_SCORE_SETTINGS.slowDown)],
    strongWarning: [String(DEFAULT_SCORE_SETTINGS.strongWarning)],
    multiplier: ["8"],
  });

  const html = renderNodes(reset.view.body);
  assert.equal(inputValue(html, "warning"), "25");
  assert.equal(inputValue(html, "slowDown"), "50");
  assert.equal(inputValue(html, "strongWarning"), "75");
  assert.equal(inputValue(html, "multiplier"), "8");
  assert.match(html, /Warning limit, Slow down limit, Strong warning limit/);
  assert.match(html, /name="action" value="save-levels"/);
  assert.match(html, /name="action" value="reset-levels"/);

  const saved = await editor.handle({ action: ["save-levels"] });
  assert.equal(store.writes, 1);
  assert.deepEqual(store.parsed(), {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 8,
  });
  assert.equal(saved.dirty, false);
});

test("restore default multiplier keeps custom levels in draft with no store write", async () => {
  const custom = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 12,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  const opened = await editor.open();
  const formHtml = renderNodes(opened.view.body);
  const reset = await editor.handle(
    submitRenderedForm(formHtml, "restore-default-multiplier", {
      warning: "17",
    }),
  );

  assert.equal(store.writes, 0);
  assert.deepEqual(store.parsed(), custom);
  assert.deepEqual(reset.saved, custom);
  assert.equal(reset.dirty, true);
  assert.deepEqual(reset.restoredFields, ["multiplier"]);
  assert.deepEqual(reset.problems, []);
  assert.deepEqual(reset.draft, {
    warning: ["17"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: [String(DEFAULT_SCORE_SETTINGS.multiplier)],
  });

  const html = renderNodes(reset.view.body);
  assert.equal(inputValue(html, "warning"), "17");
  assert.equal(inputValue(html, "slowDown"), "20");
  assert.equal(inputValue(html, "strongWarning"), "30");
  assert.equal(inputValue(html, "multiplier"), "5");
  assert.match(html, /Returned to defaults: Multiplier\./);

  await editor.handle({ action: ["save-levels"] });
  assert.equal(store.writes, 1);
  assert.deepEqual(store.parsed(), {
    warning: 17,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 5,
  });
});

test("restore default levels submits pending multiplier edit from the rendered form", async () => {
  const custom = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 8,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);
  const opened = await editor.open();
  const html = renderNodes(opened.view.body);

  const reset = await editor.handle(
    submitRenderedForm(html, "restore-default-levels", {
      multiplier: "9",
    }),
  );

  assert.equal(store.writes, 0);
  assert.deepEqual(reset.draft, {
    warning: [String(DEFAULT_SCORE_SETTINGS.warning)],
    slowDown: [String(DEFAULT_SCORE_SETTINGS.slowDown)],
    strongWarning: [String(DEFAULT_SCORE_SETTINGS.strongWarning)],
    multiplier: ["9"],
  });
});

test("repeated resets report no further changes and preserve untouched invalid edit", async () => {
  const custom = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 8,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const first = await editor.handle({
    action: ["restore-default-levels"],
    warning: ["15"],
    slowDown: ["35"],
    strongWarning: ["65"],
    multiplier: ["not-a-number"],
  });

  assert.equal(store.writes, 0);
  assert.deepEqual(first.restoredFields, [
    "warning",
    "slowDown",
    "strongWarning",
  ]);
  assert.deepEqual(first.draft.multiplier, ["not-a-number"]);
  assert.deepEqual(first.problems, [
    "Multiplier must be a plain decimal number.",
  ]);

  const second = await editor.handle({
    action: ["restore-default-levels"],
  });

  assert.equal(store.writes, 0);
  assert.deepEqual(second.restoredFields, []);
  assert.match(second.statusMessage ?? "", /already at default values/i);
  assert.deepEqual(second.draft.multiplier, ["not-a-number"]);
  assert.deepEqual(second.problems, [
    "Multiplier must be a plain decimal number.",
  ]);

  const multReset = await editor.handle({
    action: ["restore-default-multiplier"],
  });
  assert.equal(store.writes, 0);
  assert.deepEqual(multReset.restoredFields, ["multiplier"]);
  assert.deepEqual(multReset.problems, []);

  const multAgain = await editor.handle({
    action: ["restore-default-multiplier"],
  });
  assert.equal(store.writes, 0);
  assert.deepEqual(multAgain.restoredFields, []);
  assert.match(multAgain.statusMessage ?? "", /already at default value/i);
});

test("nonascending draft is preserved when restoring default multiplier", async () => {
  const custom = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 9,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const preview = previewPartialDefaultsReset(
    custom,
    {
      warning: ["60"],
      slowDown: ["40"],
      strongWarning: ["20"],
      multiplier: ["9"],
    },
    "multiplier",
  );

  assert.equal(preview.check.ok, false);
  assert.deepEqual(preview.restoredFields, ["multiplier"]);
  assert.deepEqual(preview.untouchedFields, [
    "warning",
    "slowDown",
    "strongWarning",
  ]);
  assert.deepEqual(preview.draft, {
    warning: ["60"],
    slowDown: ["40"],
    strongWarning: ["20"],
    multiplier: ["5"],
  });

  const reset = await editor.handle({
    action: ["restore-default-multiplier"],
    warning: ["60"],
    slowDown: ["40"],
    strongWarning: ["20"],
    multiplier: ["9"],
  });

  assert.equal(store.writes, 0);
  assert.deepEqual(reset.draft, {
    warning: ["60"],
    slowDown: ["40"],
    strongWarning: ["20"],
    multiplier: ["5"],
  });
  assert.ok(
    reset.problems.includes(
      "Warning limit must be lower than slow down limit.",
    ),
  );
  assert.ok(
    reset.problems.includes(
      "Slow down limit must be lower than strong warning limit.",
    ),
  );

  const refusedSave = await editor.handle({ action: ["save-levels"] });
  assert.equal(store.writes, 0);
  assert.deepEqual(store.parsed(), custom);
  assert.deepEqual(refusedSave.draft.warning, ["60"]);
  assert.deepEqual(refusedSave.draft.multiplier, ["5"]);
});

test("cancel after partial reset discards draft and leaves store untouched", async () => {
  const custom = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 8,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const reset = await editor.handle({
    action: ["restore-default-levels"],
  });
  assert.equal(reset.dirty, true);
  assert.equal(store.writes, 0);

  const cancelled = await editor.handle({
    action: ["cancel-edit"],
  });
  assert.equal(store.writes, 0);
  assert.deepEqual(store.parsed(), custom);
  assert.equal(cancelled.dirty, false);
  assert.deepEqual(cancelled.restoredFields, []);
  assert.deepEqual(cancelled.problems, []);
  assert.deepEqual(cancelled.draft, {
    warning: ["15"],
    slowDown: ["35"],
    strongWarning: ["65"],
    multiplier: ["8"],
  });
});

test("existing restore-all route still restores and saves all defaults", async () => {
  const custom = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 8,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const resetAll = await editor.handle({ action: ["reset-levels"] });

  assert.equal(store.writes, 1);
  assert.deepEqual(store.parsed(), DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(resetAll.saved, DEFAULT_SCORE_SETTINGS);
  assert.equal(resetAll.dirty, false);
  assert.deepEqual(resetAll.restoredFields, [
    "warning",
    "slowDown",
    "strongWarning",
    "multiplier",
  ]);
});

test("unknown action does not mutate saved settings or draft", async () => {
  const custom = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 8,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const result = await editor.handle({ action: ["bogus-action"] });

  assert.equal(store.writes, 0);
  assert.deepEqual(result.saved, custom);
  assert.deepEqual(result.problems, ["Unknown score settings action."]);
});
