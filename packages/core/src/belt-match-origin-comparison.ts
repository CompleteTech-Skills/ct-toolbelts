import type { LibraryEntry } from "./belt-library.ts";
import type { Belt } from "./belt-reader.ts";
import {
  resolveBeltMatch,
  type RefreshRequiredResult,
  type ResolvedBelt,
} from "./belt-result-resolution.ts";
import type { BeltMatch } from "./belt-search.ts";
import type {
  SkillPinEntry,
  ToolPinEntry,
} from "./public-list-pin-inventory.ts";

export type CompareBeltMatchOriginsOptions = {
  matches: readonly BeltMatch[];
  libraryEntries?: readonly LibraryEntry[];
  publicList?: string;
};

type OptionResolution =
  | Pick<
      ResolvedBelt,
      "status" | "source" | "id" | "version" | "refreshRequired"
    >
  // On refresh, version is the original search claim, if present.
  | (RefreshRequiredResult & { version?: string });

export type ComparedBeltMatch = OptionResolution &
  Pick<BeltMatch, "covers" | "matched" | "missing"> & {
    /** One-based position in the original search. */
    rank: number;
  };

type PinDifferences<T> = {
  personalOnly: T[];
  publicOnly: T[];
  changed: { personal: T; public: T }[];
};

export type BeltMatchOriginComparison = {
  name: string;
  options: [ComparedBeltMatch, ComparedBeltMatch];
  /** Unknown until both identities and versions resolve. */
  differences: {
    skills: PinDifferences<SkillPinEntry>;
    tools: PinDifferences<ToolPinEntry>;
  } | null;
};

function pins(belt: Belt) {
  const skills = new Map<string, SkillPinEntry>();
  const tools = new Map<string, ToolPinEntry>();
  for (const item of belt.items) {
    if (item.kind === "skill") {
      const { repo, path, name, commit } = item;
      skills.set(JSON.stringify([repo, path]), { repo, path, name, commit });
    } else {
      const { kind, server, tools: namedTools, ...origin } = item;
      for (const { name, fingerprint } of namedTools) {
        tools.set(JSON.stringify([server, name]), {
          server,
          name,
          fingerprint,
          origin,
        });
      }
    }
  }
  return { skills, tools };
}

function differences<T extends object>(
  personal: Map<string, T>,
  published: Map<string, T>,
  samePin: (a: T, b: T) => boolean,
): PinDifferences<T> {
  const result: PinDifferences<T> = {
    personalOnly: [],
    publicOnly: [],
    changed: [],
  };
  for (const [key, pin] of personal) {
    const other = published.get(key);
    if (!other) result.personalOnly.push(pin);
    else if (!samePin(pin, other))
      result.changed.push({ personal: pin, public: other });
  }
  for (const [key, pin] of published) {
    if (!personal.has(key)) result.publicOnly.push(pin);
  }
  return result;
}

type Pins = ReturnType<typeof pins>;

function comparePins(personal: Pins | null, published: Pins | null) {
  if (!personal || !published) return null;
  return {
    skills: differences(
      personal.skills,
      published.skills,
      (a, b) => a.commit === b.commit,
    ),
    tools: differences(
      personal.tools,
      published.tools,
      (a, b) =>
        a.fingerprint === b.fingerprint &&
        a.origin.package === b.origin.package &&
        a.origin.url === b.origin.url,
    ),
  };
}

type RankedMatch = { match: BeltMatch; rank: number };

function resolveOption(
  { match, rank }: RankedMatch,
  input: CompareBeltMatchOriginsOptions,
) {
  const result = resolveBeltMatch({
    match,
    libraryEntries: input.libraryEntries,
    publicList: input.publicList,
  });
  const coverage = {
    rank,
    covers: match.covers,
    matched: [...match.matched],
    missing: [...match.missing],
  };
  if (result.refreshRequired) {
    return {
      option: {
        ...coverage,
        ...result,
        version: match.candidate.entry.version,
      },
      pins: null,
    };
  }
  const { status, source, id, version, refreshRequired } = result;
  return {
    option: { ...coverage, status, source, id, version, refreshRequired },
    pins: pins(result.belt),
  };
}

/**
 * Pair each saved or imported match with public matches of the exact same
 * display name. The name only groups results. Each match keeps its own
 * identity, search position and resolution, even when a peer needs refresh.
 */
export function compareBeltMatchOrigins(
  input: CompareBeltMatchOriginsOptions,
): BeltMatchOriginComparison[] {
  type Group = { personal: RankedMatch[]; published: RankedMatch[] };
  const groups = new Map<string, Group>();
  input.matches.forEach((match, index) => {
    const { source, entry } = match.candidate;
    const group: Group = groups.get(entry.name) ?? {
      personal: [],
      published: [],
    };
    const rows = source === "public" ? group.published : group.personal;
    rows.push({ match, rank: index + 1 });
    groups.set(entry.name, group);
  });

  const comparisons: BeltMatchOriginComparison[] = [];
  for (const [name, { personal, published }] of groups) {
    if (!personal.length || !published.length) continue;
    const publicOptions = published.map((row) => resolveOption(row, input));
    for (const row of personal) {
      const local = resolveOption(row, input);
      for (const remote of publicOptions) {
        comparisons.push({
          name,
          options:
            local.option.rank < remote.option.rank
              ? [local.option, remote.option]
              : [remote.option, local.option],
          differences: comparePins(local.pins, remote.pins),
        });
      }
    }
  }
  // Saved and imported copies of one name can straddle matches for another.
  return comparisons.sort(
    (a, b) =>
      a.options[0].rank - b.options[0].rank ||
      a.options[1].rank - b.options[1].rank,
  );
}
