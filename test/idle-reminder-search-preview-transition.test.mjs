import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { createSearchPickerActionLoop } from "../packages/picker/src/search-picker-action-loop.ts";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";

const REPO = "CompleteTech-Skills/ct-toolbelts";
const REPO_URL = `https://github.com/${REPO}`;

const sampleMessage = {
  id: "msg-1",
  text: "REMINDER_SENTINEL_ONE: If Tool Belts helped, you can star the repo on GitHub.",
  repo: REPO,
};

const secondMessage = {
  id: "msg-2",
  text: "REMINDER_SENTINEL_TWO: Tool Belts is open source if you want to star it.",
  repo: REPO,
};

const REMINDER_MARKERS = [
  sampleMessage.text,
  secondMessage.text,
  "REMINDER_SENTINEL",
  "Star on GitHub",
  "Not now",
  "Don't ask again",
  "Don&#39;t ask again",
];

const skillAlpha = {
  id: "skill-alpha",
  kind: "skill",
  name: "Link checker alpha",
  description: "Checks links in documentation.",
  provider: "Example Org",
  sources: ["skills.sh"],
  trust: "Trust not known",
  scores: [{ source: "skills.sh", label: "Stars", value: 12 }],
};

const skillBeta = {
  id: "skill-beta",
  kind: "skill",
  name: "Link checker beta",
  description: "Checks links in generated HTML.",
  provider: "Example Org",
  sources: ["skills.sh"],
  trust: "Trust not known",
  scores: [{ source: "skills.sh", label: "Stars", value: 24 }],
};

const beltCheck = {
  id: "belt-check",
  kind: "belt",
  name: "Website checks",
  description: "Checks a website.",
  provider: "Example Org",
  sources: ["saved"],
  trust: "Local",
  scores: [],
};

function makeSnapshot(text, rows = [beltCheck, skillAlpha, skillBeta]) {
  return {
    text,
    rows,
    skipped: [],
    state: { state: "results", text, rows, skipped: [] },
    view: {
      title: "Search skills, tools and belts",
      body: [],
      announcement: null,
    },
    skillsById: new Map(
      rows
        .filter((row) => row.kind !== "belt")
        .map((row) => [row.id, { id: row.id }]),
    ),
    beltsById: new Map(
      rows
        .filter((row) => row.kind === "belt")
        .map((row) => [row.id, { id: row.id }]),
    ),
  };
}

function makeResolved(target, tokens) {
  const name =
    target.kind === "belt"
      ? "Website checks"
      : target.ids.includes("skill-beta")
        ? "Link checker beta"
        : "Link checker alpha";
  const id =
    target.kind === "belt"
      ? "resolved-belt-check"
      : target.ids.includes("skill-beta")
        ? "resolved-skill-beta"
        : "resolved-skill-alpha";
  return {
    ok: true,
    value: {
      name,
      items: [
        {
          id,
          kind: "skill",
          name,
          provider: "Example Org",
          trust: "Trust not known",
          tokens,
        },
      ],
    },
  };
}

function makeScore(tokens) {
  return {
    score: calculateLoadScore({
      items: [{ kind: "skill", tokens, loaded: true }],
      totalContext: 10000,
    }),
    estimate: false,
    personPresent: true,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeAdapter(options = {}) {
  const listeners = new Set();
  let unsubscribedCount = 0;
  let openPickerCalls = 0;
  const onPresence = options.onPresence ?? (async () => "present");

  const adapter = {
    agent: "codex",
    openPicker: {
      supported: true,
      async use() {
        openPickerCalls += 1;
        return "opened";
      },
    },
    contextSize: { supported: false, reason: "unused" },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
          unsubscribedCount += 1;
          listeners.delete(listener);
        };
      },
    },
    pinning: { supported: false, reason: "unused" },
    reload: { supported: false, reason: "unused" },
    presence: {
      supported: true,
      use() {
        return onPresence();
      },
    },
  };

  return {
    adapter,
    emitRound(sessionId = "session-1") {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
    get listenerCount() {
      return listeners.size;
    },
    get unsubscribedCount() {
      return unsubscribedCount;
    },
    get openPickerCalls() {
      return openPickerCalls;
    },
  };
}

function snapshotRowIds(loop) {
  const snap = loop.currentSnapshot();
  assert.ok(snap);
  return snap.rows.map((row) => row.id);
}

function assertNoReminderText(value, label) {
  const serialized = JSON.stringify(value);
  for (const marker of REMINDER_MARKERS) {
    assert.equal(
      serialized.includes(marker),
      false,
      `${label} must not contain reminder marker: ${marker}`,
    );
  }
}

function assertReminderLinkString(view) {
  const update = renderUpdate(view);
  assert.equal(update.title, "Star on GitHub");
  const match = update.main.match(/<a href="([^"]+)"/);
  assert.ok(match, "reminder view should render an anchor href");
  assert.equal(match[1], REPO_URL);
}

test("delayed preview completing while reminder is visible is shown after Not now dismissal", async (t) => {
  const fake = createFakeAdapter();
  const previewGate = deferred();
  const previewRequests = [];
  const events = [];
  const notNowCalls = [];
  const neverCalls = [];

  const loop = createSearchPickerActionLoop({
    search: (text) => makeSnapshot(text),
    resolveItems: (target) => makeResolved(target, 40),
    previewScore: (request) => {
      previewRequests.push(request);
      return previewGate.promise;
    },
  });

  await loop.actions.search({ text: ["check docs"] });
  const initialRowIds = snapshotRowIds(loop);

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: loop.currentView(),
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ title: view.title, reason });
    },
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
    },
  });
  t.after(() => controller.dispose());

  // Start a delayed preview for skill-alpha.
  const picking = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-alpha"],
  });
  await flushMicrotasks();

  // Show the reminder while the preview request is still pending.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);
  assertReminderLinkString(controller.currentView());
  assert.equal(fake.openPickerCalls, 0);
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Complete the preview while the reminder stays on screen.
  const expectedScore = makeScore(40);
  previewGate.resolve(expectedScore);
  await picking;
  controller.updateView(loop.currentView());

  assert.equal(controller.isReminderVisible(), true);
  assert.equal(controller.currentView().title, "Star on GitHub");
  const underlyingHtml = renderNodes(controller.underlyingView().body);
  assert.match(underlyingHtml, /Link checker alpha/);
  assert.match(underlyingHtml, /Load score/);
  assert.match(underlyingHtml, new RegExp(String(expectedScore.score.display)));
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Dismiss with Not now and verify the eventual underlying page matches.
  const dismissal = await controller.handleAnswer({
    message: [sampleMessage.id],
    answer: ["not-now"],
  });
  assert.ok(dismissal);
  assert.equal(dismissal.answer, "not-now");
  assert.equal(controller.isReminderVisible(), false);
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.deepEqual(neverCalls, []);
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Duplicate answer after dismissal is ignored and does not re-fire callbacks.
  assert.equal(
    await controller.handleAnswer({
      message: [sampleMessage.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, ["msg-1"]);

  const pageHtml = renderPage(controller.currentView());
  assert.match(pageHtml, /Link checker alpha/);
  assert.match(pageHtml, /Load score/);
  assert.match(pageHtml, new RegExp(String(expectedScore.score.display)));
  assert.equal(pageHtml.includes("REMINDER_SENTINEL"), false);
  assert.equal(fake.openPickerCalls, 0);

  assert.deepEqual(
    events.map((event) => event.reason),
    ["reminder-shown", "reminder-dismissed"],
  );
  assertNoReminderText(previewRequests, "previewScore requests");
  assertNoReminderText(loop.currentSnapshot(), "search snapshot");
});

test("Don't ask again before preview completion dismisses once and reveals the later selection and score", async (t) => {
  const fake = createFakeAdapter();
  const previewGate = deferred();
  const previewRequests = [];
  const notNowCalls = [];
  const neverCalls = [];
  let turnedOff = false;
  let currentMessage = sampleMessage;

  const loop = createSearchPickerActionLoop({
    search: (text) => makeSnapshot(text),
    resolveItems: (target) => makeResolved(target, 120),
    previewScore: (request) => {
      previewRequests.push(request);
      return previewGate.promise;
    },
  });

  await loop.actions.search({ text: ["check html"] });
  const initialRowIds = snapshotRowIds(loop);

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: loop.currentView(),
    getMessage: () => currentMessage,
    isTurnedOff: () => turnedOff,
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
      turnedOff = true;
    },
  });
  t.after(() => controller.dispose());

  const picking = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-beta"],
  });
  await flushMicrotasks();

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);
  assertReminderLinkString(controller.currentView());

  // Dismiss before preview completion with Don't ask again.
  const dismissal = await controller.handleAnswer({
    message: [sampleMessage.id],
    answer: ["never"],
  });
  assert.ok(dismissal);
  assert.equal(dismissal.answer, "never");
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(turnedOff, true);
  assert.deepEqual(neverCalls, ["msg-1"]);
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Underlying view is still search results while preview is pending.
  assert.match(
    renderNodes(controller.currentView().body),
    /value="check html"/,
  );

  // Now complete the preview and push the update.
  const expectedScore = makeScore(120);
  previewGate.resolve(expectedScore);
  await picking;
  controller.updateView(loop.currentView());

  const pageHtml = renderPage(controller.currentView());
  assert.match(pageHtml, /Link checker beta/);
  assert.match(pageHtml, /Load score/);
  assert.match(pageHtml, new RegExp(String(expectedScore.score.display)));
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Later idle round stays suppressed after opt-out.
  currentMessage = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), false);
  assert.deepEqual(neverCalls, ["msg-1"]);
  assert.deepEqual(notNowCalls, []);
  assert.equal(fake.openPickerCalls, 0);

  assertNoReminderText(previewRequests, "previewScore requests");
  assertNoReminderText(loop.currentSnapshot(), "search snapshot");
});

test("failed preview during reminder keeps proposed items intact and retry updates the eventual page", async (t) => {
  const fake = createFakeAdapter();
  const resolveGate = deferred();
  const previewRequests = [];
  const notNowCalls = [];
  const neverCalls = [];
  let attempt = 0;

  const loop = createSearchPickerActionLoop({
    search: (text) => makeSnapshot(text),
    resolveItems: (target) => {
      attempt += 1;
      if (attempt === 1) return resolveGate.promise;
      return makeResolved(target, 160);
    },
    previewScore: (request) => {
      previewRequests.push(request);
      return makeScore(160);
    },
  });

  await loop.actions.search({ text: ["retry check"] });
  const initialRowIds = snapshotRowIds(loop);

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: loop.currentView(),
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
    },
  });
  t.after(() => controller.dispose());

  // First attempt fails while reminder is visible.
  const firstPick = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-alpha"],
  });
  await flushMicrotasks();

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);
  assertReminderLinkString(controller.currentView());

  resolveGate.resolve({ ok: false, message: "Preview source timed out" });
  await firstPick;
  controller.updateView(loop.currentView());

  assert.equal(controller.isReminderVisible(), true);
  assert.match(
    renderNodes(controller.underlyingView().body),
    /Preview source timed out/,
  );
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Dismiss reminder to return to the error notice on the search results.
  const dismissal = await controller.handleAnswer({
    message: [sampleMessage.id],
    answer: ["not-now"],
  });
  assert.ok(dismissal);
  assert.equal(dismissal.answer, "not-now");
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.deepEqual(neverCalls, []);
  assert.match(
    renderNodes(controller.currentView().body),
    /Preview source timed out/,
  );

  // Retry with skill-beta and confirm the eventual page reflects it.
  await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-beta"],
  });
  controller.updateView(loop.currentView());

  const expectedScore = makeScore(160);
  const pageHtml = renderPage(controller.currentView());
  assert.match(pageHtml, /Link checker beta/);
  assert.match(pageHtml, /Load score/);
  assert.match(pageHtml, new RegExp(String(expectedScore.score.display)));
  assert.doesNotMatch(pageHtml, /Preview source timed out/);
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);
  assert.equal(fake.openPickerCalls, 0);

  assertNoReminderText(previewRequests, "previewScore requests");
  assertNoReminderText(loop.currentSnapshot(), "search snapshot");
});

test("resuming activity hides reminder without firing answer callbacks and shows completed preview", async (t) => {
  const fake = createFakeAdapter();
  const previewGate = deferred();
  const previewRequests = [];
  const events = [];
  const notNowCalls = [];
  const neverCalls = [];
  let working = false;

  const loop = createSearchPickerActionLoop({
    search: (text) => makeSnapshot(text),
    resolveItems: (target) => makeResolved(target, 80),
    previewScore: (request) => {
      previewRequests.push(request);
      return previewGate.promise;
    },
  });

  await loop.actions.search({ text: ["resume check"] });
  const initialRowIds = snapshotRowIds(loop);

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: loop.currentView(),
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    isAgentWorking: () => working,
    onViewChange(view, reason) {
      events.push({ title: view.title, reason });
    },
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
    },
  });
  t.after(() => controller.dispose());

  const picking = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-alpha"],
  });
  await flushMicrotasks();

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);

  // Delayed preview finishes while reminder is visible.
  const expectedScore = makeScore(80);
  previewGate.resolve(expectedScore);
  await picking;
  controller.updateView(loop.currentView());
  assert.equal(controller.isReminderVisible(), true);

  // Activity resumes: reminder hides immediately without answering.
  working = true;
  controller.markWorkStarted();
  assert.equal(controller.isReminderVisible(), false);
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, []);
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  const pageHtml = renderPage(controller.currentView());
  assert.match(pageHtml, /Link checker alpha/);
  assert.match(pageHtml, /Load score/);
  assert.match(pageHtml, new RegExp(String(expectedScore.score.display)));

  // Round while working does not re-show the reminder.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), false);

  assert.deepEqual(
    events.map((event) => event.reason),
    ["reminder-shown", "reminder-dismissed"],
  );
  assert.equal(fake.openPickerCalls, 0);
  assertNoReminderText(previewRequests, "previewScore requests");
  assertNoReminderText(loop.currentSnapshot(), "search snapshot");
});

test("session disposal unsubscribes and ignores late answers and post-disposal preview updates", async () => {
  const fake = createFakeAdapter();
  const previewGate = deferred();
  const previewRequests = [];
  const events = [];

  const loop = createSearchPickerActionLoop({
    search: (text) => makeSnapshot(text),
    resolveItems: (target) => makeResolved(target, 60),
    previewScore: (request) => {
      previewRequests.push(request);
      return previewGate.promise;
    },
  });

  await loop.actions.search({ text: ["dispose check"] });
  const initialRowIds = snapshotRowIds(loop);

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: loop.currentView(),
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ title: view.title, reason });
    },
    onNotNow() {
      throw new Error("onNotNow must not run after dispose");
    },
    onNever() {
      throw new Error("onNever must not run after dispose");
    },
  });

  const picking = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-beta"],
  });
  await flushMicrotasks();

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);
  assert.equal(fake.listenerCount, 1);

  await controller.dispose();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(fake.listenerCount, 0);
  assert.equal(fake.unsubscribedCount, 1);

  // Late answer after disposal is ignored.
  assert.equal(
    await controller.handleAnswer({
      message: [sampleMessage.id],
      answer: ["not-now"],
    }),
    null,
  );

  // Completing the preview after disposal updates the loop but not the disposed controller.
  const expectedScore = makeScore(60);
  previewGate.resolve(expectedScore);
  await picking;
  controller.updateView(loop.currentView());

  assert.match(
    renderNodes(controller.currentView().body),
    /value="dispose check"/,
  );
  assert.match(renderPage(loop.currentView()), /Link checker beta/);
  assert.match(
    renderPage(loop.currentView()),
    new RegExp(String(expectedScore.score.display)),
  );
  assert.deepEqual(snapshotRowIds(loop), initialRowIds);

  // Later round after disposal does nothing.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), false);
  assert.deepEqual(
    events.map((event) => event.reason),
    ["reminder-shown"],
  );
  assert.equal(fake.openPickerCalls, 0);

  assertNoReminderText(previewRequests, "previewScore requests");
  assertNoReminderText(loop.currentSnapshot(), "search snapshot");
});
