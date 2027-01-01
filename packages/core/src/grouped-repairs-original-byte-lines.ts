import {
  readBeltWithDiagnosticByteLocations,
  type ByteLocatedBeltProblem,
} from "./belt-diagnostic-byte-locations.ts";
import {
  groupBeltProblemsByParent,
  type BeltDiagnosticParentKind,
} from "./belt-diagnostic-parent-groups.ts";
import type { Belt } from "./belt-reader.ts";

export type GroupedRepairEntry = ByteLocatedBeltProblem & {
  ordinal: number;
};

export type GroupedRepairParent = {
  id: string;
  kind: BeltDiagnosticParentKind;
  firstOrdinal: number;
  itemIndex?: number;
  toolIndex?: number;
  problems: GroupedRepairEntry[];
};

export type GroupedRepairsOriginalByteLinesResult =
  | {
      ok: true;
      belt: Belt;
      groups: [];
      totalProblems: 0;
      affectedItems: 0;
      distinctTools: 0;
    }
  | {
      ok: false;
      groups: GroupedRepairParent[];
      totalProblems: number;
      affectedItems: number;
      distinctTools: number;
    };

/**
 * Read a belt and group all repair diagnostics by their smallest repairable
 * parent while preserving reader problem order, columns, and original UTF-8
 * byte offsets. Never returns a partial belt when validation fails.
 */
export function readGroupedBeltRepairs(
  source: string,
  mode: "local" | "portable",
): GroupedRepairsOriginalByteLinesResult {
  const located = readBeltWithDiagnosticByteLocations(source, mode);
  if (located.ok) {
    return {
      ok: true,
      belt: located.belt,
      groups: [],
      totalProblems: 0,
      affectedItems: 0,
      distinctTools: 0,
    };
  }

  const grouped = groupBeltProblemsByParent(located, source);
  if (grouped.ok) {
    throw new Error("Expected diagnostic groups for failed belt read");
  }

  const groups: GroupedRepairParent[] = grouped.groups.map((group) => {
    const problems: GroupedRepairEntry[] = group.problems.map((entry) => {
      const locatedProblem = located.problems[entry.ordinal]!;
      const repair: GroupedRepairEntry = {
        ordinal: entry.ordinal,
        line: locatedProblem.line,
        field: locatedProblem.field,
        message: locatedProblem.message,
        fix: locatedProblem.fix,
      };
      if (locatedProblem.column !== undefined) {
        repair.column = locatedProblem.column;
      }
      if (locatedProblem.byteOffset !== undefined) {
        repair.byteOffset = locatedProblem.byteOffset;
      }
      return repair;
    });

    const repairGroup: GroupedRepairParent = {
      id: group.id,
      kind: group.kind,
      firstOrdinal: group.firstOrdinal,
      problems,
    };
    if (group.itemIndex !== undefined) {
      repairGroup.itemIndex = group.itemIndex;
    }
    if (group.toolIndex !== undefined) {
      repairGroup.toolIndex = group.toolIndex;
    }
    return repairGroup;
  });

  return {
    ok: false,
    groups,
    totalProblems: grouped.totalProblems,
    affectedItems: grouped.affectedItems,
    distinctTools: grouped.distinctTools,
  };
}
