import assert from "node:assert/strict";
import test from "node:test";
import {
  HELP,
  parseCommand,
  runCommand,
} from "../packages/adapters/src/command.ts";

test("reads each form", () => {
  assert.deepEqual(parseCommand(["--help"]), { command: "help" });
  assert.deepEqual(parseCommand(["--version"]), { command: "version" });
  assert.deepEqual(parseCommand(["serve", "--agent", "codex"]), {
    command: "serve",
    agent: "codex",
    session: null,
  });
  assert.deepEqual(
    parseCommand(["serve", "--agent", "claude-code", "--session", "resume"]),
    { command: "serve", agent: "claude-code", session: "resume" },
  );
  assert.match(HELP, /ct-toolbelts/);
  assert.doesNotMatch(HELP, /(?<!-)\btool ?belts?\b/i);
});

test("refuses unknown and repeated options", () => {
  for (const args of [
    ["unknown"],
    ["serve", "--agent", "codex", "extra"],
    ["serve", "--agent", "codex", "--agent", "pi"],
    ["serve", "--agent", "codex", "--session", "a", "--session", "b"],
    ["serve", "--agent"],
    ["serve", "--agent", "codex", "--session"],
    ["serve", "--agent", "nope"],
    ["serve", "--session", "x"],
    ["--help", "extra"],
  ])
    assert.equal(parseCommand(args).command, "error", args.join(" "));

  for (const session of ["", "  ", "a\nb", "a\0b", "x".repeat(301)]) {
    assert.equal(
      parseCommand(["serve", "--agent", "pi", "--session", session]).command,
      "error",
    );
  }
  assert.equal(
    parseCommand(["serve", "--agent", "pi", "--session", "x".repeat(300)])
      .command,
    "serve",
  );
  assert.equal(parseCommand(["serve", "--agent", "pi"]).command, "error");
});

test("Pi needs a session", async () => {
  let creates = 0;
  const errors = [];
  const code = await runCommand(["serve", "--agent", "pi"], {
    version: "1.2.3",
    nodeVersion: "24.0.0",
    newSessionId: () => `session-${++creates}`,
    input: [],
    output: { write() {} },
    errors: { write: (data) => errors.push(data) },
    async createHandler() {
      throw new Error("must not start");
    },
  });
  assert.equal(code, 2);
  assert.equal(creates, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Pi.*session/i);
});

test("two Claude Code processes get different sessions", async () => {
  const sessions = [];
  let next = 0;
  const deps = {
    version: "1.2.3",
    nodeVersion: "24.0.0",
    newSessionId: () => `generated-${++next}`,
    input: [],
    output: { write() {} },
    errors: { write() {} },
    async createHandler(options) {
      sessions.push(options.session);
      return {
        async handle() {
          return null;
        },
      };
    },
  };
  assert.equal(await runCommand(["serve", "--agent", "claude-code"], deps), 0);
  assert.equal(await runCommand(["serve", "--agent", "claude-code"], deps), 0);
  assert.deepEqual(sessions, ["generated-1", "generated-2"]);
});

test("serve keeps output for messages", async () => {
  const output = [];
  const errors = [];
  let options;
  const code = await runCommand(["serve", "--agent", "codex"], {
    version: "1.2.3",
    nodeVersion: "24.0.0",
    newSessionId: () => "unused",
    input: ['{"jsonrpc":"2.0","id":1}\n'],
    output: { write: (data) => output.push(data) },
    errors: { write: (data) => errors.push(data) },
    async createHandler(value) {
      options = value;
      return {
        async handle(message) {
          return { jsonrpc: "2.0", id: message.id, result: {} };
        },
      };
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(options, { agent: "codex", session: null });
  assert.deepEqual(output, ['{"jsonrpc":"2.0","id":1,"result":{}}\n']);
  assert.deepEqual(errors, []);
});

test("an old Node.js is refused", async () => {
  const output = [];
  const errors = [];
  let started = false;
  const code = await runCommand(["serve", "--agent", "codex"], {
    version: "1.2.3",
    nodeVersion: "22.18.9",
    newSessionId: () => "unused",
    input: [],
    output: { write: (data) => output.push(data) },
    errors: { write: (data) => errors.push(data) },
    async createHandler() {
      started = true;
      return {
        async handle() {
          return null;
        },
      };
    },
  });
  assert.equal(code, 1);
  assert.equal(started, false);
  assert.deepEqual(output, []);
  assert.match(errors.join(""), /Node\.js 22\.19 or later/);
});

test("a failed start is one plain line", async () => {
  const errors = [];
  const code = await runCommand(["serve", "--agent", "codex"], {
    version: "1.2.3",
    nodeVersion: "24.0.0",
    newSessionId: () => "unused",
    input: [],
    output: { write() {} },
    errors: { write: (data) => errors.push(data) },
    async createHandler() {
      throw new Error("backend unavailable\nstack detail");
    },
  });
  assert.equal(code, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0], "ct-toolbelts: backend unavailable stack detail\n");
});
