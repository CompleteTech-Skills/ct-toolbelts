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

test("downward warning transitions through partial unloads with an unchanged retained unload", async (t) => {
  const heavyToolId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "heavy",
  });
  const mediumToolId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "medium",
  });
  const retainedSkillId = usageItemId({
    kind: "skill",
    name: "retained-guide",
  });
  const lightToolId = usageItemId({
    kind: "tool",
    serverId: "server-c",
    name: "light",
  });

  const initialEvents = [
    {
      kind: "tool",
      serverId: "server-a",
      name: "heavy",
      event: "loaded",
      text: "a".repeat(4_800), // 1200 tokens
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "medium",
      event: "loaded",
      text: "b".repeat(4_000), // 1000 tokens
    },
    {
      kind: "skill",
      name: "retained-guide",
      event: "loaded",
      text: "r".repeat(2_400), // 600 tokens
    },
    {
      kind: "tool",
      serverId: "server-c",
      name: "light",
      event: "loaded",
      text: "c".repeat(1_600), // 400 tokens
    },
  ];

  const steps = [
    {
      name: "initial strong warning",
      events: initialEvents,
      loadedIds: [heavyToolId, mediumToolId, retainedSkillId, lightToolId],
      stayingIds: [],
      score: "82",
      level: "strong-warning",
      label: "Strong warning",
      symbol: "!!",
      message: SLOW_DOWN_SENTENCE,
      forbidden: [WARNING_SENTENCE],
      confirmPresent: "click",
      confirmAbsent: "waiting",
    },
    {
      name: "after unloading heavy tool into slow down",
      events: [
        ...initialEvents,
        {
          kind: "tool",
          serverId: "server-a",
          name: "heavy",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ],
      loadedIds: [mediumToolId, retainedSkillId, lightToolId],
      stayingIds: [],
      score: "51.5",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
      message: SLOW_DOWN_SENTENCE,
      forbidden: [WARNING_SENTENCE],
      confirmPresent: "none",
      confirmAbsent: "none",
    },
    {
      name: "after unloading retained skill keeps score and warning unchanged",
      events: [
        ...initialEvents,
        {
          kind: "tool",
          serverId: "server-a",
          name: "heavy",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
        {
          kind: "skill",
          name: "retained-guide",
          event: "unloaded",
        },
      ],
      loadedIds: [mediumToolId, lightToolId],
      stayingIds: [retainedSkillId],
      score: "51.5",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
      message: SLOW_DOWN_SENTENCE,
      forbidden: [WARNING_SENTENCE],
      confirmPresent: "none",
      confirmAbsent: "none",
    },
    {
      name: "after unloading medium tool into warning",
      events: [
        ...initialEvents,
        {
          kind: "tool",
          serverId: "server-a",
          name: "heavy",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
        {
          kind: "skill",
          name: "retained-guide",
          event: "unloaded",
        },
        {
          kind: "tool",
          serverId: "server-b",
          name: "medium",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ],
      loadedIds: [lightToolId],
      stayingIds: [retainedSkillId],
      score: "26",
      level: "warning",
      label: "Warning",
      symbol: "!",
      message: WARNING_SENTENCE,
      forbidden: [SLOW_DOWN_SENTENCE],
      confirmPresent: "none",
      confirmAbsent: "none",
    },
    {
      name: "after unloading light tool into good",
      events: [
        ...initialEvents,
        {
          kind: "tool",
          serverId: "server-a",
          name: "heavy",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
        {
          kind: "skill",
          name: "retained-guide",
          event: "unloaded",
        },
        {
          kind: "tool",
          serverId: "server-b",
          name: "medium",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
        {
          kind: "tool",
          serverId: "server-c",
          name: "light",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ],
      loadedIds: [],
      stayingIds: [retainedSkillId],
      score: "15.5",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      forbidden: [SLOW_DOWN_SENTENCE, WARNING_SENTENCE],
      confirmPresent: "none",
      confirmAbsent: "none",
    },
  ];

  // Verify each transition via buildLoadedSnapshot, describeScore, and loadedItemsView.
  for (const step of steps) {
    await t.test(step.name, async () => {
      const state = stateFromEvents(step.events);
      const snapshot = buildLoadedSnapshot(state, { personPresent: true });
      const absentSnapshot = buildLoadedSnapshot(state, {
        personPresent: false,
      });

      const expectedPresent = expectedWarning(state, true);
      const expectedAbsent = expectedWarning(state, false);
      assert.deepEqual(snapshot.warning, expectedPresent);
      assert.deepEqual(absentSnapshot.warning, expectedAbsent);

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
        assert.equal(mayLoad(absentSnapshot.warning, true), false);
        assert.equal(mayLoad(absentSnapshot.warning, false), false);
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

      // Render through the real loaded items view and inspect rendered text.
      const view = loadedItemsView(snapshot);
      const rendered = renderUpdate(view);
      const bodyHtml = renderNodes(view.body);
      assert.equal(rendered.main, bodyHtml);
      assert.equal(rendered.title, "Loaded items");

      const escapedSymbol = step.symbol.replaceAll(">", "&gt;");
      const headingLine = `${step.symbol} ${step.label} ${step.score}`;
      assert.ok(
        textContent(view.body[0]).includes(headingLine),
        `expected warning header "${headingLine}" in "${textContent(view.body[0])}"`,
      );
      assert.ok(
        bodyHtml.includes(
          `<strong>${escapedSymbol} ${step.label}</strong> ${step.score}`,
        ),
        `expected rendered warning markup for "${headingLine}"`,
      );

      if (step.message !== null) {
        assert.ok(
          bodyHtml.includes(step.message),
          `expected rendered message "${step.message}"`,
        );
      }

      for (const outdated of step.forbidden) {
        assert.ok(
          !bodyHtml.includes(outdated),
          `expected outdated message "${outdated}" to be absent`,
        );
      }

      const warningSummary = scoreWarningText(snapshot.warning);
      assert.ok(warningSummary.includes(step.score));
      assert.ok(warningSummary.includes(step.label));
      if (step.message !== null) {
        assert.ok(warningSummary.includes(step.message));
      }
      for (const outdated of step.forbidden) {
        assert.ok(!warningSummary.includes(outdated));
      }

      const stayingSection = findSectionByHeading(
        view,
        "Unloaded, but still counting",
      );
      if (step.stayingIds.length > 0) {
        assert.ok(stayingSection, "expected retained items section");
        assert.match(textContent(stayingSection), /retained-guide/);
        assert.deepEqual(collectElements(stayingSection, "button"), []);
      } else {
        assert.equal(stayingSection, undefined);
      }
    });
  }

  // Also confirm createUsageUnloadDeps reads the same snapshot using a no-op unload.
  const noOpDeps = createUsageUnloadDeps({
    readState: () => stateFromEvents(steps[2].events),
    unload: async () => ({ ok: true }),
    personPresent: true,
  });
  const readSnapshot = await noOpDeps.read();
  assert.equal(readSnapshot.warning.score, "51.5");
  assert.equal(readSnapshot.warning.level, "slow-down");
  assert.equal(readSnapshot.warning.symbol, ">");
  assert.equal(readSnapshot.warning.confirm, "none");
  assert.deepEqual(await noOpDeps.unload(retainedSkillId), { ok: true });
});
