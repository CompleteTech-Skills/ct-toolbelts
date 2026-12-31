import test from "node:test";
import assert from "node:assert/strict";
import { createLoadedItemsUnloadHistory } from "../packages/picker/src/loaded-items-unload-history.ts";

const row = (id, name, tokens, kind = "skill") => ({
  id,
  kind,
  name,
  tokens,
});

const snapshot = (loaded, staying = [], score = "12") => ({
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
});

function text(node) {
  if (typeof node === "string") return node;
  return node?.children?.map(text).join("") ?? "";
}

function findHistory(view) {
  return view.body.find(
    (node) =>
      typeof node === "object" &&
      node.children?.some(
        (child) => child?.tag === "h2" && text(child) === "This session",
      ),
  );
}

function mutableDeps(initial) {
  let current = initial;
  let failRead = false;
  const commands = [];
  return {
    commands,
    set(value) {
      current = value;
    },
    failNextRead() {
      failRead = true;
    },
    deps: {
      async read() {
        if (failRead) {
          failRead = false;
          throw new Error("refresh unavailable");
        }
        return current;
      },
      async unload(id) {
        commands.push(id);
        return { ok: true };
      },
    },
  };
}

test("successive same-label unloads remain distinct and show the refreshed score", async () => {
  const first = row("tool:a/search", "search", 70, "tool");
  const second = row("tool:b/search", "search", 40, "tool");
  const state = mutableDeps(snapshot([first, second], [], "23"));
  const history = createLoadedItemsUnloadHistory({
    ...state.deps,
    async unload(id) {
      state.commands.push(id);
      state.set(
        id === first.id ? snapshot([second], [], "17") : snapshot([], [], "0"),
      );
      return { ok: true };
    },
  });

  await history.handle({ item: [first.id] });
  const view = await history.handle({ item: [second.id] });

  assert.deepEqual(state.commands, [first.id, second.id]);
  const summary = findHistory(view);
  assert.ok(summary);
  assert.match(text(summary), /search/);
  assert.match(text(summary), /tool:a\/search/);
  assert.match(text(summary), /tool:b\/search/);
  assert.match(text(summary), /Displayed score: 0/);
});

test("retained text is reported as still counting after a successful unload", async () => {
  const guide = row("skill:guide", "guide", 120);
  const state = mutableDeps(snapshot([guide], [], "32"));
  const history = createLoadedItemsUnloadHistory({
    ...state.deps,
    async unload(id) {
      state.commands.push(id);
      state.set(snapshot([], [guide], "32"));
      return { ok: true };
    },
  });

  const view = await history.handle({ item: [guide.id] });
  const summary = findHistory(view);

  assert.ok(summary);
  assert.match(text(summary), /guide/);
  assert.match(text(summary), /still counts/);
  assert.match(text(summary), /Displayed score: 32/);

  state.set(snapshot([], [], "0"));
  const released = await history.handle({ action: ["refresh-loaded-items"] });
  assert.match(text(findHistory(released)), /No loaded items remain/);
  assert.match(text(findHistory(released)), /Displayed score: 0/);
  assert.doesNotMatch(text(findHistory(released)), /still counts/);
});

test("refusal is excluded and a successful unload with failed refresh reconciles without retry", async () => {
  const item = row("skill:notes", "notes", 50);
  const refused = row("skill:refused", "refused", 20);
  const state = mutableDeps(snapshot([item, refused], [], "18"));
  const history = createLoadedItemsUnloadHistory({
    ...state.deps,
    async unload(id) {
      state.commands.push(id);
      if (id === refused.id) return { ok: false, message: "Declined." };
      state.set(snapshot([], [item, refused], "18"));
      state.failNextRead();
      return { ok: true };
    },
  });

  const declined = await history.handle({ item: [refused.id] });
  assert.equal(findHistory(declined), undefined);
  const unavailable = await history.handle({ item: [item.id] });
  assert.match(unavailable.announcement, /Refresh to read the current state/);
  assert.deepEqual(state.commands, ["skill:refused", item.id]);

  const reconciled = await history.handle({ action: ["refresh-loaded-items"] });
  const summary = findHistory(reconciled);
  assert.ok(summary);
  assert.match(text(summary), /notes/);
  assert.match(text(summary), /still counts/);
  assert.deepEqual(state.commands, ["skill:refused", item.id]);
});

test("failed refresh omits pending unloads from stale loaded and retained rows", async () => {
  const item = row("skill:alpha", "alpha", 50);
  const survivor = row("skill:beta", "beta", 20);
  const retained = row("skill:retained", "retained", 15);
  const state = mutableDeps(snapshot([item, survivor], [item, retained], "18"));
  const history = createLoadedItemsUnloadHistory({
    ...state.deps,
    async unload(id) {
      state.commands.push(id);
      state.set(snapshot([survivor], [retained], "7"));
      state.failNextRead();
      return { ok: true };
    },
  });

  const unavailable = await history.handle({ item: [item.id] });
  const summary = findHistory(unavailable);
  assert.ok(summary);
  const children = summary.children;
  const loadedHeading = children.findIndex(
    (child) => child?.tag === "h3" && text(child) === "Last known loaded items",
  );
  const retainedHeading = children.findIndex(
    (child) =>
      child?.tag === "h3" &&
      text(child) === "Last known text still counts in context",
  );
  assert.ok(loadedHeading > -1);
  assert.ok(retainedHeading > -1);
  assert.match(text(children[loadedHeading + 1]), /skill: beta/);
  assert.doesNotMatch(text(children[loadedHeading + 1]), /alpha/);
  assert.match(text(children[retainedHeading + 1]), /skill: retained/);
  assert.doesNotMatch(text(children[retainedHeading + 1]), /alpha/);
  assert.match(text(summary), /Last known score \(before pending unload\): 18/);
  assert.deepEqual(state.commands, [item.id]);
});

test("failed refresh without pending unload labels the cached snapshot as last known", async () => {
  const alpha = row("skill:alpha", "alpha", 100);
  const beta = row("skill:beta", "beta", 50);
  const gamma = row("skill:gamma", "gamma", 300);
  const state = mutableDeps(snapshot([alpha, beta], [], "23"));
  const history = createLoadedItemsUnloadHistory({
    ...state.deps,
    async unload(id) {
      state.commands.push(id);
      state.set(snapshot([beta], [], "19"));
      return { ok: true };
    },
  });

  await history.handle({ item: [alpha.id] });
  state.set(snapshot([beta, gamma], [], "40"));
  state.failNextRead();
  const failed = await history.handle({ action: ["refresh-loaded-items"] });
  const staleSummary = text(findHistory(failed));

  assert.match(
    failed.announcement,
    /updated size and score data are unavailable/,
  );
  assert.match(staleSummary, /Last known score: 19/);
  assert.match(staleSummary, /Last known loaded items/);
  assert.match(staleSummary, /skill: beta/);
  assert.doesNotMatch(staleSummary, /Currently loaded|Displayed score|gamma/);

  const recovered = await history.handle({ action: ["refresh-loaded-items"] });
  assert.match(text(findHistory(recovered)), /Displayed score: 40/);
  assert.match(text(findHistory(recovered)), /Currently loaded/);
  assert.match(text(findHistory(recovered)), /gamma/);
});

test("reconciles concurrent size changes from the refreshed snapshot and handles an empty list", async () => {
  const target = row("skill:large", "large", 100);
  const survivor = row("skill:small", "small", 25);
  const state = mutableDeps(snapshot([target, survivor], [], "28"));
  const history = createLoadedItemsUnloadHistory({
    ...state.deps,
    async unload(id) {
      state.commands.push(id);
      state.set(snapshot([row(survivor.id, survivor.name, 200)], [], "24"));
      return { ok: true };
    },
  });

  const afterChange = await history.handle({ item: [target.id] });
  assert.match(text(findHistory(afterChange)), /Displayed score: 24/);
  assert.match(text(findHistory(afterChange)), /small/);
  assert.match(text(findHistory(afterChange)), /about 200 tokens/);

  state.set(snapshot([], [], "0"));
  const empty = await history.handle({ action: ["refresh-loaded-items"] });
  assert.match(text(findHistory(empty)), /No loaded items remain/);
  assert.match(text(findHistory(empty)), /Displayed score: 0/);
});
