import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  EDIT_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  createContextQuestionActionLoop,
} from "../packages/picker/src/context-question-action-loop.ts";
import { startPicker } from "../packages/picker/src/picker-server.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
      writes.push(text);
      content = text;
    },
  };
}

function parseCookie(setCookieHeader) {
  assert.ok(typeof setCookieHeader === "string" && setCookieHeader.length > 0);
  return setCookieHeader.split(";", 1)[0];
}

async function openSession(url) {
  const origin = new URL(url).origin;
  const login = await fetch(url, { redirect: "manual" });
  assert.equal(login.status, 303);
  const cookie = parseCookie(login.headers.get("set-cookie"));

  async function getPage() {
    const response = await fetch(`${origin}/`, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 200);
    return response.text();
  }

  async function postAction(fields) {
    const response = await fetch(`${origin}/action`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams(fields),
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  return { getPage, postAction };
}

test("complete page and updates: two models, invalid entry corrected in place, skip, and later explicit edit", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const loop = createContextQuestionActionLoop(store);

  const modelA = { agent: "codex", model: "model-a" };
  const modelB = { agent: "codex", model: "model-b" };
  const unreported = { totalWindow: null, freeSpace: null };

  const initial = await loop.open({
    key: modelA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(initial.shouldPrompt, true);
  assert.ok(initial.view !== null);

  const controller = new AbortController();
  const picker = await startPicker(loop.handlers, {
    sessionEnded: controller.signal,
  });

  try {
    const session = await openSession(picker.url);

    // 1. Full HTML page shows question, agent, model, freeSpaceLabel, and estimate wording.
    const pageHtml = await session.getPage();
    assert.match(pageHtml, /^<!doctype html>/i);
    assert.match(pageHtml, /<title>Set context size<\/title>/);
    assert.match(pageHtml, /codex/);
    assert.match(pageHtml, /model-a/);
    assert.match(pageHtml, /Free space not known/);
    assert.match(pageHtml, /estimate/i);
    assert.match(
      pageHtml,
      new RegExp(`name="action" value="${SAVE_CONTEXT_SIZE_ACTION}"`),
    );
    assert.match(
      pageHtml,
      new RegExp(`name="action" value="${SKIP_CONTEXT_SIZE_ACTION}"`),
    );

    // 2. Invalid entry is rejected in place, keeps question visible, no writes.
    const invalid = await session.postAction({
      action: SAVE_CONTEXT_SIZE_ACTION,
      agent: modelA.agent,
      model: modelA.model,
      tokens: "500",
    });
    assert.equal(invalid.title, "Set context size");
    assert.match(invalid.announcement ?? "", /1,000/);
    assert.match(invalid.main, /class="error"/);
    assert.match(invalid.main, /codex/);
    assert.match(invalid.main, /model-a/);
    assert.match(invalid.main, /Free space not known/);
    assert.match(invalid.main, /estimate/i);
    assert.equal(file.writes.length, 0);

    // 3. Mismatched agent/model is refused with no side effects.
    const mismatch = await session.postAction({
      action: SAVE_CONTEXT_SIZE_ACTION,
      agent: modelB.agent,
      model: modelB.model,
      tokens: "64000",
    });
    assert.equal(mismatch.title, "Set context size");
    assert.match(mismatch.announcement ?? "", /does not match/i);
    assert.equal(file.writes.length, 0);

    // 4. Valid correction saves and returns to compact context summary with estimate wording.
    const saved = await session.postAction({
      action: SAVE_CONTEXT_SIZE_ACTION,
      agent: modelA.agent,
      model: modelA.model,
      tokens: "64000",
    });
    assert.equal(saved.title, "Context size");
    assert.equal(saved.announcement, null);
    assert.match(saved.main, /codex/);
    assert.match(saved.main, /model-a/);
    assert.match(saved.main, /Free space: 64000 tokens \(estimate\)/);
    assert.match(saved.main, /estimate/i);
    assert.match(
      saved.main,
      new RegExp(`name="action" value="${EDIT_CONTEXT_SIZE_ACTION}"`),
    );
    assert.doesNotMatch(
      saved.main,
      new RegExp(`name="action" value="${SAVE_CONTEXT_SIZE_ACTION}"`),
    );
    assert.equal(file.writes.length, 1);

    // 5. Reopening model A does not prompt again (summary directly).
    const reopenedA = await loop.open({
      key: modelA,
      report: unreported,
      personPresent: true,
    });
    assert.equal(reopenedA.shouldPrompt, false);
    assert.equal(reopenedA.view, null);
    const reopenedAPage = await session.getPage();
    assert.match(reopenedAPage, /<title>Context size<\/title>/);
    assert.match(reopenedAPage, /Free space: 64000 tokens \(estimate\)/);
    assert.match(reopenedAPage, /estimate/i);

    // 6. Switch to model B: still unasked, so flow prompts again for model B.
    const openedB = await loop.open({
      key: modelB,
      report: unreported,
      personPresent: true,
    });
    assert.equal(openedB.shouldPrompt, true);
    assert.ok(openedB.view !== null);
    const pageB = await session.getPage();
    assert.match(pageB, /<title>Set context size<\/title>/);
    assert.match(pageB, /codex/);
    assert.match(pageB, /model-b/);
    assert.match(pageB, /Free space not known/);
    assert.match(pageB, /estimate/i);

    // 7. Skip model B: returns to compact summary with edit button and estimate wording.
    const skippedB = await session.postAction({
      action: SKIP_CONTEXT_SIZE_ACTION,
      agent: modelB.agent,
      model: modelB.model,
    });
    assert.equal(skippedB.title, "Context size");
    assert.match(skippedB.main, /codex/);
    assert.match(skippedB.main, /model-b/);
    assert.match(skippedB.main, /Free space not known/);
    assert.match(skippedB.main, /estimate/i);
    assert.match(skippedB.main, /skipped/i);
    assert.match(
      skippedB.main,
      new RegExp(`name="action" value="${EDIT_CONTEXT_SIZE_ACTION}"`),
    );
    assert.equal(file.writes.length, 2);

    // 8. Mismatched edit request is refused without opening the form.
    const wrongEdit = await session.postAction({
      action: EDIT_CONTEXT_SIZE_ACTION,
      agent: modelA.agent,
      model: modelA.model,
    });
    assert.equal(wrongEdit.title, "Context size");
    assert.match(wrongEdit.announcement ?? "", /does not match/i);
    assert.match(wrongEdit.main, /model-b/);
    assert.doesNotMatch(
      wrongEdit.main,
      new RegExp(`name="action" value="${SAVE_CONTEXT_SIZE_ACTION}"`),
    );

    // 9. Explicit edit for model B opens the question form again.
    const editB = await session.postAction({
      action: EDIT_CONTEXT_SIZE_ACTION,
      agent: modelB.agent,
      model: modelB.model,
    });
    assert.equal(editB.title, "Set context size");
    assert.match(editB.main, /codex/);
    assert.match(editB.main, /model-b/);
    assert.match(editB.main, /Free space not known/);
    assert.match(editB.main, /estimate/i);
    assert.match(
      editB.main,
      new RegExp(`name="action" value="${SAVE_CONTEXT_SIZE_ACTION}"`),
    );

    // 10. Save a value for model B and verify model A remained unchanged.
    const savedB = await session.postAction({
      action: SAVE_CONTEXT_SIZE_ACTION,
      agent: modelB.agent,
      model: modelB.model,
      tokens: "128000",
    });
    assert.equal(savedB.title, "Context size");
    assert.match(savedB.main, /model-b/);
    assert.match(savedB.main, /Free space: 128000 tokens \(estimate\)/);
    assert.match(savedB.main, /estimate/i);
    assert.deepEqual(await store.get(modelA), { state: "set", tokens: 64000 });
    assert.deepEqual(await store.get(modelB), { state: "set", tokens: 128000 });
  } finally {
    controller.abort();
    await picker.close();
  }
});

test("uses flow decision when a reported value becomes available and when unattended", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const loop = createContextQuestionActionLoop(store);
  const key = { agent: "claude", model: "sonnet" };

  // Unattended: flow chooses not to prompt, summary shows estimate wording and edit form.
  const unattended = await loop.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: false,
  });
  assert.equal(unattended.shouldPrompt, false);
  assert.equal(unattended.view, null);
  const unattendedPage = await loop.handlers.page();
  assert.match(unattendedPage, /<title>Context size<\/title>/);
  assert.match(unattendedPage, /claude/);
  assert.match(unattendedPage, /sonnet/);
  assert.match(unattendedPage, /Free space not known/);
  assert.match(unattendedPage, /estimate/i);
  assert.match(
    unattendedPage,
    new RegExp(`name="action" value="${EDIT_CONTEXT_SIZE_ACTION}"`),
  );

  // When a reported value becomes available, flow stops prompting and summary is not an estimate.
  const reported = await loop.open({
    key,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reported.shouldPrompt, false);
  assert.equal(reported.view, null);
  assert.equal(reported.estimate, false);
  const reportedPage = await loop.handlers.page();
  assert.match(reportedPage, /<title>Context size<\/title>/);
  assert.match(reportedPage, /claude/);
  assert.match(reportedPage, /sonnet/);
  assert.match(reportedPage, /Free space: 200000 tokens/);
  assert.doesNotMatch(reportedPage, /Free space: 200000 tokens \(estimate\)/);
  assert.match(reportedPage, /Reported by the agent/);
  assert.match(
    reportedPage,
    new RegExp(`name="action" value="${EDIT_CONTEXT_SIZE_ACTION}"`),
  );
  assert.equal(file.writes.length, 0);

  // Unsolicited save while summary is displayed is refused with no side effects.
  const refusedSave = await loop.handlers.actions[SAVE_CONTEXT_SIZE_ACTION]({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["32000"],
  });
  assert.equal(refusedSave.title, "Context size");
  assert.match(
    refusedSave.announcement ?? "",
    /no context size prompt is open/i,
  );
  assert.equal(file.writes.length, 0);

  // Explicit edit on reported value still allows storing a fallback estimate, then returns to reported summary.
  const editing = await loop.handlers.actions[EDIT_CONTEXT_SIZE_ACTION]({
    action: [EDIT_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
  });
  assert.equal(editing.title, "Set context size");
  assert.match(editing.main, /Free space: 200000 tokens/);
  assert.match(editing.main, /Reported by the agent/);

  const savedFallback = await loop.handlers.actions[SAVE_CONTEXT_SIZE_ACTION]({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["32000"],
  });
  assert.equal(savedFallback.title, "Context size");
  assert.match(savedFallback.main, /Free space: 200000 tokens/);
  assert.match(savedFallback.main, /32000 tokens \(estimate fallback\)/);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 32000 });
});

test("storage failure keeps question open and preserves previous value; action without open throws", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const uninitialized = createContextQuestionActionLoop(store);

  await assert.rejects(() => uninitialized.handlers.page(), /must be opened/i);
  await assert.rejects(
    () =>
      uninitialized.handlers.actions[EDIT_CONTEXT_SIZE_ACTION]({
        action: [EDIT_CONTEXT_SIZE_ACTION],
        agent: ["codex"],
        model: ["model-a"],
      }),
    /must be opened/i,
  );

  const key = { agent: "codex", model: "model-a" };
  await store.set(key, 48_000);
  const loop = createContextQuestionActionLoop(store);
  await loop.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });

  await loop.handlers.actions[EDIT_CONTEXT_SIZE_ACTION]({
    action: [EDIT_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
  });

  file.failReplace = true;
  const failed = await loop.handlers.actions[SAVE_CONTEXT_SIZE_ACTION]({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["96000"],
  });
  assert.equal(failed.title, "Set context size");
  assert.match(failed.announcement ?? "", /could not save/i);
  assert.match(failed.main, /class="error"/);
  assert.match(failed.main, /Free space: 48000 tokens \(estimate\)/);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 48_000 });
});

test("rejects mismatched action name inside handler and handles optional omitted action field", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const loop = createContextQuestionActionLoop(store);
  const key = { agent: "codex", model: "model-a" };
  await loop.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });

  const wrongAction = await loop.handlers.actions[SAVE_CONTEXT_SIZE_ACTION]({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["64000"],
  });
  assert.equal(wrongAction.title, "Set context size");
  assert.match(wrongAction.announcement ?? "", /unknown context size action/i);
  assert.equal(file.writes.length, 0);

  // Calling save handler without an explicit action field still works cleanly.
  const saved = await loop.handlers.actions[SAVE_CONTEXT_SIZE_ACTION]({
    agent: [key.agent],
    model: [key.model],
    tokens: ["64000"],
  });
  assert.equal(saved.title, "Context size");
  assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
});
