import test from "node:test";
import assert from "node:assert/strict";
import {
  loadPinnedBelts,
  pinnedInstructions,
} from "../packages/server/src/pinned-load.ts";

const crowdedPins = [
  "初めての長いベルト名",
  "重复的超长腰带名称",
  "unavailable-belt-with-a-long-name",
  "répétition-d’un-nom-de-ceinture-très-long",
  "重复的超长腰带名称",
];

const crowdedItems = [
  { kind: "skill", name: "翻訳された非常に長いスキル名", shown: "ignored" },
  { kind: "skill", name: "翻訳された非常に長いスキル名", shown: "ignored" },
  {
    kind: "tool",
    server: "сервер-инструментов",
    name: "非常に長いツール名",
    shown: "ignored",
  },
  { kind: "skill", name: "名前の長い技能と説明", shown: "ignored" },
];

async function start(belts, available) {
  const calls = [];
  const result = await loadPinnedBelts({
    belts,
    async load(belt, options) {
      calls.push({ belt, cause: options.cause });
      if (belt === "unavailable-belt-with-a-long-name") {
        return { status: "waiting", message: "approval is pending" };
      }
      return {
        status: "loaded",
        items: available(belt),
      };
    },
  });
  return { calls, result };
}

function assertOneLineWithinBudget(text) {
  assert.ok(
    text.length <= 250,
    `instruction length ${text.length} exceeds 250`,
  );
  assert.doesNotMatch(text, /[\r\n]/);
}

test("pinned instructions recover useful detail after a crowded startup", async () => {
  const base = "Use the available tools carefully.";

  const crowded = await start(crowdedPins, (belt) =>
    belt === "初めての長いベルト名" ||
    belt === "répétition-d’un-nom-de-ceinture-très-long"
      ? crowdedItems
      : [
          { kind: "skill", name: "同じ項目", shown: "ignored" },
          { kind: "skill", name: "同じ項目", shown: "ignored" },
        ],
  );
  const crowdedText = pinnedInstructions(base, crowded.result);
  assertOneLineWithinBudget(crowdedText);
  assert.deepEqual(
    crowded.result.notLoaded.map(({ belt, status }) => [belt, status]),
    [["unavailable-belt-with-a-long-name", "waiting"]],
  );
  assert.equal(
    crowded.calls.filter(({ belt }) => belt === "重复的超长腰带名称").length,
    1,
  );

  const quiet = await start(["single-short-pin"], () => [
    { kind: "skill", name: "quick-note", shown: "ignored" },
  ]);
  const quietText = pinnedInstructions(base, quiet.result);
  assertOneLineWithinBudget(quietText);
  assert.match(quietText, /Already loaded: quick-note/);
  assert.doesNotMatch(quietText, /an item|more|初めて|重复|répétition/);

  const empty = await start([], () => {
    assert.fail("the loader must not run for an empty startup");
  });
  const emptyText = pinnedInstructions(base, empty.result);
  assertOneLineWithinBudget(emptyText);
  assert.equal(emptyText, base);
  assert.deepEqual(empty.calls, []);
});
