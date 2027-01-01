import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNoticePageActions } from "../packages/picker/src/update-notice-page-actions.ts";

const softWarning = {
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
};
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const commitC = "c".repeat(40);
const fingerprintA = `sha256:${"1".repeat(64)}`;
const fingerprintB = `sha256:${"2".repeat(64)}`;
const fingerprintC = `sha256:${"3".repeat(64)}`;

function skill(folder, previousCommit = commitA, currentCommit = commitB) {
  return {
    decision: softWarning,
    folder,
    changedItem: {
      kind: "skill",
      name: "shared-name",
      repository: "github.com/example/repo",
      previousCommit,
      currentCommit,
    },
  };
}

function tool(
  previousFingerprint = fingerprintA,
  currentFingerprint = fingerprintB,
) {
  return {
    decision: softWarning,
    changedItem: {
      kind: "tool",
      name: "shared-name",
      server: "example-server",
      previousFingerprint,
      currentFingerprint,
      changedFields: ["description"],
    },
  };
}

function submit(action, values = {}) {
  return { action: [action], ...values };
}

test("picker page connects unread notices, full item identity, versions, and links", async () => {
  const entries = [skill("skills/one"), tool()];
  const handlers = createUpdateNoticePageActions(() => entries);
  const page = await handlers.page();

  assert.match(page, /2 unread update warnings/);
  assert.match(page, /skills\/one/);
  assert.match(page, /shared-name on server example-server/);
  assert.match(page, new RegExp(commitA));
  assert.match(page, new RegExp(commitB));
  assert.match(page, /href="https:\/\/github\.com\/example\/repo\/compare\//);
  assert.match(page, /target="_blank"/);
  assert.doesNotMatch(page, /action" value="(approve|mark-reviewed|dismiss)"/);
});

test("two folders in one repository remain distinct when notices reorder", async () => {
  let snapshot = [skill("skills/alpha"), skill("skills/beta")];
  const handlers = createUpdateNoticePageActions(() => snapshot);
  await handlers.page();
  let result = await handlers.actions["open-change-comparison"](
    submit("open-change-comparison", {
      change: [
        JSON.stringify([
          JSON.stringify(["skill", "github.com/example/repo", "skills/alpha"]),
          commitA,
          commitB,
        ]),
      ],
    }),
  );
  assert.match(result.main, /Comparing skill: shared-name \(skills\/alpha\)/);

  snapshot = [snapshot[1], snapshot[0]];
  result = await handlers.actions["return-to-change-list"](
    submit("return-to-change-list"),
  );
  assert.match(result.main, /warning-row-2"[^>]*aria-current="true"/);
  assert.match(result.main, /position 2 of 2/);
});

test("refresh during review leaves a replacement change unread", async () => {
  let snapshot = [skill("skills/reviewed")];
  const handlers = createUpdateNoticePageActions(() => snapshot);
  await handlers.page();
  const opened = await handlers.actions["open-change-comparison"](
    submit("open-change-comparison", {
      change: [
        JSON.stringify([
          JSON.stringify([
            "skill",
            "github.com/example/repo",
            "skills/reviewed",
          ]),
          commitA,
          commitB,
        ]),
      ],
    }),
  );
  assert.match(opened.main, /Comparing skill/);

  snapshot = [skill("skills/reviewed", commitA, commitC)];
  const returned = await handlers.actions["return-to-change-list"](
    submit("return-to-change-list"),
  );
  assert.match(returned.main, /Supersedes previously viewed change/);
  assert.match(returned.main, new RegExp(commitC));
  assert.match(returned.main, /data-unread="true"/);
});

test("page navigation reconciles reordered and disappearing snapshots", async () => {
  let snapshot = [skill("skills/alpha"), tool()];
  const handlers = createUpdateNoticePageActions(() => snapshot);
  await handlers.page();
  const opened = await handlers.actions["open-change-comparison"](
    submit("open-change-comparison", {
      change: [
        JSON.stringify([
          JSON.stringify(["skill", "github.com/example/repo", "skills/alpha"]),
          commitA,
          commitB,
        ]),
      ],
    }),
  );
  assert.match(opened.main, /Comparing skill/);

  snapshot = [tool(), skill("skills/alpha")];
  const reorderedPage = await handlers.page();
  assert.match(reorderedPage, /Comparing skill/);
  const returned = await handlers.actions["return-to-change-list"](
    submit("return-to-change-list"),
  );
  assert.match(returned.main, /warning-row-2"[^>]*aria-current="true"/);

  snapshot = [];
  const gonePage = await handlers.page();
  assert.match(gonePage, /No update warnings remain/);
  assert.match(gonePage, /no longer present/i);
});

test("a second update arriving during review supersedes the viewed version", async () => {
  let snapshot = [tool()];
  const handlers = createUpdateNoticePageActions(() => snapshot);
  await handlers.page();
  const token = JSON.stringify([
    JSON.stringify(["tool", "example-server", "shared-name"]),
    fingerprintA,
    fingerprintB,
  ]);
  const opened = await handlers.actions["open-change-comparison"](
    submit("open-change-comparison", { change: [token] }),
  );
  assert.match(opened.main, /Comparing tool/);

  snapshot = [tool(fingerprintA, fingerprintC)];
  const page = await handlers.page();
  assert.match(page, /Supersedes previously viewed change/);
  assert.match(page, new RegExp(fingerprintC));
  assert.match(page, /data-unread="true"/);
});
