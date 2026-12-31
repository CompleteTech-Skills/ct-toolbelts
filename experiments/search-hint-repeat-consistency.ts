export type SearchHintObservation = {
  jobId: string;
  agentVersion: string;
  hintPresent: boolean;
  searched: boolean;
  /** Existing sample topics, such as `everyday`, `missing-tool`, or `team-convention`. */
  topics?: readonly string[];
};

export type SearchHintClassification =
  "consistently-searched" | "consistently-skipped" | "mixed" | "insufficient";

export type SearchHintGroup = {
  jobId: string;
  agentVersion: string;
  hintPresent: boolean;
  observations: number;
  searched: number;
  skipped: number;
  searchedRate: number;
  classification: SearchHintClassification;
  topics: string[];
};

export type SearchHintRepeatability = {
  evidence: "unspecified" | "synthetic" | "observed";
  /** Synthetic examples exercise arithmetic; they are never adoption measurements. */
  measuredAdoption: false;
  groups: SearchHintGroup[];
  pairedChanges: {
    agentVersion: string;
    jobId: string;
    withoutHintRate: number;
    withHintRate: number;
    change: number;
    changed: boolean;
  }[];
  changedJobIds: string[];
  unpairedJobs: string[];
  categoryBreakdown: {
    category: "ordinary" | "missing-tools" | "team-conventions";
    groups: number;
    observations: number;
    searched: number;
    skipped: number;
    insufficient: number;
    mixed: number;
  }[];
};

type EvidenceOption = { evidence?: SearchHintRepeatability["evidence"] };
type GroupAccumulator = {
  jobId: string;
  agentVersion: string;
  hintPresent: boolean;
  searched: number;
  skipped: number;
  topics: string[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must not be blank`);
  }
  return value.trim();
}

function normalizeTopics(
  topics: readonly string[] | undefined,
  jobId: string,
): string[] {
  if (topics === undefined) return [];
  if (!Array.isArray(topics))
    throw new TypeError(`topics for ${jobId} must be an array`);
  const normalized = topics.map((topic) =>
    nonBlank(topic, `topic for ${jobId}`),
  );
  return [...new Set(normalized)].sort(compareText);
}

function classify(searched: number, skipped: number): SearchHintClassification {
  if (searched + skipped < 2) return "insufficient";
  if (searched > 0 && skipped > 0) return "mixed";
  return searched > 0 ? "consistently-searched" : "consistently-skipped";
}

function groupKey(
  jobId: string,
  agentVersion: string,
  hintPresent: boolean,
): string {
  return JSON.stringify([jobId, agentVersion, hintPresent]);
}

function categoryFor(
  topics: readonly string[],
): Set<"ordinary" | "missing-tools" | "team-conventions"> {
  const categories = new Set<
    "ordinary" | "missing-tools" | "team-conventions"
  >();
  if (topics.includes("everyday")) categories.add("ordinary");
  if (topics.includes("missing-tool")) categories.add("missing-tools");
  if (topics.includes("team-convention") || topics.includes("house-style")) {
    categories.add("team-conventions");
  }
  return categories;
}

export function analyzeSearchHintRepeatability(
  observations: readonly SearchHintObservation[],
  options: EvidenceOption = {},
): SearchHintRepeatability {
  if (!Array.isArray(observations))
    throw new TypeError("observations must be an array");
  const evidence = options.evidence ?? "unspecified";
  if (
    evidence !== "unspecified" &&
    evidence !== "synthetic" &&
    evidence !== "observed"
  ) {
    throw new Error("evidence must be unspecified, synthetic, or observed");
  }

  const groupsByKey = new Map<string, GroupAccumulator>();
  const topicsByJob = new Map<string, string[]>();
  for (const observation of observations) {
    const jobId = nonBlank(observation.jobId, "jobId");
    const agentVersion = nonBlank(
      observation.agentVersion,
      `agentVersion for ${jobId}`,
    );
    if (typeof observation.hintPresent !== "boolean") {
      throw new TypeError(`hintPresent for ${jobId} must be a boolean`);
    }
    if (typeof observation.searched !== "boolean") {
      throw new TypeError(`searched must be a boolean for ${jobId}`);
    }
    const topics = normalizeTopics(observation.topics, jobId);
    const knownTopics = topicsByJob.get(jobId);
    if (
      knownTopics !== undefined &&
      JSON.stringify(knownTopics) !== JSON.stringify(topics)
    ) {
      throw new Error(`conflicting topics for job ${jobId}`);
    }
    topicsByJob.set(jobId, topics);

    const key = groupKey(jobId, agentVersion, observation.hintPresent);
    let group = groupsByKey.get(key);
    if (group === undefined) {
      group = {
        jobId,
        agentVersion,
        hintPresent: observation.hintPresent,
        searched: 0,
        skipped: 0,
        topics,
      };
      groupsByKey.set(key, group);
    }
    if (observation.searched) group.searched += 1;
    else group.skipped += 1;
  }

  const groups: SearchHintGroup[] = [...groupsByKey.values()]
    .map((group) => {
      const count = group.searched + group.skipped;
      return {
        ...group,
        observations: count,
        searchedRate: count === 0 ? 0 : group.searched / count,
        classification: classify(group.searched, group.skipped),
      };
    })
    .sort(
      (left, right) =>
        compareText(left.agentVersion, right.agentVersion) ||
        compareText(left.jobId, right.jobId) ||
        Number(left.hintPresent) - Number(right.hintPresent),
    );

  const byPair = new Map<string, SearchHintGroup[]>();
  for (const group of groups) {
    const key = JSON.stringify([group.jobId, group.agentVersion]);
    const pair = byPair.get(key) ?? [];
    pair.push(group);
    byPair.set(key, pair);
  }
  const pairedChanges: SearchHintRepeatability["pairedChanges"] = [];
  const unpairedJobs = new Set<string>();
  for (const pair of byPair.values()) {
    const withoutHint = pair.find((group) => !group.hintPresent);
    const withHint = pair.find((group) => group.hintPresent);
    if (withoutHint === undefined || withHint === undefined) {
      unpairedJobs.add(pair[0].jobId);
      continue;
    }
    const change = withHint.searchedRate - withoutHint.searchedRate;
    pairedChanges.push({
      agentVersion: withoutHint.agentVersion,
      jobId: withoutHint.jobId,
      withoutHintRate: withoutHint.searchedRate,
      withHintRate: withHint.searchedRate,
      change,
      changed: change !== 0,
    });
  }
  pairedChanges.sort(
    (left, right) =>
      compareText(left.agentVersion, right.agentVersion) ||
      compareText(left.jobId, right.jobId),
  );

  const categoryNames = [
    "ordinary",
    "missing-tools",
    "team-conventions",
  ] as const;
  const categoryBreakdown = categoryNames.map((category) => {
    const selected = groups.filter((group) =>
      categoryFor(group.topics).has(category),
    );
    return {
      category,
      groups: selected.length,
      observations: selected.reduce(
        (total, group) => total + group.observations,
        0,
      ),
      searched: selected.reduce((total, group) => total + group.searched, 0),
      skipped: selected.reduce((total, group) => total + group.skipped, 0),
      insufficient: selected.filter(
        (group) => group.classification === "insufficient",
      ).length,
      mixed: selected.filter((group) => group.classification === "mixed")
        .length,
    };
  });
  const changedJobIds = [
    ...new Set(
      pairedChanges.filter((pair) => pair.changed).map((pair) => pair.jobId),
    ),
  ].sort(compareText);

  return {
    evidence,
    measuredAdoption: false,
    groups,
    pairedChanges,
    changedJobIds,
    unpairedJobs: [...unpairedJobs].sort(compareText),
    categoryBreakdown,
  };
}
