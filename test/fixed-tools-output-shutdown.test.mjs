import assert from "node:assert/strict";
import test from "node:test";
import { serve } from "../packages/server/src/mcp-server.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createControlledInput(steps) {
  let iteratorCalls = 0;
  let nextCalls = 0;
  let returnCalls = 0;

  const input = {
    [Symbol.asyncIterator]() {
      iteratorCalls++;
      let index = 0;
      return {
        async next() {
          nextCalls++;
          if (index >= steps.length) {
            return { value: undefined, done: true };
          }
          const step = steps[index++];
          const value = typeof step === "function" ? await step() : step;
          return { value, done: false };
        },
        async return() {
          returnCalls++;
          return { value: undefined, done: true };
        },
      };
    },
  };

  return {
    input,
    stats: () => ({ iteratorCalls, nextCalls, returnCalls }),
  };
}

function createFakeOutput(options = {}) {
  const { onWrite, destroyed = false, writableEnded = false } = options;
  const writes = [];
  const output = {
    destroyed,
    writableEnded,
    write(data) {
      writes.push(data);
      if (onWrite) return onWrite(data, output);
      return true;
    },
    messages() {
      return writes
        .join("")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line));
    },
    writes,
  };
  return output;
}

const line = (message, ending = "\n") => `${JSON.stringify(message)}${ending}`;

test("stops before pulling or dispatching when output is already destroyed", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message);
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const input = createControlledInput([
    line({ jsonrpc: "2.0", id: 1, method: "ping" }),
  ]);
  const output = createFakeOutput({ destroyed: true });

  await serve(server, input.input, output);

  assert.deepEqual(calls, []);
  assert.deepEqual(output.writes, []);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 0,
    nextCalls: 0,
    returnCalls: 0,
  });
});

test("stops before pulling or dispatching when output is already ended", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message);
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const input = createControlledInput([
    line({ jsonrpc: "2.0", id: 1, method: "ping" }),
  ]);
  const output = createFakeOutput({ writableEnded: true });

  await serve(server, input.input, output);

  assert.deepEqual(calls, []);
  assert.deepEqual(output.writes, []);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 0,
    nextCalls: 0,
    returnCalls: 0,
  });
});

test("closes iterator without dispatching when output ends before first chunk arrives", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message);
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const output = createFakeOutput();
  const input = createControlledInput([
    () => {
      output.writableEnded = true;
      return line({ jsonrpc: "2.0", id: 1, method: "ping" });
    },
  ]);

  await serve(server, input.input, output);

  assert.deepEqual(calls, []);
  assert.deepEqual(output.writes, []);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 1,
    nextCalls: 1,
    returnCalls: 1,
  });
});

test("stops between lines in one chunk after a response when output closes during write", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message.id);
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const output = createFakeOutput({
    onWrite(_data, target) {
      target.destroyed = true;
      return true;
    },
  });
  const chunk =
    line({ jsonrpc: "2.0", id: 1, method: "ping" }) +
    line({ jsonrpc: "2.0", id: 2, method: "ping" });
  const input = createControlledInput([
    chunk,
    line({ jsonrpc: "2.0", id: 3, method: "ping" }),
  ]);

  await serve(server, input.input, output);

  assert.deepEqual(calls, [1]);
  assert.equal(output.messages().length, 1);
  assert.equal(output.messages()[0].id, 1);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 1,
    nextCalls: 1,
    returnCalls: 1,
  });
});

test("stops between lines in one chunk after a notification when output closes in flight", async () => {
  const calls = [];
  const notifEntered = createDeferred();
  const notifRelease = createDeferred();
  const output = createFakeOutput();
  const server = {
    async handle(message) {
      calls.push(message.id ?? message.method);
      if (message.id === undefined) {
        notifEntered.resolve();
        await notifRelease.promise;
        return null;
      }
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const chunk =
    line({ jsonrpc: "2.0", method: "notifications/initialized" }) +
    line({ jsonrpc: "2.0", id: 2, method: "ping" });
  const input = createControlledInput([chunk]);

  const serving = serve(server, input.input, output);
  await notifEntered.promise;
  output.writableEnded = true;
  notifRelease.resolve();
  await serving;

  assert.deepEqual(calls, ["notifications/initialized"]);
  assert.deepEqual(output.writes, []);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 1,
    nextCalls: 1,
    returnCalls: 1,
  });
});

test("lets an in-flight request finish when output closes mid-flight, then stops", async () => {
  const calls = [];
  const entered = createDeferred();
  const release = createDeferred();
  let completedInFlight = false;
  const output = createFakeOutput();
  const server = {
    async handle(message) {
      calls.push(message.id);
      if (message.id === 1) {
        entered.resolve();
        await release.promise;
        completedInFlight = true;
      }
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const chunk =
    line({ jsonrpc: "2.0", id: 1, method: "ping" }) +
    line({ jsonrpc: "2.0", id: 2, method: "ping" });
  const input = createControlledInput([chunk]);

  const serving = serve(server, input.input, output);
  await entered.promise;
  output.destroyed = true;
  release.resolve();
  await serving;

  assert.equal(completedInFlight, true);
  assert.deepEqual(calls, [1]);
  assert.deepEqual(output.writes, []);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 1,
    nextCalls: 1,
    returnCalls: 1,
  });
});

test("stops between chunks when output closes after the first chunk", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message.id ?? message.method);
      if (message.id === undefined) return null;
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const output = createFakeOutput();
  const input = createControlledInput([
    line({ jsonrpc: "2.0", id: 1, method: "ping" }, "\r\n"),
    () => {
      output.destroyed = true;
      return line({ jsonrpc: "2.0", id: 2, method: "ping" });
    },
    line({ jsonrpc: "2.0", id: 3, method: "ping" }),
  ]);

  await serve(server, input.input, output);

  assert.deepEqual(calls, [1]);
  assert.deepEqual(output.messages(), [
    { jsonrpc: "2.0", id: 1, result: { ok: true } },
  ]);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 1,
    nextCalls: 2,
    returnCalls: 1,
  });
});

test("skips a trailing unterminated request when output closes before input ends", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message.id);
      return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
    },
  };
  const output = createFakeOutput();
  const input = createControlledInput([
    line({ jsonrpc: "2.0", id: 1, method: "ping" }) +
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    () => {
      output.writableEnded = true;
      return "";
    },
  ]);

  await serve(server, input.input, output);

  assert.deepEqual(calls, [1]);
  assert.deepEqual(output.messages(), [
    { jsonrpc: "2.0", id: 1, result: { ok: true } },
  ]);
});

test("delivers complete replies for a healthy stream including a final unterminated request", async () => {
  const calls = [];
  const server = {
    async handle(message) {
      calls.push(message.id ?? message.method);
      if (message.id === undefined) return null;
      return { jsonrpc: "2.0", id: message.id, result: { seen: message.id } };
    },
  };
  const output = createFakeOutput();
  const input = createControlledInput([
    line({ jsonrpc: "2.0", id: 1, method: "ping" }, "\r\n"),
    line({ jsonrpc: "2.0", method: "notifications/initialized" }) +
      line({ jsonrpc: "2.0", id: "two", method: "ping" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
  ]);

  await serve(server, input.input, output);

  assert.deepEqual(calls, [1, "notifications/initialized", "two", 3]);
  assert.deepEqual(output.messages(), [
    { jsonrpc: "2.0", id: 1, result: { seen: 1 } },
    { jsonrpc: "2.0", id: "two", result: { seen: "two" } },
    { jsonrpc: "2.0", id: 3, result: { seen: 3 } },
  ]);
  assert.deepEqual(input.stats(), {
    iteratorCalls: 1,
    nextCalls: 4,
    returnCalls: 0,
  });
});
