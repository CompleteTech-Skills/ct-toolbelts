import test from "node:test";
import assert from "node:assert/strict";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const targetId = "skill:alpha";
const namesakeId = "tool:server-a:alpha";
const independentId = "skill:independent";

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });

const snapshot = (loaded, staying, score, level, label, symbol, message) => ({
  loaded,
  staying,
  warning: {
    score,
    level,
    label,
    symbol,
    message,
    note: null,
    confirm: "none",
  },
});

test("failed unload keeps its target actionable as independent shrink lowers the warning", async () => {
  const before = snapshot(
    [
      row(targetId, "skill", "Alpha", 900),
      row(namesakeId, "tool", "Alpha", 600),
      row(independentId, "skill", "Independent", 1_200),
    ],
    [],
    "31",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );
  const afterFailure = snapshot(
    [
      row(targetId, "skill", "Alpha", 900),
      row(namesakeId, "tool", "Alpha", 600),
      row(independentId, "skill", "Independent", 100),
    ],
    [],
    "24",
    "good",
    "Good",
    "+",
    null,
  );
  const afterRetry = snapshot(
    [
      row(namesakeId, "tool", "Alpha", 600),
      row(independentId, "skill", "Independent", 100),
    ],
    [row(targetId, "skill", "Alpha", 900)],
    "18",
    "good",
    "Good",
    "+",
    null,
  );

  let reads = 0;
  const callbackIds = [];
  const deps = {
    async read() {
      reads += 1;
      if (reads === 1) return before;
      if (reads === 2) return afterFailure;
      if (reads === 3) return afterFailure;
      if (reads === 4) return afterRetry;
      assert.fail(`unexpected read ${reads}`);
    },
    async unload(id) {
      callbackIds.push(id);
      return callbackIds.length === 1
        ? { ok: false, message: "Still in use." }
        : { ok: true };
    },
  };

  const failed = await handleUnload({ item: [targetId] }, deps);
  const failedHtml = renderNodes(failed.body);
  assert.match(failed.announcement, /Alpha was not unloaded\. Still in use\./);
  assert.match(failedHtml, /Good<\/strong> 24/);
  assert.doesNotMatch(failedHtml, /Results may suffer/);
  assert.ok(
    failedHtml.indexOf("tool: Alpha — about 600 tokens") <
      failedHtml.indexOf("skill: Independent — about 100 tokens"),
  );
  assert.ok(
    failedHtml.indexOf("skill: Alpha — about 900 tokens") <
      failedHtml.indexOf("tool: Alpha — about 600 tokens"),
  );
  assert.match(failedHtml, /name="item" value="skill:alpha"/);
  assert.match(failedHtml, /Unload skill Alpha/);
  assert.match(failedHtml, /Unload tool Alpha/);
  assert.deepEqual(callbackIds, [targetId]);

  const retried = await handleUnload({ item: [targetId] }, deps);
  const retriedHtml = renderNodes(retried.body);
  assert.match(retried.announcement, /Alpha unloaded\./);
  assert.match(retriedHtml, /Good<\/strong> 18/);
  assert.ok(
    retriedHtml.indexOf("tool: Alpha — about 600 tokens") <
      retriedHtml.indexOf("skill: Independent — about 100 tokens"),
  );
  assert.match(retriedHtml, /Unloaded, but still counting/);
  assert.match(retriedHtml, /skill: Alpha — about 900 tokens/);
  assert.match(retriedHtml, /name="item" value="tool:server-a:alpha"/);
  assert.doesNotMatch(retriedHtml, /name="item" value="skill:alpha"/);
  assert.deepEqual(callbackIds, [targetId, targetId]);
  assert.equal(reads, 4);
});
