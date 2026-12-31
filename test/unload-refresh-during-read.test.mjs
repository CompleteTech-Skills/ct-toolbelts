import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const TOTAL_WINDOW = 10_000;
const MEASURE = {
  phase: "start",
  report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
  userSetting: null,
};

const TARGET_ID = usageItemId({
  kind: "tool",
  serverId: "alpha",
  name: "helper",
});
const EXPAND_SKILL_ID = usageItemId({ kind: "skill", name: "writer" });
const HIDDEN_TOOL_ID = usageItemId({
  kind: "tool",
  serverId: "beta",
  name: "lookup",
});
const NOTES_SKILL_ID = usageItemId({ kind: "skill", name: "notes" });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
      (element) => textContent(element) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function loadedActionIds(section) {
  return collectElements(section, "form").map((form) => {
    const hidden = collectElements(form, "input").find(
      (input) => input.attrs.name === "item",
    );
    return hidden?.attrs.value;
  });
}

function stateFromEvents(events) {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, { events }, MEASURE);
}

const INITIAL_EVENTS = [
  {
    kind: "tool",
    serverId: "alpha",
    name: "helper",
    event: "loaded",
    text: "t".repeat(2_000),
  },
  {
    kind: "skill",
    name: "writer",
    event: "loaded",
    text: "w".repeat(800),
  },
  {
    kind: "tool",
    serverId: "beta",
    name: "lookup",
    event: "loaded",
    codeMode: true,
  },
  {
    kind: "skill",
    name: "notes",
    event: "loaded",
    text: "n".repeat(400),
  },
];

const CONCURRENT_VISIBILITY_EVENTS = [
  {
    kind: "skill",
    name: "writer",
    event: "instructions-read",
    text: "x".repeat(2_800),
  },
  {
    kind: "tool",
    serverId: "beta",
    name: "lookup",
    event: "definition-shown",
    text: "d".repeat(2_400),
  },
];

const SCENARIOS = [
  {
    name: "successful unload removes target while skill expands and hidden tool is revealed",
    unloadOutcome: { kind: "resolve", value: { ok: true } },
    extraEvents: [
      {
        kind: "tool",
        serverId: "alpha",
        name: "helper",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
    ],
    expectedLoadedIds: [EXPAND_SKILL_ID, HIDDEN_TOOL_ID, NOTES_SKILL_ID],
    expectedLoadedButtons: [
      "Unload writer",
      "Unload beta/lookup",
      "Unload notes",
    ],
    expectedStayingIds: [],
    expectedTokens: 1_600,
    expectedItemCount: 3,
    expectedScoreDisplay: "41.5",
    expectedAnnouncementPrefix: "alpha/helper unloaded.",
  },
  {
    name: "successful unload retains target in context while skill expands and hidden tool is revealed",
    unloadOutcome: { kind: "resolve", value: { ok: true } },
    extraEvents: [
      {
        kind: "tool",
        serverId: "alpha",
        name: "helper",
        event: "unloaded",
      },
    ],
    expectedLoadedIds: [EXPAND_SKILL_ID, HIDDEN_TOOL_ID, NOTES_SKILL_ID],
    expectedLoadedButtons: [
      "Unload writer",
      "Unload beta/lookup",
      "Unload notes",
    ],
    expectedStayingIds: [TARGET_ID],
    expectedTokens: 2_100,
    expectedItemCount: 4,
    expectedScoreDisplay: "54.5",
    expectedAnnouncementPrefix: "alpha/helper unloaded.",
  },
  {
    name: "unsuccessful unload leaves target unchanged while skill expands and hidden tool is revealed",
    unloadOutcome: {
      kind: "resolve",
      value: { ok: false, message: "Still busy." },
    },
    extraEvents: [],
    expectedLoadedIds: [
      EXPAND_SKILL_ID,
      HIDDEN_TOOL_ID,
      TARGET_ID,
      NOTES_SKILL_ID,
    ],
    expectedLoadedButtons: [
      "Unload writer",
      "Unload beta/lookup",
      "Unload alpha/helper",
      "Unload notes",
    ],
    expectedStayingIds: [],
    expectedTokens: 2_100,
    expectedItemCount: 4,
    expectedScoreDisplay: "54.5",
    expectedAnnouncementPrefix: "alpha/helper was not unloaded. Still busy.",
  },
  {
    name: "rejected unload leaves target unchanged while skill expands and hidden tool is revealed",
    unloadOutcome: { kind: "reject", error: new Error("channel closed") },
    extraEvents: [],
    expectedLoadedIds: [
      EXPAND_SKILL_ID,
      HIDDEN_TOOL_ID,
      TARGET_ID,
      NOTES_SKILL_ID,
    ],
    expectedLoadedButtons: [
      "Unload writer",
      "Unload beta/lookup",
      "Unload alpha/helper",
      "Unload notes",
    ],
    expectedStayingIds: [],
    expectedTokens: 2_100,
    expectedItemCount: 4,
    expectedScoreDisplay: "54.5",
    expectedAnnouncementPrefix:
      "alpha/helper: the unload request failed, so its outcome could not be confirmed.",
  },
];

for (const scenario of SCENARIOS) {
  test(scenario.name, async () => {
    const initialState = stateFromEvents(INITIAL_EVENTS);
    const initialSnapshot = buildLoadedSnapshot(initialState);
    assert.deepEqual(
      initialSnapshot.loaded.map((row) => row.id),
      [TARGET_ID, EXPAND_SKILL_ID, NOTES_SKILL_ID, HIDDEN_TOOL_ID],
    );
    assert.equal(initialSnapshot.warning.score, "21.5");

    const refreshedState = stateFromEvents([
      ...INITIAL_EVENTS,
      ...CONCURRENT_VISIBILITY_EVENTS,
      ...scenario.extraEvents,
    ]);

    const unloadStarted = deferred();
    const pendingUnload = deferred();
    const refreshReadStarted = deferred();
    const pendingRefreshRead = deferred();
    const unloadCalls = [];
    let readCount = 0;

    const deps = createUsageUnloadDeps({
      readState() {
        readCount += 1;
        if (readCount === 1) {
          return initialState;
        }
        if (readCount === 2) {
          refreshReadStarted.resolve();
          return pendingRefreshRead.promise;
        }
        throw new Error(`Unexpected read #${readCount}`);
      },
      unload(id) {
        unloadCalls.push(id);
        unloadStarted.resolve(id);
        return pendingUnload.promise;
      },
    });

    const viewPromise = handleUnload({ item: [TARGET_ID] }, deps);

    // Wait until the unload request has started while the first read is done.
    assert.equal(await unloadStarted.promise, TARGET_ID);
    assert.equal(readCount, 1);

    // Finish the unload request, then supply the refreshed observation snapshot
    // only after the second read has been requested.
    if (scenario.unloadOutcome.kind === "resolve") {
      pendingUnload.resolve(scenario.unloadOutcome.value);
    } else {
      pendingUnload.reject(scenario.unloadOutcome.error);
    }

    await refreshReadStarted.promise;
    assert.equal(readCount, 2);
    pendingRefreshRead.resolve(refreshedState);

    const view = await viewPromise;
    const html = renderNodes(view.body);
    const finalReport = getScoreInput(refreshedState);
    const { multiplier: _ignoredMultiplier, ...loadInput } = finalReport.input;
    const exactScore = scoreWithSettings(loadInput, DEFAULT_SCORE_SETTINGS);
    const expectedSnapshot = buildLoadedSnapshot(refreshedState);

    assert.deepEqual(unloadCalls, [TARGET_ID]);
    assert.equal(readCount, 2);

    // Exact score from final accounting inputs matches snapshot and rendered view.
    assert.equal(exactScore.itemCount, scenario.expectedItemCount);
    assert.equal(exactScore.tokensUsed, scenario.expectedTokens);
    assert.equal(exactScore.display, scenario.expectedScoreDisplay);
    assert.equal(expectedSnapshot.warning.score, exactScore.display);
    assert.ok(html.includes(exactScore.display));
    assert.ok(html.includes(expectedSnapshot.warning.label));
    if (expectedSnapshot.warning.message !== null) {
      assert.ok(html.includes(expectedSnapshot.warning.message));
    }

    // Loaded rows are ordered largest-first with exact remaining action IDs.
    const loadedSection = findSectionByHeading(view, "Loaded items");
    assert.ok(loadedSection);
    assert.deepEqual(
      expectedSnapshot.loaded.map((row) => row.id),
      scenario.expectedLoadedIds,
    );
    assert.deepEqual(
      loadedActionIds(loadedSection),
      scenario.expectedLoadedIds,
    );
    assert.deepEqual(
      collectElements(loadedSection, "button").map(textContent),
      scenario.expectedLoadedButtons,
    );

    const loadedTokens = expectedSnapshot.loaded.map((row) => row.tokens);
    for (let i = 1; i < loadedTokens.length; i += 1) {
      assert.ok(
        loadedTokens[i - 1] >= loadedTokens[i],
        `expected largest-first order at index ${i}: ${loadedTokens.join(", ")}`,
      );
    }

    // Staying section and announcement match whether target stayed in context.
    assert.deepEqual(
      expectedSnapshot.staying.map((row) => row.id),
      scenario.expectedStayingIds,
    );
    const stayingSection = findSectionByHeading(
      view,
      "Unloaded, but still counting",
    );
    assert.ok(
      view.announcement?.startsWith(scenario.expectedAnnouncementPrefix),
    );

    if (scenario.expectedStayingIds.length > 0) {
      assert.ok(stayingSection);
      assert.deepEqual(collectElements(stayingSection, "button"), []);
      assert.match(textContent(stayingSection), /alpha\/helper/);
      assert.match(
        textContent(stayingSection),
        /about 500 tokens \(estimate\)/,
      );
      assert.match(view.announcement ?? "", new RegExp(exactScore.display));
      assert.match(view.announcement ?? "", /Still counting: alpha\/helper\./);
    } else {
      assert.equal(stayingSection, undefined);
      assert.doesNotMatch(view.announcement ?? "", /Still counting:/);
      if (
        scenario.unloadOutcome.kind === "resolve" &&
        scenario.unloadOutcome.value.ok
      ) {
        assert.match(view.announcement ?? "", new RegExp(exactScore.display));
      }
    }
  });
}
