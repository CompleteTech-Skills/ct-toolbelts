import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const TOTAL_WINDOW = 10_000;
const SLOW_DOWN_SENTENCE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_SENTENCE = "Results may suffer with this much loaded.";

const fixedMeasure = () => ({
  phase: "start",
  report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
  userSetting: null,
});

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function findSectionByHeading(view, heading) {
  for (const node of view.body) {
    const h2 = collectElements(node, "h2").find(
      (el) => textContent(el) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function stateFromEvents(events) {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, { events }, fixedMeasure());
}

function expectedWarning(state, personPresent) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  return describeScore(score, {
    estimate: report.estimate,
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
    personPresent,
  });
}

function assertRenderedWarning(view, bodyHtml, warning, step) {
  const warningNode = view.body[0];
  const warningHtml = renderNodes([warningNode]);
  const warningText = textContent(warningNode);
  const escapedSymbol = step.symbol.replaceAll(">", "&gt;");
  const headingLine = `${step.symbol} ${step.label} ${step.score}`;

  // Independent of colour: no inline style or colour names in the warning block.
  assert.doesNotMatch(warningHtml, /\bstyle\s*=/i);
  assert.doesNotMatch(
    warningHtml,
    /\b(red|green|yellow|amber|orange|#[0-9a-f]{3,6})\b/i,
  );
  assert.ok(
    warningText.includes(headingLine),
    `expected warning header "${headingLine}" in "${warningText}"`,
  );
  assert.ok(
    warningHtml.includes(
      `<strong>${escapedSymbol} ${step.label}</strong> ${step.score}`,
    ),
    `expected rendered warning markup for "${headingLine}"`,
  );

  if (step.message !== null) {
    assert.ok(
      warningHtml.includes(step.message),
      `expected rendered message "${step.message}"`,
    );
  }
  for (const outdated of step.forbidden) {
    assert.ok(
      !bodyHtml.includes(outdated),
      `expected outdated text "${outdated}" to be absent`,
    );
  }

  // Estimates remain explicitly labelled in both the warning note and summary.
  assert.ok(warning.note !== null, "expected an estimate note");
  assert.match(warning.note, /^Estimate: /);
  assert.match(warning.note, /item sizes are estimated/);
  assert.ok(
    warningText.includes(warning.note),
    "expected estimate note to be rendered in the warning section",
  );

  const summary = scoreWarningText(warning);
  assert.ok(summary.includes(step.score));
  assert.ok(summary.includes(step.label));
  assert.ok(summary.includes(warning.note));
  if (step.message !== null) {
    assert.ok(summary.includes(step.message));
  }
  for (const outdated of step.forbidden) {
    assert.ok(!summary.includes(outdated));
  }
}

test("single skill crosses strong threshold via expansion, stays warned while retained, and clears when removed", async (t) => {
  const skillName = "deploy-guide";
  const skillId = usageItemId({ kind: "skill", name: skillName });
  const listingEvent = {
    kind: "skill",
    name: skillName,
    event: "loaded",
    text: "s".repeat(400), // 100 tokens -> (1 + 5 * 100 / 10000 * 100) / 2 = 3
  };
  const expandEvent = {
    kind: "skill",
    name: skillName,
    event: "instructions-read",
    text: "i".repeat(12_000), // 3000 tokens -> (1 + 5 * 3000 / 10000 * 100) / 2 = 75.5
    textMode: "current",
  };
  const unloadRetainedEvent = {
    kind: "skill",
    name: skillName,
    event: "unloaded",
  };
  const removeRetainedEvent = {
    kind: "skill",
    name: skillName,
    event: "unloaded",
    text: "",
    textMode: "current",
  };

  const steps = [
    {
      name: "small listing starts at Good",
      events: [listingEvent],
      loadedIds: [skillId],
      stayingIds: [],
      tokens: 100,
      score: "3",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      forbidden: [SLOW_DOWN_SENTENCE, WARNING_SENTENCE, "Strong warning"],
      confirmPresent: "none",
      confirmAbsent: "none",
    },
    {
      name: "full instructions cross into Strong warning through expansion alone",
      events: [listingEvent, expandEvent],
      loadedIds: [skillId],
      stayingIds: [],
      tokens: 3_000,
      score: "75.5",
      level: "strong-warning",
      label: "Strong warning",
      symbol: "!!",
      message: SLOW_DOWN_SENTENCE,
      forbidden: [WARNING_SENTENCE],
      confirmPresent: "click",
      confirmAbsent: "waiting",
    },
    {
      name: "unloading with retained text keeps Strong warning and waiting state",
      events: [listingEvent, expandEvent, unloadRetainedEvent],
      loadedIds: [],
      stayingIds: [skillId],
      tokens: 3_000,
      score: "75.5",
      level: "strong-warning",
      label: "Strong warning",
      symbol: "!!",
      message: SLOW_DOWN_SENTENCE,
      forbidden: [WARNING_SENTENCE],
      confirmPresent: "click",
      confirmAbsent: "waiting",
    },
    {
      name: "removing retained text clears the obsolete warning",
      events: [
        listingEvent,
        expandEvent,
        unloadRetainedEvent,
        removeRetainedEvent,
      ],
      loadedIds: [],
      stayingIds: [],
      tokens: 0,
      score: "0",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      forbidden: [
        SLOW_DOWN_SENTENCE,
        WARNING_SENTENCE,
        "Strong warning",
        "Unloaded, but still counting",
      ],
      confirmPresent: "none",
      confirmAbsent: "none",
    },
  ];

  for (const step of steps) {
    await t.test(step.name, async () => {
      const state = stateFromEvents(step.events);
      const snapshot = buildLoadedSnapshot(state, { personPresent: true });
      const absentSnapshot = buildLoadedSnapshot(state, {
        personPresent: false,
      });

      assert.deepEqual(snapshot.warning, expectedWarning(state, true));
      assert.deepEqual(absentSnapshot.warning, expectedWarning(state, false));
      assert.equal(snapshot.warning.score, step.score);
      assert.equal(snapshot.warning.level, step.level);
      assert.equal(snapshot.warning.label, step.label);
      assert.equal(snapshot.warning.symbol, step.symbol);
      assert.equal(snapshot.warning.message, step.message);
      assert.equal(snapshot.warning.confirm, step.confirmPresent);
      assert.equal(absentSnapshot.warning.confirm, step.confirmAbsent);

      if (step.confirmPresent === "click") {
        assert.equal(mayLoad(snapshot.warning, false), false);
        assert.equal(mayLoad(snapshot.warning, true), true);
        assert.equal(mayLoad(absentSnapshot.warning, false), false);
        assert.equal(mayLoad(absentSnapshot.warning, true), false);
      } else {
        assert.equal(mayLoad(snapshot.warning, false), true);
        assert.equal(mayLoad(absentSnapshot.warning, false), true);
      }

      assert.deepEqual(
        snapshot.loaded.map((row) => row.id),
        step.loadedIds,
      );
      assert.deepEqual(
        snapshot.staying.map((row) => row.id),
        step.stayingIds,
      );
      if (step.loadedIds.length === 1) {
        assert.equal(snapshot.loaded[0].tokens, step.tokens);
      }
      if (step.stayingIds.length === 1) {
        assert.equal(snapshot.staying[0].tokens, step.tokens);
      }

      const view = loadedItemsView(snapshot);
      const rendered = renderUpdate(view);
      const bodyHtml = renderNodes(view.body);
      assert.equal(rendered.main, bodyHtml);
      assert.equal(rendered.title, "Loaded items");

      assertRenderedWarning(view, bodyHtml, snapshot.warning, step);

      if (step.loadedIds.length === 1) {
        assert.match(
          bodyHtml,
          new RegExp(`about ${step.tokens} tokens \\(estimate\\)`),
        );
      }

      const stayingSection = findSectionByHeading(
        view,
        "Unloaded, but still counting",
      );
      if (step.stayingIds.length > 0) {
        assert.ok(stayingSection, "expected retained items section");
        const stayingText = textContent(stayingSection);
        assert.match(stayingText, /deploy-guide/);
        assert.match(
          stayingText,
          new RegExp(`about ${step.tokens} tokens \\(estimate\\)`),
        );
        assert.deepEqual(collectElements(stayingSection, "button"), []);
      } else {
        assert.equal(stayingSection, undefined);
      }
    });
  }

  // Confirm createUsageUnloadDeps reports the retained warning and its clearance.
  const retainedDeps = createUsageUnloadDeps({
    readState: () => stateFromEvents(steps[2].events),
    unload: async () => ({ ok: true }),
    personPresent: false,
  });
  const retainedRead = await retainedDeps.read();
  assert.equal(retainedRead.warning.score, "75.5");
  assert.equal(retainedRead.warning.level, "strong-warning");
  assert.equal(retainedRead.warning.confirm, "waiting");

  const clearedDeps = createUsageUnloadDeps({
    readState: () => stateFromEvents(steps[3].events),
    unload: async () => ({ ok: true }),
    personPresent: false,
  });
  const clearedRead = await clearedDeps.read();
  assert.equal(clearedRead.warning.score, "0");
  assert.equal(clearedRead.warning.level, "good");
  assert.equal(clearedRead.warning.confirm, "none");
  assert.equal(clearedRead.staying.length, 0);
});

test("additive skill expansion crosses the rounded 75 boundary without changing item count", () => {
  const skillName = "boundary-skill";
  const listingEvent = {
    kind: "skill",
    name: skillName,
    event: "loaded",
    text: "l".repeat(400), // 100 tokens
  };
  const nearThresholdEvent = {
    kind: "skill",
    name: skillName,
    event: "instructions-read",
    text: "b".repeat(11_508), // +2877 -> 2977 tokens -> 74.925 -> "74.9"
  };
  const crossThresholdEvent = {
    kind: "skill",
    name: skillName,
    event: "instructions-read",
    text: "eeee", // +1 -> 2978 tokens -> 74.95 -> "75"
  };

  const justBelowState = stateFromEvents([listingEvent, nearThresholdEvent]);
  const justBelow = buildLoadedSnapshot(justBelowState, {
    personPresent: true,
  });
  assert.equal(justBelow.loaded.length, 1);
  assert.equal(justBelow.loaded[0].tokens, 2_977);
  assert.equal(justBelow.warning.score, "74.9");
  assert.equal(justBelow.warning.level, "slow-down");
  assert.equal(justBelow.warning.label, "Slow down");
  assert.equal(justBelow.warning.symbol, ">");
  assert.equal(justBelow.warning.message, SLOW_DOWN_SENTENCE);
  assert.equal(justBelow.warning.confirm, "none");
  assert.match(justBelow.warning.note ?? "", /^Estimate: /);

  const crossedState = stateFromEvents([
    listingEvent,
    nearThresholdEvent,
    crossThresholdEvent,
  ]);
  const crossedPresent = buildLoadedSnapshot(crossedState, {
    personPresent: true,
  });
  const crossedAbsent = buildLoadedSnapshot(crossedState, {
    personPresent: false,
  });
  assert.equal(crossedPresent.loaded.length, 1);
  assert.equal(crossedPresent.loaded[0].tokens, 2_978);
  assert.equal(crossedPresent.warning.score, "75");
  assert.equal(crossedPresent.warning.level, "strong-warning");
  assert.equal(crossedPresent.warning.label, "Strong warning");
  assert.equal(crossedPresent.warning.symbol, "!!");
  assert.equal(crossedPresent.warning.message, SLOW_DOWN_SENTENCE);
  assert.equal(crossedPresent.warning.confirm, "click");
  assert.equal(crossedAbsent.warning.confirm, "waiting");
  assert.match(crossedPresent.warning.note ?? "", /^Estimate: /);

  const crossedView = loadedItemsView(crossedPresent);
  const crossedHtml = renderNodes(crossedView.body);
  assertRenderedWarning(crossedView, crossedHtml, crossedPresent.warning, {
    score: "75",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_SENTENCE,
    forbidden: [WARNING_SENTENCE],
  });
});
