import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const usedSkillA = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/alpha-skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
  found_on: ["skills.sh"],
};
const unusedSkillSimilar = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/beta-skills",
  path: "skills/site-check",
  commit: "b".repeat(40),
  found_on: ["skillsmp"],
};
const usedSkillOther = {
  kind: "skill",
  name: "release-notes",
  repo: "github.com/example/alpha-skills",
  path: "skills/release-notes",
  commit: "c".repeat(40),
};
const usedToolAlpha = {
  kind: "tool",
  server: "alpha-tools",
  package: "npm:@example/alpha-tools@1.0.0",
  tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
};
const unusedToolAlphaExtra = {
  kind: "tool",
  server: "alpha-tools",
  package: "npm:@example/alpha-tools@1.0.0",
  tools: [{ name: "fetch_page", fingerprint: `sha256:${"3".repeat(64)}` }],
};
const unusedToolBeta = {
  kind: "tool",
  server: "beta-tools",
  package: "npm:@example/beta-tools@2.0.0",
  tools: [{ name: "search_docs", fingerprint: `sha256:${"2".repeat(64)}` }],
};

const candidates = [
  { ref: { kind: "skill", id: "skill:alpha-site-check" }, item: usedSkillA },
  {
    ref: { kind: "skill", id: "skill:beta-site-check" },
    item: unusedSkillSimilar,
  },
  { ref: { kind: "skill", id: "skill:release-notes" }, item: usedSkillOther },
  { ref: { kind: "tool", id: "tool:alpha-search" }, item: usedToolAlpha },
  { ref: { kind: "tool", id: "tool:alpha-fetch" }, item: unusedToolAlphaExtra },
  { ref: { kind: "tool", id: "tool:beta-search" }, item: unusedToolBeta },
];

function createMemoryEventFiles() {
  const files = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return files.get(path) ?? null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = files.get(path) ?? "";
      files.set(
        path,
        Buffer.from(current, "utf8").subarray(0, byteLength).toString("utf8"),
      );
    },
    async withLock(_path, action) {
      return action();
    },
  };
}

async function recordFirstUseEvents(root) {
  let sequence = 0;
  const events = await openSessionEvents({
    root,
    sessionId: "synthetic-save-used-subset",
    files: createMemoryEventFiles(),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, ++sequence)),
  });
  for (const { ref } of candidates) {
    await events.record({ type: "load", item: ref, cause: "user" });
  }
  assert.ok(await events.record({ type: "use", item: candidates[0].ref }));
  assert.ok(await events.record({ type: "use", item: candidates[2].ref }));
  assert.ok(await events.record({ type: "use", item: candidates[3].ref }));
  // Duplicate use event is ignored so first-use records stay minimal.
  assert.equal(
    await events.record({ type: "use", item: candidates[3].ref }),
    null,
  );
  await events.record({ type: "round-end" });
  return events;
}

async function withTempDir(run) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "save-used-subset-")),
  );
  try {
    await run(dir);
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

function extractNameInputValue(html) {
  const match = html.match(
    /<input\b[^>]*name="name"[^>]*value="([^"]*)"[^>]*>/,
  );
  return match?.[1] ?? null;
}

test("first-use events precheck only used items and round-trip an edited selection", async () => {
  await withTempDir(async (root) => {
    const events = await recordFirstUseEvents(join(root, "events"));
    const question = buildSaveQuestion({
      candidates,
      events: events.list(),
      job: "Review docs site",
      takenNames: [],
    });

    assert.equal(question.suggestedName, "review-docs-site");
    assert.deepEqual(question.choices, ["save", "not-now", "never-in-project"]);
    assert.deepEqual(
      question.items.map(({ checked }) => checked),
      [true, false, true, true, false, false],
    );
    // Similar skill names are disambiguated by repo.
    assert.equal(
      question.items[0].label,
      "site-check — github.com/example/alpha-skills",
    );
    assert.equal(
      question.items[1].label,
      "site-check — github.com/example/beta-skills",
    );

    const libraryDir = join(root, "library");
    const library = openLibrary(libraryDir);
    let writes = 0;
    const trackedPut = async (text, origin) => {
      writes++;
      return library.put(text, origin);
    };

    // Start from the initially checked items and explicitly add the second
    // tool on alpha-tools, leaving the unused similar skill and beta server off.
    const reviewedRefs = [
      ...question.items.filter(({ checked }) => checked).map(({ ref }) => ref),
      question.items[4].ref,
    ];
    assert.deepEqual(
      reviewedRefs.map(({ id }) => id),
      [
        "skill:alpha-site-check",
        "skill:release-notes",
        "tool:alpha-search",
        "tool:alpha-fetch",
      ],
    );

    const result = await answerSaveQuestion(
      question,
      {
        choice: "save",
        name: question.suggestedName,
        selected: reviewedRefs,
      },
      trackedPut,
    );

    assert.equal(result.status, "saved");
    assert.equal(writes, 1);

    const reopened = await openLibrary(libraryDir).list();
    assert.equal(reopened.unreadable.length, 0);
    assert.equal(reopened.entries.length, 1);
    assert.equal(reopened.entries[0].name, "review-docs-site");
    assert.equal(reopened.entries[0].origin, "saved");

    const parsed = readBelt(reopened.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, "review-docs-site");
    assert.deepEqual(parsed.belt.items, [
      usedSkillA,
      usedSkillOther,
      {
        kind: "tool",
        server: "alpha-tools",
        package: "npm:@example/alpha-tools@1.0.0",
        tools: [
          { name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` },
          { name: "fetch_page", fingerprint: `sha256:${"3".repeat(64)}` },
        ],
      },
    ]);
  });
});

test("selecting identically named tools on both servers preserves separate groups and pins", async () => {
  await withTempDir(async (root) => {
    const events = await recordFirstUseEvents(join(root, "events"));
    const question = buildSaveQuestion({
      candidates,
      events: events.list(),
      job: "Compare search tools",
      takenNames: [],
    });

    const libraryDir = join(root, "library");
    const library = openLibrary(libraryDir);
    // Explicitly add beta-tools/search_docs alongside the initially checked items.
    const reviewedRefs = [
      ...question.items.filter(({ checked }) => checked).map(({ ref }) => ref),
      question.items[5].ref,
    ];

    const result = await answerSaveQuestion(
      question,
      {
        choice: "save",
        name: question.suggestedName,
        selected: reviewedRefs,
      },
      (text, origin) => library.put(text, origin),
    );

    assert.equal(result.status, "saved");
    const reopened = await openLibrary(libraryDir).list();
    assert.equal(reopened.entries.length, 1);
    const parsed = readBelt(reopened.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [
      usedSkillA,
      usedSkillOther,
      usedToolAlpha,
      unusedToolBeta,
    ]);
  });
});

test("suggested name survives validation retries and saves when retried", async () => {
  await withTempDir(async (root) => {
    const events = await recordFirstUseEvents(join(root, "events"));
    const question = buildSaveQuestion({
      candidates,
      events: events.list(),
      job: "Check docs links",
      takenNames: ["check-docs-links"],
    });

    assert.equal(question.suggestedName, "check-docs-links-2");
    const initialHtml = renderPage(saveQuestionView(question));
    assert.equal(extractNameInputValue(initialHtml), "check-docs-links-2");

    const libraryDir = join(root, "library");
    const library = openLibrary(libraryDir);
    let writes = 0;
    const trackedPut = async (text, origin) => {
      writes++;
      return library.put(text, origin);
    };

    const emptyRetry = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: [question.suggestedName],
        selected: [],
      },
      trackedPut,
    );
    assert.equal(emptyRetry.result.status, "invalid");
    assert.equal(writes, 0);
    assert.equal(
      extractNameInputValue(renderPage(emptyRetry.view)),
      "check-docs-links-2",
    );

    const invalidIndexRetry = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        selected: ["99"],
      },
      trackedPut,
    );
    assert.equal(invalidIndexRetry.result.status, "invalid");
    assert.equal(writes, 0);
    const retryName = extractNameInputValue(renderPage(invalidIndexRetry.view));
    assert.equal(retryName, "check-docs-links-2");

    const saved = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: [retryName],
        selected: ["0", "2", "3"],
      },
      trackedPut,
    );
    assert.equal(saved.result.status, "saved");
    assert.equal(writes, 1);

    const reopened = await openLibrary(libraryDir).list();
    assert.equal(reopened.entries.length, 1);
    assert.equal(reopened.entries[0].name, "check-docs-links-2");
    const parsed = readBelt(reopened.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [
      usedSkillA,
      usedSkillOther,
      usedToolAlpha,
    ]);
  });
});

test("declining or opting out writes no belt even with items selected", async () => {
  await withTempDir(async (root) => {
    const events = await recordFirstUseEvents(join(root, "events"));
    const question = buildSaveQuestion({
      candidates,
      events: events.list(),
      job: "No write check",
      takenNames: [],
    });

    const libraryDir = join(root, "library");
    const library = openLibrary(libraryDir);
    let writes = 0;
    const trackedPut = async (text, origin) => {
      writes++;
      return library.put(text, origin);
    };

    const allRefs = question.items.map(({ ref }) => ref);
    const decline = await answerSaveQuestion(
      question,
      { choice: "not-now", name: "should-not-save", selected: allRefs },
      trackedPut,
    );
    assert.deepEqual(decline, { status: "not-saved" });

    const optOut = await answerSaveQuestion(
      question,
      {
        choice: "never-in-project",
        name: "should-not-save",
        selected: allRefs,
      },
      trackedPut,
    );
    assert.deepEqual(optOut, { status: "opt-out" });

    const screenDecline = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["not-now"],
        name: ["should-not-save"],
        selected: ["0", "1", "2", "3", "4", "5"],
      },
      trackedPut,
    );
    assert.deepEqual(screenDecline.result, { status: "not-saved" });

    const screenOptOut = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["never-in-project"],
        name: ["should-not-save"],
        selected: ["0", "1", "2", "3", "4", "5"],
      },
      trackedPut,
    );
    assert.deepEqual(screenOptOut.result, { status: "opt-out" });

    assert.equal(writes, 0);
    assert.equal((await openLibrary(libraryDir).list()).entries.length, 0);
  });
});
