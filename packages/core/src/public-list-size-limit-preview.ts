// Previews how adding or replacing one belt file affects the encoded UTF-8
// size of the public belt list relative to PUBLIC_LIST_MAX_BYTES.

import { buildBeltList } from "./belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";

export type BeltSourceFile = { name: string; text: string };
export type PublicListPreviewMode = "add" | "replace";

export type PublicListSizePreviewProblem = {
  file: string;
  message: string;
};

export type PublicListSizeLimitPreview =
  | {
      status: "fits";
      mode: PublicListPreviewMode;
      proposedFile: string;
      limitBytes: number;
      baselineBytes: number;
      candidateBytes: number;
      byteDelta: number;
      remainingBytes: number;
      withinLimit: true;
    }
  | {
      status: "exceeds-limit";
      mode: PublicListPreviewMode;
      proposedFile: string;
      limitBytes: number;
      baselineBytes: number;
      problems: PublicListSizePreviewProblem[];
      withinLimit: false;
    }
  | {
      status: "invalid-baseline" | "invalid-candidate";
      mode: PublicListPreviewMode;
      proposedFile: string;
      limitBytes: number;
      problems: PublicListSizePreviewProblem[];
      baselineBytes?: number;
    };

const encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

function isDirectYamlName(name: string): boolean {
  return (
    name.endsWith(".yaml") &&
    name !== ".yaml" &&
    !name.includes("/") &&
    !name.includes("\\")
  );
}

function lowerStem(name: string): string {
  return name.slice(0, -".yaml".length).toLowerCase();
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
 * Apply an in-memory addition or replacement to `baselineFiles`, build both the
 * baseline and candidate with `buildBeltList`, and report the UTF-8 byte impact
 * relative to `PUBLIC_LIST_MAX_BYTES`.
 */
export function previewPublicListSizeLimit(
  baselineFiles: readonly BeltSourceFile[],
  proposed: BeltSourceFile,
  mode: PublicListPreviewMode,
): PublicListSizeLimitPreview {
  const proposedFile = `belts/${proposed.name}`;
  const baseline = buildBeltList(baselineFiles);
  if (!baseline.ok) {
    return {
      status: "invalid-baseline",
      mode,
      proposedFile,
      limitBytes: PUBLIC_LIST_MAX_BYTES,
      problems: baseline.problems,
    };
  }

  const baselineBytes = utf8ByteLength(baseline.text);
  let candidateFiles: BeltSourceFile[];

  if (mode === "add") {
    candidateFiles = [...baselineFiles, proposed];
  } else if (isDirectYamlName(proposed.name)) {
    const targetStem = lowerStem(proposed.name);
    const matchIndex = baselineFiles.findIndex(
      (file) =>
        isDirectYamlName(file.name) && lowerStem(file.name) === targetStem,
    );
    if (matchIndex === -1) {
      return {
        status: "invalid-candidate",
        mode,
        proposedFile,
        limitBytes: PUBLIC_LIST_MAX_BYTES,
        baselineBytes,
        problems: [
          {
            file: proposedFile,
            message: `Cannot replace "${proposedFile}" because no matching belt exists in the baseline list.`,
          },
        ],
      };
    }
    candidateFiles = baselineFiles.map((file, index) =>
      index === matchIndex ? proposed : file,
    );
  } else {
    candidateFiles = [...baselineFiles, proposed];
  }

  const candidate = buildBeltList(candidateFiles);
  if (!candidate.ok) {
    if (isSizeLimitError(candidate.problems)) {
      return {
        status: "exceeds-limit",
        mode,
        proposedFile,
        limitBytes: PUBLIC_LIST_MAX_BYTES,
        baselineBytes,
        problems: candidate.problems,
        withinLimit: false,
      };
    }
    return {
      status: "invalid-candidate",
      mode,
      proposedFile,
      limitBytes: PUBLIC_LIST_MAX_BYTES,
      baselineBytes,
      problems: candidate.problems,
    };
  }

  const candidateBytes = utf8ByteLength(candidate.text);
  return {
    status: "fits",
    mode,
    proposedFile,
    limitBytes: PUBLIC_LIST_MAX_BYTES,
    baselineBytes,
    candidateBytes,
    byteDelta: candidateBytes - baselineBytes,
    remainingBytes: PUBLIC_LIST_MAX_BYTES - candidateBytes,
    withinLimit: true,
  };
}
