import type { Answer, AskPerson } from "../../server/src/skill-backend.ts";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const choices = {
  skill: [
    ["Yes, this version only", "this-version"],
    ["Yes, and later updates too", "with-updates"],
    ["No", "no"],
  ],
  tool: [
    ["Yes, this tool as it is now", "this-version"],
    ["No", "no"],
  ],
  flagged: [
    ["No, keep it paused", "no"],
    ["Yes, for this session", "this-version"],
    ["Yes, always allow what was found", "with-updates"],
  ],
  "flagged-once": [
    ["No, keep it paused", "no"],
    ["Yes, for this session", "this-version"],
  ],
  belt: [
    ["Yes, these versions only", "this-version"],
    ["Yes, and later updates too", "with-updates"],
    ["Yes, and later updates and new skills too", "new-items-too"],
    ["No", "no"],
  ],
  "belt-as-is": [
    ["Yes, these versions only", "this-version"],
    ["Yes, and later updates too", "with-updates"],
    ["No", "no"],
  ],
  "go-on": [
    ["Yes", "this-version"],
    ["No", "no"],
  ],
  search: [
    ["Yes, for this session", "this-version"],
    ["Yes, always", "with-updates"],
    ["No", "no"],
  ],
} as const satisfies Record<string, readonly (readonly [string, Answer])[]>;

/**
 * Claude Code (2.1.358) folds a question after about three lines, but shows the
 * description of its answer field in full. The person has to see everything.
 */
function forClaudeCode(text: string): {
  message: string;
  description?: string;
} {
  if (text.length <= 200 && !text.includes("\n")) return { message: text };
  const end = text.search(/\n|[.?] /) + 1;
  const first = text.slice(0, end).trim();
  return end > 0 && first.length <= 200
    ? { message: first, description: text.slice(end).trim() }
    : {
        message: "Tool Belts needs your answer. Read this first:",
        description: text,
      };
}

type Pending = {
  kind: keyof typeof choices;
  settle(answer: Answer): void;
};

/**
 * Asks the person through the agent's own MCP question form ("elicitation").
 * The agent's model never sees the question and has no tool that can answer it.
 * When the agent has no such form, every question is "unavailable".
 */
export function createPersonQuestions(o: {
  write(data: string): unknown;
  timeoutMs: number;
}): {
  ask: AskPerson;
  /** Takes answers out of the input, and passes everything else on. */
  messages(input: AsyncIterable<string>): AsyncIterable<string>;
} {
  const pending = new Map<string, Pending>();
  let supported = false;
  let foldsQuestions = false;
  let ended = false;
  let nextId = 0;
  const send = (message: object) =>
    o.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  /** Returns true when the line was meant for this module. */
  function take(line: string): boolean {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return false;
    }
    if (!record(message)) return false;
    if (message.method === "initialize") {
      const params = record(message.params) ? message.params : {};
      const offered = record(params.capabilities) ? params.capabilities : {};
      const form = offered.elicitation;
      const client = record(params.clientInfo) ? params.clientInfo : {};
      foldsQuestions = client.name === "claude-code";
      // An empty object means the form style, which is the older meaning.
      supported =
        record(form) && (Object.keys(form).length === 0 || record(form.form));
      return false;
    }
    // The server works on one call at a time, so keep the line alive meanwhile.
    if (message.method === "ping" && pending.size > 0 && "id" in message) {
      send({ id: message.id, result: {} });
      return true;
    }
    if (message.method !== undefined || typeof message.id !== "string")
      return false;
    if (!message.id.startsWith("ct-question-")) return false;
    const question = pending.get(message.id);
    if (!question) return true;
    const result = record(message.result) ? message.result : {};
    const content = record(result.content) ? result.content : {};
    const match = choices[question.kind].find(
      ([label]) => label === content.answer,
    );
    question.settle(
      result.action === "accept" && match
        ? match[1]
        : result.action === "decline"
          ? "no"
          : "unavailable",
    );
    return true;
  }

  return {
    async ask({ message, kind }) {
      if (!supported || ended) return "unavailable";
      const id = `ct-question-${++nextId}`;
      return new Promise<Answer>((resolve) => {
        const timer = setTimeout(() => settle("unavailable"), o.timeoutMs);
        const settle = (answer: Answer) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(answer);
        };
        pending.set(id, { kind, settle });
        const shown: { message: string; description?: string } = foldsQuestions
          ? forClaudeCode(message)
          : { message };
        send({
          id,
          method: "elicitation/create",
          params: {
            message: shown.message,
            requestedSchema: {
              type: "object",
              properties: {
                answer: {
                  type: "string",
                  title: "Your answer",
                  ...(shown.description === undefined
                    ? {}
                    : { description: shown.description }),
                  enum: choices[kind].map(([label]) => label),
                },
              },
              required: ["answer"],
            },
          },
        });
      });
    },

    async *messages(input) {
      const queue: string[] = [];
      let wake: (() => void) | undefined;
      let failure: unknown;
      let failed = false;
      const push = (line: string) => {
        if (!line.trim() || take(line)) return;
        queue.push(`${line}\n`);
        wake?.();
      };
      // Read on while a call waits for a person; that is how the answer arrives.
      void (async () => {
        let rest = "";
        try {
          for await (const chunk of input) {
            rest += chunk;
            let end: number;
            while ((end = rest.indexOf("\n")) !== -1) {
              push(rest.slice(0, end));
              rest = rest.slice(end + 1);
            }
          }
          push(rest);
        } catch (error) {
          failure = error;
          failed = true;
        }
        ended = true;
        for (const question of [...pending.values()])
          question.settle("unavailable");
        wake?.();
      })();
      while (true) {
        const line = queue.shift();
        if (line !== undefined) yield line;
        else if (failed) throw failure;
        else if (ended) return;
        else {
          await new Promise<void>((resolve) => (wake = resolve));
          wake = undefined;
        }
      }
    },
  };
}
