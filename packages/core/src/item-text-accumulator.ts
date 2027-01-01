export type ItemTextAccumulator = {
  codePoints: number;
  lastCodeUnit?: number;
  represented: Set<string>;
  parts: Map<string, Set<string>>;
  residentCodePoints?: number;
  currentText?: string;
  currentOnly: boolean;
};

export type TextContentEffect = "none" | "replaced" | "added" | "repeated";

export type ItemTextObservation = {
  text?: string;
  textMode?: "current" | "additional";
  part?: string;
  resident?: boolean;
};

/** Create a per-item accumulator for incremental Unicode code point counts. */
export function createItemTextAccumulator(): ItemTextAccumulator {
  return {
    codePoints: 0,
    represented: new Set(),
    parts: new Map(),
    currentOnly: false,
  };
}

/** Convert an accumulated Unicode code point count to estimated tokens. */
export function estimateTokensFromCodePoints(codePoints: number): number {
  return Math.ceil(codePoints / 4);
}

function countCodePoints(text: string): number {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function appendText(state: ItemTextAccumulator, text: string): void {
  state.codePoints += countCodePoints(text);
  if (text.length === 0) return;
  const first = text.charCodeAt(0);
  if (
    state.lastCodeUnit !== undefined &&
    state.lastCodeUnit >= 0xd800 &&
    state.lastCodeUnit <= 0xdbff &&
    first >= 0xdc00 &&
    first <= 0xdfff
  ) {
    state.codePoints -= 1;
  }
  state.lastCodeUnit = text.charCodeAt(text.length - 1);
}

/** Apply one text/residency observation to an item's accumulator and return its effect. */
export function applyItemText(
  state: ItemTextAccumulator,
  observation: ItemTextObservation,
): TextContentEffect {
  let contentEffect: TextContentEffect = "none";

  if (observation.text !== undefined) {
    const text = observation.text;
    if (observation.textMode === "current") {
      contentEffect = "replaced";
      const previous = state.currentText;
      if (
        state.currentOnly &&
        previous !== undefined &&
        text.length >= previous.length &&
        text.startsWith(previous)
      ) {
        if (text.length > previous.length) {
          appendText(state, text.slice(previous.length));
          state.represented.add(text);
          state.currentText = text;
        }
      } else {
        state.codePoints = countCodePoints(text);
        state.lastCodeUnit =
          text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
        state.represented = new Set(
          [...state.represented].filter((fragment) => text.includes(fragment)),
        );
        for (const [part, fragments] of state.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) state.parts.delete(part);
          else state.parts.set(part, retained);
        }
        state.represented.add(text);
        state.currentText = text;
        state.currentOnly = true;
      }
    } else if (observation.part !== undefined) {
      let fragments = state.parts.get(observation.part);
      if (fragments === undefined) {
        fragments = new Set();
        state.parts.set(observation.part, fragments);
      }
      if (!fragments.has(text)) {
        contentEffect = "added";
        appendText(state, text);
        fragments.add(text);
        state.represented.add(text);
        state.currentOnly = false;
      } else contentEffect = "repeated";
    } else if (!state.represented.has(text)) {
      contentEffect = "added";
      appendText(state, text);
      state.represented.add(text);
      state.currentOnly = false;
    } else contentEffect = "repeated";
  }

  if (observation.resident === true)
    state.residentCodePoints = state.codePoints;
  else if (observation.resident === false) state.residentCodePoints = undefined;

  return contentEffect;
}
