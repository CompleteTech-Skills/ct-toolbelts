import assert from "node:assert/strict";
import test from "node:test";
import { createLoadedItemsUnloadHistory } from "../packages/picker/src/loaded-items-unload-history.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });

function snapshot(loaded, staying, score) {
  return {
    loaded,
    staying,
    warning: {
      score,
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
      confirm: "none",
    },
  };
}

function nodeText(node) {
  return typeof node === "string" ? node : node.children.map(nodeText).join("");
}

function historyText(view) {
  const section = view.body.find(
    (node) =>
      typeof node === "object" &&
      node.children?.some(
        (child) =>
          child?.tag === "h2" && child.children?.join("") === "This session",
      ),
  );
  assert.ok(section, "rendered view includes session history");
  return nodeText(section);
}

test("a reused item ID records each removed size across a failed refresh", async () => {
  const id = "skill:shared/reused";
  const reusedAt100 = row(id, "shared", 100);
  const reusedAt250 = row(id, "shared", 250);
  const namesake = row("skill:other/shared", "shared", 40);
  const retained = row("skill:retained", "retained", 70);
  let current = snapshot([namesake, reusedAt100], [retained], "31");
  let failNextRead = false;
  const unloads = [];
  const history = createLoadedItemsUnloadHistory({
    async read() {
      if (failNextRead) {
        failNextRead = false;
        throw new Error("refresh unavailable");
      }
      return current;
    },
    async unload(itemId) {
      unloads.push(itemId);
      if (unloads.length === 1) {
        current = snapshot([namesake], [retained], "21");
        failNextRead = true;
      } else {
        current = snapshot([namesake], [retained], "16");
      }
      return { ok: true };
    },
  });

  const failed = await history.handle({ item: [id] });
  const failedHtml = renderNodes(failed.body);
  assert.match(failedHtml, /Last known score \(before pending unload\): 31/);
  assert.match(
    failedHtml,
    /skill: shared \(item skill:shared\/reused, about 100 tokens\)/,
  );
  assert.match(failedHtml, /Last known loaded items/);
  assert.match(
    failedHtml,
    /skill: shared \(item skill:other\/shared, about 40 tokens\)/,
  );
  assert.doesNotMatch(failedHtml, /Currently loaded/);
  assert.match(failedHtml, /Last known text still counts in context/);
  assert.match(
    failedHtml,
    /skill: retained \(item skill:retained, about 70 tokens\)/,
  );
  assert.equal(unloads.length, 1);

  const confirmed = await history.handle({ action: ["refresh-loaded-items"] });
  assert.match(historyText(confirmed), /Successfully unloaded/);
  assert.match(historyText(confirmed), /about 100 tokens/);
  assert.match(historyText(confirmed), /Displayed score: 21/);
  assert.match(renderNodes(confirmed.body), /Currently loaded/);
  assert.match(renderNodes(confirmed.body), /shared — about 40 tokens/);

  current = snapshot([namesake, reusedAt250], [retained], "36");
  const reloaded = await history.handle({ action: ["refresh-loaded-items"] });
  const reloadedHtml = renderNodes(reloaded.body);
  assert.match(reloadedHtml, /Displayed score: 36/);
  assert.match(
    reloadedHtml,
    /Currently loaded[\s\S]*item skill:shared\/reused, about 250 tokens/,
  );
  assert.match(
    reloadedHtml,
    /Currently loaded[\s\S]*item skill:other\/shared, about 40 tokens/,
  );
  assert.match(
    reloadedHtml,
    /Text still counts in context[\s\S]*item skill:retained, about 70 tokens/,
  );
  assert.deepEqual(
    [
      ...reloadedHtml.matchAll(
        /<li><span>(skill: shared — about \d+ tokens \(estimate\))<\/span>/g,
      ),
    ].map((match) => match[1]),
    [
      "skill: shared — about 250 tokens (estimate)",
      "skill: shared — about 40 tokens (estimate)",
    ],
  );

  const secondRemoval = await history.handle({ item: [id] });
  const finalHtml = renderNodes(secondRemoval.body);
  assert.match(finalHtml, /Successfully unloaded[\s\S]*about 250 tokens/);
  assert.doesNotMatch(historyText(secondRemoval), /about 100 tokens/);
  assert.match(finalHtml, /Displayed score: 16/);
  assert.match(
    finalHtml,
    /Currently loaded[\s\S]*item skill:other\/shared, about 40 tokens/,
  );
  assert.match(
    finalHtml,
    /Text still counts in context[\s\S]*item skill:retained, about 70 tokens/,
  );
  assert.deepEqual(unloads, [id, id]);
});
