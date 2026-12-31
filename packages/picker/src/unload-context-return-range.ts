import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import {
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";

export type UnloadRangeRow = {
  readonly id: string;
  readonly tokens: number;
};

export type UnloadContextReturnRange = {
  readonly rowId: string;
  readonly ifTextStays: LoadScore;
  readonly ifFullyReleased: LoadScore;
  readonly explanation: string;
};

function score(input: LoadScoreInput, settings?: ScoreSettings): LoadScore {
  if (settings === undefined) return calculateLoadScore(input);
  const { multiplier: _multiplier, ...settingsInput } = input;
  return scoreWithSettings(settingsInput, settings);
}

/**
 * Describe the two possible score outcomes for each displayed row. The map
 * binds row IDs to score item indexes so equal-sized or same-kind rows remain
 * distinct. Measurement-time resident credit stays unchanged in both scores.
 */
export function unloadContextReturnRanges(
  rows: readonly UnloadRangeRow[],
  input: LoadScoreInput,
  rowToItemIndex: ReadonlyMap<string, number>,
  settings?: ScoreSettings,
): UnloadContextReturnRange[] {
  const seenRows = new Set<string>();
  const ranges: UnloadContextReturnRange[] = [];

  for (const row of rows) {
    if (seenRows.has(row.id)) {
      throw new RangeError(`Duplicate unload row id: ${row.id}`);
    }
    seenRows.add(row.id);

    const itemIndex = rowToItemIndex.get(row.id);
    if (
      itemIndex === undefined ||
      !Number.isInteger(itemIndex) ||
      itemIndex < 0 ||
      itemIndex >= input.items.length
    ) {
      throw new RangeError(`No valid score item mapping for row: ${row.id}`);
    }

    const stayedItems = input.items.map((candidate, index) =>
      index === itemIndex
        ? { ...candidate, loaded: true, inContext: true }
        : { ...candidate },
    );
    const releasedItems = input.items.map((candidate, index) =>
      index === itemIndex
        ? {
            ...candidate,
            loaded: false,
            inContext: false,
            ...(candidate.resident &&
            candidate.residentTokens === undefined &&
            candidate.inContext !== false &&
            (candidate.loaded || candidate.resident || candidate.inContext) &&
            !(
              candidate.kind === "tool" &&
              candidate.definitionInContext === false
            )
              ? { residentTokens: candidate.tokens }
              : {}),
          }
        : { ...candidate },
    );
    const ifTextStays = score({ ...input, items: stayedItems }, settings);
    const ifFullyReleased = score({ ...input, items: releasedItems }, settings);

    ranges.push({
      rowId: row.id,
      ifTextStays,
      ifFullyReleased,
      explanation:
        `Possible score if text stays in context: ${ifTextStays.display}. ` +
        `Possible score if fully released: ${ifFullyReleased.display}. ` +
        "These are possibilities; the observed post-unload score is authoritative.",
    });
  }

  return ranges;
}
