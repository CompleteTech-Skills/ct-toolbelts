import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const PRIVATE_REPO = "github.com/example-org/private-skills";
const PUBLIC_REPO = "github.com/example-org/public-skills";
const PATH_FIRST = "skills/first";
const PATH_SECOND = "skills/second";
const PATH_GUIDE = "skills/guide";
const COMMIT_A = "1".repeat(40);
const COMMIT_B = "2".repeat(40);
const COMMIT_C = "3".repeat(40);
const SERVER_NAME = "site-tools";
const SERVER_PACKAGE = "npm:@example-org/site-tools@1.2.3";
const FP_LINKS = `sha256:${"a".repeat(64)}`;
const FP_IMAGES = `sha256:${"b".repeat(64)}`;

function buildPortableBelt() {
  return {
    format_version: 1,
    name: "recipient-recheck-reopen",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "private-first",
        repo: PRIVATE_REPO,
        path: PATH_FIRST,
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "private-second",
        repo: PRIVATE_REPO,
        path: PATH_SECOND,
        commit: COMMIT_B,
      },
      {
        kind: "skill",
        name: "public-guide",
        repo: PUBLIC_REPO,
        path: PATH_GUIDE,
        commit: COMMIT_C,
      },
      {
        kind: "tool",
        server: SERVER_NAME,
        package: SERVER_PACKAGE,
        tools: [
          { name: "check_links", fingerprint: FP_LINKS },
          { name: "check_images", fingerprint: FP_IMAGES },
        ],
      },
    ],
  };
}

function serializeBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function parsePortableBelt(text) {
  const parsed = readBelt(text, "portable");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `expected valid portable belt: ${JSON.stringify(parsed.problems)}`,
    );
  }
  return parsed.belt;
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "recipient-recheck-reopen-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function factsFor(privateAccess) {
  return {
    repoAccess(repo) {
      if (repo === PRIVATE_REPO) return privateAccess;
      if (repo === PUBLIC_REPO) return "readable";
      throw new Error(`unexpected repository lookup: ${repo}`);
    },
    serverPresent(server) {
      throw new Error(
        `addressed server ${server} must not trigger a local presence check`,
      );
    },
  };
}

function choiceForm(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

function itemKey(item) {
  if (item.kind === "skill") {
    return `skill:${item.repo}:${item.path}:${item.commit}`;
  }
  return `tool:${item.server}:${item.tools.map((tool) => tool.name).join(",")}`;
}

function assertUnaffectedRemainder(items) {
  assert.deepEqual(items.map(itemKey), [
    `skill:${PUBLIC_REPO}:${PATH_GUIDE}:${COMMIT_C}`,
    `tool:${SERVER_NAME}:check_links,check_images`,
  ]);
  const serverItem = items[1];
  assert.equal(serverItem.kind, "tool");
  assert.equal(serverItem.package, SERVER_PACKAGE);
  assert.deepEqual(serverItem.tools, [
    { name: "check_links", fingerprint: FP_LINKS },
    { name: "check_images", fingerprint: FP_IMAGES },
  ]);
}

function assertAffectedPair(unavailable, expectedReason) {
  assert.deepEqual(
    unavailable.map((entry) => ({
      name: entry.item.name,
      repo: entry.item.repo,
      path: entry.item.path,
      commit: entry.item.commit,
      reason: entry.reason,
    })),
    [
      {
        name: "private-first",
        repo: PRIVATE_REPO,
        path: PATH_FIRST,
        commit: COMMIT_A,
        reason: expectedReason,
      },
      {
        name: "private-second",
        repo: PRIVATE_REPO,
        path: PATH_SECOND,
        commit: COMMIT_B,
        reason: expectedReason,
      },
    ],
  );
}

test("reopening the same imported portable belt reflects unknown, denied, and readable access while preserving the full stored belt", async (t) => {
  const root = await makeTempRoot(t);
  const originalBelt = buildPortableBelt();
  const storedText = serializeBelt(originalBelt);

  const writer = openLibrary(root);
  const stored = await writer.put(storedText, "imported");
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.origin, "imported");

  const storedPath = join(root, `${stored.entry.id}.json`);
  const bytesBefore = await readFile(storedPath, "utf8");

  // Session 1: private repository access is unknown.
  const sessionOneReader = openLibrary(root);
  const sessionOneEntry = await sessionOneReader.get(stored.entry.id);
  assert.ok(sessionOneEntry);
  assert.equal(sessionOneEntry.origin, "imported");
  assert.equal(sessionOneEntry.text, storedText);

  const sessionOneBelt = parsePortableBelt(sessionOneEntry.text);
  const sessionOneReview = reviewRecipientAvailability(
    sessionOneBelt,
    factsFor("unknown"),
  );
  assertAffectedPair(
    sessionOneReview.availability.unavailable,
    "repo-not-checked",
  );
  assertUnaffectedRemainder(sessionOneReview.availability.available);
  assert.deepEqual(sessionOneReview.availability.choices, [
    "load-rest",
    "cancel",
  ]);

  const sessionOneHtml = renderPage(recipientChoiceView(sessionOneReview));
  assert.ok(sessionOneHtml.includes(PATH_FIRST));
  assert.ok(sessionOneHtml.includes(PATH_SECOND));
  assert.ok(sessionOneHtml.includes("Repository access could not be checked"));
  assert.ok(sessionOneHtml.includes(SERVER_NAME));
  assert.ok(sessionOneHtml.includes("check_links"));
  assert.ok(sessionOneHtml.includes("check_images"));

  const sessionOneCancel = readRecipientChoice(
    choiceForm(sessionOneReview, "cancel"),
    sessionOneReview,
  );
  assert.equal(sessionOneCancel.status, "cancelled");
  assert.deepEqual(sessionOneCancel.items, []);

  const sessionOneLoadRest = readRecipientChoice(
    choiceForm(sessionOneReview, "load-rest"),
    sessionOneReview,
  );
  assert.equal(sessionOneLoadRest.status, "continue");
  assert.equal(sessionOneLoadRest.choice, "load-rest");
  assertUnaffectedRemainder(sessionOneLoadRest.items);
  assert.equal(await readFile(storedPath, "utf8"), bytesBefore);

  // Session 2: reopen the same library copy when access is denied.
  const sessionTwoReader = openLibrary(root);
  const sessionTwoEntry = await sessionTwoReader.get(stored.entry.id);
  assert.ok(sessionTwoEntry);
  assert.equal(sessionTwoEntry.origin, "imported");
  assert.equal(sessionTwoEntry.text, storedText);

  const sessionTwoBelt = parsePortableBelt(sessionTwoEntry.text);
  const sessionTwoReview = reviewRecipientAvailability(
    sessionTwoBelt,
    factsFor("no-access"),
  );
  assert.notEqual(sessionTwoReview.reviewId, sessionOneReview.reviewId);
  assertAffectedPair(
    sessionTwoReview.availability.unavailable,
    "repo-no-access",
  );
  assertUnaffectedRemainder(sessionTwoReview.availability.available);
  assert.deepEqual(sessionTwoReview.availability.choices, [
    "load-rest",
    "cancel",
  ]);

  const sessionTwoHtml = renderPage(recipientChoiceView(sessionTwoReview));
  assert.ok(sessionTwoHtml.includes(PATH_FIRST));
  assert.ok(sessionTwoHtml.includes(PATH_SECOND));
  assert.ok(sessionTwoHtml.includes("Repository not accessible"));

  const staleChoice = readRecipientChoice(
    choiceForm(sessionOneReview, "load-rest"),
    sessionTwoReview,
  );
  assert.equal(staleChoice.status, "refreshed");
  assert.equal(staleChoice.reason, "stale-review");
  assert.deepEqual(staleChoice.items, []);

  const sessionTwoCancel = readRecipientChoice(
    choiceForm(sessionTwoReview, "cancel"),
    sessionTwoReview,
  );
  assert.equal(sessionTwoCancel.status, "cancelled");
  assert.deepEqual(sessionTwoCancel.items, []);

  const sessionTwoLoadRest = readRecipientChoice(
    choiceForm(sessionTwoReview, "load-rest"),
    sessionTwoReview,
  );
  assert.equal(sessionTwoLoadRest.status, "continue");
  assert.equal(sessionTwoLoadRest.choice, "load-rest");
  assertUnaffectedRemainder(sessionTwoLoadRest.items);
  assert.equal(await readFile(storedPath, "utf8"), bytesBefore);

  // Session 3: reopen the same library copy when access is readable.
  const sessionThreeReader = openLibrary(root);
  const sessionThreeEntry = await sessionThreeReader.get(stored.entry.id);
  assert.ok(sessionThreeEntry);
  assert.equal(sessionThreeEntry.origin, "imported");
  assert.equal(sessionThreeEntry.text, storedText);

  const sessionThreeBelt = parsePortableBelt(sessionThreeEntry.text);
  const sessionThreeReview = reviewRecipientAvailability(
    sessionThreeBelt,
    factsFor("readable"),
  );
  assert.notEqual(sessionThreeReview.reviewId, sessionOneReview.reviewId);
  assert.notEqual(sessionThreeReview.reviewId, sessionTwoReview.reviewId);
  assert.deepEqual(sessionThreeReview.availability.unavailable, []);
  assert.deepEqual(sessionThreeReview.availability.available.map(itemKey), [
    `skill:${PRIVATE_REPO}:${PATH_FIRST}:${COMMIT_A}`,
    `skill:${PRIVATE_REPO}:${PATH_SECOND}:${COMMIT_B}`,
    `skill:${PUBLIC_REPO}:${PATH_GUIDE}:${COMMIT_C}`,
    `tool:${SERVER_NAME}:check_links,check_images`,
  ]);
  assert.deepEqual(sessionThreeReview.availability.choices, [
    "load-all",
    "cancel",
  ]);

  const refusedLoadRest = readRecipientChoice(
    choiceForm(sessionThreeReview, "load-rest"),
    sessionThreeReview,
  );
  assert.equal(refusedLoadRest.status, "needs-choice");
  assert.equal(refusedLoadRest.reason, "invalid-choice");
  assert.deepEqual(refusedLoadRest.items, []);

  const sessionThreeCancel = readRecipientChoice(
    choiceForm(sessionThreeReview, "cancel"),
    sessionThreeReview,
  );
  assert.equal(sessionThreeCancel.status, "cancelled");
  assert.deepEqual(sessionThreeCancel.items, []);

  const sessionThreeLoadAll = readRecipientChoice(
    choiceForm(sessionThreeReview, "load-all"),
    sessionThreeReview,
  );
  assert.equal(sessionThreeLoadAll.status, "continue");
  assert.equal(sessionThreeLoadAll.choice, "load-all");
  assert.deepEqual(
    sessionThreeLoadAll.items.map(itemKey),
    originalBelt.items.map(itemKey),
  );

  // Confirm the full stored belt file survived every session and pure selection.
  assert.equal(await readFile(storedPath, "utf8"), bytesBefore);
  const finalEntry = await openLibrary(root).get(stored.entry.id);
  assert.ok(finalEntry);
  assert.deepEqual(parsePortableBelt(finalEntry.text), originalBelt);
});
