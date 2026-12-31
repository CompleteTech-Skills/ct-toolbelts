import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const COMMIT_A = "a".repeat(40);
const SERVER_URL = "https://example.com/docs-mcp";
const FP_SEARCH = `sha256:${"1".repeat(64)}`;
const FP_READ = `sha256:${"2".repeat(64)}`;
const FP_CHECK = `sha256:${"3".repeat(64)}`;

const skillDocsReview = {
  kind: "skill",
  name: "docs-review",
  repo: "github.com/example/skills",
  path: "skills/docs-review",
  commit: COMMIT_A,
};

const toolSearchDocs = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "search_docs", fingerprint: FP_SEARCH }],
};

const toolReadSection = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "read_section", fingerprint: FP_READ }],
};

const toolCheckAnchors = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "check_anchors", fingerprint: FP_CHECK }],
};

function createMemoryFile(initial) {
  let content = initial;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    snapshot() {
      return content;
    },
  };
}

function createFakeEventStore() {
  const events = [];
  let round = 1;
  let seq = 0;
  return {
    async record(input) {
      seq++;
      const time = new Date(Date.UTC(2026, 11, 30, 12, 0, seq)).toISOString();
      const stored = Object.freeze({ ...input, time, round });
      events.push(stored);
      if (input.type === "round-end") round++;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

async function withTempDir(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-selected-server-tools-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

function candidates() {
  return [
    { ref: { kind: "skill", id: "skill:docs-review" }, item: skillDocsReview },
    { ref: { kind: "tool", id: "tool:search_docs" }, item: toolSearchDocs },
    { ref: { kind: "tool", id: "tool:read_section" }, item: toolReadSection },
    {
      ref: { kind: "tool", id: "tool:check_anchors" },
      item: toolCheckAnchors,
    },
  ];
}

async function recordMixedUsageTwoRounds(coordinator) {
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:docs-review" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:docs-review" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:search_docs" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "tool", id: "tool:search_docs" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_section" },
    cause: "user",
  });
  await coordinator.record({
    type: "round-end",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_anchors" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "tool", id: "tool:check_anchors" },
  });
  await coordinator.record({
    type: "round-end",
  });
}

function assertInitialChecks(html, question) {
  assert.deepEqual(
    question.items.map((item) => ({ id: item.ref.id, checked: item.checked })),
    [
      { id: "skill:docs-review", checked: true },
      { id: "tool:check_anchors", checked: true },
      { id: "tool:read_section", checked: false },
      { id: "tool:search_docs", checked: true },
    ],
  );
  assert.match(html, /name="selected" value="0" checked/);
  assert.match(html, /name="selected" value="1" checked/);
  assert.doesNotMatch(html, /name="selected" value="2" checked/);
  assert.match(html, /name="selected" value="3" checked/);
}

test("saves edited subset of tools from one server with retained url and chosen skill", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();
    const seen = [];

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt(view, question) {
        seen.push({ html: renderPage(view), question });
        // Change subset: keep skill and search_docs, add load-only read_section,
        // and drop check_anchors.
        const wanted = new Set([
          "skill:docs-review",
          "tool:search_docs",
          "tool:read_section",
        ]);
        const selected = question.items.flatMap((item, index) =>
          wanted.has(item.ref.id) ? [String(index)] : [],
        );
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: ["save"],
          name: ["docs-subset-belt"],
          selected,
        };
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/docs-site",
      events,
      memory,
      beltItems: () => [],
      candidates,
      job: () => "Review docs site",
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordMixedUsageTwoRounds(coordinator);

    assert.equal(seen.length, 1);
    assert.equal(putCalls, 1);
    assert.match(seen[0].html, /name="name" value="review-docs-site"/);
    assertInitialChecks(seen[0].html, seen[0].question);

    // Reopen library from disk and parse the stored belt with real validation.
    const reopened = openLibrary(root);
    const listed = await reopened.list();
    assert.equal(listed.unreadable.length, 0);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].name, "docs-subset-belt");
    assert.equal(listed.entries[0].origin, "saved");

    const parsed = readBelt(listed.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, "docs-subset-belt");

    const skills = parsed.belt.items.filter((item) => item.kind === "skill");
    const servers = parsed.belt.items.filter((item) => item.kind === "tool");
    assert.equal(skills.length, 1);
    assert.equal(servers.length, 1);

    assert.deepEqual(skills[0], skillDocsReview);
    assert.equal(servers[0].server, "docs-tools");
    assert.equal(servers[0].url, SERVER_URL);
    assert.equal(servers[0].package, undefined);
    assert.deepEqual(servers[0].tools, [
      { name: "read_section", fingerprint: FP_READ },
      { name: "search_docs", fingerprint: FP_SEARCH },
    ]);

    // Re-delivering the same answer does not create a second write.
    await dialog.onAnswer(seen[0].question, {
      choice: "save",
      name: "docs-subset-belt",
      selected: [
        { kind: "skill", id: "skill:docs-review" },
        { kind: "tool", id: "tool:search_docs" },
        { kind: "tool", id: "tool:read_section" },
      ],
    });
    assert.equal(putCalls, 1);
  });
});

test("dismissal writes no second record to the belt library", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    const existing = JSON.stringify({
      format_version: 1,
      name: "docs-subset-belt",
      version: "1.0.0",
      items: [
        skillDocsReview,
        {
          kind: "tool",
          server: "docs-tools",
          url: SERVER_URL,
          tools: [
            { name: "search_docs", fingerprint: FP_SEARCH },
            { name: "read_section", fingerprint: FP_READ },
          ],
        },
      ],
    });
    const seeded = await library.put(existing, "saved");
    assert.equal(seeded.status, "stored");

    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();
    const seen = [];

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt(view, question) {
        seen.push({ html: renderPage(view), question });
        return undefined;
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/docs-dismiss",
      events,
      memory,
      beltItems: () => [],
      candidates,
      job: () => "Review docs site",
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordMixedUsageTwoRounds(coordinator);

    assert.equal(seen.length, 1);
    assert.equal(putCalls, 0);
    assertInitialChecks(seen[0].html, seen[0].question);

    const reopened = openLibrary(root);
    const listed = await reopened.list();
    assert.equal(listed.unreadable.length, 0);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].id, seeded.entry.id);
    assert.equal(listed.entries[0].name, "docs-subset-belt");

    const stored = JSON.parse(memoryFile.snapshot());
    assert.equal(Object.values(stored.projects)[0].optedOut, false);
    assert.equal(Object.values(stored.projects)[0].asked.length, 1);
  });
});
