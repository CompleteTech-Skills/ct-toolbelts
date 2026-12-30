import test from "node:test";
import assert from "node:assert/strict";
import { recipientOmissionSummary } from "../packages/picker/src/recipient-omission-summary.ts";

const skill = (name, path) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/shared-skills",
  path,
  commit: "0123456789abcdef0123456789abcdef01234567",
});

const server = {
  kind: "tool",
  server: "local-tools",
  tools: [
    { name: "read_local", fingerprint: "sha256:aaaa" },
    { name: "write_local", fingerprint: "sha256:bbbb" },
    { name: "inspect_local", fingerprint: "sha256:cccc" },
  ],
};

function review(overrides = {}) {
  return {
    beltName: "sample-belt",
    beltVersion: "1.0.0",
    reviewId: "review-1",
    availability: {
      available: [],
      unavailable: [],
      choices: ["load-rest", "cancel"],
    },
    ...overrides,
  };
}

function loadRest(reviewId = "review-1") {
  return { status: "continue", choice: "load-rest", reviewId, items: [] };
}

test("summarizes omitted skill folders and every tool on an unavailable server", () => {
  const recipientReview = review({
    availability: {
      available: [],
      unavailable: [
        {
          item: skill("one", "skills/one"),
          label: "one",
          tools: [],
          reason: "repo-no-access",
          message: "Repository access is unavailable.",
        },
        {
          item: skill("two", "skills/two"),
          label: "two",
          tools: [],
          reason: "repo-no-access",
          message: "Repository access is unavailable.",
        },
        {
          item: server,
          label: "local-tools",
          tools: ["read_local", "write_local", "inspect_local"],
          reason: "server-without-address",
          message: "The local server is not present and has no address.",
        },
      ],
      choices: ["load-rest", "cancel"],
    },
  });

  assert.equal(
    recipientOmissionSummary(recipientReview, loadRest()),
    [
      "Left out 2 skills and 3 tools.",
      "Skills:",
      "- github.com/example-org/shared-skills — skills/one",
      "- github.com/example-org/shared-skills — skills/two",
      "Servers:",
      "- local-tools — read_local, write_local, inspect_local — The local server is not present and has no address.",
    ].join("\n"),
  );
});

test("suppresses cancellation, stale reviews, load-all, and an empty omission list", () => {
  const recipientReview = review();
  assert.equal(
    recipientOmissionSummary(recipientReview, {
      status: "cancelled",
      items: [],
      message: "cancelled",
      view: {},
    }),
    null,
  );
  assert.equal(
    recipientOmissionSummary(recipientReview, loadRest("review-2")),
    null,
  );
  assert.equal(
    recipientOmissionSummary(recipientReview, {
      status: "continue",
      choice: "load-all",
      reviewId: "review-1",
      items: [],
    }),
    null,
  );
  assert.equal(recipientOmissionSummary(recipientReview, loadRest()), null);
});

test("load-all remains without an omission summary even when review lists unavailable items", () => {
  const recipientReview = review({
    availability: {
      available: [],
      unavailable: [
        {
          item: skill("private", "skills/private"),
          label: "private",
          tools: [],
          reason: "repo-no-access",
          message: "Repository not accessible.",
        },
      ],
      choices: ["load-rest", "cancel"],
    },
  });
  assert.equal(
    recipientOmissionSummary(recipientReview, {
      status: "continue",
      choice: "load-all",
      reviewId: "review-1",
      items: [],
    }),
    null,
  );
});

test("honors the explicit review ID used by the choice handler", () => {
  const recipientReview = review({
    availability: {
      available: [],
      unavailable: [
        {
          item: skill("private", "skills/private"),
          label: "private",
          tools: [],
          reason: "repo-no-access",
          message: "Repository not accessible.",
        },
      ],
      choices: ["load-rest", "cancel"],
    },
  });

  assert.match(
    recipientOmissionSummary(recipientReview, loadRest("custom-review"), {
      reviewId: "custom-review",
    }),
    /Left out 1 skill and 0 tools\./,
  );
  assert.equal(
    recipientOmissionSummary(recipientReview, loadRest("other-review"), {
      reviewId: "custom-review",
    }),
    null,
  );
});
