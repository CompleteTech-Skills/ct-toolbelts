import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const TOTAL_CONTEXT = 100000;

const EXPECTED_META = {
  good: { label: "Good", symbol: "+", message: null },
  warning: { label: "Warning", symbol: "!", message: WARNING_MESSAGE },
  "slow-down": { label: "Slow down", symbol: ">", message: SLOW_DOWN_MESSAGE },
  "strong-warning": {
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
  },
};

function makeMemorySettingsFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

function makeItemsForTargetScore(targetScore) {
  // With 2 loaded items, totalContext = 100000, multiplier = 5:
  // rawScore = (2 + 5 * (2 * tokens / 100000) * 100) / 2 = 1 + tokens / 200
  const tokens = Math.round((targetScore - 1) * 200);
  return [
    {
      id: "skill-alpha",
      kind: "skill",
      name: "Alpha skill",
      description: "First fixture item.",
      provider: "Example",
      trust: "verified",
      tokens,
    },
    {
      id: "tool-beta",
      kind: "tool",
      name: "Beta tool",
      description: "Second fixture item.",
      provider: "Example",
      trust: "verified",
      tokens,
    },
  ];
}

function toLoadItems(items) {
  return items.map((item) => ({
    kind: item.kind,
    tokens: item.tokens,
    loaded: true,
  }));
}

function expectedLevel(displayScore, settings) {
  const value = Number(displayScore);
  if (value >= settings.strongWarning) return "strong-warning";
  if (value >= settings.slowDown) return "slow-down";
  if (value >= settings.warning) return "warning";
  return "good";
}

function formatDisplay(value) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function plainText(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderPresentation(requestId, items, warning) {
  const view = beltView({
    requestId,
    name: "Custom limit matrix belt",
    description: "Pure offline presentation check without loading.",
    items,
    warning,
  });
  const html = renderNodes(view.body);
  const page = renderPage(view);
  const update = renderUpdate(view);
  return {
    view,
    html,
    page,
    update,
    text: plainText(html),
  };
}

function assertWarningContract(score, options, expectedLvl, items, reqId) {
  const meta = EXPECTED_META[expectedLvl];
  assert.equal(score.level, expectedLvl, `${reqId}: score.level`);

  const warning = describeScore(score, options);
  assert.equal(warning.score, score.display, `${reqId}: warning.score`);
  assert.equal(warning.level, expectedLvl, `${reqId}: warning.level`);
  assert.equal(warning.label, meta.label, `${reqId}: warning.label`);
  assert.equal(warning.symbol, meta.symbol, `${reqId}: warning.symbol`);
  assert.equal(warning.message, meta.message, `${reqId}: warning.message`);

  const expectedConfirm =
    expectedLvl !== "strong-warning"
      ? "none"
      : options.personPresent
        ? "click"
        : "waiting";
  assert.equal(warning.confirm, expectedConfirm, `${reqId}: warning.confirm`);

  // Check mayLoad agrees with confirmation state.
  if (expectedConfirm === "none") {
    assert.equal(mayLoad(warning, false), true, `${reqId}: mayLoad(false)`);
    assert.equal(mayLoad(warning, true), true, `${reqId}: mayLoad(true)`);
  } else if (expectedConfirm === "click") {
    assert.equal(mayLoad(warning, false), false, `${reqId}: mayLoad(false)`);
    assert.equal(mayLoad(warning, true), true, `${reqId}: mayLoad(true)`);
  } else {
    assert.equal(mayLoad(warning, false), false, `${reqId}: mayLoad(false)`);
    assert.equal(mayLoad(warning, true), false, `${reqId}: mayLoad(true)`);
  }

  // Check scoreWarningText agrees with describeScore and documented wording.
  const text = scoreWarningText(warning);
  const expectedParts = [score.display, meta.label];
  if (meta.message !== null) expectedParts.push(meta.message);
  assert.equal(text, expectedParts.join(" "), `${reqId}: scoreWarningText`);

  if (expectedLvl === "slow-down" || expectedLvl === "strong-warning") {
    assert.ok(
      text.includes(SLOW_DOWN_MESSAGE),
      `${reqId}: expected slow-down wording in scoreWarningText`,
    );
  } else {
    assert.ok(
      !text.includes(SLOW_DOWN_MESSAGE),
      `${reqId}: unexpected slow-down wording in scoreWarningText`,
    );
  }

  // Check full picker presentation without performing a load or recording consent.
  const rendered = renderPresentation(reqId, items, warning);
  assert.equal(rendered.view.announcement, text, `${reqId}: view.announcement`);
  assert.equal(
    rendered.update.announcement,
    text,
    `${reqId}: update.announcement`,
  );
  assert.ok(
    rendered.page.includes(
      `<div id="announcement" aria-live="polite" aria-atomic="true">${text}</div>`,
    ),
    `${reqId}: live announcement region`,
  );

  const labelPattern = new RegExp(
    `${escapeRegExp(meta.symbol)} ${escapeRegExp(meta.label)}: ${escapeRegExp(score.display)}`,
  );
  assert.match(rendered.text, labelPattern, `${reqId}: visible symbol + label`);

  if (expectedLvl === "slow-down" || expectedLvl === "strong-warning") {
    assert.ok(
      rendered.text.includes(SLOW_DOWN_MESSAGE),
      `${reqId}: slow-down wording rendered`,
    );
  } else {
    assert.ok(
      !rendered.text.includes(SLOW_DOWN_MESSAGE),
      `${reqId}: slow-down wording absent`,
    );
  }

  if (expectedConfirm === "waiting") {
    assert.match(rendered.text, /Waiting for a person/, `${reqId}: waiting`);
    assert.doesNotMatch(rendered.html, /name="confirmed"/);
    assert.doesNotMatch(rendered.html, /name="action" value="load-items"/);
    assert.doesNotMatch(rendered.html, />Load<\/button>/);
  } else if (expectedConfirm === "click") {
    assert.match(
      rendered.html,
      /<input type="checkbox" name="confirmed" value="yes" required>/,
    );
    assert.match(rendered.text, /Load anyway/);
    assert.match(
      rendered.html,
      /<button type="submit" name="action" value="load-items">Load<\/button>/,
    );
    assert.doesNotMatch(rendered.text, /Waiting for a person/);
  } else {
    assert.doesNotMatch(rendered.html, /name="confirmed"/);
    assert.doesNotMatch(rendered.text, /Load anyway/);
    assert.match(
      rendered.html,
      /<button type="submit" name="action" value="load-items">Load<\/button>/,
    );
    assert.doesNotMatch(rendered.text, /Waiting for a person/);
  }

  return warning;
}

function boundaryCases(settings) {
  return [
    {
      name: "warning-below",
      target: Math.round((settings.warning - 0.1) * 10) / 10,
    },
    { name: "warning-at", target: settings.warning },
    {
      name: "slow-down-below",
      target: Math.round((settings.slowDown - 0.1) * 10) / 10,
    },
    { name: "slow-down-at", target: settings.slowDown },
    {
      name: "strong-below",
      target: Math.round((settings.strongWarning - 0.1) * 10) / 10,
    },
    { name: "strong-at", target: settings.strongWarning },
  ].map((entry) => ({
    ...entry,
    items: makeItemsForTargetScore(entry.target),
  }));
}

const PROFILES = [
  {
    id: "below-75",
    description: "custom strong warning below 75",
    settings: {
      warning: 20,
      slowDown: 40,
      strongWarning: 60.5,
      multiplier: 5,
    },
  },
  {
    id: "above-75",
    description: "custom strong warning above 75",
    settings: {
      warning: 30,
      slowDown: 60,
      strongWarning: 85.5,
      multiplier: 5,
    },
  },
];

for (const profile of PROFILES) {
  test(`presence matrix with ${profile.description} and after resetting defaults`, async () => {
    const file = makeMemorySettingsFile();
    const store = openScoreSettings(file);

    const saved = await store.save(profile.settings);
    assert.equal(saved.ok, true);
    const active = await store.read();
    assert.equal(active.problem, null);
    assert.deepEqual(active.settings, profile.settings);

    const cases = boundaryCases(active.settings);
    const presenceCycle = [true, false, true];

    // Phase 1: nondefault limits in effect; person present -> leaves -> returns.
    for (const entry of cases) {
      const score = scoreWithSettings(
        { items: toLoadItems(entry.items), totalContext: TOTAL_CONTEXT },
        active.settings,
      );
      assert.equal(
        score.display,
        formatDisplay(entry.target),
        `${profile.id}/${entry.name} display`,
      );
      const lvl = expectedLevel(score.display, active.settings);

      for (let step = 0; step < presenceCycle.length; step++) {
        const personPresent = presenceCycle[step];
        assertWarningContract(
          score,
          { estimate: false, personPresent },
          lvl,
          entry.items,
          `custom-${profile.id}-${entry.name}-${step}`,
        );
      }

      // Confirm custom strong threshold genuinely overrides the default 75 boundary.
      if (profile.id === "below-75" && entry.name === "strong-at") {
        assert.ok(Number(score.display) < 75);
        assert.equal(score.level, "strong-warning");
      }
      if (profile.id === "above-75" && entry.name === "strong-below") {
        assert.ok(Number(score.display) > 75);
        assert.equal(score.level, "slow-down");
      }
    }

    // Phase 2: reset defaults and repeat with the exact same item fixtures.
    const restored = await store.restoreDefaults();
    assert.deepEqual(restored, DEFAULT_SCORE_SETTINGS);

    for (const entry of cases) {
      const score = scoreWithSettings(
        { items: toLoadItems(entry.items), totalContext: TOTAL_CONTEXT },
        restored,
      );
      assert.equal(
        score.display,
        formatDisplay(entry.target),
        `default/${profile.id}/${entry.name} display`,
      );
      const lvl = expectedLevel(score.display, restored);

      for (let step = 0; step < presenceCycle.length; step++) {
        const personPresent = presenceCycle[step];
        assertWarningContract(
          score,
          { estimate: false, personPresent },
          lvl,
          entry.items,
          `default-${profile.id}-${entry.name}-${step}`,
        );
      }

      // Verify the level shifted relative to the custom limit where expected.
      if (profile.id === "below-75" && entry.name === "strong-at") {
        assert.equal(score.level, "slow-down");
      }
      if (profile.id === "above-75" && entry.name === "strong-below") {
        assert.equal(score.level, "strong-warning");
      }
    }
  });
}

test("unanswered strong warning stays waiting across repeated absent views", () => {
  const customSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60.5,
    multiplier: 5,
  };
  const items = makeItemsForTargetScore(60.5);
  const score = scoreWithSettings(
    { items: toLoadItems(items), totalContext: TOTAL_CONTEXT },
    customSettings,
  );
  assert.equal(score.display, "60.5");
  assert.equal(score.level, "strong-warning");

  // Unanswered while person is absent stays waiting on repeated checks.
  for (const attempt of ["first-check", "second-check"]) {
    const waiting = assertWarningContract(
      score,
      { estimate: false, personPresent: false },
      "strong-warning",
      items,
      `unanswered-${attempt}`,
    );
    assert.equal(waiting.confirm, "waiting");
    assert.equal(mayLoad(waiting, false), false);
    assert.equal(mayLoad(waiting, true), false);
  }

  // Returning without answering still requires an explicit click.
  const returned = assertWarningContract(
    score,
    { estimate: false, personPresent: true },
    "strong-warning",
    items,
    "returned-unanswered",
  );
  assert.equal(returned.confirm, "click");
  assert.equal(mayLoad(returned, false), false);

  // Leaving again keeps it waiting.
  const leftAgain = assertWarningContract(
    score,
    { estimate: false, personPresent: false },
    "strong-warning",
    items,
    "left-again-unanswered",
  );
  assert.equal(leftAgain.confirm, "waiting");
  assert.equal(mayLoad(leftAgain, false), false);
  assert.equal(mayLoad(leftAgain, true), false);
});
