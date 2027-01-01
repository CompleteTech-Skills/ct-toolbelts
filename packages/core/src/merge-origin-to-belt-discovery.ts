import type { BeltItem } from "./belt-reader.ts";
import type { MergedListing, MergeableListing } from "./merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";

export type MergeOriginToBeltDiscoveryResult =
  | { status: "converted"; item: Extract<BeltItem, { kind: "skill" }> }
  | {
      status: "unresolved";
      reason: Extract<MergedSkillOrigin, { status: "unresolved" }>["reason"];
      foundOn: string[];
    }
  | { status: "unrepresentable-source"; source: string }
  | { status: "too-many-sources"; count: number; limit: number }
  | { status: "unrepresentable-skill"; field: "name" | "repo" | "path" }
  | { status: "invalid-commit" };

const MAX_FOUND_ON = 5;
const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
const sourcePattern = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const repoPattern =
  /^github\.com\/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9._-]+$/;
const pathSegmentPattern = /^[A-Za-z0-9._-]+$/;

function representablePath(path: string): boolean {
  if (path === ".") return true;
  const segments = path.split("/");
  return segments.every(
    (segment) =>
      segment !== "" &&
      segment !== "." &&
      segment !== ".." &&
      pathSegmentPattern.test(segment),
  );
}

/** Convert one merged listing to a belt skill while retaining all representable discovery sources. */
export function mergeOriginToBeltDiscovery<L extends MergeableListing>(
  selected: MergedListing<L>,
  commit: string,
): MergeOriginToBeltDiscoveryResult {
  const origin = resolveMergedSkillOrigin(selected);
  if (origin.status === "unresolved") {
    return {
      status: "unresolved",
      reason: origin.reason,
      foundOn: [...new Set(origin.foundOn)].sort(compare),
    };
  }

  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
    return { status: "invalid-commit" };
  }
  if (!namePattern.test(selected.name)) {
    return { status: "unrepresentable-skill", field: "name" };
  }
  if (!repoPattern.test(origin.repo) || origin.repo.length > 200) {
    return { status: "unrepresentable-skill", field: "repo" };
  }
  if (!representablePath(origin.path) || origin.path.length > 240) {
    return { status: "unrepresentable-skill", field: "path" };
  }

  const foundOn = [...new Set(origin.foundOn)].sort(compare);
  const invalidSource = foundOn.find((source) => !sourcePattern.test(source));
  if (invalidSource !== undefined) {
    return { status: "unrepresentable-source", source: invalidSource };
  }
  if (foundOn.length > MAX_FOUND_ON) {
    return {
      status: "too-many-sources",
      count: foundOn.length,
      limit: MAX_FOUND_ON,
    };
  }

  return {
    status: "converted",
    item: {
      kind: "skill",
      name: selected.name,
      repo: origin.repo,
      path: origin.path,
      commit,
      ...(foundOn.length === 0 ? {} : { found_on: foundOn }),
    },
  };
}
