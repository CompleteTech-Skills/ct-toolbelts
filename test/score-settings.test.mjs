import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import {
  readScoreSettings,
  scoreSettingsView,
} from "../packages/picker/src/score-settings-view.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

test("default settings match calculateLoadScore on all five examples in docs/decisions.md", () => {
  assert.deepEqual(DEFAULT_SCORE_SETTINGS, {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.equal(Object.isFrozen(DEFAULT_SCORE_SETTINGS), true);

  const examples = [
    { items: loadedTools(20, 900), totalContext: 1_000_000 },
    { items: loadedTools(20, 300), totalContext: 200_000 },
    { items: loadedTools(20, 900), totalContext: 200_000 },
    { items: loadedTools(20, 300), freeContext: 32_000 },
    { items: loadedTools(20, 900), freeContext: 60_000 },
  ];

  for (const input of examples) {
    assert.deepEqual(
      scoreWithSettings(input, DEFAULT_SCORE_SETTINGS),
      calculateLoadScore(input),
    );
  }
});

test("checkScoreSettings accepts valid settings and refuses invalid shapes, values, decimals, and order", () => {
  assert.deepEqual(
    checkScoreSettings({
      warning: 10.5,
      slowDown: 20,
      strongWarning: 30.9,
      multiplier: 2.25,
    }),
    {
      ok: true,
      settings: {
        warning: 10.5,
        slowDown: 20,
        strongWarning: 30.9,
        multiplier: 2.25,
      },
    },
  );

  for (const bad of [
    null,
    undefined,
    [],
    "25",
    { warning: 25, slowDown: 50, strongWarning: 75 },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5, extra: 1 },
    { warning: 0, slowDown: 50, strongWarning: 75, multiplier: 5 },
    { warning: -1, slowDown: 50, strongWarning: 75, multiplier: 5 },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 0 },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: Infinity },
    { warning: 25, slowDown: 50, strongWarning: NaN, multiplier: 5 },
    { warning: 25.15, slowDown: 50, strongWarning: 75, multiplier: 5 },
    { warning: 25, slowDown: 50.25, strongWarning: 75, multiplier: 5 },
    { warning: 25, slowDown: 50, strongWarning: 75.01, multiplier: 5 },
    { warning: 50, slowDown: 50, strongWarning: 75, multiplier: 5 },
    { warning: 25, slowDown: 75, strongWarning: 75, multiplier: 5 },
    { warning: 60, slowDown: 50, strongWarning: 75, multiplier: 5 },
    { warning: 25, slowDown: 80, strongWarning: 75, multiplier: 5 },
  ]) {
    const checked = checkScoreSettings(bad);
    assert.equal(checked.ok, false);
    assert.ok(checked.problems.length > 0);
  }
});

test("scoreWithSettings uses the displayed score, custom limits, custom multiplier, and preserves null level", () => {
  // Exact input that rounds 24.96 -> displayed "25" with multiplier 5.
  const rounded = scoreWithSettings(
    { items: loadedTools(1, 9_784), totalContext: 100_000 },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.ok(rounded.rawScore < 25);
  assert.ok(Math.abs(rounded.rawScore - 24.96) < 1e-12);
  assert.equal(rounded.display, "25");
  assert.equal(rounded.level, "warning");

  const customLimits = scoreWithSettings(
    { items: loadedTools(1, 9_784), totalContext: 100_000 },
    { warning: 20, slowDown: 25, strongWarning: 40, multiplier: 5 },
  );
  assert.equal(customLimits.display, "25");
  assert.equal(customLimits.level, "slow-down");

  const higherMultiplier = scoreWithSettings(
    { items: loadedTools(20, 900), totalContext: 200_000 },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 10 },
  );
  assert.equal(higherMultiplier.display, "55");
  assert.equal(higherMultiplier.level, "slow-down");

  const unknown = scoreWithSettings(
    { items: loadedTools(1, 100) },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);

  assert.throws(
    () =>
      scoreWithSettings(
        { items: loadedTools(1, 100), totalContext: 1_000 },
        { warning: 50, slowDown: 50, strongWarning: 75, multiplier: 5 },
      ),
    RangeError,
  );
});

test("openScoreSettings reads defaults when missing, keeps unreadable or invalid files untouched, saves valid settings, and restores defaults", async () => {
  const missing = memoryFile(undefined);
  const storeMissing = openScoreSettings(missing);
  assert.deepEqual(await storeMissing.read(), {
    settings: DEFAULT_SCORE_SETTINGS,
    problem: null,
  });
  assert.equal(missing.writes.length, 0);

  const unreadable = {
    replaced: false,
    async read() {
      throw new Error("EACCES");
    },
    async replace() {
      this.replaced = true;
    },
  };
  const unreadableResult = await openScoreSettings(unreadable).read();
  assert.deepEqual(unreadableResult.settings, DEFAULT_SCORE_SETTINGS);
  assert.ok(unreadableResult.problem);
  assert.equal(unreadable.replaced, false);

  const badJson = memoryFile("{not json");
  const badJsonResult = await openScoreSettings(badJson).read();
  assert.deepEqual(badJsonResult.settings, DEFAULT_SCORE_SETTINGS);
  assert.ok(badJsonResult.problem);
  assert.equal(badJson.writes.length, 0);
  assert.equal(badJson.content, "{not json");

  const invalidJson = JSON.stringify({
    warning: 50,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });
  const invalidFile = memoryFile(invalidJson);
  const invalidResult = await openScoreSettings(invalidFile).read();
  assert.deepEqual(invalidResult.settings, DEFAULT_SCORE_SETTINGS);
  assert.ok(invalidResult.problem);
  assert.equal(invalidFile.writes.length, 0);
  assert.equal(invalidFile.content, invalidJson);

  const file = memoryFile(undefined);
  const store = openScoreSettings(file);
  const next = { warning: 15, slowDown: 35, strongWarning: 60, multiplier: 4 };
  assert.deepEqual(await store.save(next), { ok: true, settings: next });
  const savedContent = file.content;
  assert.deepEqual(await store.read(), { settings: next, problem: null });

  const refused = await store.save({
    warning: 40,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 4,
  });
  assert.equal(refused.ok, false);
  assert.equal(file.content, savedContent);
  assert.equal(file.writes.length, 1);

  const restored = await store.restoreDefaults();
  assert.deepEqual(restored, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(await store.read(), {
    settings: DEFAULT_SCORE_SETTINGS,
    problem: null,
  });
});

test("readScoreSettings accepts single plain decimal strings and refuses malformed text", () => {
  assert.deepEqual(
    readScoreSettings({
      warning: ["20.5"],
      slowDown: ["45"],
      strongWarning: ["70.0"],
      multiplier: ["3.25"],
    }),
    {
      ok: true,
      settings: {
        warning: 20.5,
        slowDown: 45,
        strongWarning: 70,
        multiplier: 3.25,
      },
    },
  );

  for (const bad of [
    "",
    "1e2",
    "1E2",
    "0x10",
    "1,000",
    "25,5",
    "-25",
    "+25",
    " 25",
    "25 ",
    ".5",
    "25.",
    "abc",
  ]) {
    const result = readScoreSettings({
      warning: [bad],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["5"],
    });
    assert.equal(result.ok, false, `expected ${JSON.stringify(bad)} to fail`);
  }

  assert.equal(
    readScoreSettings({
      warning: ["25", "30"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["5"],
    }).ok,
    false,
  );
  assert.equal(
    readScoreSettings({
      warning: ["25"],
      slowDown: ["50"],
      strongWarning: ["75"],
    }).ok,
    false,
  );
  assert.equal(
    readScoreSettings({
      warning: ["25"],
      slowDown: ["25"],
      strongWarning: ["75"],
      multiplier: ["5"],
    }).ok,
    false,
  );
});

test("scoreSettingsView renders four labelled inputs, save and reset actions, and announces problems", () => {
  const cleanView = scoreSettingsView(DEFAULT_SCORE_SETTINGS);
  assert.equal(cleanView.announcement, null);
  const cleanHtml = renderPage(cleanView);
  for (const [name, label, value] of [
    ["warning", "Warning limit", "25"],
    ["slowDown", "Slow down limit", "50"],
    ["strongWarning", "Strong warning limit", "75"],
    ["multiplier", "Multiplier", "5"],
  ]) {
    assert.match(
      cleanHtml,
      new RegExp(`<label for="score-setting-${name}">${label}</label>`),
    );
    assert.match(
      cleanHtml,
      new RegExp(
        `<input id="score-setting-${name}" name="${name}" type="text" inputmode="decimal" value="${value}">`,
      ),
    );
  }
  assert.match(
    cleanHtml,
    /<input type="hidden" name="action" value="save-levels">/,
  );
  assert.match(cleanHtml, /<button type="submit">Save<\/button>/);
  assert.match(
    cleanHtml,
    /<input type="hidden" name="action" value="reset-levels">/,
  );
  assert.match(cleanHtml, /<button type="submit">Restore defaults<\/button>/);

  const problems = ["Warning limit must be lower than slow down limit."];
  const errorView = scoreSettingsView(DEFAULT_SCORE_SETTINGS, problems);
  assert.equal(errorView.announcement, problems.join(" "));
  const errorHtml = renderPage(errorView);
  assert.match(errorHtml, /Warning limit must be lower than slow down limit\./);
});

test("scoreSettingsView renders tiny valid numbers as plain decimals that the form accepts", () => {
  const settings = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 0.0000001,
  };
  const html = renderPage(scoreSettingsView(settings));

  assert.match(
    html,
    /<input id="score-setting-multiplier" name="multiplier" type="text" inputmode="decimal" value="0\.0000001">/,
  );
  assert.deepEqual(
    readScoreSettings({
      warning: ["25"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["0.0000001"],
    }),
    { ok: true, settings },
  );
});
