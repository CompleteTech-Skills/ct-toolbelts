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
  represented: Set<string>;
  parts: Map<string, Set<string>>;
  residentCodePoints?: number;
  currentText?: string;
  currentOnly: boolean;
};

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
            item.represented.add(event.text);
            item.currentText = event.text;
          }
        } else {
          const currentText = event.text;
          item.codePoints = countCodePoints(currentText);
          item.lastCodeUnit =
            currentText.length === 0
              ? undefined
              : currentText.charCodeAt(currentText.length - 1);
          const retainedRepresented = new Set<string>();
          for (const fragment of item.represented) {
            if (currentText.includes(fragment)) {
              retainedRepresented.add(fragment);
            }
          }
          for (const [part, fragments] of item.parts) {
            const retained = new Set<string>();
            for (const fragment of fragments) {
              if (retainedRepresented.has(fragment)) {
                retained.add(fragment);
              }
            }
            if (retained.size === 0) item.parts.delete(part);
            else item.parts.set(part, retained);
          }
          retainedRepresented.add(currentText);
          item.represented = retainedRepresented;
          item.currentText = currentText;
          item.currentOnly = true;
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
      } else if (!item.represented.has(event.text)) {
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
