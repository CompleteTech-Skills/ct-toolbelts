import type { SeenEvent } from "./estimated-usage.ts";

export type UsageTextCheckpoint = (
  { kind: "skill"; serverId?: never } | { kind: "tool"; serverId: string }
) & {
  position: number;
  name: string;
  event: SeenEvent["event"];
  estimatedCodePoints: number;
  estimatedTokens: number;
  estimatedCharactersUntilNextToken: number;
  residentEstimatedCodePoints: number | undefined;
  residentEstimatedTokens: number | undefined;
};

export type UsageTextAccounting = {
  basis: "estimated";
  checkpoints: UsageTextCheckpoint[];
};

type ItemText = {
  codePoints: number;
  lastCodeUnit?: number;
  /** Non-prefix fragments retained from additional/part events or shifted matches. */
  represented: Set<string>;
  parts: Map<string, Set<string>>;
  residentCodePoints?: number;
  /**
   * Latest `textMode: "current"` snapshot. Extending current snapshots keep
   * only this single string plus integer UTF-16 prefix lengths below, so
   * storage is O(|currentText| + distinct delivered prefix lengths) instead of
   * retaining every full snapshot string (O(sum of snapshot lengths)).
   */
  currentText?: string;
  /** Distinct UTF-16 lengths of delivered current snapshots that are prefixes of `currentText`. */
  currentPrefixLengths: Set<number>;
  currentOnly: boolean;
};

function hasRepresented(item: ItemText, text: string): boolean {
  if (item.represented.has(text)) return true;
  return (
    item.currentText !== undefined &&
    item.currentPrefixLengths.has(text.length) &&
    item.currentText.startsWith(text)
  );
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

function replaceCurrentText(item: ItemText, text: string): void {
  const previous = item.currentText;
  const nextRepresented = new Set(
    [...item.represented].filter((fragment) => text.includes(fragment)),
  );
  const nextPrefixLengths = new Set<number>();

  if (previous !== undefined) {
    const shared = commonPrefixLength(previous, text);
    for (const length of item.currentPrefixLengths) {
      if (length <= shared) {
        nextPrefixLengths.add(length);
      } else if (length <= text.length) {
        const fragment = previous.slice(0, length);
        if (text.includes(fragment)) nextRepresented.add(fragment);
      }
    }
  }
  nextPrefixLengths.add(text.length);

  item.codePoints = countCodePoints(text);
  item.lastCodeUnit =
    text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
  item.represented = nextRepresented;
  for (const [part, fragments] of item.parts) {
    const retained = new Set(
      [...fragments].filter((fragment) => text.includes(fragment)),
    );
    if (retained.size === 0) item.parts.delete(part);
    else item.parts.set(part, retained);
  }
  item.currentText = text;
  item.currentPrefixLengths = nextPrefixLengths;
  item.currentOnly = true;
}

function countCodePoints(text: string): number {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function appendText(item: ItemText, text: string): void {
  item.codePoints += countCodePoints(text);
  if (text.length === 0) return;
  const first = text.charCodeAt(0);
  if (
    item.lastCodeUnit !== undefined &&
    item.lastCodeUnit >= 0xd800 &&
    item.lastCodeUnit <= 0xdbff &&
    first >= 0xdc00 &&
    first <= 0xdfff
  ) {
    item.codePoints -= 1;
  }
  item.lastCodeUnit = text.charCodeAt(text.length - 1);
}

/** Replay estimated usage events into per-event Unicode character estimates. */
export function accountUsageText(
  events: readonly SeenEvent[],
): UsageTextAccounting {
  const items = new Map<string, ItemText>();
  const checkpoints: UsageTextCheckpoint[] = [];

  for (const [position, event] of events.entries()) {
    const key = JSON.stringify([
      event.kind,
      event.kind === "tool" ? event.serverId : "",
      event.name,
    ]);
    let item = items.get(key);
    if (item === undefined) {
      item = {
        codePoints: 0,
        represented: new Set(),
        parts: new Map(),
        currentPrefixLengths: new Set(),
        currentOnly: false,
      };
      items.set(key, item);
    }

    if (event.text !== undefined) {
      if (event.textMode === "current") {
        const previous = item.currentText;
        if (
          item.currentOnly &&
          previous !== undefined &&
          event.text.length >= previous.length &&
          event.text.startsWith(previous)
        ) {
          if (event.text.length > previous.length) {
            appendText(item, event.text.slice(previous.length));
            item.currentText = event.text;
            item.currentPrefixLengths.add(event.text.length);
          }
        } else {
          replaceCurrentText(item, event.text);
        }
      } else if (event.part !== undefined) {
        let fragments = item.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          item.parts.set(event.part, fragments);
        }
        if (!fragments.has(event.text)) {
          appendText(item, event.text);
          fragments.add(event.text);
          item.represented.add(event.text);
          item.currentOnly = false;
        }
      } else if (!hasRepresented(item, event.text)) {
        appendText(item, event.text);
        item.represented.add(event.text);
        item.currentOnly = false;
      }
    }

    if (event.resident === true) item.residentCodePoints = item.codePoints;
    else if (event.resident === false) item.residentCodePoints = undefined;
    const estimatedTokens = Math.ceil(item.codePoints / 4);
    const checkpoint = {
      position,
      name: event.name,
      event: event.event,
      estimatedCodePoints: item.codePoints,
      estimatedTokens,
      estimatedCharactersUntilNextToken:
        4 * Math.ceil(item.codePoints / 4) - item.codePoints + 1,
      residentEstimatedCodePoints: item.residentCodePoints,
      residentEstimatedTokens:
        item.residentCodePoints === undefined
          ? undefined
          : Math.ceil(item.residentCodePoints / 4),
    };
    if (event.kind === "tool") {
      checkpoints.push({
        ...checkpoint,
        kind: "tool",
        serverId: event.serverId,
      });
    } else {
      checkpoints.push({ ...checkpoint, kind: "skill" });
    }
  }

  return { basis: "estimated", checkpoints };
}
