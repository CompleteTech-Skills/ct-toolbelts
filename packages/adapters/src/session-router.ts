import type { AgentId } from "./adapter-contract.ts";

export type MessageHandler = {
  handle(message: unknown): Promise<object | null>;
};

const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const maxSessionIdLength = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validSessionId(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxSessionIdLength ||
    controlCharacters.test(value)
  ) {
    return null;
  }
  return value;
}

function toolError(id: unknown, text: string): object {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text }],
      isError: true,
    },
  };
}

export function sessionFromMeta(
  key: string,
): (message: unknown) => string | null {
  return (message: unknown): string | null => {
    if (!isRecord(message) || !Object.hasOwn(message, "params")) return null;
    const params = message.params;
    if (!isRecord(params) || !Object.hasOwn(params, "_meta")) return null;
    const meta = params._meta;
    if (!isRecord(meta) || !Object.hasOwn(meta, key)) return null;
    return validSessionId(meta[key]);
  };
}

export const codexThread: (message: unknown) => string | null =
  sessionFromMeta("threadId");

export function createSessionRouter(o: {
  agent: AgentId;
  sessionOf(message: unknown): string | null;
  base: MessageHandler;
  open(sessionKey: string): Promise<MessageHandler>;
}): MessageHandler {
  const sessions = new Map<string, Promise<MessageHandler>>();

  return {
    async handle(message: unknown): Promise<object | null> {
      if (!isRecord(message) || message.method !== "tools/call") {
        return o.base.handle(message);
      }

      const hasRequestId =
        Object.hasOwn(message, "id") && message.id !== undefined;
      const sessionId = validSessionId(o.sessionOf(message));
      if (sessionId === null) {
        if (!hasRequestId) return null;
        return toolError(message.id, "The session could not be identified.");
      }

      const sessionKey = JSON.stringify([o.agent, sessionId]);
      let opening = sessions.get(sessionKey);
      if (!opening) {
        opening = Promise.resolve().then(() => o.open(sessionKey));
        sessions.set(sessionKey, opening);
      }

      let handler: MessageHandler;
      try {
        handler = await opening;
      } catch {
        if (sessions.get(sessionKey) === opening) {
          sessions.delete(sessionKey);
        }
        if (!hasRequestId) return null;
        return toolError(message.id, "Could not open the session.");
      }

      return handler.handle(message);
    },
  };
}
