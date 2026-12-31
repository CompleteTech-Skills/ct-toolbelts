import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  DISCARD_EDITS_ACTION,
  RESET_LEVELS_ACTION,
  SAVE_LEVELS_ACTION,
  createScorePreferencesDiscardFlow,
} from "../packages/picker/src/score-preferences-discard.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let reads = 0;
  let failRead = false;
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    get reads() {
      return reads;
    },
    set failRead(value) {
      failRead = value;
    },
    set failReplace(value) {
      failReplace = value;
    },
    writeExternally(next) {
      content = next;
    },
    async read() {
      reads += 1;
      if (failRead) {
        throw new Error("EIO: disk read failed");
      }
      return content;
    },
    async replace(text) {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
      writes.push(text);
      content = text;
    },
  };
}

function inputValue(html, key) {
  const match = html.match(
    new RegExp(
      `<input id="score-setting-${key}"[^>]* name="${key}" type="text" inputmode="decimal" value="([^"]*)">`,
    ),
  );
  return match ? match[1] : undefined;
}

test("renders discard with the settings fields and keeps restore defaults separate", async () => {
  const initial = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 4,
  };
  const file = memoryFile(JSON.stringify(initial));
  const flow = createScorePreferencesDiscardFlow({
    file,
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  });

  const opened = await flow.open();
  const html = renderPage(opened.view);

  assert.deepEqual(opened.settings, initial);
  assert.equal(opened.dirty, false);
  assert.equal(opened.statusMessage, null);
  assert.deepEqual(opened.problems, []);
  assert.equal(inputValue(html, "warning"), "15");
  assert.equal(inputValue(html, "slowDown"), "35");
  assert.equal(inputValue(html, "strongWarning"), "65");
  assert.equal(inputValue(html, "multiplier"), "4");

  const savePos = html.indexOf(`value="${SAVE_LEVELS_ACTION}"`);
  const discardPos = html.indexOf(`value="${DISCARD_EDITS_ACTION}"`);
  const resetPos = html.indexOf(`value="${RESET_LEVELS_ACTION}"`);
  assert.ok(savePos > -1, "save form is rendered");
  assert.ok(discardPos > savePos, "discard follows save");
  assert.ok(resetPos > discardPos, "restore defaults follows discard");
  const settingsFormStart = html.lastIndexOf("<form", discardPos);
  const settingsFormEnd = html.indexOf("</form>", discardPos);
  const settingsForm = html.slice(settingsFormStart, settingsFormEnd);
  assert.match(settingsForm, /name="warning"/);
  assert.match(settingsForm, /name="slowDown"/);
  assert.match(settingsForm, /name="strongWarning"/);
  assert.match(settingsForm, /name="multiplier"/);
  assert.ok(html.indexOf("<form", settingsFormEnd) < resetPos);
  assert.match(html, />Discard changes</);
  assert.match(html, />Restore defaults</);
});

test("discards invalid partially typed numbers, reloads change saved by another editor, refreshes preview, and writes nothing", async () => {
  const initial = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 4,
  };
  const file = memoryFile(JSON.stringify(initial));
  // 20 tools * 900 tokens / 200_000 total context:
  // with multiplier 4 -> (20 + 4 * 9) / 2 = 28 -> warning (>= 15, < 35).
  const flow = createScorePreferencesDiscardFlow({
    file,
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: true,
    personPresent: false,
  });

  const opened = await flow.open();
  assert.equal(opened.score.display, "28");
  assert.equal(opened.warning.level, "warning");
  assert.equal(opened.warning.confirm, "none");
  assert.equal(file.writes.length, 0);

  // User types invalid partially typed values and submits save.
  const invalid = await flow.handle({
    action: [SAVE_LEVELS_ACTION],
    warning: ["12."],
    slowDown: [""],
    strongWarning: ["70"],
    multiplier: ["2."],
  });
  assert.deepEqual(invalid.settings, initial);
  assert.equal(invalid.dirty, true);
  assert.ok(invalid.problems.length > 0);
  assert.deepEqual(invalid.draft, {
    warning: ["12."],
    slowDown: [""],
    strongWarning: ["70"],
    multiplier: ["2."],
  });
  const invalidHtml = renderPage(invalid.view);
  assert.equal(inputValue(invalidHtml, "warning"), "12.");
  assert.equal(inputValue(invalidHtml, "slowDown"), "");
  assert.equal(inputValue(invalidHtml, "strongWarning"), "70");
  assert.equal(inputValue(invalidHtml, "multiplier"), "2.");
  assert.equal(file.writes.length, 0);

  // Another editor saves new ascending limits and multiplier.
  // With multiplier 10 -> (20 + 10 * 9) / 2 = 55 -> strong-warning (>= 50).
  const externalSaved = {
    warning: 18.5,
    slowDown: 32.5,
    strongWarning: 50,
    multiplier: 10,
  };
  file.writeExternally(JSON.stringify(externalSaved));
  const readsBefore = file.reads;
  const writesBefore = file.writes.length;

  const discarded = await flow.handle({ action: [DISCARD_EDITS_ACTION] });
  assert.equal(file.reads, readsBefore + 1);
  assert.equal(file.writes.length, writesBefore);
  assert.deepEqual(discarded.settings, externalSaved);
  assert.deepEqual(discarded.draft, {
    warning: ["18.5"],
    slowDown: ["32.5"],
    strongWarning: ["50"],
    multiplier: ["10"],
  });
  assert.equal(discarded.dirty, false);
  assert.deepEqual(discarded.problems, []);
  assert.match(discarded.statusMessage ?? "", /discarded/i);
  assert.equal(discarded.view.announcement, discarded.statusMessage);
  assert.equal(discarded.score.display, "55");
  assert.equal(discarded.warning.level, "strong-warning");
  assert.equal(discarded.warning.confirm, "waiting");

  const discardedHtml = renderPage(discarded.view);
  assert.equal(inputValue(discardedHtml, "warning"), "18.5");
  assert.equal(inputValue(discardedHtml, "slowDown"), "32.5");
  assert.equal(inputValue(discardedHtml, "strongWarning"), "50");
  assert.equal(inputValue(discardedHtml, "multiplier"), "10");
});

test("keeps draft and does not substitute defaults when discard read fails, then succeeds on retry", async () => {
  const initial = {
    warning: 12.5,
    slowDown: 30,
    strongWarning: 60,
    multiplier: 6,
  };
  const file = memoryFile(JSON.stringify(initial));
  const flow = createScorePreferencesDiscardFlow({
    file,
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  });

  const opened = await flow.open();
  assert.deepEqual(opened.settings, initial);
  // (20 + 6 * 9) / 2 = 37 -> slow-down (>= 30, < 60)
  assert.equal(opened.score.display, "37");
  assert.equal(opened.warning.level, "slow-down");

  // Failed read during discard with incoming partially typed draft values.
  file.failRead = true;
  const writesBefore = file.writes.length;
  const failedDiscard = await flow.handle({
    action: [DISCARD_EDITS_ACTION],
    warning: ["9."],
    slowDown: ["22.5"],
    strongWarning: ["44"],
    multiplier: ["3.5"],
  });
  assert.equal(file.writes.length, writesBefore);
  assert.deepEqual(failedDiscard.settings, initial);
  assert.notDeepEqual(failedDiscard.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(failedDiscard.draft, {
    warning: ["9."],
    slowDown: ["22.5"],
    strongWarning: ["44"],
    multiplier: ["3.5"],
  });
  assert.equal(failedDiscard.dirty, true);
  assert.equal(failedDiscard.score.display, "37");
  assert.equal(failedDiscard.warning.level, "slow-down");
  assert.equal(failedDiscard.problems.length, 1);
  assert.match(failedDiscard.problems[0], /could not reload/i);
  assert.match(failedDiscard.problems[0], /draft was kept/i);
  assert.equal(failedDiscard.view.announcement, failedDiscard.problems[0]);

  const failedHtml = renderPage(failedDiscard.view);
  assert.equal(inputValue(failedHtml, "warning"), "9.");
  assert.equal(inputValue(failedHtml, "slowDown"), "22.5");
  assert.equal(inputValue(failedHtml, "strongWarning"), "44");
  assert.equal(inputValue(failedHtml, "multiplier"), "3.5");

  // Also test corrupt JSON on disk: must not silently substitute defaults.
  file.failRead = false;
  file.writeExternally("{not valid json");
  const corruptDiscard = await flow.handle({ action: [DISCARD_EDITS_ACTION] });
  assert.equal(file.writes.length, writesBefore);
  assert.deepEqual(corruptDiscard.settings, initial);
  assert.deepEqual(corruptDiscard.draft, failedDiscard.draft);
  assert.equal(corruptDiscard.dirty, true);
  assert.equal(corruptDiscard.problems.length, 1);
  assert.match(corruptDiscard.problems[0], /draft was kept/i);

  // Another editor fixes the file with nondefault ascending limits and multiplier.
  const updated = {
    warning: 10,
    slowDown: 20,
    strongWarning: 40,
    multiplier: 2,
  };
  file.writeExternally(JSON.stringify(updated));

  // Successful retry reloads updated settings and refreshes preview.
  // (20 + 2 * 9) / 2 = 19 -> warning (>= 10, < 20).
  const retried = await flow.handle({ action: [DISCARD_EDITS_ACTION] });
  assert.equal(file.writes.length, writesBefore);
  assert.deepEqual(retried.settings, updated);
  assert.deepEqual(retried.draft, {
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["40"],
    multiplier: ["2"],
  });
  assert.equal(retried.dirty, false);
  assert.deepEqual(retried.problems, []);
  assert.equal(retried.score.display, "19");
  assert.equal(retried.warning.level, "warning");
  assert.match(retried.statusMessage ?? "", /discarded/i);
});

test("existing reset path still restores product defaults and persists them", async () => {
  const initial = {
    warning: 15,
    slowDown: 35,
    strongWarning: 65,
    multiplier: 4,
  };
  const file = memoryFile(JSON.stringify(initial));
  const flow = createScorePreferencesDiscardFlow({
    file,
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  });

  await flow.open();
  await flow.handle({
    action: [SAVE_LEVELS_ACTION],
    warning: ["20."],
    slowDown: ["30"],
    strongWarning: ["60"],
    multiplier: ["4"],
  });
  assert.equal(file.writes.length, 0);

  const restored = await flow.handle({ action: [RESET_LEVELS_ACTION] });
  assert.equal(file.writes.length, 1);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(restored.draft, {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(restored.dirty, false);
  assert.deepEqual(restored.problems, []);
  // (20 + 5 * 9) / 2 = 32.5 -> warning (>= 25, < 50)
  assert.equal(restored.score.display, "32.5");
  assert.equal(restored.warning.level, "warning");
  assert.match(restored.statusMessage ?? "", /default/i);
});
