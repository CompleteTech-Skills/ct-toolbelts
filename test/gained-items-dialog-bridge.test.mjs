import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import { createGainedItemsDialogBridge } from "../packages/picker/src/gained-items-dialog-bridge.ts";

const original = {
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "A small fixture.",
  license: "CC-BY-4.0",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: "a".repeat(40),
    },
  ],
};
const added = {
  kind: "skill",
  name: "link-audit",
  repo: "github.com/example/skills",
  path: "skills/link-audit",
  commit: "b".repeat(40),
};

function fixture() {
  const text = JSON.stringify(original, null, 2);
  const entry = {
    id: "belt-1",
    name: original.name,
    version: original.version,
    origin: "imported",
    storedAt: "2026-12-30T12:00:00.000Z",
    text,
  };
  const entries = new Map([[entry.id, { ...entry }]]);
  let nextId = 2;
  const library = {
    async get(id) {
      const value = entries.get(id);
      return value ? { ...value } : undefined;
    },
    async put(nextText, origin) {
      const parsed = readBelt(
        nextText,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      if (
        [...entries.values()].some((value) => value.name === parsed.belt.name)
      ) {
        return { status: "exists" };
      }
      const stored = {
        id: `belt-${nextId++}`,
        name: parsed.belt.name,
        version: parsed.belt.version,
        origin,
        storedAt: "2026-12-30T12:00:01.000Z",
        text: nextText,
      };
      entries.set(stored.id, stored);
      return { status: "stored", entry: { ...stored } };
    },
    async replaceIfUnchanged(id, expectedText, nextText, origin) {
      const current = entries.get(id);
      if (!current || current.text !== expectedText)
        return { status: "changed" };
      const parsed = readBelt(
        nextText,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const stored = {
        ...current,
        version: parsed.belt.version,
        text: nextText,
        storedAt: "2026-12-30T12:00:02.000Z",
      };
      entries.set(id, stored);
      return { status: "stored", entry: { ...stored } };
    },
  };
  const offer = offerBeltUpdate(entry, original, [added]);
  assert.ok(offer);
  return { entry, entries, library, offer, originalText: text };
}

function action(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name ? { name: [name] } : {}),
  };
}

test("updates the existing belt in place and reports its name and new version", async () => {
  const { entry, entries, library, offer } = fixture();
  let bridge;
  bridge = createGainedItemsDialogBridge({
    offer,
    belt: original,
    library,
    show() {
      assert.equal(bridge.handleAction(action("update")), true);
    },
    savePrompt: () => null,
  });

  assert.deepEqual(await bridge.presentUpdate(), {
    status: "updated",
    name: "sample-belt",
    version: "1.3.0",
  });
  const stored = entries.get(entry.id);
  assert.equal(stored.name, "sample-belt");
  assert.equal(stored.version, "1.3.0");
  assert.equal(readBelt(stored.text, "portable").belt.name, "sample-belt");
});

test("saving gained items as a new belt preserves the original bytes", async () => {
  const { entry, entries, library, offer, originalText } = fixture();
  let bridge;
  bridge = createGainedItemsDialogBridge({
    offer,
    belt: original,
    library,
    show() {
      assert.equal(
        bridge.handleAction(action("save-as-new", "sample-copy")),
        true,
      );
    },
    savePrompt: () => null,
  });

  assert.deepEqual(await bridge.presentUpdate(), {
    status: "saved",
    name: "sample-copy",
    version: "1.0.0",
  });
  assert.equal(entries.get(entry.id).text, originalText);
  const copy = [...entries.values()].find(
    (value) => value.name === "sample-copy",
  );
  assert.ok(copy);
  assert.equal(readBelt(copy.text, "local").belt.name, "sample-copy");
});

test("declining releases the picker for a later ordinary save question", async () => {
  const { library, offer } = fixture();
  const shown = [];
  let bridge;
  bridge = createGainedItemsDialogBridge({
    offer,
    belt: original,
    library,
    show(view) {
      shown.push(view);
    },
    savePrompt: async (view, question, eligibleItems) => ({
      action: ["ordinary-save"],
      selected: ["individual-item"],
      view,
      question,
      eligibleItems,
    }),
  });

  const declined = bridge.presentUpdate();
  await new Promise((resolve) => setImmediate(resolve));
  const laterSave = bridge.prompt(
    { title: "Ordinary save", body: [], announcement: null },
    { id: "save-question" },
    [{ kind: "skill", id: "individual-item" }],
  );
  assert.equal(shown.length, 1);
  assert.equal(bridge.handleAction(action("not-now")), true);
  assert.deepEqual(await declined, { status: "not-saved" });
  const answer = await laterSave;
  assert.deepEqual(answer.action, ["ordinary-save"]);
  assert.equal(answer.question.id, "save-question");
  assert.deepEqual(answer.eligibleItems, [
    { kind: "skill", id: "individual-item" },
  ]);
});

test("closing during an offer skips queued ordinary save prompts", async () => {
  const { library, offer } = fixture();
  let savePromptCalls = 0;
  const bridge = createGainedItemsDialogBridge({
    offer,
    belt: original,
    library,
    show() {},
    savePrompt() {
      savePromptCalls += 1;
      return null;
    },
  });

  const update = bridge.presentUpdate();
  await new Promise((resolve) => setImmediate(resolve));
  const queuedPrompt = bridge.prompt(
    { title: "Ordinary save", body: [], announcement: null },
    { id: "save-question" },
    [{ kind: "skill", id: "individual-item" }],
  );
  bridge.close();

  assert.deepEqual(await update, { status: "not-saved" });
  assert.equal(await queuedPrompt, null);
  assert.equal(savePromptCalls, 0);
});
