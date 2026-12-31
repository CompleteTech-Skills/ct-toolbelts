import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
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

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_LOCAL = `sha256:${"1".repeat(64)}`;
const FP_REMOTE = `sha256:${"2".repeat(64)}`;

const IMPORT_TEXT = `format_version: 1
name: rediscovery-belt
version: 4.2.0
description: A synthetic imported mixed belt
items:
  - kind: skill
    name: available-guide
    repo: github.com/example-org/open-skills
    path: skills/available-guide
    commit: ${COMMIT_A}
  - kind: skill
    name: inaccessible-helper
    repo: github.com/example-org/private-skills
    path: skills/inaccessible-helper
    commit: ${COMMIT_B}
  - kind: tool
    server: absent-local-server
    tools:
      - name: local_check
        fingerprint: ${FP_LOCAL}
  - kind: tool
    server: available-remote-server
    package: npm:@example-org/remote-tools@1.2.3
    tools:
      - name: remote_check
        fingerprint: ${FP_REMOTE}
`;

async function createTempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "recipient-belt-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    // The fixture models a recipient's imported library record containing a
    // sender-local server, which the portable import validator cannot create.
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-31T12:00:00.000Z"),
  });
}

function choiceForm(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

function restrictedAvailability() {
  return {
    repoAccess(repo) {
      return repo.endsWith("/private-skills") ? "no-access" : "readable";
    },
    serverPresent(server) {
      return server === "available-remote-server";
    },
  };
}

function recoveredAvailability() {
  return {
    repoAccess: () => "readable",
    serverPresent: () => true,
  };
}

test("choosing an imported belt remainder preserves missing entries for a later recipient", async (t) => {
  const root = await createTempRoot(t);
  const importer = makeLibrary(root);
  const stored = await importer.put(IMPORT_TEXT, "imported");
  assert.equal(stored.status, "stored");
  const original = {
    text: stored.entry.text,
    version: stored.entry.version,
    origin: stored.entry.origin,
  };
  assert.equal(original.text, IMPORT_TEXT);
  assert.equal(original.version, "4.2.0");
  assert.equal(original.origin, "imported");

  const assertStoredOriginal = async (library) => {
    const entry = await library.get(stored.entry.id);
    assert.ok(entry);
    assert.deepEqual(
      { text: entry.text, version: entry.version, origin: entry.origin },
      original,
    );
  };

  const importedBelt = readBelt(stored.entry.text, "local").belt;
  const firstReview = reviewRecipientAvailability(
    importedBelt,
    restrictedAvailability(),
  );
  assert.deepEqual(
    firstReview.availability.unavailable.map(({ label, reason }) => [
      label,
      reason,
    ]),
    [
      ["inaccessible-helper", "repo-no-access"],
      ["absent-local-server", "server-without-address"],
    ],
  );
  const firstHtml = renderPage(recipientChoiceView(firstReview));
  for (const [name, reason] of [
    ["inaccessible-helper", "Repository not accessible"],
    ["absent-local-server", "Local server not present and has no address"],
  ]) {
    assert.ok(firstHtml.includes(name));
    assert.ok(firstHtml.includes(reason));
  }
  assert.ok(firstHtml.includes("local_check"));
  assert.ok(firstHtml.includes("available-guide"));
  assert.ok(firstHtml.includes("available-remote-server"));

  const remainder = readRecipientChoice(
    choiceForm(firstReview, "load-rest"),
    firstReview,
  );
  assert.equal(remainder.status, "continue");
  assert.deepEqual(
    remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:available-guide", "tool:available-remote-server"],
  );
  await assertStoredOriginal(importer);

  const cancellation = readRecipientChoice(
    choiceForm(firstReview, "cancel"),
    firstReview,
  );
  assert.equal(cancellation.status, "cancelled");
  assert.deepEqual(cancellation.items, []);
  await assertStoredOriginal(importer);

  const secondCaller = makeLibrary(root);
  const reopened = await secondCaller.get(stored.entry.id);
  assert.ok(reopened);
  assert.deepEqual(
    { text: reopened.text, version: reopened.version, origin: reopened.origin },
    original,
  );
  const secondReview = reviewRecipientAvailability(
    readBelt(reopened.text, "local").belt,
    recoveredAvailability(),
  );
  assert.deepEqual(secondReview.availability.unavailable, []);
  assert.deepEqual(secondReview.availability.choices, ["load-all", "cancel"]);
  const allItems = readRecipientChoice(
    choiceForm(secondReview, "load-all"),
    secondReview,
  );
  assert.equal(allItems.status, "continue");
  assert.deepEqual(
    allItems.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    [
      "skill:available-guide",
      "skill:inaccessible-helper",
      "tool:absent-local-server",
      "tool:available-remote-server",
    ],
  );
  await assertStoredOriginal(secondCaller);
});
