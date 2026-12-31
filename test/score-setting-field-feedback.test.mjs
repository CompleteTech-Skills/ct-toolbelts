import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
} from "../packages/core/src/score-settings.ts";
import {
  readScoreSettings,
  scoreSettingsView,
} from "../packages/picker/src/score-settings-view.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let failWrite = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    set failWrite(value) {
      failWrite = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failWrite) throw new Error("EIO");
      writes.push(text);
      content = text;
    },
  };
}

function unescapeHtml(text) {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseAttributes(raw) {
  const attrs = Object.create(null);
  const pattern = /([a-z][a-z0-9:_-]*)(?:="([^"]*)")?/gi;
  for (const match of raw.matchAll(pattern)) {
    attrs[match[1]] = match[2] === undefined ? true : unescapeHtml(match[2]);
  }
  return attrs;
}

function findElementsById(html) {
  const byId = new Map();
  const tagPattern = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  for (const match of html.matchAll(tagPattern)) {
    const attrs = parseAttributes(match[2]);
    if (typeof attrs.id === "string") {
      const list = byId.get(attrs.id) ?? [];
      list.push({ tag: match[1].toLowerCase(), attrs, index: match.index });
      byId.set(attrs.id, list);
    }
  }
  return byId;
}

function getElementTextById(html, id) {
  const pattern = new RegExp(
    `<([a-z][a-z0-9]*)\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</\\1>`,
    "i",
  );
  const match = html.match(pattern);
  return match ? unescapeHtml(match[2]) : null;
}

function assertUniqueReferences(html) {
  const byId = findElementsById(html);
  for (const [id, matches] of byId.entries()) {
    assert.equal(
      matches.length,
      1,
      `expected id "${id}" to be unique, found ${matches.length}`,
    );
  }
  for (const match of html.matchAll(/\b(aria-describedby|for)="([^"]*)"/gi)) {
    const refs =
      match[1].toLowerCase() === "for"
        ? [match[2]]
        : match[2].split(/\s+/).filter(Boolean);
    for (const ref of refs) {
      const targets = byId.get(ref);
      assert.equal(
        targets?.length,
        1,
        `expected ${match[1]}="${ref}" to resolve uniquely`,
      );
    }
  }
}

function getInput(html, name) {
  const match = html.match(
    new RegExp(`<input\\b([^>]*\\bname="${name}"[^>]*)>`, "i"),
  );
  assert.ok(match, `expected input named "${name}"`);
  return parseAttributes(match[1]);
}

function getAlertItems(html) {
  const alertMatch = html.match(
    /<ul\b[^>]*\bclass="error"[^>]*\brole="alert"[^>]*>([\s\S]*?)<\/ul>/i,
  );
  if (!alertMatch) return [];
  return [...alertMatch[1].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((match) =>
    unescapeHtml(match[1]),
  );
}

const baseFlowInput = {
  loadInput: {
    items: [{ kind: "tool", tokens: 900, loaded: true }],
    totalContext: 200_000,
  },
  estimate: false,
  personPresent: true,
};

test("clean view explains ordering and decimal constraints with unique references and no invalid markers", () => {
  const view = scoreSettingsView(DEFAULT_SCORE_SETTINGS);
  assert.equal(view.announcement, null);
  const html = renderPage(view);
  assertUniqueReferences(html);

  const rulesText = getElementTextById(html, "score-setting-rules");
  assert.ok(rulesText);
  assert.match(rulesText, /ascending order/i);
  assert.match(rulesText, /at most one decimal place/i);
  assert.match(rulesText, /multiplier/i);

  assert.deepEqual(getAlertItems(html), []);
  for (const name of ["warning", "slowDown", "strongWarning", "multiplier"]) {
    const input = getInput(html, name);
    assert.equal(input["aria-invalid"], undefined);
    assert.equal(input["aria-describedby"], undefined);
    assert.equal(getElementTextById(html, `score-setting-${name}-error`), null);
  }

  assert.match(html, /<input type="hidden" name="action" value="save-levels">/);
  assert.match(
    html,
    /<input type="hidden" name="action" value="reset-levels">/,
  );
});

test("both adjacent ordering failures mark both involved limits for equal and reversed pairs", () => {
  const cases = [
    {
      name: "equal warning and slowDown",
      values: {
        warning: ["50"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
      invalid: ["warning", "slowDown"],
      valid: ["strongWarning", "multiplier"],
      message: "Warning limit must be lower than slow down limit.",
    },
    {
      name: "reversed warning and slowDown",
      values: {
        warning: ["60"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
      invalid: ["warning", "slowDown"],
      valid: ["strongWarning", "multiplier"],
      message: "Warning limit must be lower than slow down limit.",
    },
    {
      name: "equal slowDown and strongWarning",
      values: {
        warning: ["25"],
        slowDown: ["75"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
      invalid: ["slowDown", "strongWarning"],
      valid: ["warning", "multiplier"],
      message: "Slow down limit must be lower than strong warning limit.",
    },
    {
      name: "reversed slowDown and strongWarning",
      values: {
        warning: ["25"],
        slowDown: ["80"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
      invalid: ["slowDown", "strongWarning"],
      valid: ["warning", "multiplier"],
      message: "Slow down limit must be lower than strong warning limit.",
    },
  ];

  for (const item of cases) {
    const checked = readScoreSettings(item.values);
    assert.equal(checked.ok, false, item.name);
    assert.deepEqual(checked.problems, [item.message], item.name);

    const view = scoreSettingsView(
      DEFAULT_SCORE_SETTINGS,
      checked.problems,
      item.values,
    );
    assert.equal(view.announcement, item.message, item.name);
    const html = renderPage(view);
    assertUniqueReferences(html);
    assert.deepEqual(getAlertItems(html), [item.message], item.name);
    assert.match(
      html,
      /<fieldset aria-describedby="score-settings-errors score-setting-rules">/,
      `${item.name}: fieldset describes the alert summary and rules`,
    );

    for (const name of item.invalid) {
      const input = getInput(html, name);
      assert.equal(input["aria-invalid"], "true", `${item.name}: ${name}`);
      assert.equal(
        input["aria-describedby"],
        `score-setting-${name}-error`,
        `${item.name}: ${name}`,
      );
      assert.equal(
        getElementTextById(html, `score-setting-${name}-error`),
        item.message,
        `${item.name}: ${name}`,
      );
    }

    for (const name of item.valid) {
      const input = getInput(html, name);
      assert.equal(input["aria-invalid"], undefined, `${item.name}: ${name}`);
      assert.equal(
        input["aria-describedby"],
        undefined,
        `${item.name}: ${name}`,
      );
      assert.equal(
        getElementTextById(html, `score-setting-${name}-error`),
        null,
        `${item.name}: ${name}`,
      );
    }
  }
});

test("multiple simultaneous field problems associate each message with its control and keep valid fractional multiplier clean", () => {
  const checked = checkScoreSettings({
    warning: 50.25,
    slowDown: 50,
    strongWarning: 50,
    multiplier: 2.375,
  });
  assert.equal(checked.ok, false);
  assert.deepEqual(checked.problems, [
    "Warning limit must have at most one decimal place.",
    "Warning limit must be lower than slow down limit.",
    "Slow down limit must be lower than strong warning limit.",
  ]);

  const submitted = {
    warning: ["50.25"],
    slowDown: ["50"],
    strongWarning: ["50"],
    multiplier: ["2.375"],
  };
  const view = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    checked.problems,
    submitted,
  );
  assert.equal(view.announcement, checked.problems.join(" "));
  const html = renderPage(view);
  assertUniqueReferences(html);
  assert.deepEqual(getAlertItems(html), checked.problems);

  assert.equal(getInput(html, "warning")["aria-invalid"], "true");
  assert.equal(
    getElementTextById(html, "score-setting-warning-error"),
    "Warning limit must have at most one decimal place. Warning limit must be lower than slow down limit.",
  );

  assert.equal(getInput(html, "slowDown")["aria-invalid"], "true");
  assert.equal(
    getElementTextById(html, "score-setting-slowDown-error"),
    "Warning limit must be lower than slow down limit. Slow down limit must be lower than strong warning limit.",
  );

  assert.equal(getInput(html, "strongWarning")["aria-invalid"], "true");
  assert.equal(
    getElementTextById(html, "score-setting-strongWarning-error"),
    "Slow down limit must be lower than strong warning limit.",
  );

  const multiplierInput = getInput(html, "multiplier");
  assert.equal(multiplierInput.value, "2.375");
  assert.equal(multiplierInput["aria-invalid"], undefined);
  assert.equal(multiplierInput["aria-describedby"], undefined);
  assert.equal(
    getElementTextById(html, "score-setting-multiplier-error"),
    null,
  );
});

test("readScoreSettings multiple format errors are each bound to the matching input", () => {
  const submitted = {
    warning: ["abc"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["1e2"],
  };
  const checked = readScoreSettings(submitted);
  assert.equal(checked.ok, false);
  const html = renderPage(
    scoreSettingsView(DEFAULT_SCORE_SETTINGS, checked.problems, submitted),
  );
  assertUniqueReferences(html);
  assert.deepEqual(getAlertItems(html), checked.problems);

  assert.equal(getInput(html, "warning")["aria-invalid"], "true");
  assert.equal(
    getElementTextById(html, "score-setting-warning-error"),
    "Warning limit must be a plain decimal number.",
  );
  assert.equal(getInput(html, "multiplier")["aria-invalid"], "true");
  assert.equal(
    getElementTextById(html, "score-setting-multiplier-error"),
    "Multiplier must be a plain decimal number.",
  );
  assert.equal(getInput(html, "slowDown")["aria-invalid"], undefined);
  assert.equal(getInput(html, "strongWarning")["aria-invalid"], undefined);
});

test("partial decimals remain readable with field errors until reopening loads the latest settings", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({ file, ...baseFlowInput });
  const initial = await flow.open();
  const draft = {
    warning: ["12."],
    slowDown: ["40."],
    strongWarning: ["60."],
    multiplier: ["2."],
  };
  const refused = await flow.handle({ action: ["save-levels"], ...draft });
  assert.deepEqual(refused.score, initial.score);
  assert.equal(file.writes.length, 0);
  const html = renderPage(refused.view);
  assertUniqueReferences(html);
  for (const [name, [text]] of Object.entries(draft)) {
    // Score preference readers match the final value attribute by input id.
    const match = html.match(
      new RegExp(`<input id="score-setting-${name}"[^>]*value="([^"]*)">`),
    );
    assert.equal(match?.[1], text);
    const input = getInput(html, name);
    assert.equal(input["aria-invalid"], "true");
    assert.equal(input["aria-describedby"], `score-setting-${name}-error`);
  }

  const other = createScorePreferencesFlow({ file, ...baseFlowInput });
  const saved = await other.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["10"],
  });
  const reopened = await flow.open();
  assert.equal(file.writes.length, 1);
  assert.deepEqual(reopened.settings, saved.settings);
  assert.notEqual(reopened.score.display, initial.score.display);
  assert.deepEqual(reopened.score, saved.score);
  const refreshed = renderPage(reopened.view);
  assert.deepEqual(getAlertItems(refreshed), []);
  for (const [name, value] of Object.entries(saved.settings)) {
    const input = getInput(refreshed, name);
    assert.equal(input.value, String(value));
    assert.equal(input["aria-invalid"], undefined);
    assert.equal(input["aria-describedby"], undefined);
  }
});

test("general storage errors stay in the alert summary and do not mark inputs invalid", async () => {
  const initial = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 3,
  };
  const file = memoryFile(JSON.stringify(initial));
  const flow = createScorePreferencesFlow({ file, ...baseFlowInput });
  await flow.open();

  file.failWrite = true;
  const state = await flow.handle({
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["4.25"],
  });
  assert.deepEqual(state.settings, initial);
  assert.deepEqual(state.problems, [
    "Could not save score settings. Previous values were kept.",
  ]);

  const html = renderPage(state.view);
  assertUniqueReferences(html);
  assert.deepEqual(getAlertItems(html), state.problems);
  for (const name of ["warning", "slowDown", "strongWarning", "multiplier"]) {
    const input = getInput(html, name);
    assert.equal(input["aria-invalid"], undefined);
    assert.equal(input["aria-describedby"], undefined);
    assert.equal(getElementTextById(html, `score-setting-${name}-error`), null);
  }
});

test("stored settings are preserved on refusal and errors clear after valid fractional multiplier save or reset", async () => {
  const initial = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 3,
  };
  const serializedInitial = JSON.stringify(initial, null, 2) + "\n";
  const file = memoryFile(serializedInitial);
  const flow = createScorePreferencesFlow({ file, ...baseFlowInput });
  await flow.open();

  const refused = await flow.handle({
    action: ["save-levels"],
    warning: ["45"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["3.125"],
  });
  assert.deepEqual(refused.settings, initial);
  assert.equal(file.content, serializedInitial);
  assert.equal(file.writes.length, 0);
  const refusedHtml = renderPage(refused.view);
  assertUniqueReferences(refusedHtml);
  assert.equal(getInput(refusedHtml, "warning")["aria-invalid"], "true");
  assert.equal(getInput(refusedHtml, "slowDown")["aria-invalid"], "true");
  assert.equal(getInput(refusedHtml, "multiplier")["aria-invalid"], undefined);

  const corrected = await flow.handle({
    action: ["save-levels"],
    warning: ["15.5"],
    slowDown: ["35"],
    strongWarning: ["65.5"],
    multiplier: ["3.125"],
  });
  assert.deepEqual(corrected.problems, []);
  assert.deepEqual(corrected.settings, {
    warning: 15.5,
    slowDown: 35,
    strongWarning: 65.5,
    multiplier: 3.125,
  });
  const correctedHtml = renderPage(corrected.view);
  assertUniqueReferences(correctedHtml);
  assert.deepEqual(getAlertItems(correctedHtml), []);
  for (const name of ["warning", "slowDown", "strongWarning", "multiplier"]) {
    const input = getInput(correctedHtml, name);
    assert.equal(input["aria-invalid"], undefined);
    assert.equal(input["aria-describedby"], undefined);
    assert.equal(
      getElementTextById(correctedHtml, `score-setting-${name}-error`),
      null,
    );
  }

  const refusedAgain = await flow.handle({
    action: ["save-levels"],
    warning: ["15.5"],
    slowDown: ["70"],
    strongWarning: ["70"],
    multiplier: ["3.125"],
  });
  assert.equal(refusedAgain.problems.length, 1);
  const refusedAgainHtml = renderPage(refusedAgain.view);
  assert.equal(getInput(refusedAgainHtml, "slowDown")["aria-invalid"], "true");
  assert.equal(
    getInput(refusedAgainHtml, "strongWarning")["aria-invalid"],
    "true",
  );

  const reset = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(reset.problems, []);
  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);
  const resetHtml = renderPage(reset.view);
  assertUniqueReferences(resetHtml);
  assert.deepEqual(getAlertItems(resetHtml), []);
  for (const name of ["warning", "slowDown", "strongWarning", "multiplier"]) {
    const input = getInput(resetHtml, name);
    assert.equal(input["aria-invalid"], undefined);
    assert.equal(input["aria-describedby"], undefined);
    assert.equal(
      getElementTextById(resetHtml, `score-setting-${name}-error`),
      null,
    );
  }
});
