import { toolFingerprint } from "../../core/src/tool-fingerprint.ts";
import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";
import type { ToolResult } from "./mcp-server.ts";

export type ScriptQuestion = {
  tool: string;
  fingerprint: string;
  input: string;
  readOnlyClaim: boolean;
  note: string;
};

export type ScriptCall = {
  tool: string;
  input: string;
  outcome: "done" | "tool-error" | "refused" | "stopped";
  reason?: string;
  time: string;
};

export type ScriptApprovals = {
  has(tool: string, fingerprint: string): boolean;
  add(tool: string, fingerprint: string): void;
};

export function createScriptApprovals(): ScriptApprovals {
  const approved = new Set<string>();
  const key = (tool: string, fingerprint: string) =>
    JSON.stringify([tool, fingerprint]);
  return {
    has: (tool, fingerprint) => approved.has(key(tool, fingerprint)),
    add: (tool, fingerprint) => approved.add(key(tool, fingerprint)),
  };
}

type ScriptGateOptions = {
  find(tool: string): Promise<{
    definition: ToolDefinition;
    approvedFingerprint: string;
  } | null>;
  ask(q: ScriptQuestion): Promise<"allow" | "refuse" | null>;
  run(
    tool: string,
    args: Record<string, unknown>,
    fingerprint: string,
  ): Promise<ToolResult>;
  approvals: ScriptApprovals;
  now: () => Date;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function copyJson(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object")
    throw new TypeError("input must be plain JSON");
  if (ancestors.has(value)) throw new TypeError("input must be plain JSON");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (
        Reflect.ownKeys(value).some(
          (key) =>
            key !== "length" &&
            (typeof key !== "string" ||
              !/^(0|[1-9]\d*)$/.test(key) ||
              Number(key) >= value.length),
        )
      )
        throw new TypeError("input must be plain JSON");
      const result: unknown[] = [];
      for (let i = 0; i < value.length; i += 1) {
        if (!Object.hasOwn(value, i))
          throw new TypeError("input must be plain JSON");
        result.push(copyJson(value[i], ancestors));
      }
      return result;
    }
    if (
      !isPlainObject(value) ||
      Reflect.ownKeys(value).some((key) => typeof key !== "string")
    )
      throw new TypeError("input must be plain JSON");
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value))
      Object.defineProperty(result, key, {
        value: copyJson(child, ancestors),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    return result;
  } finally {
    ancestors.delete(value);
  }
}

export function createScriptGate(o: ScriptGateOptions): {
  call(tool: string, args: unknown): Promise<ToolResult>;
  calls(): readonly ScriptCall[];
  stopped(): boolean;
} {
  const records: ScriptCall[] = [];
  const refusedTools = new Set<string>();
  const pendingQuestions = new Map<string, Promise<boolean>>();
  let stop = false;
  let questionQueue: Promise<void> = Promise.resolve();

  const record = (
    index: number,
    tool: string,
    input: string,
    outcome: ScriptCall["outcome"],
    reason?: string,
  ) => {
    records[index] = {
      tool,
      input,
      outcome,
      ...(reason === undefined ? {} : { reason }),
      time: o.now().toISOString(),
    };
  };
  const refuse = (
    index: number,
    tool: string,
    input: string,
    reason: string,
  ): never => {
    record(index, tool, input, "refused", reason);
    throw new Error(reason);
  };
  const askFor = (
    tool: string,
    fingerprint: string,
    input: string,
    readOnlyClaim: boolean,
  ): Promise<boolean> => {
    const key = JSON.stringify([tool, fingerprint]);
    const existing = pendingQuestions.get(key);
    if (existing) return existing;
    let resolveQuestion!: (allowed: boolean) => void;
    const answer = new Promise<boolean>(
      (resolve) => (resolveQuestion = resolve),
    );
    pendingQuestions.set(key, answer);
    questionQueue = questionQueue.then(async () => {
      if (stop || refusedTools.has(tool)) {
        resolveQuestion(false);
        return;
      }
      try {
        const result = await o.ask({
          tool,
          fingerprint,
          input,
          readOnlyClaim,
          note: readOnlyClaim
            ? "The server wrote that this tool is read-only."
            : "The server did not label this tool read-only.",
        });
        if (result === null || (result !== "allow" && result !== "refuse")) {
          stop = true;
          resolveQuestion(false);
          return;
        }
        if (result === "allow") o.approvals.add(tool, fingerprint);
        else refusedTools.add(tool);
        resolveQuestion(result === "allow");
      } catch {
        stop = true;
        resolveQuestion(false);
      }
    });
    return answer;
  };

  return {
    async call(tool, rawArgs) {
      const index = records.length;
      records.push({ tool, input: "", outcome: "refused", time: "" });
      let args: Record<string, unknown>;
      let input: string;
      try {
        if (
          typeof tool !== "string" ||
          !tool.includes("/") ||
          tool.startsWith("/") ||
          tool.endsWith("/")
        )
          throw new TypeError("tool must be a full server/name");
        if (!isPlainObject(rawArgs))
          throw new TypeError("arguments must be a plain JSON object");
        args = copyJson(rawArgs) as Record<string, unknown>;
        input = JSON.stringify(args);
        records[index] = { tool, input, outcome: "refused", time: "" };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        record(index, tool, "", "refused", reason);
        throw error;
      }
      if (stop) {
        record(index, tool, input, "stopped", "script stopped after no answer");
        throw new Error("script stopped after no answer");
      }
      if (refusedTools.has(tool))
        return refuse(index, tool, input, `${tool} was refused`);

      let found: Awaited<ReturnType<ScriptGateOptions["find"]>>;
      try {
        found = await o.find(tool);
      } catch (error) {
        return refuse(
          index,
          tool,
          input,
          error instanceof Error ? error.message : String(error),
        );
      }
      if (!found) return refuse(index, tool, input, `${tool} is not available`);
      let fingerprint: string;
      try {
        fingerprint = await toolFingerprint(found.definition);
      } catch (error) {
        return refuse(
          index,
          tool,
          input,
          error instanceof Error ? error.message : String(error),
        );
      }
      if (fingerprint !== found.approvedFingerprint)
        return refuse(index, tool, input, `${tool} definition changed`);
      if (!o.approvals.has(tool, fingerprint)) {
        const readOnlyClaim =
          found.definition.annotations !== null &&
          typeof found.definition.annotations === "object" &&
          !Array.isArray(found.definition.annotations) &&
          (found.definition.annotations as Record<string, unknown>)
            .readOnlyHint === true;
        const allowed = await askFor(tool, fingerprint, input, readOnlyClaim);
        if (!allowed) {
          if (stop) {
            record(
              index,
              tool,
              input,
              "stopped",
              "script stopped after no answer",
            );
            throw new Error("script stopped after no answer");
          }
          return refuse(index, tool, input, `${tool} was refused`);
        }
      }
      if (stop) {
        record(index, tool, input, "stopped", "script stopped after no answer");
        throw new Error("script stopped after no answer");
      }
      let current: Awaited<ReturnType<ScriptGateOptions["find"]>>;
      try {
        current = await o.find(tool);
      } catch (error) {
        return refuse(
          index,
          tool,
          input,
          error instanceof Error ? error.message : String(error),
        );
      }
      if (!current)
        return refuse(index, tool, input, `${tool} is no longer available`);
      let currentFingerprint: string;
      try {
        currentFingerprint = await toolFingerprint(current.definition);
      } catch (error) {
        return refuse(
          index,
          tool,
          input,
          error instanceof Error ? error.message : String(error),
        );
      }
      if (
        currentFingerprint !== current.approvedFingerprint ||
        currentFingerprint !== fingerprint
      )
        return refuse(
          index,
          tool,
          input,
          `${tool} definition changed while asking`,
        );
      try {
        const result = await o.run(tool, args, fingerprint);
        record(
          index,
          tool,
          input,
          result.isError ? "tool-error" : "done",
          result.isError ? "tool returned an error" : undefined,
        );
        return result;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        record(index, tool, input, "tool-error", reason);
        throw error;
      }
    },
    calls: () => records.map((entry) => ({ ...entry })),
    stopped: () => stop,
  };
}
