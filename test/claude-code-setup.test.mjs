import assert from "node:assert/strict";
import test from "node:test";
import {
  PROJECT_HINT,
  offerPermissionRules,
  offerProjectHint,
  permissionRules,
  usedSkillsThatStay,
} from "../packages/adapters/claude-code/src/setup.ts";

const EXPECTED_TOOLS = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

test("offers exactly the six tools", () => {
  const serverRules = permissionRules("server");
  const pluginRules = permissionRules("plugin");

  assert.deepEqual(
    serverRules,
    EXPECTED_TOOLS.map((name) => `mcp__ct-toolbelts__${name}`),
  );
  assert.deepEqual(
    pluginRules,
    EXPECTED_TOOLS.map(
      (name) => `mcp__plugin_ct-toolbelts_ct-toolbelts__${name}`,
    ),
  );

  for (const rules of [serverRules, pluginRules]) {
    assert.equal(rules.length, 6);
    for (const rule of rules) {
      assert.equal(rule.includes("*"), false);
      assert.equal(rule.includes("look_up_tool"), false);
      assert.equal(rule.includes("run_script"), false);
    }
  }

  const offer = offerPermissionRules([], "server");
  assert.deepEqual(offer.missing, serverRules);
  assert.match(offer.explanation, /run_tool/);
  assert.match(offer.explanation, /every belt tool/i);
  assert.match(offer.explanation, /Tool Belts still asks/i);

  const wildcardOnly = offerPermissionRules(["mcp__ct-toolbelts__*"], "server");
  assert.deepEqual(wildcardOnly.missing, serverRules);
});

test("names differ for plugin and server", () => {
  const serverRules = permissionRules("server");
  const pluginRules = permissionRules("plugin");

  assert.equal(serverRules.length, pluginRules.length);
  for (let i = 0; i < serverRules.length; i += 1) {
    assert.notEqual(serverRules[i], pluginRules[i]);
  }
  assert.equal(
    serverRules.some((rule) => pluginRules.includes(rule)),
    false,
  );
  assert.deepEqual(
    offerPermissionRules(serverRules, "plugin").missing,
    pluginRules,
  );
});

test("already present rules and hint are not offered again", () => {
  const serverRules = permissionRules("server");
  const partial = offerPermissionRules(
    [serverRules[0], serverRules[3]],
    "server",
  );
  assert.deepEqual(
    partial.missing,
    serverRules.filter(
      (rule) => rule !== serverRules[0] && rule !== serverRules[3],
    ),
  );
  assert.deepEqual(offerPermissionRules(serverRules, "server").missing, []);

  assert.equal(offerProjectHint(null).status, "offer");
  assert.equal(offerProjectHint("").status, "offer");
  assert.equal(offerProjectHint(`Note: ${PROJECT_HINT}`).status, "offer");
  assert.equal(offerProjectHint(`${PROJECT_HINT} extra`).status, "offer");

  const exact = offerProjectHint(`# Project\r\n  ${PROJECT_HINT}  \r\nMore`);
  assert.equal(exact.status, "already-there");
  assert.equal(exact.text, PROJECT_HINT);
  assert.ok(exact.explanation.length > 0);
});

test("only used and unloaded skills are marked", () => {
  const state = {
    loads: {
      stillLoaded: [
        { kind: "skill", name: "loaded-used", shown: "Loaded used" },
      ],
    },
    inContext: {
      "skill:loaded-used": { kind: "skill", name: "loaded-used", tokens: 500 },
      "skill:unloaded-unused": {
        kind: "skill",
        name: "unloaded-unused",
        tokens: 400,
      },
      "skill:unloaded-no-parts": {
        kind: "skill",
        name: "unloaded-no-parts",
        tokens: 300,
      },
      "skill:alpha": { kind: "skill", name: "alpha", tokens: 200 },
      "skill:beta": { kind: "skill", name: "beta", tokens: 200 },
      "skill:big-file-reader": {
        kind: "skill",
        name: "big-file-reader",
        tokens: 350,
      },
      "tool:srv/search": { kind: "tool", name: "srv/search", tokens: 900 },
    },
    contextParts: {
      "skill:loaded-used": { shown: 100, instructions: 200 },
      "skill:unloaded-unused": { shown: 100 },
      "skill:alpha": { shown: 50, instructions: 150 },
      "skill:beta": { shown: 50, "file:guide.md": 150 },
      "skill:big-file-reader": { "file:notes.txt": 350 },
    },
    contextPartsUnit: "characters",
  };

  assert.deepEqual(usedSkillsThatStay(state), [
    { name: "big-file-reader", tokens: 350, used: true },
    { name: "alpha", tokens: 200, used: true },
    { name: "beta", tokens: 200, used: true },
  ]);
});

test("a skill in another loaded belt is not marked", () => {
  const state = {
    loads: {
      "belt-a": [{ kind: "skill", name: "shared-skill", shown: "Shared" }],
      "belt-b": [{ kind: "skill", name: "other-skill", shown: "Other" }],
    },
    inContext: {
      "skill:shared-skill": {
        kind: "skill",
        name: "shared-skill",
        tokens: 250,
      },
      "skill:gone-skill": { kind: "skill", name: "gone-skill", tokens: 120 },
    },
    contextParts: {
      "skill:shared-skill": { shown: 40, instructions: 210 },
      "skill:gone-skill": { shown: 40, instructions: 80 },
    },
    contextPartsUnit: "characters",
  };

  assert.deepEqual(usedSkillsThatStay(state), [
    { name: "gone-skill", tokens: 120, used: true },
  ]);
});

test("the state is unchanged", () => {
  const state = {
    loads: {
      "belt-1": [{ kind: "skill", name: "kept", shown: "Kept" }],
    },
    inContext: {
      "skill:kept": { kind: "skill", name: "kept", tokens: 100 },
      "skill:stayed-b": { kind: "skill", name: "stayed-b", tokens: 300 },
      "skill:stayed-a": { kind: "skill", name: "stayed-a", tokens: 300 },
    },
    contextParts: {
      "skill:kept": { shown: 20, instructions: 80 },
      "skill:stayed-b": { shown: 20, instructions: 280 },
      "skill:stayed-a": { shown: 20, "file:ref.md": 280 },
    },
    contextPartsUnit: "characters",
  };
  const before = structuredClone(state);
  const result = usedSkillsThatStay(state);

  assert.deepEqual(result, [
    { name: "stayed-a", tokens: 300, used: true },
    { name: "stayed-b", tokens: 300, used: true },
  ]);
  assert.deepEqual(state, before);
});
