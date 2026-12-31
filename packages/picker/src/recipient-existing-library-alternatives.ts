/** Find exact unavailable pins already referenced by a supplied local library snapshot. */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import type { LoadableItem } from "../../core/src/unavailable-items.ts";

export type RecipientExistingLibrarySnapshot = {
  readonly entries: readonly LibraryEntry[];
};

export type RecipientExistingLibraryReference = {
  readonly id: string;
  readonly origin: BeltOrigin;
  readonly name: string;
  readonly version: string;
  readonly tools: readonly string[];
};

export type RecipientExistingLibraryReferences = {
  readonly references: readonly RecipientExistingLibraryReference[];
  readonly unreadableCount: number;
  readonly explanation: string;
};

function sameSkillPin(
  unavailable: Extract<LoadableItem, { kind: "skill" }>,
  candidate: BeltItem,
): boolean {
  return (
    candidate.kind === "skill" &&
    candidate.name === unavailable.name &&
    candidate.repo === unavailable.repo &&
    candidate.path === unavailable.path &&
    candidate.commit === unavailable.commit
  );
}

function sameToolServer(
  unavailable: Extract<LoadableItem, { kind: "tool" }>,
  candidate: BeltItem,
): candidate is Extract<BeltItem, { kind: "tool" }> {
  return (
    candidate.kind === "tool" &&
    candidate.server === unavailable.server &&
    (candidate.package ?? null) === (unavailable.package ?? null) &&
    (candidate.url ?? null) === (unavailable.url ?? null)
  );
}

/**
 * Compare one unavailable pin with belt texts from a supplied local snapshot.
 * This is an inspection only: a reference says nothing about recipient access.
 */
export function inspectRecipientExistingLibraryReferences(
  unavailable: LoadableItem,
  snapshot: RecipientExistingLibrarySnapshot,
): RecipientExistingLibraryReferences {
  const references: RecipientExistingLibraryReference[] = [];
  let unreadableCount = 0;

  for (const entry of snapshot.entries) {
    let parsed: ReturnType<typeof readBelt>;
    try {
      parsed = readBelt(
        entry.text,
        entry.origin === "saved" ? "local" : "portable",
      );
    } catch {
      unreadableCount += 1;
      continue;
    }
    if (!parsed.ok) {
      unreadableCount += 1;
      continue;
    }

    const matchedTools = new Set<string>();
    let matched = false;
    for (const candidate of parsed.belt.items) {
      if (unavailable.kind === "skill") {
        if (sameSkillPin(unavailable, candidate)) matched = true;
        continue;
      }
      if (!sameToolServer(unavailable, candidate)) continue;
      for (const unavailableTool of unavailable.tools) {
        if (
          candidate.tools.some(
            (tool) =>
              tool.name === unavailableTool.name &&
              tool.fingerprint === unavailableTool.fingerprint,
          )
        ) {
          matchedTools.add(unavailableTool.name);
        }
      }
    }
    if (unavailable.kind === "tool" && matchedTools.size > 0) matched = true;
    if (!matched) continue;

    references.push({
      id: entry.id,
      origin: entry.origin,
      name: parsed.belt.name,
      version: parsed.belt.version,
      tools: [...matchedTools],
    });
  }

  const explanation =
    references.length === 0
      ? "No matching saved belts were found in the supplied library snapshot."
      : "These saved belts reference the exact pin. Another reference does not mean you have access to it.";
  return { references, unreadableCount, explanation };
}
