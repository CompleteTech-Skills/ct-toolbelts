import { fixedTools } from "../../server/src/mcp-server.ts";
import type { AgentId } from "./adapter-contract.ts";

export type PluginFile = { path: string; text: string };

const description =
  "Search, load and share ready-made sets of agent skills and tools.";

const semVerPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function jsonFile(path: string, value: unknown): PluginFile {
  return { path, text: `${JSON.stringify(value, null, 2)}\n` };
}

function pluginManifest(version: string): Record<string, string> {
  return {
    name: "ct-toolbelts",
    version,
    description,
    license: "MIT",
  };
}

function serverConfig(
  agent: Exclude<AgentId, "pi" | "hermes">,
): Record<string, unknown> {
  const args = ["./dist/command.js", "serve", "--agent", agent];
  if (agent === "claude-code") {
    args[0] = "${CLAUDE_PLUGIN_ROOT}/dist/command.js";
  }
  const server: Record<string, unknown> = { command: "node", args };
  if (agent === "antigravity") {
    server.tools = { search: { eager: true } };
  }
  return { mcpServers: { "ct-toolbelts": server } };
}

export function pluginFiles(
  agent: AgentId,
  o: { version: string },
): PluginFile[] {
  if (!semVerPattern.test(o.version)) {
    throw new TypeError("version must be plain SemVer");
  }

  switch (agent) {
    case "claude-code":
      return [
        jsonFile(".claude-plugin/plugin.json", pluginManifest(o.version)),
        jsonFile(".mcp.json", serverConfig(agent)),
      ];
    case "codex":
      return [
        jsonFile(".codex-plugin/plugin.json", {
          ...pluginManifest(o.version),
          mcpServers: "./.mcp.json",
        }),
        jsonFile(".mcp.json", serverConfig(agent)),
      ];
    case "antigravity":
      return [
        jsonFile("plugin.json", pluginManifest(o.version)),
        jsonFile("mcp_config.json", serverConfig(agent)),
      ];
    case "pi":
      return [
        jsonFile("package.json", {
          name: "ct-toolbelts",
          version: o.version,
          type: "module",
          keywords: ["pi-package"],
          pi: { extensions: ["./dist/extension.js"] },
          engines: { node: ">=22.19.0" },
        }),
      ];
    case "openclaw":
      return [
        jsonFile("openclaw.plugin.json", {
          id: "ct-toolbelts",
          ...pluginManifest(o.version),
          configSchema: { type: "object", additionalProperties: false },
          ...serverConfig(agent),
          // Otherwise OpenClaw hides them behind its own tool search.
          toolMetadata: Object.fromEntries(
            fixedTools(false).map(({ name }) => [name, { loading: "always" }]),
          ),
        }),
      ];
    case "hermes":
      // JSON is also valid YAML. The code is in hermes/plugin.
      return [
        jsonFile("plugin.yaml", {
          ...pluginManifest(o.version),
          provides_tools: fixedTools(false).map(
            ({ name }) => `toolbelts_${name}`,
          ),
        }),
      ];
  }
}

export function checkPluginNames(files: readonly PluginFile[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    let value: unknown;
    try {
      value = JSON.parse(file.text);
    } catch {
      problems.push(`${file.path}: invalid JSON`);
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      continue;
    }

    const record = value as Record<string, unknown>;
    if ("name" in record && record.name !== "ct-toolbelts") {
      problems.push(`${file.path}: name must be ct-toolbelts`);
    }
    const servers = record.mcpServers;
    if (
      typeof servers === "object" &&
      servers !== null &&
      !Array.isArray(servers)
    ) {
      for (const name of Object.keys(servers)) {
        if (name !== "ct-toolbelts") {
          problems.push(
            `${file.path}: server name must be ct-toolbelts (found ${name})`,
          );
        }
      }
    }
  }
  return problems;
}
