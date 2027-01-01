import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ITEMS_LIMIT = schema.properties.items.maxItems;
const TASKS_LIMIT = schema.properties.tasks.maxItems;
const TOOLS_LIMIT = schema.$defs.toolServer.properties.tools.maxItems;
const FOUND_ON_LIMIT = schema.$defs.skill.properties.found_on.maxItems;

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FULL_FOUND_ON = [
  "skills.sh",
  "skillsmp",
  "skillsdirectory",
  "lobehub",
  "agentskill.sh",
];

function compileValidators() {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

function makeTool(serverIndex, toolIndex) {
  const digit = (serverIndex * 10 + toolIndex).toString(16).padStart(2, "0");
  return {
    name: `tool_${serverIndex}_${toolIndex}`,
    fingerprint: `sha256:${digit.repeat(32)}`,
  };
}

function makeSkill(index, foundOn = FULL_FOUND_ON) {
  return {
    kind: "skill",
    name: `skill-${index}`,
    repo: "github.com/example-org/skills",
    path: `skills/skill-${index}`,
    commit: VALID_COMMIT,
    found_on: [...foundOn],
  };
}

function makeToolServer(index, toolCount = TOOLS_LIMIT) {
  const origin =
    index % 2 === 0
      ? { package: `npm:@example-org/server-${index}@1.2.3` }
      : { url: `https://mcp.example.org/server-${index}` };
  return {
    kind: "tool",
    server: `server-${index}`,
    ...origin,
    tools: Array.from({ length: toolCount }, (_, toolIndex) =>
      makeTool(index, toolIndex),
    ),
  };
}

const SKILL_COUNT = ITEMS_LIMIT - 4;
const SERVER_COUNT = 4;
const LAST_SKILL_INDEX = SKILL_COUNT - 1;
const LAST_SERVER_INDEX = ITEMS_LIMIT - 1;
const LAST_TOOL_INDEX = TOOLS_LIMIT - 1;

function makeFullPortableBelt() {
  return {
    format_version: 1,
    name: "nested-limit-composition",
    version: "1.0.0",
    tasks: Array.from({ length: TASKS_LIMIT }, (_, index) => `task-${index}`),
    items: [
      ...Array.from({ length: SKILL_COUNT }, (_, index) => makeSkill(index)),
      ...Array.from({ length: SERVER_COUNT }, (_, index) =>
        makeToolServer(index, TOOLS_LIMIT),
      ),
    ],
  };
}

function runValidation(validate, doc) {
  const ok = validate(doc);
  return {
    ok,
    errors: validate.errors ? structuredClone(validate.errors) : null,
  };
}

function assertValid(validators, doc, label) {
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], doc);
    assert.equal(
      result.ok,
      true,
      `${label} (${mode}): expected valid belt; got ${JSON.stringify(result.errors)}`,
    );
    assert.equal(
      result.errors,
      null,
      `${label} (${mode}): expected null errors for valid belt`,
    );
  }
}

function assertTargetFailure(
  result,
  mode,
  label,
  instancePath,
  keyword,
  expectedParams = {},
) {
  assert.equal(result.ok, false, `${label} (${mode}): expected failure`);
  assert.ok(
    Array.isArray(result.errors) && result.errors.length > 0,
    `${label} (${mode}): expected non-empty errors array`,
  );

  const target = result.errors.find(
    (error) => error.instancePath === instancePath && error.keyword === keyword,
  );
  assert.ok(
    target,
    `${label} (${mode}): expected ${keyword} at ${instancePath}; got ${JSON.stringify(result.errors)}`,
  );

  for (const [key, value] of Object.entries(expectedParams)) {
    assert.equal(
      target.params[key],
      value,
      `${label} (${mode}): expected params.${key}=${JSON.stringify(value)}; got ${JSON.stringify(target)}`,
    );
  }

  assert.ok(
    result.errors.every(
      (error) =>
        error === target ||
        (["oneOf", "allOf", "required"].includes(error.keyword) &&
          instancePath.startsWith(`${error.instancePath}/`)),
    ),
    `${label} (${mode}): unexpected extra errors ${JSON.stringify(result.errors)}`,
  );
}

test("composed portable belt at all array limits passes in strict local and portable validation", () => {
  const validators = compileValidators();
  const belt = makeFullPortableBelt();

  assert.equal(belt.items.length, ITEMS_LIMIT);
  assert.equal(belt.tasks.length, TASKS_LIMIT);
  const servers = belt.items.filter((item) => item.kind === "tool");
  assert.equal(servers.length, SERVER_COUNT);
  for (const server of servers) {
    assert.equal(server.tools.length, TOOLS_LIMIT);
  }
  for (const skill of belt.items.filter((item) => item.kind === "skill")) {
    assert.equal(skill.found_on.length, FULL_FOUND_ON.length);
  }

  assertValid(validators, belt, "baseline full portable belt");
});

test("mutating only the last member of the last server fails precisely and recovers on restore", () => {
  const validators = compileValidators();
  const baseline = makeFullPortableBelt();
  const belt = makeFullPortableBelt();
  const lastTool = belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX];
  const savedTool = structuredClone(lastTool);
  const basePath = `/items/${LAST_SERVER_INDEX}/tools/${LAST_TOOL_INDEX}`;

  assertValid(validators, belt, "before last-member mutation");

  const capturedFailures = [];

  lastTool.fingerprint = "sha256:not-a-valid-digest";
  assert.equal(belt.items.length, ITEMS_LIMIT);
  assert.equal(belt.items[LAST_SERVER_INDEX].tools.length, TOOLS_LIMIT);
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "invalid last tool fingerprint",
      `${basePath}/fingerprint`,
      "pattern",
      { pattern: schema.$defs.tool.properties.fingerprint.pattern },
    );
    capturedFailures.push(result);
  }

  // Re-run baseline with the same compiled validators to confirm independent results.
  assertValid(validators, baseline, "baseline during fingerprint failure");
  for (const snapshot of capturedFailures) {
    assert.equal(snapshot.ok, false);
    assert.ok(snapshot.errors.length > 0);
  }

  belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX] = {
    ...savedTool,
    name: "bad tool name",
  };
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "invalid last tool name",
      `${basePath}/name`,
      "pattern",
      { pattern: schema.$defs.tool.properties.name.pattern },
    );
  }

  belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX] = structuredClone(
    belt.items[LAST_SERVER_INDEX].tools[0],
  );
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "duplicate last tool entry",
      `/items/${LAST_SERVER_INDEX}/tools`,
      "uniqueItems",
    );
  }

  belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX] = savedTool;
  assertValid(validators, belt, "after restoring last tool member");
});

test("exceeding inner limits while keeping outer length fixed, then exceeding outer limit alone", () => {
  const validators = compileValidators();
  const baseline = makeFullPortableBelt();
  const belt = makeFullPortableBelt();
  const snapshots = [];

  assertValid(validators, belt, "initial full belt");

  // 1. Exceed inner tools.maxItems on the last server with outer items length fixed.
  const extraTool = makeTool(SERVER_COUNT - 1, TOOLS_LIMIT);
  belt.items[LAST_SERVER_INDEX].tools.push(extraTool);
  assert.equal(belt.items.length, ITEMS_LIMIT);
  assert.equal(belt.items[LAST_SERVER_INDEX].tools.length, TOOLS_LIMIT + 1);
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "last server tools over maxItems",
      `/items/${LAST_SERVER_INDEX}/tools`,
      "maxItems",
      { limit: TOOLS_LIMIT },
    );
    snapshots.push({ mode, kind: "tools.maxItems", result });
  }

  belt.items[LAST_SERVER_INDEX].tools.pop();
  assertValid(validators, belt, "after restoring last server tools");

  // 2. Exceed inner found_on.maxItems on the last skill with outer items length fixed.
  belt.items[LAST_SKILL_INDEX].found_on.push("extra-source.example");
  assert.equal(belt.items.length, ITEMS_LIMIT);
  assert.equal(
    belt.items[LAST_SKILL_INDEX].found_on.length,
    FOUND_ON_LIMIT + 1,
  );
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "last skill found_on over maxItems",
      `/items/${LAST_SKILL_INDEX}/found_on`,
      "maxItems",
      { limit: FOUND_ON_LIMIT },
    );
    snapshots.push({ mode, kind: "found_on.maxItems", result });
  }

  belt.items[LAST_SKILL_INDEX].found_on.pop();
  assertValid(validators, belt, "after restoring last skill found_on");

  // 3. Exceed inner tasks.maxItems with outer items length fixed.
  belt.tasks.push(`task-${TASKS_LIMIT}`);
  assert.equal(belt.items.length, ITEMS_LIMIT);
  assert.equal(belt.tasks.length, TASKS_LIMIT + 1);
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "tasks over maxItems",
      "/tasks",
      "maxItems",
      { limit: TASKS_LIMIT },
    );
    snapshots.push({ mode, kind: "tasks.maxItems", result });
  }

  belt.tasks.pop();
  assertValid(validators, belt, "after restoring tasks");

  // 4. Exceed outer items.maxItems alone with all inner arrays at their limits.
  belt.items.push(makeSkill(SKILL_COUNT));
  assert.equal(belt.items.length, ITEMS_LIMIT + 1);
  assert.equal(belt.tasks.length, TASKS_LIMIT);
  assert.equal(belt.items[LAST_SERVER_INDEX].tools.length, TOOLS_LIMIT);
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "items over maxItems alone",
      "/items",
      "maxItems",
      { limit: ITEMS_LIMIT },
    );
    snapshots.push({ mode, kind: "items.maxItems", result });
  }

  belt.items.pop();
  assertValid(validators, belt, "after restoring outer items length");

  // Confirm earlier captured snapshots stayed intact across reused validators.
  assertValid(validators, baseline, "untouched baseline after all repairs");
  assert.equal(snapshots.length, 8);
  for (const entry of snapshots) {
    assert.equal(entry.result.ok, false, `${entry.kind} (${entry.mode})`);
    assert.ok(entry.result.errors.length > 0, `${entry.kind} (${entry.mode})`);
  }
});

test("combined inner and outer violations keep reusing validators without cross-talk", () => {
  const validators = compileValidators();
  const belt = makeFullPortableBelt();
  const originalTool = structuredClone(
    belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX],
  );

  // Exceed both the inner tools array and the outer items array simultaneously.
  belt.items[LAST_SERVER_INDEX].tools.push(
    makeTool(SERVER_COUNT - 1, TOOLS_LIMIT),
  );
  belt.items.push(makeSkill(SKILL_COUNT));

  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assert.equal(result.ok, false, `${mode}: combined violations must fail`);
    assert.ok(
      result.errors.some(
        (error) =>
          error.keyword === "maxItems" &&
          (error.instancePath === "/items" ||
            error.instancePath === `/items/${LAST_SERVER_INDEX}/tools`),
      ),
      `${mode}: expected maxItems on /items or last server tools; got ${JSON.stringify(result.errors)}`,
    );
  }

  // Repair outer limit only: inner tools.maxItems still fails cleanly.
  belt.items.pop();
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "only inner tools.maxItems remains",
      `/items/${LAST_SERVER_INDEX}/tools`,
      "maxItems",
      { limit: TOOLS_LIMIT },
    );
  }

  // Repair inner limit: document is valid again.
  belt.items[LAST_SERVER_INDEX].tools.pop();
  assertValid(validators, belt, "after repairing both limits");

  // Mutate and restore one more time to confirm no stale state.
  belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX] = {
    ...originalTool,
    fingerprint: "not-sha256",
  };
  for (const mode of ["local", "portable"]) {
    const result = runValidation(validators[mode], belt);
    assertTargetFailure(
      result,
      mode,
      "follow-up last tool fingerprint mutation",
      `/items/${LAST_SERVER_INDEX}/tools/${LAST_TOOL_INDEX}/fingerprint`,
      "pattern",
    );
  }
  belt.items[LAST_SERVER_INDEX].tools[LAST_TOOL_INDEX] = originalTool;
  assertValid(validators, belt, "final restored valid belt");
});
