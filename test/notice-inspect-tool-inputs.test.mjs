import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createUpdateNoticePageActions } from "../packages/picker/src/update-notice-page-actions.ts";

const softWarning = {
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
};

function tool(server, previousFingerprint, currentFingerprint) {
  return {
    decision: softWarning,
    changedItem: {
      kind: "tool",
      name: "lookup",
      server,
      previousFingerprint,
      currentFingerprint,
      changedFields: ["inputSchema"],
    },
  };
}

function token(server, previousFingerprint, currentFingerprint) {
  return JSON.stringify([
    JSON.stringify(["tool", server, "lookup"]),
    previousFingerprint,
    currentFingerprint,
  ]);
}

function submit(action, values = {}) {
  return { action: [action], ...values };
}

async function definitions(before, after) {
  return {
    before,
    after,
    previousFingerprint: await toolFingerprint(before),
    currentFingerprint: await toolFingerprint(after),
  };
}

test("same-name tools use server and both fingerprints to select definitions", async () => {
  const alphaBefore = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  };
  const alphaAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, region: { type: "string" } },
      required: ["region"],
    },
  };
  const betaBefore = {
    name: "lookup",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  };
  const betaAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { query: { type: "number" } },
    },
  };
  const alpha = await definitions(alphaBefore, alphaAfter);
  const beta = await definitions(betaBefore, betaAfter);
  const entries = [
    tool("alpha", alpha.previousFingerprint, alpha.currentFingerprint),
    tool("beta", beta.previousFingerprint, beta.currentFingerprint),
  ];
  const handlers = createUpdateNoticePageActions(
    () => entries,
    (key) =>
      key.server === "alpha"
        ? { ...key, before: alpha.before, after: alpha.after }
        : { ...key, before: beta.before, after: beta.after },
  );

  const opened = await handlers.actions["open-change-comparison"](
    submit("open-change-comparison", {
      change: [
        token("alpha", alpha.previousFingerprint, alpha.currentFingerprint),
      ],
    }),
  );
  assert.match(opened.main, /Comparing tool: lookup on server alpha/);
  assert.match(opened.main, /Previous version:/);
  assert.match(opened.main, /current version:/);
  assert.match(opened.main, /Added required: region/);
  assert.match(opened.main, /lookup on server alpha changed/);
});

test("missing and incorrectly keyed definitions retain the warning fallback", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "number" } } },
  };
  const previousFingerprint = await toolFingerprint(before);
  const currentFingerprint = await toolFingerprint(after);
  for (const reader of [
    undefined,
    () => ({
      server: "other-server",
      tool: "lookup",
      previousFingerprint,
      currentFingerprint,
      before,
      after,
    }),
  ]) {
    const handlers = createUpdateNoticePageActions(
      () => [tool("alpha", previousFingerprint, currentFingerprint)],
      reader,
    );
    const opened = await handlers.actions["open-change-comparison"](
      submit("open-change-comparison", {
        change: [token("alpha", previousFingerprint, currentFingerprint)],
      }),
    );
    assert.match(opened.main, /Changed fields: inputSchema/);
    assert.match(opened.main, /Previous version:/);
    assert.match(opened.main, /current version:/);
  }
});

test("late definitions for a replaced fingerprint cannot attach to another change", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "number" } } },
  };
  const replacement = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "boolean" } } },
  };
  const previousFingerprint = await toolFingerprint(before);
  const currentFingerprint = await toolFingerprint(after);
  const replacementFingerprint = await toolFingerprint(replacement);
  let snapshot = [tool("alpha", previousFingerprint, currentFingerprint)];
  let finishRead;
  const handlers = createUpdateNoticePageActions(
    () => snapshot,
    () =>
      new Promise((resolve) => {
        finishRead = resolve;
      }),
  );

  await handlers.page();
  const opening = handlers.actions["open-change-comparison"](
    submit("open-change-comparison", {
      change: [token("alpha", previousFingerprint, currentFingerprint)],
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  snapshot = [tool("alpha", previousFingerprint, replacementFingerprint)];
  finishRead({
    server: "alpha",
    tool: "lookup",
    previousFingerprint,
    currentFingerprint,
    before,
    after,
  });
  const opened = await opening;
  assert.match(opened.main, /Supersedes previously viewed change/);
  assert.match(opened.main, new RegExp(replacementFingerprint));
  assert.doesNotMatch(opened.main, /Changed definition: id/);

  const returned = await handlers.actions["return-to-change-list"](
    submit("return-to-change-list"),
  );
  assert.match(returned.main, /data-unread="true"/);
  assert.match(returned.main, /position 1 of 1/);
});

test("returning to unread warnings keeps the skill comparison link", async () => {
  const previousCommit = "a".repeat(40);
  const currentCommit = "b".repeat(40);
  const handlers = createUpdateNoticePageActions(() => [
    {
      decision: softWarning,
      folder: "skills/example",
      changedItem: {
        kind: "skill",
        name: "example",
        repository: "github.com/example/repo",
        previousCommit,
        currentCommit,
      },
    },
  ]);
  const opened = await handlers.actions["open-change-comparison"](
    submit("open-change-comparison", {
      change: [
        JSON.stringify([
          JSON.stringify([
            "skill",
            "github.com/example/repo",
            "skills/example",
          ]),
          previousCommit,
          currentCommit,
        ]),
      ],
    }),
  );
  assert.match(
    opened.main,
    /href="https:\/\/github\.com\/example\/repo\/compare\//,
  );
  const returned = await handlers.actions["return-to-change-list"](
    submit("return-to-change-list"),
  );
  assert.match(
    returned.main,
    /href="https:\/\/github\.com\/example\/repo\/compare\//,
  );
  assert.match(returned.main, /data-unread="true"/);
});
