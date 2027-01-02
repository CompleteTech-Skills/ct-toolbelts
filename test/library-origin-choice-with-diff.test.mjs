import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  createLibraryOriginChoiceWithDiff,
  LIBRARY_ORIGIN_CHOICE_ACTION,
} from "../packages/picker/src/library-origin-choice-with-diff.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const NAME = "shared-belt";
const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function id(origin) {
  return createHash("sha256").update(`${origin}\0${NAME}`).digest("hex");
}

function belt({ commit = COMMIT_A, fingerprint = FP_A } = {}) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.2.3",
    "items:",
    "  - kind: skill",
    "    name: helper",
    "    repo: github.com/example/skills",
    "    path: skills/helper",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: sample-tools",
    "    package: npm:@example/tools@1.0.0",
    "    tools:",
    "      - name: lookup",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function entry(origin, text) {
  return {
    id: id(origin),
    origin,
    storedAt: TIME,
    name: NAME,
    version: "1.2.3",
    text,
  };
}

function reader(entries = []) {
  let current = [...entries];
  let unreadable = [];
  let failure = false;
  return {
    set(next, problems = []) {
      current = [...next];
      unreadable = [...problems];
    },
    fail(value) {
      failure = value;
    },
    async list() {
      if (failure) throw new Error("synthetic read failure");
      return { entries: [...current], unreadable: [...unreadable] };
    },
  };
}

function selection(html, origin) {
  const escaped = `Choose ${origin} copy`;
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)]
    .map((match) => match[0])
    .find((markup) => markup.includes(escaped));
  assert.ok(form, `${origin} choice is rendered`);
  const values = {};
  for (const match of form.matchAll(
    /<input\b[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g,
  )) {
    (values[match[1]] ??= []).push(match[2]);
  }
  return values;
}

test("compares same-label copies by skill commit and tool fingerprint, then returns the reviewed origin", async () => {
  const saved = entry("saved", belt());
  const imported = entry(
    "imported",
    belt({ commit: COMMIT_B, fingerprint: FP_B }),
  );
  const screen = createLibraryOriginChoiceWithDiff(
    NAME,
    reader([saved, imported]),
  );
  const html = await screen.page();
  assert.match(html, /Changed fingerprint/);
  assert.match(html, new RegExp(COMMIT_A));
  assert.match(html, new RegExp(COMMIT_B));
  assert.match(html, /Saved fingerprint/);
  const result = await screen.submit(selection(html, "imported"));
  assert.equal(result.status, "selected");
  assert.equal(result.entry.origin, "imported");
  assert.equal(result.entry.id, imported.id);
  assert.equal(result.entry.text, imported.text);
});

test("identical copies remain distinguishable by origin and identifier", async () => {
  const saved = entry("saved", belt());
  const imported = entry("imported", belt());
  const screen = createLibraryOriginChoiceWithDiff(
    NAME,
    reader([saved, imported]),
  );
  const html = await screen.page();
  assert.match(html, /match byte for byte/);
  assert.match(html, new RegExp(saved.id));
  assert.match(html, new RegExp(imported.id));
  const result = await screen.submit(selection(html, "saved"));
  assert.equal(result.status, "selected");
  assert.equal(result.entry.origin, "saved");
  assert.equal(result.entry.id, saved.id);
});

test("a missing copy is shown and the remaining copy resolves by its own identity", async () => {
  const imported = entry("imported", belt());
  const screen = createLibraryOriginChoiceWithDiff(NAME, reader([imported]));
  const html = await screen.page();
  assert.match(html, /saved is missing/);
  const result = await screen.submit(selection(html, "imported"));
  assert.equal(result.status, "selected");
  assert.equal(result.entry.id, imported.id);
  assert.equal(result.entry.text, imported.text);
});

test("replacement under the same label refreshes the diff before selection", async () => {
  const saved = entry("saved", belt());
  const imported = entry(
    "imported",
    belt({ commit: COMMIT_B, fingerprint: FP_B }),
  );
  const library = reader([saved, imported]);
  const screen = createLibraryOriginChoiceWithDiff(NAME, library);
  const oldChoice = selection(await screen.page(), "saved");
  const replacement = entry(
    "saved",
    belt({ commit: COMMIT_B, fingerprint: FP_B }),
  );
  library.set([replacement, imported]);

  const result = await screen.submit(oldChoice);
  assert.equal(result.status, "review");
  assert.match(renderPage(result.view), /refreshed/);
  const refreshed = selection(await screen.page(), "saved");
  const selected = await screen.submit(refreshed);
  assert.equal(selected.status, "selected");
  assert.equal(selected.entry.id, replacement.id);
  assert.equal(selected.entry.text, replacement.text);
});

test("an unreadable review cannot return a stale selection", async () => {
  const saved = entry("saved", belt());
  const imported = entry(
    "imported",
    belt({ commit: COMMIT_B, fingerprint: FP_B }),
  );
  const library = reader([saved, imported]);
  const screen = createLibraryOriginChoiceWithDiff(NAME, library);
  const oldChoice = selection(await screen.page(), "imported");
  library.set([saved], ["imported-copy"]);
  const result = await screen.submit(oldChoice);
  assert.equal(result.status, "review");
  assert.match(renderPage(result.view), /unreadable/);
});
