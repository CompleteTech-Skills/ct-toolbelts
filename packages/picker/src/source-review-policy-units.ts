/** Read-only policy history for accepted source-list revisions. */

import type {
  SourceEntry,
  SourceList,
} from "../../connectors/src/source-list.ts";

export type SourcePolicyValue<T> =
  { readonly kind: "absent" } | { readonly kind: "value"; readonly value: T };

export type SourcePolicyTransition = {
  readonly fromRevision: number;
  readonly revision: number;
  readonly sourceId: string;
  readonly saveResults?: {
    readonly from: boolean;
    readonly to: boolean;
  };
  readonly dailyLimit?: {
    readonly from: SourcePolicyValue<number>;
    readonly to: SourcePolicyValue<number>;
  };
};

export type SourceEntryRevision = {
  readonly fromRevision: number;
  readonly revision: number;
  readonly sourceId: string;
  readonly source: SourceEntry;
};

export type SourcePolicyRevisionGap = {
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly missingRevisions: number;
};

export type SourceReviewPolicyUnits = {
  readonly policyTransitions: readonly SourcePolicyTransition[];
  readonly introduced: readonly SourceEntryRevision[];
  readonly removed: readonly SourceEntryRevision[];
  readonly gaps: readonly SourcePolicyRevisionGap[];
};

function sourceIndex(list: SourceList): Map<string, SourceEntry> {
  return new Map(list.sources.map((source) => [source.id, source]));
}

function limitValue(value: number | undefined): SourcePolicyValue<number> {
  return value === undefined ? { kind: "absent" } : { kind: "value", value };
}

/**
 * Compare accepted lists in the order supplied. Only adjacent revisions are
 * compared, so a gap is reported without inventing changes inside it. Names
 * and other descriptive fields do not affect policy identity or transitions.
 */
export function compareSourceReviewPolicyUnits(
  lists: readonly SourceList[],
): SourceReviewPolicyUnits {
  const policyTransitions: SourcePolicyTransition[] = [];
  const introduced: SourceEntryRevision[] = [];
  const removed: SourceEntryRevision[] = [];
  const gaps: SourcePolicyRevisionGap[] = [];

  for (let index = 1; index < lists.length; index += 1) {
    const beforeList = lists[index - 1];
    const afterList = lists[index];
    if (afterList.revision <= beforeList.revision) {
      throw new Error("Source list revisions must be strictly increasing");
    }
    if (afterList.revision - beforeList.revision > 1) {
      gaps.push({
        fromRevision: beforeList.revision,
        toRevision: afterList.revision,
        missingRevisions: afterList.revision - beforeList.revision - 1,
      });
      continue;
    }

    const before = sourceIndex(beforeList);
    const after = sourceIndex(afterList);
    const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
    for (const sourceId of ids) {
      const oldSource = before.get(sourceId);
      const newSource = after.get(sourceId);
      if (oldSource === undefined && newSource !== undefined) {
        introduced.push({
          fromRevision: beforeList.revision,
          revision: afterList.revision,
          sourceId,
          source: structuredClone(newSource),
        });
        continue;
      }
      if (oldSource !== undefined && newSource === undefined) {
        removed.push({
          fromRevision: beforeList.revision,
          revision: afterList.revision,
          sourceId,
          source: structuredClone(oldSource),
        });
        continue;
      }
      if (oldSource === undefined || newSource === undefined) continue;

      const saveResults =
        oldSource.saveResults === newSource.saveResults
          ? undefined
          : { from: oldSource.saveResults, to: newSource.saveResults };
      const dailyLimit =
        oldSource.dailyLimit === newSource.dailyLimit
          ? undefined
          : {
              from: limitValue(oldSource.dailyLimit),
              to: limitValue(newSource.dailyLimit),
            };
      if (saveResults !== undefined || dailyLimit !== undefined) {
        policyTransitions.push({
          fromRevision: beforeList.revision,
          revision: afterList.revision,
          sourceId,
          ...(saveResults === undefined ? {} : { saveResults }),
          ...(dailyLimit === undefined ? {} : { dailyLimit }),
        });
      }
    }
  }

  return { policyTransitions, introduced, removed, gaps };
}
