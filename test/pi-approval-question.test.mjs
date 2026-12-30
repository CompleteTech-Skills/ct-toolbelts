import assert from "node:assert/strict";
import test from "node:test";
import {
  askInPi,
  questionText,
} from "../packages/adapters/pi/src/approval-question.ts";

const toolQuestion = {
  kind: "tool",
  server: "files",
  tool: "read",
  args: { path: "notes.txt" },
  readOnlyLabel: true,
};

test("print and JSON modes never ask", async () => {
  for (const mode of ["print", "json", "", "other"]) {
    let called = false;
    const result = await askInPi(
      { mode, confirm: async () => (called = true) },
      toolQuestion,
    );
    assert.equal(called, false);
    assert.deepEqual(result, {
      answer: "waiting",
      reason: "Pi cannot ask in this mode.",
    });
  }
});

test("only true approves", async () => {
  for (const [value, answer] of [
    [true, "approved"],
    [false, "declined"],
    [undefined, "waiting"],
    ["yes", "waiting"],
    [1, "waiting"],
    [null, "waiting"],
  ]) {
    assert.equal(
      (await askInPi({ mode: "rpc", confirm: async () => value }, toolQuestion))
        .answer,
      answer,
    );
  }
});

test("abort and errors wait", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  assert.equal(
    (
      await askInPi(
        { mode: "tui", confirm: async () => (called = true) },
        toolQuestion,
        controller.signal,
      )
    ).answer,
    "waiting",
  );
  assert.equal(called, false);
  assert.equal(
    (
      await askInPi(
        {
          mode: "rpc",
          confirm: async () => {
            throw new Error("failed");
          },
        },
        toolQuestion,
      )
    ).answer,
    "waiting",
  );
});

test("a late yes is ignored", async () => {
  const controller = new AbortController();
  let resolveConfirm;
  const pending = askInPi(
    {
      mode: "tui",
      confirm: () => new Promise((resolve) => (resolveConfirm = resolve)),
    },
    toolQuestion,
    controller.signal,
  );
  await Promise.resolve();
  controller.abort();
  assert.equal((await pending).answer, "waiting");
  resolveConfirm(true);
  await Promise.resolve();
});

test("abort before the confirmation dispatch does not open a prompt", async () => {
  const controller = new AbortController();
  let called = false;
  const pending = askInPi(
    { mode: "tui", confirm: async () => (called = true) },
    toolQuestion,
    controller.signal,
  );
  controller.abort();
  assert.equal((await pending).answer, "waiting");
  await Promise.resolve();
  assert.equal(called, false);
});

test("the question shows server, tool and input", () => {
  const question = questionText(toolQuestion);
  assert.match(question.title, /files/);
  assert.match(question.title, /read/);
  assert.match(
    question.message,
    /The server says this only reads\. Tool Belts has not checked that\./,
  );
  assert.match(question.message, /\{\n  "path": "notes.txt"\n\}/);
});

test("a long input says what is hidden", () => {
  const question = questionText({
    ...toolQuestion,
    args: { value: "x".repeat(4100) },
  });
  assert.match(question.message, /117 characters hidden/);
  const shown = question.message.split("Input:\n")[1].split("\n\n")[0];
  assert.equal(
    shown,
    JSON.stringify({ value: "x".repeat(4100) }, null, 2).slice(0, 4000),
  );
});

test("hostile names stay on one line", () => {
  const question = questionText({
    kind: "tool",
    server: "bad\nserver\u202Ename",
    tool: "tool\u001b\rname",
    args: {},
    readOnlyLabel: false,
  });
  assert.equal(question.title, "Approve bad server name / tool name?");
  assert.equal(question.title.includes("\n"), false);
  assert.equal(question.message.includes("\u202E"), false);
});

test("tool input escapes BMP and astral format characters as JSON escapes", () => {
  const args = { path: "name\u202Egpj.exe", marker: "x\u{E0001}y" };
  const question = questionText({ ...toolQuestion, args });
  assert.equal(question.message.includes("\u202E"), false);
  assert.equal(question.message.includes("\u{E0001}"), false);
  const shown = question.message.split("Input:\n")[1];
  assert.match(shown, /name\\u202egpj\.exe/);
  assert.match(shown, /x\\udb40\\udc01y/);
  assert.deepEqual(JSON.parse(shown), args);
});

test("tool input escapes DEL and C1 controls without changing JSON values", () => {
  const args = { del: "\u007f", c1: "\u0080\u0085\u009b\u009f" };
  const question = questionText({ ...toolQuestion, args });
  const shown = question.message.split("Input:\n")[1];
  for (const character of ["\u007f", "\u0080", "\u0085", "\u009b", "\u009f"]) {
    assert.equal(shown.includes(character), false);
  }
  assert.match(shown, /\\u007f/);
  assert.match(shown, /\\u0080\\u0085\\u009b\\u009f/);
  assert.deepEqual(JSON.parse(shown), args);
});

test("every load item is listed", () => {
  const question = questionText({
    kind: "load",
    name: "starter belt",
    version: "1.2.3",
    items: ["search", "read", "write"],
  });
  for (const item of ["search", "read", "write"]) {
    assert.ok(question.message.includes(item));
  }
});

test("an input that cannot be written as JSON waits", async () => {
  const args = { value: 1n };
  const result = await askInPi(
    { mode: "rpc", confirm: async () => true },
    { ...toolQuestion, args },
  );
  assert.equal(result.answer, "waiting");
});
