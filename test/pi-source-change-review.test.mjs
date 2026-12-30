import assert from "node:assert/strict";
import test from "node:test";
import { applySourceUpdate } from "../packages/connectors/src/source-list.ts";
import { createPiSourceChangeReview } from "../packages/adapters/pi/src/pi-source-change-review.ts";

const source = (id, name, baseUrl) => ({
  id,
  name,
  connector: "skillsmp",
  baseUrl,
  enabled: true,
  saveResults: false,
});
const base = {
  list: {
    format: 1,
    revision: 1,
    sources: [source("active", "Same", "https://active.example")],
  },
  waiting: [],
};
const update = (state, revision, sources) =>
  applySourceUpdate(state, { format: 1, revision, sources }).state;
let actionFocus = false;
const runAction = (screen, index) => {
  if (actionFocus) {
    screen.handleInput("\x1b[Z");
    screen.handleInput("\t");
  } else {
    screen.handleInput("\t");
    screen.handleInput("\t");
    actionFocus = true;
  }
  for (let i = 0; i < index; i++) screen.handleInput("\x1b[B");
  screen.handleInput("\r");
};

test("labels new sources and changed addresses distinctly and selects only revision-bound intent", () => {
  const state = update(base, 2, [
    source("active", "Same", "https://active.example"),
    source("new", "Same", "https://new.example"),
  ]);
  const intents = [];
  const screen = createPiSourceChangeReview(state, (intent) =>
    intents.push(intent),
  );
  const text = screen.render(200).join("\n");
  assert.match(text, /New source: Same \(new\)/);
  assert.match(text, /Displayed source list revision 2/);
  runAction(screen, 1);
  assert.equal(intents[0].type, "select");
  assert.equal(intents[0].revision, 2);
  assert.equal(intents[0].changeKind, "new-source");
  assert.equal(screen.snapshot().waiting.length, 1);
});

test("details show the destination, mark changed address stale, and return to the latest list", () => {
  actionFocus = false;
  const initial = update(base, 2, [
    source("active", "Same", "https://changed.example"),
  ]);
  const screen = createPiSourceChangeReview(initial, () => {});
  runAction(screen, 0);
  assert.match(screen.render(160).join("\n"), /https:\/\/changed\.example/);
  const newer = update(initial, 3, [
    source("active", "Same", "https://long-subdomain.example/path"),
  ]);
  screen.update(newer);
  assert.match(screen.render(45).join("\n"), /STALE/);
  screen.handleInput("\x1b");
  assert.match(
    screen.render(160).join("\n"),
    /https:\/\/long-subdomain\.example\/path/,
  );
  assert.match(screen.render(160).join("\n"), /Changed address: Same/);
});

test("Escape from details rows and Back restore source focus for both review actions", () => {
  for (const returnMode of ["escape-rows", "back"]) {
    for (const [actionIndex, expected] of [
      [1, "select"],
      [2, "leave-pending"],
    ]) {
      actionFocus = false;
      const initial = update(base, 2, [
        source("active", "Same", "https://changed.example"),
        source("other", "Other", "https://other.example"),
      ]);
      const intents = [];
      const screen = createPiSourceChangeReview(initial, (intent) =>
        intents.push(intent),
      );
      runAction(screen, 0);
      if (returnMode === "back") {
        screen.handleInput("\r");
      } else {
        screen.handleInput("\x1b[Z");
        screen.handleInput("\x1b");
      }
      screen.handleInput("\t");
      screen.handleInput("\t");
      for (let i = 0; i < actionIndex; i++) screen.handleInput("\x1b[B");
      screen.handleInput("\r");
      assert.equal(intents[0]?.type, expected);
      assert.equal(intents[0]?.sourceId, "active");
    }
  }
});

test("damaged revision preserves last usable list; leave pending and cancel are review intents", () => {
  actionFocus = false;
  const initial = update(base, 2, [
    source("active", "Same", "https://active.example"),
    source("pending", "Same", "https://pending.example"),
  ]);
  const intents = [];
  const screen = createPiSourceChangeReview(initial, (intent) =>
    intents.push(intent),
  );
  screen.update({ ...initial, list: { ...initial.list, revision: NaN } });
  assert.equal(screen.snapshot().list.revision, 2);
  assert.match(screen.render(160).join("\n"), /last usable list/);
  runAction(screen, 2);
  assert.deepEqual(intents[0], {
    type: "leave-pending",
    sourceId: "pending",
    revision: 2,
  });
  runAction(screen, 3);
  assert.deepEqual(intents[1], { type: "cancel" });
});
