import type { LoadedItem } from "./session-state.ts";
import type { StartTimer } from "../../core/src/parallel-search.ts";

export type PinnedResult = {
  loaded: { belt: string; items: LoadedItem[] }[];
  notLoaded: {
    belt: string;
    status: "waiting" | "refused" | "failed" | "timed-out";
    reason: string;
  }[];
};

type LoadAnswer =
  | { status: "loaded"; items: LoadedItem[] }
  | { status: "waiting" | "refused"; message: string };

const MAX_TIMER_MS = 2_147_483_647;
const ITEM_NAME = /^[A-Za-z0-9_./-]{1,200}$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readAnswer(value: unknown): LoadAnswer | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === "waiting" || value.status === "refused") {
    return typeof value.message === "string"
      ? { status: value.status, message: value.message }
      : undefined;
  }
  if (value.status !== "loaded" || !Array.isArray(value.items))
    return undefined;
  const items = value.items;
  if (
    !items.every(
      (item) =>
        isRecord(item) &&
        ((item.kind === "skill" && typeof item.name === "string") ||
          (item.kind === "tool" &&
            typeof item.server === "string" &&
            typeof item.name === "string")) &&
        typeof item.shown === "string",
    )
  )
    return undefined;
  return { status: "loaded", items: items as LoadedItem[] };
}

export async function loadPinnedBelts(o: {
  belts: readonly string[];
  load(
    belt: string,
    options: { cause: "automatic"; signal: AbortSignal },
  ): Promise<LoadAnswer>;
  timeoutMs?: number;
  startTimer?: StartTimer;
}): Promise<PinnedResult> {
  const result: PinnedResult = { loaded: [], notLoaded: [] };
  const seen = new Set<string>();
  const timeoutMs = o.timeoutMs ?? 20_000;
  const startTimer =
    o.startTimer ??
    ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    });

  for (const belt of o.belts) {
    if (seen.has(belt)) continue;
    seen.add(belt);
    const controller = new AbortController();
    let cancelTimer: (() => void) | undefined;
    try {
      if (
        !Number.isFinite(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > MAX_TIMER_MS
      )
        throw new RangeError("invalid pinned belt timeout");
      const outcome = await new Promise<
        | { kind: "answer"; answer: unknown }
        | { kind: "error" }
        | { kind: "timeout" }
      >((resolve) => {
        let settled = false;
        const finish = (
          value:
            | { kind: "answer"; answer: unknown }
            | { kind: "error" }
            | { kind: "timeout" },
        ) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        try {
          cancelTimer = startTimer(
            () => finish({ kind: "timeout" }),
            timeoutMs,
          );
          Promise.resolve(
            o.load(belt, { cause: "automatic", signal: controller.signal }),
          ).then(
            (answer) => finish({ kind: "answer", answer }),
            () => finish({ kind: "error" }),
          );
        } catch {
          finish({ kind: "error" });
        }
      });
      if (outcome.kind === "timeout") {
        controller.abort();
        result.notLoaded.push({
          belt,
          status: "timed-out",
          reason: "Load timed out.",
        });
      } else if (outcome.kind === "error") {
        result.notLoaded.push({
          belt,
          status: "failed",
          reason: "Load failed.",
        });
      } else {
        const answer = readAnswer(outcome.answer);
        if (!answer) {
          result.notLoaded.push({
            belt,
            status: "failed",
            reason: "Load returned an invalid response.",
          });
        } else if (answer.status === "loaded") {
          result.loaded.push({ belt, items: [...answer.items] });
        } else {
          result.notLoaded.push({
            belt,
            status: answer.status,
            reason: answer.message,
          });
        }
      }
    } catch {
      result.notLoaded.push({ belt, status: "failed", reason: "Load failed." });
    } finally {
      try {
        cancelTimer?.();
      } catch {
        // Timer cleanup must not stop later pinned belts.
      }
    }
  }
  return result;
}

function safeName(name: string): string {
  return ITEM_NAME.test(name) ? name : "an item";
}

export function pinnedInstructions(
  base: string,
  result: PinnedResult,
  max = 250,
  canLookUpTool = false,
): string {
  if (result.loaded.length === 0 && result.notLoaded.length === 0) return base;

  const seenNames = new Set<string>();
  const loadedNames: string[] = [];
  const toolNames: string[] = [];
  for (const { items } of result.loaded) {
    for (const item of items) {
      if (item.kind === "skill") {
        const identity = `skill:${item.name}`;
        if (seenNames.has(identity)) continue;
        seenNames.add(identity);
        loadedNames.push(safeName(item.name));
      } else {
        const identity = `tool:${item.server}/${item.name}`;
        if (seenNames.has(identity)) continue;
        seenNames.add(identity);
        const name = safeName(`${item.server}/${item.name}`);
        if (canLookUpTool) loadedNames.push(name);
        else toolNames.push(name);
      }
    }
  }
  const skippedNames = result.notLoaded.map(
    ({ belt, status }) => `${safeName(belt)} (${status})`,
  );
  const renderNotice = (
    loaded: string[],
    tools: string[],
    skipped: string[],
    more = 0,
  ) =>
    `${loaded.length ? ` Already loaded: ${loaded.join(", ")}.` : ""}${tools.length ? ` Pinned tools; definitions unavailable in normal mode: ${tools.join(", ")}.` : ""}${result.notLoaded.length ? ` Not loaded${skipped.length ? `: ${skipped.join(", ")}.` : "."}` : ""}${more ? ` and ${more} more.` : ""}`;
  const limit = Number.isFinite(max) ? Math.max(0, max) : 250;
  let loaded: string[] = [];
  let tools: string[] = [];
  let skipped: string[] = [];
  const fit = (notice: string) => {
    if (base.length + notice.length > limit) return undefined;
    return `${base}${notice}`;
  };
  const fallback = result.notLoaded.length
    ? " Skipped."
    : " Pinned items loaded.";
  // Preserve the full base even when no pin notice fits within the limit.
  let text = fit(fallback) ?? base;

  const candidates = [
    ...skippedNames.map((name) => ({ group: "skipped" as const, name })),
    ...toolNames.map((name) => ({ group: "tools" as const, name })),
    ...loadedNames.map((name) => ({ group: "loaded" as const, name })),
  ];
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    const nextLoaded =
      candidate.group === "loaded" ? [...loaded, candidate.name] : loaded;
    const nextSkipped =
      candidate.group === "skipped" ? [...skipped, candidate.name] : skipped;
    const nextTools =
      candidate.group === "tools" ? [...tools, candidate.name] : tools;
    const more = candidates.length - index - 1;
    const trial = fit(renderNotice(nextLoaded, nextTools, nextSkipped, more));
    if (trial === undefined) break;
    loaded = nextLoaded;
    skipped = nextSkipped;
    tools = nextTools;
    text = trial;
  }
  return text;
}
