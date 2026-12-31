import { fileURLToPath } from "node:url";
import { fixedTools } from "../../../server/src/mcp-server.ts";
import {
  startToolBelts,
  type ToolBeltsProcess,
} from "../../src/server-process.ts";

/** The parts of Pi's extension API that are used here. */
type PiToolContext = {
  hasUI: boolean;
  sessionManager: { getSessionId(): string };
  getContextUsage(): { contextWindow?: number } | undefined;
  ui: {
    select(
      title: string,
      options: string[],
      o?: { signal?: AbortSignal },
    ): Promise<string | undefined>;
  };
};
export type PiApi = {
  on(event: "session_shutdown", handler: () => void): void;
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object;
    annotations?: object;
    exposure: "direct";
    execute(
      id: string,
      params: Record<string, unknown>,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      context: PiToolContext,
    ): Promise<{
      content: Record<string, unknown>[];
      details: object;
      isError?: boolean;
    }>;
  }): void;
};

const program = fileURLToPath(
  new URL("../../../../bin/ct-toolbelts.mjs", import.meta.url),
);

/**
 * Pi has no question form for MCP servers, so this extension offers the six
 * tools itself and asks the person with Pi's own dialog.
 * Try it with: pi -e packages/adapters/pi/src/program-extension.ts
 */
export default function toolBelts(
  pi: PiApi,
  start: typeof startToolBelts = startToolBelts,
): void {
  let running: { session: string; server: ToolBeltsProcess } | undefined;
  const stop = () => {
    running?.server.stop();
    running = undefined;
  };
  const serverFor = (context: PiToolContext): ToolBeltsProcess => {
    const session = context.sessionManager.getSessionId();
    // Its belts are saved, so a new process continues where a stopped one was.
    if (running?.session === session && running.server.running)
      return running.server;
    stop();
    const window = context.getContextUsage()?.contextWindow;
    const server = start({
      command: "node",
      args: [
        program,
        "serve",
        "--agent",
        "pi",
        "--session",
        session,
        ...(window ? ["--context-window", String(window)] : []),
      ],
    });
    running = { session, server };
    return server;
  };
  pi.on("session_shutdown", stop);

  for (const tool of fixedTools(false))
    pi.registerTool({
      name: `toolbelts_${tool.name}`,
      label: `Tool Belts: ${tool.name.replace("_", " ")}`,
      description: tool.description,
      parameters: tool.inputSchema,
      ...("annotations" in tool ? { annotations: tool.annotations } : {}),
      exposure: "direct",
      async execute(_id, params, signal, _onUpdate, context) {
        const result = await serverFor(context).call(
          tool.name,
          params,
          context.hasUI
            ? (message, choices) =>
                context.ui.select(message, [...choices], { signal })
            : undefined,
        );
        return { ...result, details: {} };
      },
    });
}
