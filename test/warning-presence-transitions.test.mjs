import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { beltView, readLoadRequest } from "../packages/picker/src/belt-view.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const CANDIDATE_IDS = ["skill-alpha", "tool-beta"];

function makeItems(tokensA, tokensB) {
  return [
    {
      id: "skill-alpha",
      kind: "skill",
      name: "Alpha skill",
      description: "First candidate item.",
      provider: "Acme",
      trust: "verified",
      tokens: tokensA,
    },
    {
      id: "tool-beta",
      kind: "tool",
      name: "Beta tool",
      description: "Second candidate item.",
      provider: "Acme",
      trust: "verified",
      tokens: tokensB,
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

function makeInput(requestId, items, warning) {
  return {
    requestId,
    name: "Presence belt",
    description: "Candidate items kept across presence changes.",
    items,
    warning,
  };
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

function renderState(input) {
  const view = beltView(input);
  const html = renderNodes(view.body);
  const page = renderPage(view);
  const update = renderUpdate(view);
  return {
    view,
    html,
    page,
    update,
    text: plainText(html),
    announcement: view.announcement,
  };
}

function assertAnnouncement(state, warning) {
  const expected = scoreWarningText(warning);
  assert.equal(state.announcement, expected);
  assert.equal(state.update.announcement, expected);
  assert.ok(
    state.page.includes(
      `<div id="announcement" aria-live="polite" aria-atomic="true">${expected}</div>`,
    ),
  );
}

function assertControls(state, mode) {
  assert.match(
    state.html,
    /<button type="submit" name="action" value="score-items" formnovalidate>Update score<\/button>/,
  );
  if (mode === "waiting") {
    assert.doesNotMatch(state.html, /name="confirmed"/);
    assert.doesNotMatch(state.html, /name="action" value="load-items"/);
    assert.doesNotMatch(state.html, />Load<\/button>/);
    assert.match(state.text, /Waiting for a person/);
  } else if (mode === "click") {
    assert.match(
      state.html,
      /<input type="checkbox" name="confirmed" value="yes" required>/,
    );
    assert.match(state.text, /Load anyway/);
    assert.match(
      state.html,
      /<button type="submit" name="action" value="load-items">Load<\/button>/,
    );
    assert.doesNotMatch(state.text, /Waiting for a person/);
  } else {
    assert.doesNotMatch(state.html, /name="confirmed"/);
    assert.doesNotMatch(state.text, /Load anyway/);
    assert.match(
      state.html,
      /<button type="submit" name="action" value="load-items">Load<\/button>/,
    );
    assert.doesNotMatch(state.text, /Waiting for a person/);
  }
}

test("default strong warning rounding boundary across person presence transitions", () => {
  const totalContext = 100000;
  const itemsBelow = makeItems(14788, 14788);
  const itemsHalfUp = makeItems(14790, 14790);
  const itemsAbove = makeItems(14792, 14792);

  // Score = (2 + 5 * tokens / 100000 * 100) / 2 = 1 + tokens / 400
  const scoreBelow = calculateLoadScore({
    items: toLoadItems(itemsBelow),
    totalContext,
  });
  const scoreHalfUp = calculateLoadScore({
    items: toLoadItems(itemsHalfUp),
    totalContext,
  });
  const scoreAbove = calculateLoadScore({
    items: toLoadItems(itemsAbove),
    totalContext,
  });

  assert.equal(scoreBelow.rawScore, 74.94);
  assert.equal(scoreBelow.display, "74.9");
  assert.equal(scoreBelow.level, "slow-down");

  assert.equal(scoreHalfUp.rawScore, 74.95);
  assert.equal(scoreHalfUp.display, "75");
  assert.equal(scoreHalfUp.level, "strong-warning");

  assert.equal(scoreAbove.rawScore, 74.96);
  assert.equal(scoreAbove.display, "75");
  assert.equal(scoreAbove.level, "strong-warning");

  // Just below the rounding boundary (74.94 -> 74.9 Slow down): no confirmation required.
  const belowWarning = describeScore(scoreBelow, {
    estimate: false,
    personPresent: true,
  });
  const belowInput = makeInput("req-below", itemsBelow, belowWarning);
  const belowState = renderState(belowInput);
  assert.equal(belowWarning.confirm, "none");
  assert.match(belowState.text, /> Slow down: 74\.9/);
  assert.ok(belowState.text.includes(SLOW_DOWN_MESSAGE));
  assertControls(belowState, "none");
  assertAnnouncement(belowState, belowWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-below"], item: CANDIDATE_IDS },
      belowInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  // Just above the rounding boundary (74.96 -> 75 Strong warning): person present.
  const presentWarning = describeScore(scoreAbove, {
    estimate: false,
    personPresent: true,
  });
  const presentInput = makeInput("req-strong", itemsAbove, presentWarning);
  const presentState = renderState(presentInput);
  assert.equal(presentWarning.confirm, "click");
  assert.match(presentState.text, /!! Strong warning: 75/);
  assert.ok(presentState.text.includes(SLOW_DOWN_MESSAGE));
  assertControls(presentState, "click");
  assertAnnouncement(presentState, presentWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS },
      presentInput,
    ),
    { ok: false, message: "Confirm the strong warning before loading." },
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      presentInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  // Same candidate items, person becomes absent: waits even if given an earlier click.
  const absentWarning = describeScore(scoreAbove, {
    estimate: false,
    personPresent: false,
  });
  const absentInput = makeInput("req-strong", itemsAbove, absentWarning);
  const absentState = renderState(absentInput);
  assert.equal(absentWarning.confirm, "waiting");
  assert.equal(mayLoad(absentWarning, true), false);
  assert.match(absentState.text, /!! Strong warning: 75/);
  assert.ok(absentState.text.includes(SLOW_DOWN_MESSAGE));
  assertControls(absentState, "waiting");
  assertAnnouncement(absentState, absentWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS },
      absentInput,
    ),
    { ok: false, message: "Waiting for a person before loading." },
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      absentInput,
    ),
    { ok: false, message: "Waiting for a person before loading." },
  );

  // Same candidate items, person returns: requires explicit confirmation again.
  const returnWarning = describeScore(scoreAbove, {
    estimate: false,
    personPresent: true,
  });
  const returnInput = makeInput("req-strong", itemsAbove, returnWarning);
  const returnState = renderState(returnInput);
  assert.equal(returnWarning.confirm, "click");
  assertControls(returnState, "click");
  assertAnnouncement(returnState, returnWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS },
      returnInput,
    ),
    { ok: false, message: "Confirm the strong warning before loading." },
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS, confirmed: ["no"] },
      returnInput,
    ),
    { ok: false, message: "Confirm the strong warning before loading." },
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-strong"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      returnInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  // Exact half-up boundary (74.95 -> 75 Strong warning) obeys the same rules.
  const halfUpAbsentWarning = describeScore(scoreHalfUp, {
    estimate: false,
    personPresent: false,
  });
  const halfUpAbsentInput = makeInput(
    "req-half-up",
    itemsHalfUp,
    halfUpAbsentWarning,
  );
  assertControls(renderState(halfUpAbsentInput), "waiting");
  assert.equal(
    readLoadRequest(
      { request: ["req-half-up"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      halfUpAbsentInput,
    ).ok,
    false,
  );

  const halfUpPresentWarning = describeScore(scoreHalfUp, {
    estimate: false,
    personPresent: true,
  });
  const halfUpPresentInput = makeInput(
    "req-half-up",
    itemsHalfUp,
    halfUpPresentWarning,
  );
  assertControls(renderState(halfUpPresentInput), "click");
  assert.equal(
    readLoadRequest(
      { request: ["req-half-up"], item: CANDIDATE_IDS },
      halfUpPresentInput,
    ).ok,
    false,
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-half-up"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      halfUpPresentInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  // Reducing the load below the boundary removes the confirmation requirement even when absent.
  const reducedAbsentWarning = describeScore(scoreBelow, {
    estimate: false,
    personPresent: false,
  });
  const reducedAbsentInput = makeInput(
    "req-reduced",
    itemsBelow,
    reducedAbsentWarning,
  );
  const reducedAbsentState = renderState(reducedAbsentInput);
  assert.equal(reducedAbsentWarning.confirm, "none");
  assert.match(reducedAbsentState.text, /> Slow down: 74\.9/);
  assertControls(reducedAbsentState, "none");
  assertAnnouncement(reducedAbsentState, reducedAbsentWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-reduced"], item: CANDIDATE_IDS },
      reducedAbsentInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );
});

test("exact same item token counts cross the strong warning boundary when freeContext changes", () => {
  const items = makeItems(14790, 14790);

  const strongScore = calculateLoadScore({
    items: toLoadItems(items),
    freeContext: 100000,
  });
  const loweredScore = calculateLoadScore({
    items: toLoadItems(items),
    freeContext: 100080,
  });

  assert.equal(strongScore.display, "75");
  assert.equal(strongScore.level, "strong-warning");
  assert.equal(loweredScore.display, "74.9");
  assert.equal(loweredScore.level, "slow-down");

  const absentWarning = describeScore(strongScore, {
    estimate: false,
    personPresent: false,
  });
  const absentInput = makeInput("req-free-ctx", items, absentWarning);
  const absentState = renderState(absentInput);
  assertControls(absentState, "waiting");
  assertAnnouncement(absentState, absentWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-free-ctx"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      absentInput,
    ),
    { ok: false, message: "Waiting for a person before loading." },
  );

  const returningWarning = describeScore(strongScore, {
    estimate: false,
    personPresent: true,
  });
  const returningInput = makeInput("req-free-ctx", items, returningWarning);
  const returningState = renderState(returningInput);
  assertControls(returningState, "click");
  assertAnnouncement(returningState, returningWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-free-ctx"], item: CANDIDATE_IDS },
      returningInput,
    ),
    { ok: false, message: "Confirm the strong warning before loading." },
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-free-ctx"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      returningInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  const loweredWarning = describeScore(loweredScore, {
    estimate: false,
    personPresent: false,
  });
  const loweredInput = makeInput("req-free-ctx", items, loweredWarning);
  const loweredState = renderState(loweredInput);
  assertControls(loweredState, "none");
  assertAnnouncement(loweredState, loweredWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-free-ctx"], item: CANDIDATE_IDS },
      loweredInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );
});

test("custom strong warning threshold via scoreWithSettings governs presence transitions", () => {
  const customSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60.5,
    multiplier: 5,
  };
  const totalContext = 100000;
  const itemsBelow = makeItems(11888, 11888);
  const itemsHalfUp = makeItems(11890, 11890);
  const itemsAbove = makeItems(11892, 11892);

  // Score = 1 + tokens / 400
  const scoreBelow = scoreWithSettings(
    { items: toLoadItems(itemsBelow), totalContext },
    customSettings,
  );
  const scoreHalfUp = scoreWithSettings(
    { items: toLoadItems(itemsHalfUp), totalContext },
    customSettings,
  );
  const scoreAbove = scoreWithSettings(
    { items: toLoadItems(itemsAbove), totalContext },
    customSettings,
  );

  assert.ok(Math.abs(scoreBelow.rawScore - 60.44) < 1e-12);
  assert.equal(scoreBelow.display, "60.4");
  assert.equal(scoreBelow.level, "slow-down");

  assert.ok(Math.abs(scoreHalfUp.rawScore - 60.45) < 1e-12);
  assert.equal(scoreHalfUp.display, "60.5");
  assert.equal(scoreHalfUp.level, "strong-warning");

  assert.ok(Math.abs(scoreAbove.rawScore - 60.46) < 1e-12);
  assert.equal(scoreAbove.display, "60.5");
  assert.equal(scoreAbove.level, "strong-warning");

  const estimateOptions = {
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
  };
  const expectedNote =
    "Estimate: item sizes are estimated and context size uses your setting.";

  // Above custom threshold with person absent: waits even with earlier click.
  const absentWarning = describeScore(scoreAbove, {
    ...estimateOptions,
    personPresent: false,
  });
  const absentInput = makeInput("req-custom", itemsAbove, absentWarning);
  const absentState = renderState(absentInput);
  assert.equal(absentWarning.confirm, "waiting");
  assert.equal(absentWarning.note, expectedNote);
  assert.match(absentState.text, /!! Strong warning: 60\.5/);
  assert.ok(absentState.text.includes(SLOW_DOWN_MESSAGE));
  assert.ok(absentState.text.includes(expectedNote));
  assertControls(absentState, "waiting");
  assertAnnouncement(absentState, absentWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-custom"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      absentInput,
    ),
    { ok: false, message: "Waiting for a person before loading." },
  );

  // Person returns at the custom strong warning level: explicit click required.
  const returnWarning = describeScore(scoreAbove, {
    ...estimateOptions,
    personPresent: true,
  });
  const returnInput = makeInput("req-custom", itemsAbove, returnWarning);
  const returnState = renderState(returnInput);
  assert.equal(returnWarning.confirm, "click");
  assert.ok(returnState.text.includes(expectedNote));
  assertControls(returnState, "click");
  assertAnnouncement(returnState, returnWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-custom"], item: CANDIDATE_IDS },
      returnInput,
    ),
    { ok: false, message: "Confirm the strong warning before loading." },
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-custom"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      returnInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  // Exact half-up boundary (60.45 -> 60.5) also requires confirmation when present.
  const halfUpWarning = describeScore(scoreHalfUp, {
    ...estimateOptions,
    personPresent: true,
  });
  const halfUpInput = makeInput("req-custom-half", itemsHalfUp, halfUpWarning);
  assertControls(renderState(halfUpInput), "click");
  assert.equal(
    readLoadRequest(
      { request: ["req-custom-half"], item: CANDIDATE_IDS },
      halfUpInput,
    ).ok,
    false,
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-custom-half"], item: CANDIDATE_IDS, confirmed: ["yes"] },
      halfUpInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );

  // Reducing the load below the custom threshold removes the confirmation requirement.
  const belowWarning = describeScore(scoreBelow, {
    ...estimateOptions,
    personPresent: true,
  });
  const belowInput = makeInput("req-custom-below", itemsBelow, belowWarning);
  const belowState = renderState(belowInput);
  assert.equal(belowWarning.confirm, "none");
  assert.match(belowState.text, /> Slow down: 60\.4/);
  assert.ok(belowState.text.includes(expectedNote));
  assertControls(belowState, "none");
  assertAnnouncement(belowState, belowWarning);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-custom-below"], item: CANDIDATE_IDS },
      belowInput,
    ),
    { ok: true, items: CANDIDATE_IDS },
  );
});
