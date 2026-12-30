import test from "node:test";
import assert from "node:assert/strict";
import { createPassThrough } from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

function deferred() {
  let resolve;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const definition = {
  name: "shared",
  description: "Synthetic call ordering tool",
  inputSchema: { type: "object" },
};

test("overlapping same-name calls keep each handler, arguments, and completion paired", async () => {
  const handlers = new Map();
  const calls = [];
  const connectionFor = (server) => {
    return {
      async listTools() {
        return [definition];
      },
      async callTool(name, args) {
        const gate = deferred();
        const record = { server, name, args, gate };
        calls.push(record);
        handlers.get(server).push(record);
        return gate.promise;
      },
      onToolsChanged() {},
    };
  };

  const connections = new Map();
  const pass = createPassThrough({
    async connect(server) {
      if (!connections.has(server))
        connections.set(server, connectionFor(server));
      return connections.get(server);
    },
    async review() {
      return "load";
    },
    async approve() {
      return true;
    },
  });

  for (const server of ["alpha", "beta", "single"]) {
    handlers.set(server, []);
    await pass.load(server, [
      { name: "shared", fingerprint: await toolFingerprint(definition) },
    ]);
  }

  const alphaArgs = { request: "alpha-request", marker: { id: 1 } };
  const betaArgs = { request: "beta-request", marker: { id: 2 } };
  const alphaCall = pass.run("alpha/shared", alphaArgs);
  const betaCall = pass.run("beta/shared", betaArgs);
  while (handlers.get("alpha").length < 1 || handlers.get("beta").length < 1)
    await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    Object.fromEntries(
      calls.map(({ server, name, args }) => [server, { name, args }]),
    ),
    {
      alpha: { name: "shared", args: alphaArgs },
      beta: { name: "shared", args: betaArgs },
    },
  );
  const betaError = {
    isError: true,
    content: [{ type: "text", text: "beta failed" }],
  };
  const alphaResult = {
    content: [{ type: "text", text: "alpha succeeded" }],
    structuredContent: { owner: "alpha" },
  };
  handlers
    .get("beta")
    .find(({ args }) => args === betaArgs)
    .gate.resolve(betaError);
  handlers
    .get("alpha")
    .find(({ args }) => args === alphaArgs)
    .gate.resolve(alphaResult);
  assert.equal(await betaCall, betaError);
  assert.equal(await alphaCall, alphaResult);

  const firstArgs = { request: "first", details: { sequence: [1, 2] } };
  const secondArgs = { request: "second", details: { sequence: [3, 4] } };
  const firstCall = pass.run("single/shared", firstArgs);
  const secondCall = pass.run("single/shared", secondArgs);
  while (handlers.get("single").length < 2)
    await new Promise((resolve) => setImmediate(resolve));
  const sameConnectionCalls = handlers.get("single");
  assert.deepEqual(
    sameConnectionCalls
      .map(({ args }) => args)
      .sort((left, right) => left.request.localeCompare(right.request)),
    [firstArgs, secondArgs].sort((left, right) =>
      left.request.localeCompare(right.request),
    ),
  );

  const secondResult = {
    content: [{ type: "text", text: "second result" }],
    structuredContent: { request: "second" },
  };
  const firstError = {
    isError: true,
    content: [{ type: "text", text: "first failed" }],
  };
  sameConnectionCalls
    .find(({ args }) => args === secondArgs)
    .gate.resolve(secondResult);
  sameConnectionCalls
    .find(({ args }) => args === firstArgs)
    .gate.resolve(firstError);
  assert.equal(await secondCall, secondResult);
  assert.equal(await firstCall, firstError);

  const recoveryArgs = { request: "after overlap" };
  const recoveryCall = pass.run("single/shared", recoveryArgs);
  while (handlers.get("single").length < 3)
    await new Promise((resolve) => setImmediate(resolve));
  const recoveryResult = { content: [{ type: "text", text: "recovered" }] };
  sameConnectionCalls[2].gate.resolve(recoveryResult);
  assert.equal(await recoveryCall, recoveryResult);
  assert.equal(sameConnectionCalls[2].args, recoveryArgs);
});
