import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import {
  createPiLibraryOriginBrowser,
  INSPECT_LIBRARY_ENTRY_ACTION,
} from "../packages/adapters/pi/src/pi-library-origin-browser.ts";

const readForLibrary = (text, _origin) => {
  const name = /^name: (.+)$/m.exec(text)?.[1];
  const version = /^version: (.+)$/m.exec(text)?.[1];
  return name && version
    ? { ok: true, belt: { name, version } }
    : { ok: false, problems: ["invalid fixture"] };
};
const beltText = (name, version) => `name: ${name}\nversion: ${version}\n`;
const options = (root) => ({
  root,
  read: readForLibrary,
  now: () => new Date("2026-01-01T00:00:00.000Z"),
});
const enterRows = (browser) => browser.handleInput("\t");
const enterActions = (browser) => browser.handleInput("\t");
const inspectSelected = async (browser) => {
  enterRows(browser);
  browser.handleInput("\x1b[B");
  browser.handleInput(" ");
  enterActions(browser);
  await browser.handleInput("\r");
};

async function temporaryDirectory(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "pi-library-browser-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("empty browser refreshes from a second handle and inspects only a current exact ID", async (t) => {
  const root = await temporaryDirectory(t);
  const first = openBeltLibrary(options(root));
  const second = openBeltLibrary(options(root));
  const initial = await first.list();
  assert.deepEqual(initial, { entries: [], unreadable: [] });
  const intents = [];
  const browser = createPiLibraryOriginBrowser(
    first,
    (intent) => intents.push(intent),
    initial,
  );
  assert.ok(browser.render(100).some((line) => line.includes("(no items)")));

  const saved = await second.put(beltText("local-choice", "1.0.0"), "saved");
  const imported = await second.put(
    beltText("portable-choice", "2.0.0"),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  await browser.refresh();
  const lines = browser.render(120).join("\n");
  assert.match(lines, /local-choice 1\.0\.0 \[saved\]/);
  assert.match(lines, /portable-choice 2\.0\.0 \[imported\]/);
  await inspectSelected(browser);
  assert.equal(browser.selectedId(), saved.entry.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(intents.length, 1);
  assert.equal(intents[0].type, "inspect");
  assert.equal(intents[0].id, saved.entry.id);
  assert.equal((await first.list()).entries.length, 2);
});

test("origin and text filters show omitted damage without exposing stored text", async (t) => {
  const root = await temporaryDirectory(t);
  const library = openBeltLibrary(options(root));
  const saved = await library.put(beltText("Needle-belt", "1.1.0"), "saved");
  const imported = await library.put(
    beltText("other-belt", "3.0.0"),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  await writeFile(
    path.join(root, `${"f".repeat(64)}.json`),
    "DAMAGED RAW SECRET",
  );
  const snapshot = await library.list();
  const browser = createPiLibraryOriginBrowser(library, () => {}, snapshot);
  let rendered = browser.render(140).join("\n");
  assert.match(rendered, /1 unreadable record\(s\) omitted/);
  assert.doesNotMatch(rendered, /DAMAGED RAW SECRET/);
  assert.match(rendered, /\[saved\]/);
  assert.match(rendered, /\[imported\]/);

  browser.handleInput("\t");
  browser.handleInput("\t");
  browser.handleInput("\t");
  browser.handleInput("origin:saved Needle");
  browser.handleInput("\r");
  rendered = browser.render(140).join("\n");
  assert.match(rendered, /Needle-belt/);
  assert.doesNotMatch(rendered, /other-belt/);
});

test("refresh clears selection when a selected version changes or entry disappears", async (t) => {
  const root = await temporaryDirectory(t);
  const first = openBeltLibrary(options(root));
  const second = openBeltLibrary(options(root));
  const added = await first.put(beltText("mutable-belt", "1.0.0"), "saved");
  assert.equal(added.status, "stored");
  const browser = createPiLibraryOriginBrowser(
    first,
    () => {},
    await first.list(),
  );
  enterRows(browser);
  browser.handleInput("\x1b[B");
  browser.handleInput(" ");
  assert.equal(browser.selectedId(), added.entry.id);

  const changed = await second.replaceIfUnchanged(
    added.entry.id,
    added.entry.text,
    beltText("mutable-belt", "2.0.0"),
    "saved",
  );
  assert.equal(changed.status, "stored");
  await browser.refresh();
  assert.equal(browser.selectedId(), null);
  assert.match(browser.render(120).join("\n"), /changed\. Select it again/);

  browser.handleInput("\x1b[B");
  browser.handleInput(" ");
  assert.equal(browser.selectedId(), added.entry.id);
  await rm(path.join(root, `${added.entry.id}.json`));
  await browser.refresh();
  assert.equal(browser.selectedId(), null);
  assert.match(browser.render(120).join("\n"), /no longer available/);
  assert.equal(INSPECT_LIBRARY_ENTRY_ACTION, "inspect-library-entry");
});

test("inspection rechecks the selected version and never returns belt text", async (t) => {
  const root = await temporaryDirectory(t);
  const library = openBeltLibrary(options(root));
  const added = await library.put(beltText("race-belt", "1.0.0"), "saved");
  assert.equal(added.status, "stored");
  const intents = [];
  const browser = createPiLibraryOriginBrowser(
    library,
    (intent) => intents.push(intent),
    await library.list(),
  );
  enterRows(browser);
  browser.handleInput("\x1b[B");
  browser.handleInput(" ");
  const originalGet = library.get;
  library.get = async (id) => {
    await library.replaceIfUnchanged(
      id,
      added.entry.text,
      beltText("race-belt", "2.0.0"),
      "saved",
    );
    return originalGet(id);
  };
  enterActions(browser);
  await browser.handleInput("\r");
  assert.deepEqual(intents, []);
  assert.equal(browser.selectedId(), null);
  assert.match(browser.render(120).join("\n"), /changed\. Select it again/);
});

test("a rejected keyboard refresh shows a notice and later input still works", async () => {
  let calls = 0;
  const browser = createPiLibraryOriginBrowser(
    {
      list: async () => {
        calls += 1;
        if (calls === 1) throw new Error("unreadable directory");
        return { entries: [], unreadable: [] };
      },
      get: async () => undefined,
    },
    () => {},
  );

  await browser.handleInput("\t");
  await browser.handleInput("\t");
  await browser.handleInput("\x1b[B");
  await browser.handleInput("\r");
  assert.match(browser.render(120).join("\n"), /library could not be read/i);
  await assert.doesNotReject(browser.handleInput("x"));
  await assert.doesNotReject(browser.handleInput("\x1b"));
});

test("closing while inspection is pending invalidates its intent", async (t) => {
  const root = await temporaryDirectory(t);
  const library = openBeltLibrary(options(root));
  const added = await library.put(beltText("pending-belt", "1.0.0"), "saved");
  assert.equal(added.status, "stored");
  let finishGet;
  library.get = () =>
    new Promise((resolve) => {
      finishGet = resolve;
    });
  const intents = [];
  const browser = createPiLibraryOriginBrowser(
    library,
    (intent) => intents.push(intent),
    await library.list(),
  );
  await browser.handleInput("\t");
  await browser.handleInput(" ");
  await browser.handleInput("\t");
  const inspecting = browser.handleInput("\r");
  const closing = browser.handleInput("\x1b");
  finishGet(added.entry);
  await Promise.all([inspecting, closing]);

  assert.deepEqual(intents, [{ type: "close" }]);
});

test("submitting a filter that hides the selected entry clears inspection", async (t) => {
  const root = await temporaryDirectory(t);
  const library = openBeltLibrary(options(root));
  const saved = await library.put(beltText("saved-choice", "1.0.0"), "saved");
  const intents = [];
  const browser = createPiLibraryOriginBrowser(
    library,
    (intent) => intents.push(intent),
    await library.list(),
  );

  await browser.handleInput("\t");
  await browser.handleInput(" ");
  assert.equal(browser.selectedId(), saved.entry.id);
  await library.put(beltText("imported-choice", "1.0.0"), "imported");
  await browser.refresh();
  await browser.handleInput("\x1b[Z");
  await browser.handleInput("origin:imported");
  await browser.handleInput("\r");
  assert.equal(browser.selectedId(), null);
  assert.match(
    browser.render(120).join("\n"),
    /Inspect selected entry \(not available\)/,
  );
  await browser.handleInput("\x1b[Z");
  await browser.handleInput("\r");
  assert.deepEqual(intents, []);
});
