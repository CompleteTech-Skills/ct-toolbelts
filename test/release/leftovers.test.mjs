import assert from "node:assert/strict";
import test from "node:test";
import { findLeftovers } from "../../packages/adapters/src/leftovers.ts";

test("a clean removal reports nothing", () => {
  const result = findLeftovers({
    agent: "claude-code",
    configs: [
      {
        path: "settings.json",
        format: "json",
        text: JSON.stringify({
          mcpServers: { other: { command: "node" } },
          permissions: { allow: ["mcp__other__read"] },
        }),
      },
      {
        path: "config.toml",
        format: "toml",
        text: '[mcp_servers.other]\ncommand = "node"\n',
      },
    ],
    folders: [{ path: "skills", entries: ["my-skill"] }],
    copiedSkills: ["belt-skill"],
  });

  assert.deepEqual(result, { leftovers: [], unchecked: [] });
});

test("finds the server entry in JSON and TOML", () => {
  const result = findLeftovers({
    agent: "codex",
    configs: [
      {
        path: "nested.json",
        format: "json",
        text: JSON.stringify({
          projects: {
            "/example": {
              mcpServers: {
                "ct-toolbelts": { command: "ct-toolbelts" },
              },
            },
          },
        }),
      },
      {
        path: "a.toml",
        format: "toml",
        text: [
          "[mcp_servers.ct-toolbelts]",
          'command = "ct-toolbelts"',
          "[mcp_servers.ct-toolbelts.env]",
          'TOKEN = "fake"',
        ].join("\r\n"),
      },
      {
        path: "quoted.toml",
        format: "toml",
        text: '[mcp_servers . "ct-toolbelts" . env]\nFOO = "bar"\n',
      },
      {
        path: "single-quoted.toml",
        format: "toml",
        text: "['mcp_servers'.'ct-toolbelts']\ncommand = 'ct-toolbelts'\n",
      },
      {
        path: "root.json",
        format: "json",
        text: JSON.stringify({
          mcpServers: {
            "ct-toolbelts": { command: "ct-toolbelts" },
          },
        }),
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, {
    leftovers: [
      { kind: "server-entry", path: "a.toml", name: "ct-toolbelts" },
      { kind: "server-entry", path: "nested.json", name: "ct-toolbelts" },
      { kind: "server-entry", path: "quoted.toml", name: "ct-toolbelts" },
      { kind: "server-entry", path: "root.json", name: "ct-toolbelts" },
      {
        kind: "server-entry",
        path: "single-quoted.toml",
        name: "ct-toolbelts",
      },
    ],
    unchecked: [],
  });
});

test("finds a TOML server entry after a leading byte-order mark", () => {
  const result = findLeftovers({
    agent: "codex",
    configs: [
      {
        path: "config.toml",
        format: "toml",
        text: '\uFEFF[mcp_servers.ct-toolbelts]\ncommand = "ct-toolbelts"\n',
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, {
    leftovers: [
      { kind: "server-entry", path: "config.toml", name: "ct-toolbelts" },
    ],
    unchecked: [],
  });
});

test("finds permission rules", () => {
  const result = findLeftovers({
    agent: "claude-code",
    configs: [
      {
        path: "settings.json",
        format: "json",
        text: JSON.stringify({
          permissions: {
            allow: ["mcp__ct-toolbelts__list", "mcp__other__read"],
            ask: ["mcp__plugin_ct-toolbelts_ct-toolbelts__pin"],
            deny: ["mcp__ct-toolbelts__delete"],
          },
        }),
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, {
    leftovers: [
      {
        kind: "permission",
        path: "settings.json",
        name: "mcp__ct-toolbelts__delete",
      },
      {
        kind: "permission",
        path: "settings.json",
        name: "mcp__ct-toolbelts__list",
      },
      {
        kind: "permission",
        path: "settings.json",
        name: "mcp__plugin_ct-toolbelts_ct-toolbelts__pin",
      },
    ],
    unchecked: [],
  });
});

test("finds bare server-wide permission rules without similar names", () => {
  const result = findLeftovers({
    agent: "claude-code",
    configs: [
      {
        path: "settings.json",
        format: "json",
        text: JSON.stringify({
          permissions: {
            allow: [
              "mcp__ct-toolbelts",
              "mcp__plugin_ct-toolbelts_ct-toolbelts",
              "mcp__ct-toolbelts-extra",
              "mcp__plugin_ct-toolbelts_ct-toolbelts-extra",
            ],
          },
        }),
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, {
    leftovers: [
      { kind: "permission", path: "settings.json", name: "mcp__ct-toolbelts" },
      {
        kind: "permission",
        path: "settings.json",
        name: "mcp__plugin_ct-toolbelts_ct-toolbelts",
      },
    ],
    unchecked: [],
  });
});

test("finds TOML servers written as assignments and inline tables", () => {
  const configs = [
    {
      path: "dotted.toml",
      format: "toml",
      text: 'mcp_servers.ct-toolbelts.command = "ct-toolbelts"',
    },
    {
      path: "root-inline.toml",
      format: "toml",
      text: 'mcp_servers = { "ct-toolbelts" = { command = "ct-toolbelts" } }',
    },
    {
      path: "root-inline-dotted.toml",
      format: "toml",
      text: 'mcp_servers = { ct-toolbelts.command = "ct-toolbelts" }',
    },
    {
      path: "root-inline-quoted-dotted.toml",
      format: "toml",
      text: 'mcp_servers = { "ct-toolbelts".command = "ct-toolbelts" }',
    },
    {
      path: "quoted-dotted.toml",
      format: "toml",
      text: '[mcp_servers]\n"ct-toolbelts".command = "ct-toolbelts"',
    },
    {
      path: "bare-key.toml",
      format: "toml",
      text: '[mcp_servers]\nct-toolbelts.command = "ct-toolbelts"',
    },
    {
      path: "quoted-inline.toml",
      format: "toml",
      text: '[mcp_servers]\n"ct-toolbelts" = { command = "ct-toolbelts" }',
    },
  ];
  const result = findLeftovers({
    agent: "codex",
    configs,
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, {
    leftovers: [
      "bare-key.toml",
      "dotted.toml",
      "quoted-dotted.toml",
      "quoted-inline.toml",
      "root-inline-dotted.toml",
      "root-inline-quoted-dotted.toml",
      "root-inline.toml",
    ].map((path) => ({
      kind: "server-entry",
      path,
      name: "ct-toolbelts",
    })),
    unchecked: [],
  });
});

test("comments and strings are not entries", () => {
  const result = findLeftovers({
    agent: "codex",
    configs: [
      {
        path: "config.toml",
        format: "toml",
        text: [
          "# [mcp_servers.ct-toolbelts]",
          'note = "[mcp_servers.ct-toolbelts]"',
          'desc = """',
          "[mcp_servers.ct-toolbelts]",
          '"""',
          "raw = '''",
          "[mcp_servers.ct-toolbelts.env]",
          "'''",
          'inline = "contains """ quotes"',
          "# still not in multiline",
        ].join("\n"),
      },
      {
        path: "after-string.toml",
        format: "toml",
        text: [
          'desc = "contains """ quotes"',
          "[mcp_servers.ct-toolbelts] # comment",
        ].join("\n"),
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, {
    leftovers: [
      {
        kind: "server-entry",
        path: "after-string.toml",
        name: "ct-toolbelts",
      },
    ],
    unchecked: [],
  });
});

test("similar names are left alone", () => {
  const result = findLeftovers({
    agent: "antigravity",
    configs: [
      {
        path: "settings.json",
        format: "json",
        text: JSON.stringify({
          mcpServers: {
            "ct-toolbelts-other": { command: "other" },
            toolbelts: { command: "other" },
          },
          permissions: {
            allow: ["mcp__ct-toolbelts-other__list", "mcp__toolbelts__list"],
          },
        }),
      },
      {
        path: "config.toml",
        format: "toml",
        text: [
          "[mcp_servers.ct-toolbelts-other]",
          "[mcp_servers.toolbelts]",
          "[other.mcp_servers.ct-toolbelts]",
        ].join("\n"),
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result, { leftovers: [], unchecked: [] });
});

test("the user's own skills are never named", () => {
  const result = findLeftovers({
    agent: "pi",
    configs: [],
    folders: [
      {
        path: "skills",
        entries: ["ct-toolbelts-custom", "ct-toolbelts", "my-belt", "copied-1"],
      },
    ],
    copiedSkills: ["copied-1"],
  });

  assert.deepEqual(result, {
    leftovers: [{ kind: "skill-copy", path: "skills", name: "copied-1" }],
    unchecked: [],
  });
});

test("unreadable JSON is unchecked, not clean", () => {
  const secretText = '{ "mcpServers": { "secret": "fake-secret-value" ';
  const result = findLeftovers({
    agent: "claude-code",
    configs: [{ path: "broken.json", format: "json", text: secretText }],
    folders: [],
    copiedSkills: [],
  });

  assert.deepEqual(result.leftovers, []);
  assert.equal(result.unchecked.length, 1);
  assert.equal(result.unchecked[0].path, "broken.json");
  assert.equal(result.unchecked[0].reason, "invalid-json");
  assert.equal(JSON.stringify(result).includes("fake-secret-value"), false);
});

test("values are never shown", () => {
  const secretCommand = "super-secret-command";
  const secretEnv = "super-secret-token";
  const result = findLeftovers({
    agent: "codex",
    configs: [
      {
        path: "settings.json",
        format: "json",
        text: JSON.stringify({
          mcpServers: {
            "ct-toolbelts": {
              command: secretCommand,
              env: { API_KEY: secretEnv },
            },
          },
        }),
      },
      {
        path: "config.toml",
        format: "toml",
        text: [
          "[mcp_servers.ct-toolbelts]",
          `command = "${secretCommand}"`,
          "[mcp_servers.ct-toolbelts.env]",
          `API_KEY = "${secretEnv}"`,
        ].join("\n"),
      },
    ],
    folders: [],
    copiedSkills: [],
  });

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretCommand), false);
  assert.equal(serialized.includes(secretEnv), false);
  assert.deepEqual(result.leftovers, [
    { kind: "server-entry", path: "config.toml", name: "ct-toolbelts" },
    { kind: "server-entry", path: "settings.json", name: "ct-toolbelts" },
  ]);
});
