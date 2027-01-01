// Previews how a set of belt additions and replacements affects the encoded
// UTF-8 size of the public belt list.

import { buildBeltList } from "./belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";

export type BeltSourceFile = { name: string; text: string };
export type PublicListSizePreviewProblem = { file: string; message: string };

export type PublicListCombinedSizePreview =
  | {
      status: "fits";
      limitBytes: number;
      baselineBytes: number;
      candidateBytes: number;
      byteDelta: number;
      remainingBytes: number;
      withinLimit: true;
    }
  | {
      status: "exceeds-limit";
      limitBytes: number;
      baselineBytes: number;
      problems: PublicListSizePreviewProblem[];
      withinLimit: false;
    }
  | {
      status:
        | "invalid-baseline"
        | "invalid-candidate"
        | "repeated-target"
        | "missing-replacement";
      limitBytes: number;
      problems: PublicListSizePreviewProblem[];
      baselineBytes?: number;
    };

const encoder = new TextEncoder();

function lowerStem(name: string): string {
  return name.slice(0, -".yaml".length).toLowerCase();
}

function isDirectYamlName(name: string): boolean {
  return (
    name.endsWith(".yaml") &&
    name !== ".yaml" &&
    !name.includes("/") &&
    !name.includes("\\")
  );
}

function isSizeLimitError(
  problems: readonly PublicListSizePreviewProblem[],
): boolean {
  return (
    problems.length === 1 &&
    problems[0].file === "belts/index.json" &&
    /exceeds.*5 MiB/i.test(problems[0].message)
  );
}

/**
 * Apply additions and replacements together and report their combined UTF-8
 * byte impact relative to `PUBLIC_LIST_MAX_BYTES`.
 */
export function previewCombinedPublicListSizeLimit(
  baselineFiles: readonly BeltSourceFile[],
  additions: readonly BeltSourceFile[],
  replacements: readonly BeltSourceFile[],
): PublicListCombinedSizePreview {
  const limitBytes = PUBLIC_LIST_MAX_BYTES;
  const baseline = buildBeltList(baselineFiles);
  if (!baseline.ok) {
    return {
      status: "invalid-baseline",
      limitBytes,
      problems: baseline.problems,
    };
  }
  const baselineBytes = encoder.encode(baseline.text).byteLength;
  const baselineTargetIndexes = new Map<string, number>();
  baselineFiles.forEach((file, index) => {
    if (isDirectYamlName(file.name)) {
      const target = lowerStem(file.name);
      if (!baselineTargetIndexes.has(target)) {
        baselineTargetIndexes.set(target, index);
      }
    }
  });

  const seenTargets = new Set<string>();
  for (const file of [...additions, ...replacements]) {
    if (!isDirectYamlName(file.name)) continue;
    const target = lowerStem(file.name);
    if (seenTargets.has(target)) {
      return {
        status: "repeated-target",
        limitBytes,
        baselineBytes,
        problems: [
          {
            file: `belts/${file.name}`,
            message: `More than one proposed change targets "belts/${file.name}" ignoring case.`,
          },
        ],
      };
    }
    seenTargets.add(target);
  }

  const replacementIndexes = new Map<number, BeltSourceFile>();
  for (const proposed of replacements) {
    const proposedFile = `belts/${proposed.name}`;
    if (!isDirectYamlName(proposed.name)) {
      const invalid = buildBeltList([proposed]);
      return {
        status: "invalid-candidate",
        limitBytes,
        baselineBytes,
        problems: invalid.ok
          ? [
              {
                file: proposedFile,
                message: `Expected a direct .yaml belt file name, got "${proposed.name}".`,
              },
            ]
          : invalid.problems,
      };
    }
    const target = lowerStem(proposed.name);
    const matchIndex = baselineTargetIndexes.get(target);
    if (matchIndex === undefined) {
      return {
        status: "missing-replacement",
        limitBytes,
        baselineBytes,
        problems: [
          {
            file: proposedFile,
            message: `Cannot replace "${proposedFile}" because no matching belt exists in the baseline list.`,
          },
        ],
      };
    }
    replacementIndexes.set(matchIndex, proposed);
  }

  const replacementIndexSet = new Set(replacementIndexes.keys());
  const candidateFiles = [
    ...baselineFiles.flatMap((file, index) =>
      replacementIndexSet.has(index)
        ? [replacementIndexes.get(index)!]
        : [file],
    ),
    ...additions,
  ];
  const candidate = buildBeltList(candidateFiles);
  if (!candidate.ok) {
    if (isSizeLimitError(candidate.problems)) {
      return {
        status: "exceeds-limit",
        limitBytes,
        baselineBytes,
        problems: candidate.problems,
        withinLimit: false,
      };
    }
    return {
      status: "invalid-candidate",
      limitBytes,
      baselineBytes,
      problems: candidate.problems,
    };
  }

  const candidateBytes = encoder.encode(candidate.text).byteLength;
  return {
    status: "fits",
    limitBytes,
    baselineBytes,
    candidateBytes,
    byteDelta: candidateBytes - baselineBytes,
    remainingBytes: limitBytes - candidateBytes,
    withinLimit: true,
  };
}
