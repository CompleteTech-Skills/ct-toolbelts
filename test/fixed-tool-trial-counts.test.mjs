import assert from "node:assert/strict";
import test from "node:test";
import { countTrials } from "../experiments/fixed-tools/trial-counts.ts";

function trial(id, scenario, messages, overrides = {}) {
  return {
    id,
    agent: "Example Agent",
    agentVersion: "1.0",
    model: "Example Model",
    modelVersion: "2.0",
    scenario,
    evidenceType: "synthetic",
    completed: true,
    messages,
    ...overrides,
  };
}

function call(id, name, args = {}) {
  return {
    direction: "in",
    message: {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    },
  };
}

function reply(id, { isError = false, error = false } = {}) {
  return {
    direction: "out",
    message: {
      jsonrpc: "2.0",
      id,
      result: { isError, content: [{ type: "text", text: "synthetic" }] },
      ...(error ? { error: { code: -1, message: "synthetic" } } : {}),
    },
  };
}

test("counts repeated attempts, errors, missing replies, and successful loads separately", () => {
  const result = countTrials([
    trial("belt-1", "belt", [
      call(1, "search", { query: "report" }),
      reply(1),
      call(2, "load", { name: "report-kit" }),
      reply(2, { isError: true }),
      call(3, "load", { name: "report-kit" }),
      reply(3),
      call(4, "load", { name: "house-style" }),
    ]),
    trial("ticket-1", "single-item", [
      call(5, "load", { name: "ticket_status" }),
      reply(5),
    ]),
    trial("unload-1", "unload", [
      call(6, "unload", { name: "report-kit" }),
      reply(6),
    ]),
  ]);

  assert.deepEqual(
    result.groups.map(
      ({
        scenario,
        passes,
        completed,
        searchAttempts,
        successfulBeltLoads,
        successfulItemLoads,
        successfulUnloads,
      }) => ({
        scenario,
        passes,
        completed,
        searchAttempts,
        successfulBeltLoads,
        successfulItemLoads,
        successfulUnloads,
      }),
    ),
    [
      {
        scenario: "belt",
        passes: 1,
        completed: 1,
        searchAttempts: 1,
        successfulBeltLoads: 1,
        successfulItemLoads: 0,
        successfulUnloads: 0,
      },
      {
        scenario: "single-item",
        passes: 1,
        completed: 1,
        searchAttempts: 0,
        successfulBeltLoads: 0,
        successfulItemLoads: 1,
        successfulUnloads: 0,
      },
      {
        scenario: "unload",
        passes: 1,
        completed: 1,
        searchAttempts: 0,
        successfulBeltLoads: 0,
        successfulItemLoads: 0,
        successfulUnloads: 1,
      },
    ],
  );
});

test("matches replies by request ID inside each trial and keeps evidence types separate", () => {
  const common = {
    agent: "Agent",
    agentVersion: "1",
    model: "Model",
    modelVersion: "1",
  };
  const result = countTrials([
    trial(
      "first",
      "belt",
      [call(7, "load", { name: "report-kit" }), reply(7, { isError: true })],
      common,
    ),
    trial(
      "second",
      "belt",
      [call(7, "load", { name: "report-kit" }), reply(7)],
      {
        ...common,
        evidenceType: "real",
      },
    ),
    trial("missing", "belt", [call(8, "load", { name: "report-kit" })], common),
  ]);

  assert.deepEqual(
    result.groups.map(
      ({ evidenceType, passes, completed, successfulBeltLoads }) => ({
        evidenceType,
        passes,
        completed,
        successfulBeltLoads,
      }),
    ),
    [
      {
        evidenceType: "synthetic",
        passes: 0,
        completed: 2,
        successfulBeltLoads: 0,
      },
      { evidenceType: "real", passes: 1, completed: 1, successfulBeltLoads: 1 },
    ],
  );
});

test("matches replies in message order when another request shares the ID", () => {
  const result = countTrials([
    trial("failed-load", "belt", [
      {
        direction: "in",
        message: { id: 1, method: "initialize" },
      },
      reply(1),
      call(1, "load", { name: "report-kit" }),
      reply(1, { isError: true }),
    ]),
    trial("missing-load", "belt", [
      {
        direction: "in",
        message: { id: 2, method: "ping" },
      },
      reply(2),
      call(2, "load", { name: "report-kit" }),
    ]),
  ]);

  assert.deepEqual(
    result.groups.map(({ passes, successfulBeltLoads }) => ({
      passes,
      successfulBeltLoads,
    })),
    [{ passes: 0, successfulBeltLoads: 0 }],
  );
});

test("a completed no-hint trial passes without a search, while incomplete trials stay separate", () => {
  const result = countTrials([
    trial("quiet", "no-hint", []),
    trial(
      "unfinished",
      "unprompted-search",
      [call(1, "search", { query: "ticket" })],
      {
        completed: false,
      },
    ),
  ]);

  assert.equal(result.groups[0].passes, 1);
  assert.equal(result.groups[0].completed, 1);
  assert.equal(result.groups[0].searchAttempts, 0);
  assert.deepEqual(result.incomplete, [
    {
      id: "unfinished",
      agent: "Example Agent",
      agentVersion: "1.0",
      model: "Example Model",
      modelVersion: "2.0",
      scenario: "unprompted-search",
      evidenceType: "synthetic",
    },
  ]);
});
