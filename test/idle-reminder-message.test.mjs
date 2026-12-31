import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";
import { createStarReminderMessage } from "../packages/picker/src/reminder-message.ts";
import { starReminderView } from "../packages/picker/src/star-reminder-view.ts";

const author = { repo: "sample-author/sample-repo" };

function createFakeIdleAdapter() {
  const listeners = new Set();
  return {
    adapter: {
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
      presence: {
        supported: true,
        use: async () => "present",
      },
    },
    emit(sessionId = "session") {
      for (const listener of [...listeners]) listener({ sessionId });
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("maps schedule kinds to plain language and validated destinations", () => {
  const cases = [
    [
      "ask-tool-belts",
      undefined,
      "CompleteTech-Skills/ct-toolbelts",
      /Tool Belts/,
    ],
    ["ask-author", author, author.repo, /author's work/],
    ["thank", undefined, "CompleteTech-Skills/ct-toolbelts", /Thanks/],
    ["credit-author", author, author.repo, /recognize their work/],
  ];

  for (const [message, selectedAuthor, repo, textPattern] of cases) {
    const result = createStarReminderMessage({
      message,
      use: 5,
      author: selectedAuthor,
    });
    assert.equal(result.repo, repo);
    assert.match(result.text, textPattern);
    const link = starReminderView(result).body.find((node) => node.tag === "a");
    assert.equal(link.attrs.href, `https://github.com/${repo}`);
    assert.match(renderNodes([link]), /target="_blank"/);
  }
});

test("returns null for no scheduled message or an author request without an eligible author", () => {
  assert.equal(createStarReminderMessage({ message: null, use: 5 }), null);
  assert.equal(
    createStarReminderMessage({ message: "ask-author", use: 10 }),
    null,
  );
  assert.equal(
    createStarReminderMessage({
      message: "credit-author",
      use: 15,
      author: { repo: "../invalid" },
    }),
    null,
  );
});

test("fifth-use author messages have stable per-turn IDs, including repeated authors", () => {
  const first = createStarReminderMessage({
    message: "credit-author",
    use: 5,
    author,
  });
  const repeatedRead = createStarReminderMessage({
    message: "credit-author",
    use: 5,
    author,
  });
  const nextFifthUse = createStarReminderMessage({
    message: "credit-author",
    use: 10,
    author,
  });

  assert.equal(first.id, repeatedRead.id);
  assert.notEqual(first.id, nextFifthUse.id);
  assert.equal(first.repo, nextFifthUse.repo);
});

test("idle delivery renders distinct fifth-use reminders with no browser", async () => {
  const fake = createFakeIdleAdapter();
  let scheduled = createStarReminderMessage({
    message: "credit-author",
    use: 5,
    author,
  });
  const shown = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session",
    getMessage: () => scheduled,
    isTurnedOff: () => false,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => {},
    onNever: () => {},
  });

  fake.emit();
  await settle();
  scheduled = createStarReminderMessage({
    message: "credit-author",
    use: 10,
    author,
  });
  fake.emit();
  await settle();

  assert.equal(shown.length, 2);
  assert.notEqual(shown[0].message.id, shown[1].message.id);
  for (const { view } of shown) {
    const link = view.body.find((node) => node.tag === "a");
    assert.equal(
      link.attrs.href,
      "https://github.com/sample-author/sample-repo",
    );
    assert.match(
      renderNodes([link]),
      /github\.com\/sample-author\/sample-repo/,
    );
  }
  await delivery.dispose();
});
