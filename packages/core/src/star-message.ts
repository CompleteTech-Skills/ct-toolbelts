import type { SessionEvent } from "./session-events.ts";

export type StarState = {
  version: 1;
  uses: number;
  toolBeltsStarred: boolean;
  thanked: boolean;
  dontAskAgain: boolean;
};
export type StarMessage =
  "ask-tool-belts" | "ask-author" | "credit-author" | "thank" | null;
export type ThanksTiming = "straight-away" | "next-fifth-use";

export const newStarState: Readonly<StarState> = Object.freeze({
  version: 1,
  uses: 0,
  toolBeltsStarred: false,
  thanked: false,
  dontAskAgain: false,
});

const stateKeys = [
  "version",
  "uses",
  "toolBeltsStarred",
  "thanked",
  "dontAskAgain",
] as const;

function validState(value: unknown): value is StarState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  return (
    Object.keys(state).length === stateKeys.length &&
    stateKeys.every((key) => Object.hasOwn(state, key)) &&
    state.version === 1 &&
    typeof state.uses === "number" &&
    Number.isSafeInteger(state.uses) &&
    state.uses >= 0 &&
    typeof state.toolBeltsStarred === "boolean" &&
    typeof state.thanked === "boolean" &&
    typeof state.dontAskAgain === "boolean"
  );
}

function copyState(state: StarState): StarState {
  if (!validState(state)) throw new TypeError("Invalid star state");
  return {
    version: 1,
    uses: state.uses,
    toolBeltsStarred: state.toolBeltsStarred,
    thanked: state.thanked,
    dontAskAgain: state.dontAskAgain,
  };
}

export function countCommand(
  state: StarState,
  events: readonly SessionEvent[],
): { state: StarState; counted: boolean } {
  const next = copyState(state);
  const counted = events.some(
    (event) => event.type === "load" && event.cause === "user",
  );
  if (counted) {
    if (next.uses === Number.MAX_SAFE_INTEGER)
      throw new TypeError("Star use count is out of range");
    next.uses++;
  }
  return { state: next, counted };
}

export function noticeStar(
  state: StarState,
  timing: ThanksTiming,
): { state: StarState; message: StarMessage } {
  const next = copyState(state);
  if (timing !== "straight-away" && timing !== "next-fifth-use")
    throw new TypeError("Invalid thanks timing");
  next.toolBeltsStarred = true;
  if (next.dontAskAgain || next.thanked || timing === "next-fifth-use")
    return { state: next, message: null };
  next.thanked = true;
  return { state: next, message: "thank" };
}

export function messageForUse(state: StarState): {
  state: StarState;
  message: StarMessage;
} {
  const next = copyState(state);
  if (next.dontAskAgain) return { state: next, message: null };
  if (next.toolBeltsStarred) {
    if (next.uses === 0 || next.uses % 5 !== 0)
      return { state: next, message: null };
    if (!next.thanked) {
      next.thanked = true;
      return { state: next, message: "thank" };
    }
    return { state: next, message: "credit-author" };
  }
  if (next.uses === 0) return { state: next, message: null };
  if (next.uses <= 30 && next.uses % 10 === 0)
    return { state: next, message: "ask-author" };
  if (next.uses <= 30 && next.uses % 10 === 5)
    return { state: next, message: "ask-tool-belts" };
  return { state: next, message: null };
}

export function readStarState(text: string | null): StarState {
  if (text === null) return { ...newStarState };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError("Invalid star state");
  }
  return copyState(value as StarState);
}

export function writeStarState(state: StarState): string {
  return JSON.stringify(copyState(state));
}
