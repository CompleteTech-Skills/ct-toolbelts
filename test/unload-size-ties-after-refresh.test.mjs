import test from "node:test";
import assert from "node:assert/strict";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  showUnloadSizeTiesAfterRefresh,
  unloadSizeTiesAfterRefresh,
} from "../packages/picker/src/unload-size-ties-after-refresh.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

function formTargets(view) {
  const found = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const values = Object.fromEntries(
        node.children
          .filter((child) => typeof child !== "string" && child.tag === "input")
          .map((child) => [child.attrs.name, child.attrs.value]),
      );
      if (values.action === "unload") found.push(values.item);
    }
    node.children.forEach(visit);
  };
  view.body.forEach(visit);
  return found;
}

for (const refused of [false, true]) {
  test(`refreshed ties show current skill and tool identities after ${refused ? "a refused" : "a successful"} unload`, async () => {
    const target = {
      id: "skill:same",
      kind: "skill",
      name: "same",
      tokens: 500,
    };
    const initial = {
      loaded: [
        target,
        { id: "tool:peer", kind: "tool", name: "peer", tokens: 500 },
      ],
      staying: [],
      warning: warning("30"),
    };
    const refreshed = {
      loaded: [
        ...(refused ? [{ ...target, tokens: 700 }] : []),
        { id: "tool:same", kind: "tool", name: "same", tokens: 700 },
        { id: "skill:new", kind: "skill", name: "new", tokens: 700 },
      ],
      staying: [
        { id: "skill:retained", kind: "skill", name: "same", tokens: 700 },
      ],
      warning: warning(refused ? "34" : "24"),
    };
    let reads = 0;
    const unloadCalls = [];
    const deps = {
      async read() {
        reads += 1;
        return reads === 1 ? initial : refreshed;
      },
      async unload(id) {
        unloadCalls.push(id);
        return refused ? { ok: false, message: "Still busy." } : { ok: true };
      },
    };

    const refreshedView = await handleUnload({ item: [target.id] }, deps);
    const view = showUnloadSizeTiesAfterRefresh(refreshedView, refreshed);
    const html = renderNodes(view.body);
    assert.match(html, new RegExp(refreshed.warning.score));
    assert.match(html, /Items tied at about 700 tokens/);
    assert.match(html, /still in context/);
    assert.deepEqual(
      formTargets(view),
      refused
        ? ["skill:new", target.id, "tool:same"]
        : ["skill:new", "tool:same"],
    );
    assert.deepEqual(unloadCalls, [target.id]);

    const ties = unloadSizeTiesAfterRefresh(refreshed);
    assert.equal(ties.length, 1);
    assert.equal(ties[0].tokens, 700);
    assert.deepEqual(
      ties[0].members.map(({ id, status }) => [id, status]),
      [
        ["skill:new", "removable"],
        ["skill:retained", "still in context"],
        ...(refused ? [[target.id, "removable"]] : []),
        ["tool:same", "removable"],
      ],
    );
    assert.deepEqual(
      unloadCalls,
      [target.id],
      "summarizing ties issues no unload request",
    );
    assert.equal(
      reads,
      2,
      "tie summary uses the refreshed result without another read",
    );
  });
}

test("a refreshed split drops the old tie without restoring a row position", () => {
  const prior = {
    loaded: [
      { id: "skill:first", kind: "skill", name: "first", tokens: 500 },
      { id: "tool:second", kind: "tool", name: "second", tokens: 500 },
    ],
    staying: [],
    warning: warning("30"),
  };
  const refreshed = {
    ...prior,
    loaded: [
      { ...prior.loaded[0], tokens: 600 },
      { ...prior.loaded[1], tokens: 400 },
    ],
  };
  const originalView = {
    title: "Loaded items",
    body: [],
    announcement: null,
  };
  assert.deepEqual(
    unloadSizeTiesAfterRefresh(prior).map((tie) => tie.tokens),
    [500],
  );
  assert.deepEqual(unloadSizeTiesAfterRefresh(refreshed), []);
  assert.equal(
    showUnloadSizeTiesAfterRefresh(originalView, refreshed),
    originalView,
  );
});
