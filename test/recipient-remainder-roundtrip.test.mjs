import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

const BELT_YAML = `format_version: 1
name: recipient-roundtrip
version: 2.4.1
description: Preview remains available after a recipient choice.
items:
  - kind: skill
    name: alpha-skill
    repo: github.com/example-org/alpha-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta-skill
    repo: github.com/example-org/beta-skills
    path: skills/beta
    commit: ${COMMIT_B}
  - kind: skill
    name: gamma-skill
    repo: github.com/example-org/gamma-skills
    path: skills/gamma
    commit: ${COMMIT_C}
  - kind: tool
    server: local-db
    tools:
      - name: query_rows
        fingerprint: ${FP_1}
`;

function localFileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not run for a local file preview");
    },
  };
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("recipient remainder choice leaves the original import preview available for a fresh review", async () => {
  const preview = await previewImport(
    { kind: "file", path: "/fixture/recipient-roundtrip.yaml" },
    localFileDeps(BELT_YAML),
  );
  assert.equal(preview.status, "preview", JSON.stringify(preview));
  if (preview.status !== "preview") return;

  const unavailableFacts = {
    repoAccess: (repo) =>
      repo.endsWith("/beta-skills") ? "no-access" : "readable",
    serverPresent: (server) => server !== "local-db",
  };
  const shownReview = reviewRecipientAvailability(
    preview.belt,
    unavailableFacts,
  );

  assert.equal(shownReview.beltName, "recipient-roundtrip");
  assert.equal(shownReview.beltVersion, "2.4.1");
  assert.deepEqual(shownReview.availability.available, [
    preview.belt.items[0],
    preview.belt.items[2],
  ]);
  assert.deepEqual(
    shownReview.availability.unavailable.map(({ label, tools, reason }) => ({
      label,
      tools,
      reason,
    })),
    [
      { label: "beta-skill", tools: [], reason: "repo-no-access" },
      {
        label: "local-db",
        tools: ["query_rows"],
        reason: "server-without-address",
      },
    ],
  );

  const accepted = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    preview.belt,
    unavailableFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-rest");
  assert.deepEqual(accepted.items, [
    preview.belt.items[0],
    preview.belt.items[2],
  ]);
  assert.deepEqual(
    accepted.items.map((item) => item.kind === "skill" && item.commit),
    [COMMIT_A, COMMIT_C],
  );

  const cancelFacts = {
    repoAccess() {
      throw new Error("cancel must not recheck repository availability");
    },
    serverPresent() {
      throw new Error("cancel must not recheck server availability");
    },
  };
  const cancelled = recheckRecipientChoice(
    formValues(shownReview.reviewId, "cancel"),
    shownReview,
    preview.belt,
    cancelFacts,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  const restoredFacts = {
    repoAccess: () => "readable",
    serverPresent: (server) => server === "local-db",
  };
  const restoredReview = reviewRecipientAvailability(
    preview.belt,
    restoredFacts,
  );
  assert.equal(restoredReview.beltName, "recipient-roundtrip");
  assert.equal(restoredReview.beltVersion, "2.4.1");
  assert.deepEqual(restoredReview.availability.choices, ["load-all", "cancel"]);
  assert.deepEqual(restoredReview.availability.available, preview.belt.items);
  assert.deepEqual(restoredReview.availability.unavailable, []);
  assert.deepEqual(
    restoredReview.availability.available.map((item) =>
      item.kind === "skill" ? item.commit : item.tools[0].fingerprint,
    ),
    [COMMIT_A, COMMIT_B, COMMIT_C, FP_1],
  );
  assert.deepEqual(
    preview.belt.items.map((item) => item.kind),
    ["skill", "skill", "skill", "tool"],
  );
});
