import assert from "node:assert/strict";
import test from "node:test";
import {
  planAddServer,
  planRemoveServer,
} from "../packages/adapters/antigravity/src/setup.ts";

const SERVER = {
  command: "node",
  args: ["server.js", "--stdio"],
};

test("adds one entry and keeps the others", () => {
  const before = JSON.stringify(
    {
      unknownTop: { keep: true },
      mcpServers: {
        alpha: {
          command: "alpha-bin",
          args: ["--port", "3000"],
          env: { API_KEY: "secret-alpha" },
        },
        beta: {
          command: "beta-bin",
          args: [],
        },
      },
      trailingField: "preserved",
    },
    null,
    2,
  );

  const plan = planAddServer(before, SERVER);
  assert.equal(plan.status, "change");
  assert.equal(plan.before, before);
  assert.match(plan.summary, /always visible/i);
  assert.match(plan.summary, /280 tokens/i);
  assert.ok(plan.after.endsWith("\n"));

  const parsed = JSON.parse(plan.after);
  assert.deepEqual(Object.keys(parsed), [
    "unknownTop",
    "mcpServers",
    "trailingField",
  ]);
  assert.deepEqual(Object.keys(parsed.mcpServers), [
    "alpha",
    "beta",
    "ct-toolbelts",
  ]);
  assert.deepEqual(parsed.unknownTop, { keep: true });
  assert.equal(parsed.trailingField, "preserved");
  assert.deepEqual(parsed.mcpServers.alpha, {
    command: "alpha-bin",
    args: ["--port", "3000"],
    env: { API_KEY: "secret-alpha" },
  });
  assert.deepEqual(parsed.mcpServers.beta, {
    command: "beta-bin",
    args: [],
  });
  assert.deepEqual(parsed.mcpServers["ct-toolbelts"], {
    command: "node",
    args: ["server.js", "--stdio"],
    tools: {
      search: {
        eager: true,
      },
    },
  });
});

test("only search is eager", () => {
  const plan = planAddServer(null, SERVER);
  assert.equal(plan.status, "change");
  assert.equal(plan.before, null);
  assert.match(plan.summary, /always visible/i);
  assert.match(plan.summary, /280 tokens/i);

  const parsed = JSON.parse(plan.after);
  assert.deepEqual(parsed, {
    mcpServers: {
      "ct-toolbelts": {
        command: "node",
        args: ["server.js", "--stdio"],
        tools: {
          search: {
            eager: true,
          },
        },
      },
    },
  });
  assert.deepEqual(Object.keys(parsed.mcpServers["ct-toolbelts"]), [
    "command",
    "args",
    "tools",
  ]);
  assert.deepEqual(Object.keys(parsed.mcpServers["ct-toolbelts"].tools), [
    "search",
  ]);
  assert.deepEqual(
    Object.keys(parsed.mcpServers["ct-toolbelts"].tools.search),
    ["eager"],
  );
});

test("running twice changes nothing", () => {
  const first = planAddServer(null, SERVER);
  assert.equal(first.status, "change");

  const second = planAddServer(first.after, SERVER);
  assert.deepEqual(second, { status: "unchanged" });
});

test("a different existing entry is refused", () => {
  const differentCommand = JSON.stringify({
    mcpServers: {
      "ct-toolbelts": {
        command: "other-cmd",
        args: ["server.js", "--stdio"],
      },
    },
  });
  const planA = planAddServer(differentCommand, SERVER);
  assert.equal(planA.status, "refused");
  assert.match(planA.reason, /person must decide/i);
  assert.doesNotMatch(planA.reason, /other-cmd/);

  const differentArgs = JSON.stringify({
    mcpServers: {
      "ct-toolbelts": {
        command: "node",
        args: ["other.js"],
      },
    },
  });
  const planB = planAddServer(differentArgs, SERVER);
  assert.equal(planB.status, "refused");
  assert.match(planB.reason, /person must decide/i);
  assert.doesNotMatch(planB.reason, /other\.js/);

  const nonObjectEntry = JSON.stringify({
    mcpServers: {
      "ct-toolbelts": "secret-string-value",
    },
  });
  const planC = planAddServer(nonObjectEntry, SERVER);
  assert.equal(planC.status, "refused");
  assert.match(planC.reason, /person must decide/i);
  assert.doesNotMatch(planC.reason, /secret-string-value/);
});

test("broken JSON is refused without quoting it", () => {
  const secretToken = "SUPER_SECRET_TOKEN_XYZ_987";
  const broken = `{ "mcpServers": { "other": { "key": "${secretToken}" } `;
  const addPlan = planAddServer(broken, SERVER);
  assert.equal(addPlan.status, "refused");
  assert.doesNotMatch(addPlan.reason, new RegExp(secretToken));

  const removePlan = planRemoveServer(broken);
  assert.equal(removePlan.status, "refused");
  assert.doesNotMatch(removePlan.reason, new RegExp(secretToken));

  const badToken = `{"token": ${secretToken}}`;
  const badTokenPlan = planAddServer(badToken, SERVER);
  assert.equal(badTokenPlan.status, "refused");
  assert.doesNotMatch(badTokenPlan.reason, new RegExp(secretToken));
});

test("add then remove leaves other servers as they were", () => {
  const initial =
    JSON.stringify(
      {
        note: "keep me",
        mcpServers: {
          first: { command: "one", args: ["a"] },
          second: { command: "two", args: ["b"] },
        },
      },
      null,
      2,
    ) + "\n";

  const added = planAddServer(initial, SERVER);
  assert.equal(added.status, "change");

  const removed = planRemoveServer(added.after);
  assert.equal(removed.status, "change");
  assert.equal(removed.before, added.after);
  assert.equal(removed.after, initial);
});

test("remove with no file or no entry is unchanged and removing last keeps empty mcpServers", () => {
  assert.deepEqual(planRemoveServer(null), { status: "unchanged" });
  assert.deepEqual(planRemoveServer("{}"), { status: "unchanged" });
  assert.deepEqual(planRemoveServer('{"mcpServers":{}}'), {
    status: "unchanged",
  });
  assert.deepEqual(
    planRemoveServer('{"mcpServers":{"other":{"command":"x","args":[]}}}'),
    { status: "unchanged" },
  );

  const onlyOurs = planAddServer(null, SERVER);
  assert.equal(onlyOurs.status, "change");
  const removed = planRemoveServer(onlyOurs.after);
  assert.equal(removed.status, "change");
  assert.equal(removed.after, '{\n  "mcpServers": {}\n}\n');
});

test("refuses non-object root, non-object mcpServers, and duplicate keys without quoting values", () => {
  for (const invalid of [
    "",
    "   ",
    "null",
    "[]",
    '"secret-root"',
    "42",
    "true",
    '{"mcpServers": null}',
    '{"mcpServers": []}',
    '{"mcpServers": "secret-servers"}',
    '{"mcpServers": 123}',
    '{"mcpServers": {}, "mcpServers": {}}',
    '{"mcpServers": {}, "mcp\\u0053ervers": {}}',
    '{"mcpServers": {"a": {"env": {"k": "secret-1"}}, "a": {"env": {"k": "secret-2"}}}}',
    '{"mcpServers": {"ct-toolbelts": {}, "ct\\u002dtoolbelts": {}}}',
  ]) {
    const addPlan = planAddServer(invalid, SERVER);
    assert.equal(
      addPlan.status,
      "refused",
      `expected add refusal for: ${invalid}`,
    );
    assert.doesNotMatch(addPlan.reason, /secret/);

    const removePlan = planRemoveServer(invalid);
    assert.equal(
      removePlan.status,
      "refused",
      `expected remove refusal for: ${invalid}`,
    );
    assert.doesNotMatch(removePlan.reason, /secret/);
  }
});

test("refuses numbers that cannot survive JSON round trips in add and remove plans", () => {
  for (const number of ["12345678901234567890", "1e400", "1e-400"]) {
    const input = `{"id":${number},"mcpServers":{"other":{"args":[]}}}`;
    const addPlan = planAddServer(input, SERVER);
    assert.equal(addPlan.status, "refused");
    assert.match(addPlan.reason, /number.*preserved safely/i);
    assert.doesNotMatch(addPlan.reason, /12345678901234567890|1e400|1e-400/);

    const removePlan = planRemoveServer(input);
    assert.equal(removePlan.status, "refused");
    assert.match(removePlan.reason, /number.*preserved safely/i);
  }
});

test("updates existing ct-toolbelts with matching command and args to mark search eager", () => {
  const before = JSON.stringify({
    mcpServers: {
      "ct-toolbelts": {
        command: "node",
        args: ["server.js", "--stdio"],
      },
    },
  });
  const plan = planAddServer(before, SERVER);
  assert.equal(plan.status, "change");
  const parsed = JSON.parse(plan.after);
  assert.deepEqual(parsed.mcpServers["ct-toolbelts"], {
    command: "node",
    args: ["server.js", "--stdio"],
    tools: {
      search: {
        eager: true,
      },
    },
  });
});

test("keeps extra server and tool settings when enabling eager search", () => {
  const before = JSON.stringify({
    mcpServers: {
      "ct-toolbelts": {
        command: "node",
        args: ["server.js", "--stdio"],
        env: { CT_TOKEN: "kept" },
        tools: {
          search: { eager: false, timeout: 12 },
          other: { on: true },
        },
      },
    },
  });
  const plan = planAddServer(before, SERVER);
  assert.equal(plan.status, "change");
  assert.deepEqual(JSON.parse(plan.after).mcpServers["ct-toolbelts"], {
    command: "node",
    args: ["server.js", "--stdio"],
    env: { CT_TOKEN: "kept" },
    tools: {
      search: { eager: true, timeout: 12 },
      other: { on: true },
    },
  });
});

test("preserves textual order of integer-like root and server keys", () => {
  const before =
    '{"zeta":1,"0":2,"alpha":3,"mcpServers":{"beta":{},"2":{},"1":{}}}';
  const plan = planAddServer(before, SERVER);
  assert.equal(plan.status, "change");
  assert.ok(plan.after.indexOf('"zeta"') < plan.after.indexOf('"0"'));
  assert.ok(plan.after.indexOf('"0"') < plan.after.indexOf('"alpha"'));
  assert.ok(plan.after.indexOf('"beta"') < plan.after.indexOf('"2"'));
  assert.ok(plan.after.indexOf('"2"') < plan.after.indexOf('"1"'));
  assert.ok(plan.after.indexOf('"1"') < plan.after.indexOf('"ct-toolbelts"'));
});

test("accepts CRLF input and outputs two-space LF JSON with trailing newline", () => {
  const crlf =
    '{\r\n  "mcpServers": {\r\n    "other": {\r\n      "command": "x",\r\n      "args": []\r\n    }\r\n  }\r\n}\r\n';
  const plan = planAddServer(crlf, SERVER);
  assert.equal(plan.status, "change");
  assert.equal(plan.before, crlf);
  assert.ok(!plan.after.includes("\r"));
  assert.ok(plan.after.endsWith("\n"));
});
