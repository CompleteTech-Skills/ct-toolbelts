import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type AskForm = (
  message: string,
  choices: readonly string[],
) => Promise<string | undefined>;
export type ToolBeltsProcess = {
  /** False once the process has ended. Start a new one then. */
  readonly running: boolean;
  call(
    name: string,
    args: Record<string, unknown>,
    /** Shows the person a question. Leave it out when nobody can be asked. */
    ask?: AskForm,
  ): Promise<{ content: Record<string, unknown>[]; isError?: boolean }>;
  stop(): void;
};

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Runs Tool Belts for one session of an agent that can't show its questions. */
export function startToolBelts(o: {
  command: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
}): ToolBeltsProcess {
  const child = spawn(o.command, [...o.args], {
    env: o.env ?? process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<
    number,
    { resolve(value: Record<string, unknown>): void; reject(e: Error): void }
  >();
  let lastId = 0;
  let ended: Error | undefined;
  let trouble = "";
  let ask: AskForm | undefined;
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const end = (error: Error) => {
    ended ??= error;
    for (const { reject } of pending.values()) reject(ended);
    pending.clear();
  };
  child.on("error", (error) =>
    end(new Error(`Tool Belts could not be started. ${error.message}`)),
  );
  child.on("close", () =>
    end(new Error(`Tool Belts stopped. ${trouble.trim()}`.trim())),
  );
  child.stdin.on("error", () => {});
  child.stderr.on(
    "data",
    (data) => (trouble = `${trouble}${data}`.slice(-500)),
  );

  async function answer(id: unknown, params: unknown): Promise<void> {
    let action = "cancel";
    let content: { answer: string } | undefined;
    const form = record(params) ? params : {};
    const schema = record(form.requestedSchema) ? form.requestedSchema : {};
    const fields = record(schema.properties) ? schema.properties : {};
    const field = record(fields.answer) ? fields.answer : {};
    if (ask && Array.isArray(field.enum)) {
      const choices = field.enum.map(String);
      const picked = await ask(String(form.message), choices).catch(
        () => undefined,
      );
      if (picked !== undefined && choices.includes(picked)) {
        action = "accept";
        content = { answer: picked };
      }
    }
    send({ id, result: { action, ...(content ? { content } : {}) } });
  }

  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!record(message)) return;
    if (message.method === "elicitation/create") {
      void answer(message.id, message.params);
      return;
    }
    const waiting = pending.get(message.id as number);
    if (!waiting) return;
    pending.delete(message.id as number);
    if (record(message.result)) waiting.resolve(message.result);
    else
      waiting.reject(
        new Error(
          record(message.error) ? String(message.error.message) : "No answer.",
        ),
      );
  });

  const request = (method: string, params: object) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (ended) return reject(ended);
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const ready = request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: { elicitation: { form: {} } },
    clientInfo: { name: "ct-toolbelts-adapter", version: "0.0.0" },
  });
  ready.catch(() => {});

  let queue: Promise<unknown> = Promise.resolve();
  return {
    get running() {
      return !ended && child.exitCode === null && child.signalCode === null;
    },
    call(name, args, askNow) {
      // One call at a time, so a question always belongs to the running call.
      const run = queue.then(async () => {
        await ready;
        ask = askNow;
        try {
          const result = await request("tools/call", { name, arguments: args });
          return {
            content: Array.isArray(result.content) ? result.content : [],
            ...(result.isError === true ? { isError: true } : {}),
          };
        } finally {
          ask = undefined;
        }
      });
      queue = run.catch(() => {});
      return run;
    },
    stop() {
      child.stdin.end();
      end(new Error("The session has ended."));
    },
  };
}
