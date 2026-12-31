import assert from "node:assert/strict";
import test from "node:test";
import {
  freeSpaceText,
  openContextSizes,
} from "../packages/core/src/context-size-setting.ts";
import { contextSizeEntryGuidance } from "../packages/picker/src/context-size-entry-guidance.ts";
import {
  contextSizeView,
  readContextSize,
} from "../packages/picker/src/context-size-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  return {
    text: undefined,
    async read() {
      return this.text;
    },
    async replace(text) {
      this.text = text;
    },
  };
}

test("entry guidance explains total window, free space, range, and shorthand", () => {
  const html = renderNodes(contextSizeEntryGuidance());
  assert.match(html, /total context window, not the tokens currently free/i);
  assert.match(html, /whole number of tokens from 1,000 to 100,000,000/i);
  assert.match(html, /32K means 32,000 tokens/i);
  assert.match(html, /200K means 200,000/i);
  assert.match(html, /1M means 1,000,000/i);
  assert.match(html, /leave the size unset.*Not sure/i);
});

test("guidance content can be used on first entry and validation recovery", () => {
  const key = { agent: "codex", model: "model-a" };
  const before = contextSizeView(key, { state: "unasked" });
  const invalid = readContextSize({ tokens: ["32K"] });
  assert.equal(invalid.ok, false);
  const afterError = contextSizeView(
    key,
    { state: "unasked" },
    invalid.message,
  );

  for (const view of [before, afterError]) {
    const html = renderNodes([...contextSizeEntryGuidance(), ...view.body]);
    assert.match(html, /total context window, not the tokens currently free/i);
    assert.match(html, /name="action" value="skip-context-size"/);
  }
  assert.match(
    renderNodes(afterError.body),
    /Enter a whole number using digits only/,
  );
});

test("skip stays reachable and editing keeps the saved model key", async () => {
  const store = openContextSizes(memoryFile());
  const key = { agent: "codex", model: "model-a" };
  await store.set(key, 32_000);
  const view = contextSizeView(key, await store.get(key));
  const html = renderNodes(view.body);
  assert.match(html, /name="model" value="model-a"/);
  assert.match(html, /value="32000"/);
  assert.match(html, /name="action" value="skip-context-size"/);
  assert.match(freeSpaceText(32_000, true), /estimate/i);
});
