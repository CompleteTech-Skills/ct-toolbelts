import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createAdapter(onPresence = async () => "present") {
  const listeners = new Set();
  const adapter = {
    agent: "codex",
    openPicker: { supported: false, reason: "unused" },
    contextSize: { supported: false, reason: "unused" },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    pinning: { supported: false, reason: "unused" },
    reload: { supported: false, reason: "unused" },
    presence: { supported: true, use: onPresence },
  };
  return {
    adapter,
    emit() {
      for (const listener of [...listeners])
        listener({ sessionId: "session-1" });
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

test("snapshots each idle message before awaits and isolates display and answer targets", async () => {
  const pendingPresence = deferred();
  const fake = createAdapter(() => pendingPresence.promise);
  const reusable = {
    id: "author-one",
    text: "Message for author one",
    repo: "one/first-repo",
  };
  const shown = [];
  const notNow = [];
  const never = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => reusable,
    isTurnedOff: () => false,
    show: (view, message) => {
      shown.push({ view, message });
      // A display callback may retain or mutate its argument. It must not
      // change the answer target kept by delivery.
      message.id = "renderer-corruption";
      message.text = "renderer changed this";
      message.repo = "renderer/changed";
    },
    onNotNow: (message) => notNow.push({ ...message }),
    onNever: (message) => never.push({ ...message }),
  });

  fake.emit();
  await flush();
  reusable.id = "author-two";
  reusable.text = "Message for author two";
  reusable.repo = "two/second-repo";
  pendingPresence.resolve("present");
  await flush();

  assert.equal(shown.length, 1);
  assert.match(renderNodes(shown[0].view.body), /one\/first-repo/);
  assert.match(renderNodes(shown[0].view.body), /Message for author one/);
  assert.equal(shown[0].message.id, "renderer-corruption");
  assert.equal(
    await delivery.handleAnswer({
      message: ["author-one"],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.deepEqual(notNow, [
    {
      id: "author-one",
      text: "Message for author one",
      repo: "one/first-repo",
    },
  ]);
  assert.deepEqual(never, []);

  await delivery.dispose();
  assert.equal(fake.listenerCount, 0);
});

test("duplicate suppression and Don't ask again bind to the next reused message snapshot", async () => {
  const fake = createAdapter();
  const reusable = {
    id: "author-two",
    text: "Message for author two",
    repo: "two/second-repo",
  };
  const shown = [];
  const notNow = [];
  const never = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => reusable,
    isTurnedOff: () => false,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: (message) => notNow.push({ ...message }),
    onNever: (message) => never.push({ ...message }),
  });

  fake.emit();
  await flush();
  reusable.id = "author-three";
  reusable.text = "Message for author three";
  reusable.repo = "three/third-repo";
  fake.emit();
  await flush();
  assert.equal(shown.length, 2);
  assert.match(renderNodes(shown[1].view.body), /three\/third-repo/);
  assert.match(renderNodes(shown[1].view.body), /Message for author three/);
  assert.equal(
    await delivery.handleAnswer({
      message: ["author-three"],
      answer: ["never"],
    }),
    "never",
  );
  assert.deepEqual(notNow, []);
  assert.deepEqual(never, [
    {
      id: "author-three",
      text: "Message for author three",
      repo: "three/third-repo",
    },
  ]);

  // A later supplier reuse with an already displayed ID remains suppressed.
  reusable.id = "author-two";
  reusable.text = "Changed duplicate text";
  reusable.repo = "changed/duplicate";
  fake.emit();
  await flush();
  assert.equal(shown.length, 2);

  await delivery.dispose();
});
