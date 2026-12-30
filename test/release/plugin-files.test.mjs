import assert from "node:assert/strict";
import test from "node:test";
import { serversFromConfig } from "../../packages/server/src/pass-through.ts";
import {
  checkPluginNames,
  pluginFiles,
} from "../../packages/adapters/src/plugin-files.ts";

function byPath(files) {
  return Object.fromEntries(
    files.map(({ path, text }) => [path, JSON.parse(text)]),
  );
}

test("each agent gets its files", () => {
  const claude = byPath(pluginFiles("claude-code", { version: "1.2.3" }));
  assert.deepEqual(Object.keys(claude), [
    ".claude-plugin/plugin.json",
    ".mcp.json",
  ]);
  assert.deepEqual(claude[".claude-plugin/plugin.json"], {
    name: "ct-toolbelts",
    version: "1.2.3",
    description:
      "Search, load and share ready-made sets of agent skills and tools.",
    license: "MIT",
  });
  assert.deepEqual(claude[".mcp.json"].mcpServers["ct-toolbelts"], {
    command: "node",
    args: [
      "${CLAUDE_PLUGIN_ROOT}/dist/command.js",
      "serve",
      "--agent",
      "claude-code",
    ],
  });

  const codex = byPath(pluginFiles("codex", { version: "1.2.3" }));
  assert.deepEqual(Object.keys(codex), [
    ".codex-plugin/plugin.json",
    ".mcp.json",
  ]);
  assert.equal(codex[".codex-plugin/plugin.json"].mcpServers, "./.mcp.json");
  assert.deepEqual(codex[".mcp.json"].mcpServers["ct-toolbelts"], {
    command: "node",
    args: ["./dist/command.js", "serve", "--agent", "codex"],
  });

  const antigravity = byPath(pluginFiles("antigravity", { version: "1.2.3" }));
  assert.deepEqual(Object.keys(antigravity), [
    "plugin.json",
    "mcp_config.json",
  ]);
  assert.deepEqual(antigravity["mcp_config.json"].mcpServers["ct-toolbelts"], {
    command: "node",
    args: ["./dist/command.js", "serve", "--agent", "antigravity"],
    tools: { search: { eager: true } },
  });

  const pi = byPath(pluginFiles("pi", { version: "1.2.3" }));
  assert.deepEqual(Object.keys(pi), ["package.json"]);
  assert.deepEqual(pi["package.json"], {
    name: "ct-toolbelts",
    version: "1.2.3",
    type: "module",
    keywords: ["pi-package"],
    pi: { extensions: ["./dist/extension.js"] },
    engines: { node: ">=22.19.0" },
  });
});

test("every name is ct-toolbelts", () => {
  for (const agent of ["claude-code", "codex", "antigravity", "pi"]) {
    assert.deepEqual(
      checkPluginNames(pluginFiles(agent, { version: "0.1.0" })),
      [],
    );
  }
});

test("plain toolbelt and toolbelts are reported", () => {
  const files = [
    { path: "plugin.json", text: '{"name":"toolbelt"}' },
    { path: "package.json", text: '{"name":"toolbelts"}' },
    { path: "mcp.json", text: '{"mcpServers":{"toolbelt":{}}}' },
  ];
  const problems = checkPluginNames(files);
  assert.equal(problems.length, 3);
  assert.ok(problems.some((problem) => problem.includes("toolbelt")));
  assert.ok(problems.some((problem) => problem.includes("toolbelts")));
});

test("nothing is allowed in advance", () => {
  for (const agent of ["claude-code", "codex", "antigravity", "pi"]) {
    for (const { text } of pluginFiles(agent, { version: "1.0.0" })) {
      assert.doesNotMatch(text, /approval|permission|hook/i);
      assert.doesNotMatch(text, /(?:^|[" ])(?:env|environment)[" ]*:/i);
    }
  }
});

test("no install scripts or home paths", () => {
  for (const agent of ["claude-code", "codex", "antigravity", "pi"]) {
    for (const { text } of pluginFiles(agent, { version: "1.0.0" })) {
      assert.doesNotMatch(text, /"scripts"|"install"\s*:/i);
      assert.doesNotMatch(text, /(?:~\/|\/home\/|\/Users\/|%USERPROFILE%)/i);
    }
  }
});

test("a bad version is refused", () => {
  for (const version of ["", "v1.2.3", "1.2", "1.2.3+", "01.2.3", "1.2.3 "]) {
    assert.throws(() => pluginFiles("pi", { version }), TypeError);
  }
  assert.doesNotThrow(() =>
    pluginFiles("pi", { version: "1.2.3-alpha.1+build.5" }),
  );
});

test("output is repeatable", () => {
  assert.deepEqual(
    pluginFiles("codex", { version: "2.0.0" }),
    pluginFiles("codex", { version: "2.0.0" }),
  );
  for (const file of pluginFiles("codex", { version: "2.0.0" })) {
    assert.equal(
      file.text,
      `${JSON.stringify(JSON.parse(file.text), null, 2)}\n`,
    );
  }
});

test("invalid JSON is reported", () => {
  assert.deepEqual(checkPluginNames([{ path: "broken.json", text: "{" }]), [
    "broken.json: invalid JSON",
  ]);
});

test("OpenClaw shows the six tools directly, and Hermes gets a plugin", () => {
  const openclaw = byPath(pluginFiles("openclaw", { version: "1.2.3" }));
  const manifest = openclaw["openclaw.plugin.json"];
  assert.equal(manifest.id, "ct-toolbelts");
  assert.deepEqual(manifest.mcpServers["ct-toolbelts"].args.slice(-2), [
    "--agent",
    "openclaw",
  ]);
  assert.deepEqual(manifest.toolMetadata.read_skill, { loading: "always" });
  assert.equal(Object.keys(manifest.toolMetadata).length, 6);
  const hermes = byPath(pluginFiles("hermes", { version: "1.2.3" }));
  assert.equal(hermes["plugin.yaml"].provides_tools[0], "toolbelts_search");
  for (const agent of ["openclaw", "hermes"])
    assert.deepEqual(
      checkPluginNames(pluginFiles(agent, { version: "1.2.3" })),
      [],
    );
});

test("servers are read from where OpenClaw and Hermes keep them", () => {
  const found = [{ name: "docs", origin: "agent" }];
  const servers = { docs: { command: "x" } };
  assert.deepEqual(serversFromConfig("openclaw", { mcp: { servers } }), found);
  assert.deepEqual(serversFromConfig("openclaw", { mcpServers: servers }), []);
  assert.deepEqual(
    serversFromConfig("hermes", { mcp_servers: servers }),
    found,
  );
});
