import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryReplacement } from "../packages/core/src/library-replacement-review.ts";

const BELT_NAME = "origin-exchange-return";
const VERSION = "1.0.0";
const REPO = "github.com/example-org/exchange-skills";
const SKILL_PATH = "skills/exchange-check";
const SKILL_NAME = "exchange-check";
const SERVER_NAME = "exchange-tools";
const TOOL_NAME = "check_state";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

const COMMIT_SAVED = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_IMPORTED = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const COMMIT_PROPOSED = "cccccccccccccccccccccccccccccccccccccccc";

const ORIGIN_SAVED = {
  kind: "url",
  value: "https://saved.example.test/mcp",
};
const ORIGIN_IMPORTED = {
  kind: "package",
  value: "npm:@example/exchange-tools@1.0.0",
};
const ORIGIN_PROPOSED = {
  kind: "url",
  value: "https://proposed.example.test/mcp",
};

function portableBeltText({ commit, serverOrigin, description }) {
  const originLine =
    serverOrigin.kind === "url"
      ? `    url: ${serverOrigin.value}`
      : `    package: ${serverOrigin.value}`;
  return `${[
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${VERSION}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - verify origin exchange recovery",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${SKILL_NAME}`,
    `    repo: ${REPO}`,
    `    path: ${SKILL_PATH}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${SERVER_NAME}`,
    originLine,
    "    tools:",
    `      - name: ${TOOL_NAME}`,
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\n")}\n`;
}

const INITIAL_BY_ORIGIN = {
  saved: {
    commit: COMMIT_SAVED,
    serverOrigin: ORIGIN_SAVED,
    text: portableBeltText({
      commit: COMMIT_SAVED,
      serverOrigin: ORIGIN_SAVED,
      description: "Saved copy before origin exchange.",
    }),
  },
  imported: {
    commit: COMMIT_IMPORTED,
    serverOrigin: ORIGIN_IMPORTED,
    text: portableBeltText({
      commit: COMMIT_IMPORTED,
      serverOrigin: ORIGIN_IMPORTED,
      description: "Imported copy before origin exchange.",
    }),
  },
};

const PROPOSED_TEXT = portableBeltText({
  commit: COMMIT_PROPOSED,
  serverOrigin: ORIGIN_PROPOSED,
  description: "Proposed replacement after origin exchange.",
});

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-exchange-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function open(root, timestamp) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(timestamp),
  });
}

function readPins(text, origin) {
  const parsed = readForLibrary(text, origin);
  assert.equal(parsed.ok, true);
  const skill = parsed.belt.items.find((item) => item.kind === "skill");
  const tool = parsed.belt.items.find((item) => item.kind === "tool");
  assert.ok(skill && tool);
  return {
    commit: skill.commit,
    serverOrigin:
      tool.url !== undefined
        ? { kind: "url", value: tool.url }
        : { kind: "package", value: tool.package },
  };
}

for (const targetOrigin of ["saved", "imported"]) {
  const siblingOrigin = targetOrigin === "saved" ? "imported" : "saved";

  test(`stale ${targetOrigin} replacement is rejected when ${siblingOrigin} now holds the expected bytes`, async (t) => {
    const root = await makeRoot(t);
    const firstHandle = open(root, "2027-01-01T12:00:00.000Z");
    const secondHandle = open(root, "2027-01-01T12:05:00.000Z");

    const savedPut = await firstHandle.put(
      INITIAL_BY_ORIGIN.saved.text,
      "saved",
    );
    const importedPut = await firstHandle.put(
      INITIAL_BY_ORIGIN.imported.text,
      "imported",
    );
    assert.equal(savedPut.status, "stored");
    assert.equal(importedPut.status, "stored");

    const initial = {
      saved: savedPut.entry,
      imported: importedPut.entry,
    };
    assert.equal(initial.saved.name, initial.imported.name);
    assert.equal(initial.saved.version, VERSION);
    assert.equal(initial.imported.version, VERSION);
    assert.notEqual(initial.saved.id, initial.imported.id);
    assert.notEqual(initial.saved.text, initial.imported.text);

    const staleTarget = initial[targetOrigin];
    const staleSibling = initial[siblingOrigin];
    const staleReview = reviewLibraryReplacement(
      staleTarget,
      PROPOSED_TEXT,
      targetOrigin,
    );
    assert.equal(staleReview.status, "preview");
    assert.equal(staleReview.origin, targetOrigin);
    assert.equal(staleReview.oldVersion, VERSION);
    assert.equal(staleReview.proposedVersion, VERSION);
    assert.equal(staleReview.formattingOnly, false);
    assert.deepEqual(staleReview.changedSkills, [
      {
        repo: REPO,
        path: SKILL_PATH,
        name: SKILL_NAME,
        from: INITIAL_BY_ORIGIN[targetOrigin].commit,
        to: COMMIT_PROPOSED,
      },
    ]);
    assert.deepEqual(staleReview.changedServerOrigins, [
      {
        server: SERVER_NAME,
        from: INITIAL_BY_ORIGIN[targetOrigin].serverOrigin,
        to: ORIGIN_PROPOSED,
        tools: [TOOL_NAME],
      },
    ]);
    assert.deepEqual(staleReview.changedTools, []);
    assert.deepEqual(staleReview.added, []);
    assert.deepEqual(staleReview.removed, []);

    const exchangeTarget = await secondHandle.replaceIfUnchanged(
      staleTarget.id,
      staleTarget.text,
      staleSibling.text,
      targetOrigin,
    );
    const exchangeSibling = await secondHandle.replaceIfUnchanged(
      staleSibling.id,
      staleSibling.text,
      staleTarget.text,
      siblingOrigin,
    );
    assert.equal(exchangeTarget.status, "stored");
    assert.equal(exchangeSibling.status, "stored");
    assert.equal(exchangeTarget.entry.id, staleTarget.id);
    assert.equal(exchangeTarget.entry.origin, targetOrigin);
    assert.equal(exchangeTarget.entry.text, staleSibling.text);
    assert.equal(exchangeSibling.entry.id, staleSibling.id);
    assert.equal(exchangeSibling.entry.origin, siblingOrigin);
    assert.equal(exchangeSibling.entry.text, staleTarget.text);

    const targetPath = join(root, `${staleTarget.id}.json`);
    const siblingPath = join(root, `${staleSibling.id}.json`);
    const filesBeforeStale = (await readdir(root)).sort();
    const rawTargetBeforeStale = await readFile(targetPath, "utf8");
    const rawSiblingBeforeStale = await readFile(siblingPath, "utf8");

    const staleAttempt = await firstHandle.replaceIfUnchanged(
      staleTarget.id,
      staleTarget.text,
      PROPOSED_TEXT,
      targetOrigin,
    );
    assert.deepEqual(staleAttempt, { status: "changed" });

    assert.deepEqual((await readdir(root)).sort(), filesBeforeStale);
    assert.equal(await readFile(targetPath, "utf8"), rawTargetBeforeStale);
    assert.equal(await readFile(siblingPath, "utf8"), rawSiblingBeforeStale);

    const freshTarget = await firstHandle.get(staleTarget.id);
    const freshSibling = await firstHandle.get(staleSibling.id);
    assert.deepEqual(freshTarget, exchangeTarget.entry);
    assert.deepEqual(freshSibling, exchangeSibling.entry);

    const freshReview = reviewLibraryReplacement(
      freshTarget,
      PROPOSED_TEXT,
      targetOrigin,
    );
    assert.equal(freshReview.status, "preview");
    assert.equal(freshReview.origin, targetOrigin);
    assert.equal(freshReview.oldVersion, VERSION);
    assert.equal(freshReview.proposedVersion, VERSION);
    assert.equal(freshReview.formattingOnly, false);
    assert.deepEqual(freshReview.changedSkills, [
      {
        repo: REPO,
        path: SKILL_PATH,
        name: SKILL_NAME,
        from: INITIAL_BY_ORIGIN[siblingOrigin].commit,
        to: COMMIT_PROPOSED,
      },
    ]);
    assert.deepEqual(freshReview.changedServerOrigins, [
      {
        server: SERVER_NAME,
        from: INITIAL_BY_ORIGIN[siblingOrigin].serverOrigin,
        to: ORIGIN_PROPOSED,
        tools: [TOOL_NAME],
      },
    ]);
    assert.deepEqual(freshReview.changedTools, []);
    assert.deepEqual(freshReview.added, []);
    assert.deepEqual(freshReview.removed, []);

    const applied = await firstHandle.replaceIfUnchanged(
      freshTarget.id,
      freshTarget.text,
      PROPOSED_TEXT,
      targetOrigin,
    );
    assert.equal(applied.status, "stored");
    assert.equal(applied.entry.id, staleTarget.id);
    assert.equal(applied.entry.origin, targetOrigin);
    assert.equal(applied.entry.version, VERSION);
    assert.equal(applied.entry.text, PROPOSED_TEXT);

    const reopened = open(root, "2027-01-01T12:10:00.000Z");
    const reopenedTarget = await reopened.get(staleTarget.id);
    const reopenedSibling = await reopened.get(staleSibling.id);
    assert.deepEqual(reopenedTarget, applied.entry);
    assert.deepEqual(reopenedSibling, exchangeSibling.entry);

    assert.deepEqual(readPins(reopenedTarget.text, targetOrigin), {
      commit: COMMIT_PROPOSED,
      serverOrigin: ORIGIN_PROPOSED,
    });
    assert.deepEqual(readPins(reopenedSibling.text, siblingOrigin), {
      commit: INITIAL_BY_ORIGIN[targetOrigin].commit,
      serverOrigin: INITIAL_BY_ORIGIN[targetOrigin].serverOrigin,
    });

    const listing = await reopened.list();
    assert.deepEqual(listing.unreadable, []);
    assert.equal(listing.entries.length, 2);
    assert.deepEqual(
      listing.entries.find((entry) => entry.id === staleTarget.id),
      applied.entry,
    );
    assert.deepEqual(
      listing.entries.find((entry) => entry.id === staleSibling.id),
      exchangeSibling.entry,
    );
    assert.deepEqual(
      (await readdir(root)).sort(),
      [`${staleTarget.id}.json`, `${staleSibling.id}.json`].sort(),
    );
  });
}
