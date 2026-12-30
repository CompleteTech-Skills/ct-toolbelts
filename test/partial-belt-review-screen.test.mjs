import test from "node:test";
import assert from "node:assert/strict";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  createPartialBeltReview,
  partialBeltReviewView,
  PARTIAL_BELT_REVIEW_ACTION,
  readPartialBeltReviewAction,
} from "../packages/picker/src/partial-belt-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const goodScore = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);
const beltItems = [
  {
    kind: "skill",
    name: "synthetic",
    repo: "github.com/example/repo",
    path: "skills/synthetic",
    commit: "a".repeat(40),
  },
];

const ready = [
  { kind: "skill", name: "shared-name", shown: "prepared skill text" },
  { kind: "tool", server: "server-one", name: "inspect", shown: "one" },
  { kind: "tool", server: "server-two", name: "inspect", shown: "two" },
];

function action(review, choice) {
  return {
    action: [PARTIAL_BELT_REVIEW_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

test("shows a partly available server with qualified duplicate tool names and supplied reasons", async () => {
  const failures = [
    { label: "server-three", status: "waiting", reason: "server is starting" },
    { label: "server-four", status: "failed", reason: "permission denied" },
  ];
  const releases = [];
  let reviewed;
  const result = await loadBelt(beltItems, {
    async prepare() {
      return {
        ready,
        failed: failures,
        async release() {
          releases.push("released");
        },
      };
    },
    async keepRest(items, prepared) {
      reviewed = createPartialBeltReview(prepared, items);
      const html = renderPage(partialBeltReviewView(reviewed));
      assert.match(html, /Prepared skills/);
      assert.match(html, /Prepared tools \(server\/tool\)/);
      assert.match(html, /server-one\/inspect/);
      assert.match(html, /server-two\/inspect/);
      assert.match(html, /server is starting/);
      assert.match(html, /permission denied/);
      return (
        readPartialBeltReviewAction(action(reviewed, "keep"), reviewed)
          .status === "keep"
      );
    },
    async score() {
      return goodScore;
    },
    async confirmScore() {
      return true;
    },
  });

  assert.equal(result.status, "loaded");
  assert.deepEqual(result.items, ready);
  assert.deepEqual(releases, []);
});

test("changed remainder or failure reason invalidates the reviewed answer", () => {
  const first = createPartialBeltReview(ready, [
    { label: "server-three", status: "waiting", reason: "starting" },
  ]);
  const changedReason = createPartialBeltReview(ready, [
    { label: "server-three", status: "waiting", reason: "still starting" },
  ]);
  const changedReady = createPartialBeltReview(
    ready.slice(0, 2),
    first.failures,
  );

  assert.equal(
    readPartialBeltReviewAction(action(first, "keep"), changedReason).status,
    "stale",
  );
  assert.equal(
    readPartialBeltReviewAction(action(first, "keep"), changedReady).status,
    "stale",
  );
  assert.equal(
    readPartialBeltReviewAction(action(first, "keep"), first).status,
    "keep",
  );
});

test("an empty remainder can be reviewed and cancellation stays explicit", () => {
  const review = createPartialBeltReview([], []);
  const html = renderPage(partialBeltReviewView(review));
  assert.match(html, /Prepared skills/);
  assert.match(html, /Prepared tools/);
  assert.match(html, /Failed or waiting/);
  assert.match(html, /Keep prepared items/);
  assert.match(html, />Cancel</);
  assert.equal(
    readPartialBeltReviewAction(action(review, "cancel"), review).status,
    "cancelled",
  );
});

test("leaving without an answer remains unanswered through loadBelt", async () => {
  const releases = [];
  let reviewed;
  const result = await loadBelt(beltItems, {
    async prepare() {
      return {
        ready,
        failed: [
          { label: "server-three", status: "failed", reason: "offline" },
        ],
        async release() {
          releases.push("released");
        },
      };
    },
    async keepRest(failures, prepared) {
      reviewed = createPartialBeltReview(prepared, failures);
      return readPartialBeltReviewAction({}, reviewed).status === "keep"
        ? true
        : null;
    },
    async score() {
      return goodScore;
    },
    async confirmScore() {
      return true;
    },
  });

  assert.equal(result.status, "waiting");
  assert.equal(readPartialBeltReviewAction({}, reviewed).status, "unanswered");
  assert.deepEqual(releases, ["released"]);
});
