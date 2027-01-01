import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { readScoreSettings } from "../packages/picker/src/score-settings-view.ts";

function memoryFile() {
  const writes = [];
  return {
    writes,
    async read() {
      return writes.at(-1);
    },
    async replace(text) {
      writes.push(text);
    },
  };
}

async function numericFile(settings) {
  const file = memoryFile();
  assert.deepEqual(await openScoreSettings(file).save(settings), {
    ok: true,
    settings,
  });
  assert.deepEqual(JSON.parse(await file.read()), settings);
  return file;
}

// With a multiplier of 3.125, one tool scores 0.5 + tokens / 100.
function load(tokens = 1995) {
  return {
    items: [{ kind: "tool", tokens, loaded: true }],
    totalContext: 15_625,
  };
}

function editor(file, tokens) {
  return createScorePreferencesFlow({
    file,
    loadInput: load(tokens),
    estimate: false,
    personPresent: true,
  });
}

function fields(warning, slowDown, strongWarning, multiplier) {
  return {
    warning: [warning],
    slowDown: [slowDown],
    strongWarning: [strongWarning],
    multiplier: [multiplier],
  };
}

const custom = {
  warning: 9.5,
  slowDown: 20.5,
  strongWarning: 31,
  multiplier: 3.125,
};
const padded = fields("09.500", "20.5000", "31.00", "03.12500");

test("equivalent decimals give the same preview and reopened settings as a numeric save", async () => {
  const whole = {
    warning: 10,
    slowDown: 20,
    strongWarning: 31.5,
    multiplier: 4,
  };
  for (const [settings, values] of [
    [custom, fields("9.5", "20.5", "31", "3.125")],
    [custom, padded],
    [custom, fields("9.500000000000000000", "020.50", "031.0", "3.1250")],
    [whole, fields("10", "20", "31.5", "4")],
    [whole, fields("10.00", "020.0", "31.500", "4.000")],
  ]) {
    const direct = await numericFile(settings);
    const expected = await editor(direct).open();
    assert.deepEqual(expected.problems, []);
    assert.deepEqual(expected.settings, settings);

    const parsed = readScoreSettings(values);
    assert.deepEqual(parsed, { ok: true, settings }, JSON.stringify(values));
    assert.deepEqual(
      scoreWithSettings(load(), parsed.settings),
      expected.score,
    );

    const file = memoryFile();
    const flow = editor(file);
    await flow.open();
    const saved = await flow.handle({ action: ["save-levels"], ...values });
    assert.deepEqual(saved, expected);
    assert.deepEqual(await openScoreSettings(file).read(), {
      settings,
      problem: null,
    });
    assert.deepEqual(await editor(file).open(), expected);
    assert.deepEqual(file.writes, direct.writes);
  }
});

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

async function assertRefusedEdit(values, invalid, message) {
  const original = {
    warning: 15,
    slowDown: 35,
    strongWarning: 60,
    multiplier: 2,
  };
  const file = await numericFile(original);
  const flow = editor(file);
  const previous = await flow.open();
  assert.deepEqual(previous.settings, original);
  assert.deepEqual(previous.problems, []);
  const before = [...file.writes];
  assert.deepEqual(readScoreSettings(values), {
    ok: false,
    problems: [message],
  });
  const refused = await flow.handle({ action: ["save-levels"], ...values });
  assert.deepEqual(refused.problems, [message]);
  assert.equal(refused.view.announcement, message);
  assert.deepEqual(refused.settings, previous.settings);
  assert.deepEqual(refused.score, previous.score);
  assert.deepEqual(refused.warning, previous.warning);
  assert.deepEqual(await editor(file).open(), previous);
  assert.deepEqual(file.writes, before);

  const nodes = elements(refused.view.body);
  const draft = {};
  for (const name of Object.keys(values)) {
    const input = nodes.find(
      (node) => node.tag === "input" && node.attrs.name === name,
    );
    assert.ok(input, name);
    draft[name] = [input.attrs.value];
    if (invalid.includes(name)) {
      assert.equal(input.attrs["aria-invalid"], "true");
      const errorId = input.attrs["aria-describedby"];
      assert.ok(errorId);
      assert.deepEqual(
        nodes.find((node) => node.attrs.id === errorId)?.children,
        [message],
      );
    } else {
      assert.equal(input.attrs["aria-invalid"], undefined);
    }
  }
  assert.deepEqual(draft, values);
  return { file, flow, draft };
}

test("invalid spellings keep the saved preview and identify the offending field", async () => {
  for (const [name, text, message] of [
    [
      "warning",
      "9.50000000000000001",
      "Warning limit must have at most one decimal place.",
    ],
    [
      "slowDown",
      "20.51",
      "Slow down limit must have at most one decimal place.",
    ],
    [
      "strongWarning",
      "31.",
      "Strong warning limit must be a plain decimal number.",
    ],
    ["warning", "+9.5", "Warning limit must be a plain decimal number."],
    ["slowDown", " 20.5", "Slow down limit must be a plain decimal number."],
    [
      "strongWarning",
      "3.1e1",
      "Strong warning limit must be a plain decimal number.",
    ],
    ["multiplier", ".125", "Multiplier must be a plain decimal number."],
    ["multiplier", "3.125e0", "Multiplier must be a plain decimal number."],
    ["multiplier", "3,125", "Multiplier must be a plain decimal number."],
    ["multiplier", "0.000", "Multiplier must be a finite number above 0."],
  ]) {
    await assertRefusedEdit({ ...padded, [name]: [text] }, [name], message);
  }
});

for (const [slowDown, neighbor, message] of [
  ["9.5", "warning", "Warning limit must be lower than slow down limit."],
  [
    "31",
    "strongWarning",
    "Slow down limit must be lower than strong warning limit.",
  ],
]) {
  test(`correcting equal limits at ${slowDown} keeps the other three edits until reset`, async () => {
    const { file, flow, draft } = await assertRefusedEdit(
      { ...padded, slowDown: [slowDown] },
      ["slowDown", neighbor],
      message,
    );
    const saved = await flow.handle({
      action: ["save-levels"],
      ...draft,
      slowDown: ["20.5000"],
    });
    assert.deepEqual(saved.problems, []);
    assert.equal(saved.view.announcement, null);
    assert.deepEqual(saved, await editor(file).open());
    assert.deepEqual(saved.settings, custom);
    assert.equal(saved.score.display, "20.5");
    assert.equal(saved.warning.level, "slow-down");
    assert.equal(file.writes.length, 2);
    assert.deepEqual(JSON.parse(await file.read()), custom);

    // The half-up tie at 20.45 already displays the corrected limit.
    for (const [tokens, display, level] of [
      [890, "9.4", "good"],
      [900, "9.5", "warning"],
      [1994, "20.4", "warning"],
      [1995, "20.5", "slow-down"],
      [2000, "20.5", "slow-down"],
      [2010, "20.6", "slow-down"],
      [3040, "30.9", "slow-down"],
      [3050, "31", "strong-warning"],
    ]) {
      const reopened = await editor(file, tokens).open();
      assert.deepEqual(reopened.problems, []);
      assert.deepEqual(reopened.settings, custom);
      assert.equal(reopened.score.display, display);
      assert.equal(reopened.score.level, level);
      assert.equal(reopened.warning.score, display);
      assert.equal(reopened.warning.level, level);
      assert.equal(
        reopened.warning.confirm,
        level === "strong-warning" ? "click" : "none",
      );
    }

    const restored = await flow.handle({ action: ["reset-levels"] });
    assert.deepEqual(restored.problems, []);
    assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
    assert.equal(restored.score.display, "32.4");
    assert.equal(restored.warning.level, "warning");
    assert.equal(file.writes.length, 3);
    assert.deepEqual(JSON.parse(await file.read()), DEFAULT_SCORE_SETTINGS);
    assert.deepEqual(await editor(file).open(), restored);
  });
}
