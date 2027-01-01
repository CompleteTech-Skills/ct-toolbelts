// HOLD pending #186 and #86. Offline comparison of recorded versions over
// common, condition-matched sample/trial identities. Fixtures are synthetic;
// this module does not run agents or edit project instructions.

import {
  buildMatchedTrialsReport,
  type MatchedTrial,
  type ReportCategory,
  type VersionedSearchObservation,
  type UnmatchedTrial,
} from "./search-hint-matched-trials.ts";
import type { SearchChoiceExpectation } from "./search-hint-observations.ts";

export type VersionComparisonOptions = {
  readonly expectations: readonly SearchChoiceExpectation[];
  readonly observations: readonly VersionedSearchObservation[];
  readonly agent: string;
  readonly olderVersion: string;
  readonly newerVersion: string;
};

export type EffectCounts = {
  readonly pairedTrials: number;
  readonly searchesGained: number;
  readonly searchesLost: number;
  readonly selectionGained: number;
  readonly selectionLost: number;
};

export type UnmatchedVersionRecord = {
  readonly agent: string;
  readonly agentVersion: string;
  readonly sampleId: string;
  readonly trial: string | null;
  readonly condition: "without-hint" | "with-hint";
  readonly reason:
    "missing-condition" | "ambiguous-repeated-run" | "missing-version";
  readonly detail: string;
};

export type SearchHintVersionComparison = {
  readonly metadata: {
    readonly holdNote: string;
    readonly syntheticNotice: string;
    readonly agent: string;
    readonly olderVersion: string;
    readonly newerVersion: string;
  };
  readonly common: EffectCounts;
  readonly older: EffectCounts;
  readonly newer: EffectCounts;
  readonly byCategory: Readonly<
    Record<
      ReportCategory,
      {
        readonly common: EffectCounts;
        readonly older: EffectCounts;
        readonly newer: EffectCounts;
      }
    >
  >;
  readonly matchedTrials: readonly {
    readonly sampleId: string;
    readonly trial: string | null;
    readonly categories: readonly ReportCategory[];
    readonly older: MatchedTrial;
    readonly newer: MatchedTrial;
  }[];
  readonly unmatched: readonly UnmatchedVersionRecord[];
};

const CATEGORIES: readonly ReportCategory[] = [
  "everyday",
  "team-conventions",
  "missing-tools",
];

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nonEmptyOption(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

function key(trial: Pick<MatchedTrial, "sampleId" | "trial">): string {
  return JSON.stringify([trial.sampleId, trial.trial]);
}

function counts(trials: readonly MatchedTrial[]): EffectCounts {
  return {
    pairedTrials: trials.length,
    searchesGained: trials.filter(
      (trial) => trial.searchTransition === "gained",
    ).length,
    searchesLost: trials.filter((trial) => trial.searchTransition === "lost")
      .length,
    selectionGained: trials.filter((trial) => trial.selectionGained).length,
    selectionLost: trials.filter((trial) => trial.selectionLost).length,
  };
}

function fromUnmatched(entry: UnmatchedTrial): UnmatchedVersionRecord {
  return {
    agent: entry.agent,
    agentVersion: entry.agentVersion,
    sampleId: entry.sampleId,
    trial: entry.trial,
    condition: entry.condition,
    reason:
      entry.reason === "missing-partner" ? "missing-condition" : entry.reason,
    detail:
      entry.reason === "ambiguous-repeated-run"
        ? `kept ${entry.groupSize} condition records separate`
        : `missing ${entry.missingCondition} condition record`,
  };
}

export function compareSearchHintVersions(
  options: VersionComparisonOptions,
): SearchHintVersionComparison {
  const agent = nonEmptyOption(options.agent, "agent");
  const olderVersion = nonEmptyOption(options.olderVersion, "olderVersion");
  const newerVersion = nonEmptyOption(options.newerVersion, "newerVersion");
  if (olderVersion === newerVersion) {
    throw new Error("olderVersion and newerVersion must differ");
  }
  const report = buildMatchedTrialsReport({
    expectations: options.expectations,
    observations: options.observations.filter((entry) => {
      const entryAgent = nonEmptyOption(entry.agent, "observation.agent");
      const entryVersion = nonEmptyOption(
        entry.agentVersion,
        "observation.agentVersion",
      );
      return (
        entryAgent === agent &&
        (entryVersion === olderVersion || entryVersion === newerVersion)
      );
    }),
  });
  const olderGroup = report.groups.find(
    (group) => group.agentVersion === olderVersion,
  );
  const newerGroup = report.groups.find(
    (group) => group.agentVersion === newerVersion,
  );
  const olderTrials = olderGroup?.matchedTrials ?? [];
  const newerTrials = newerGroup?.matchedTrials ?? [];
  const olderByKey = new Map(olderTrials.map((trial) => [key(trial), trial]));
  const newerByKey = new Map(newerTrials.map((trial) => [key(trial), trial]));
  const commonKeys = [...olderByKey.keys()]
    .filter((identity) => newerByKey.has(identity))
    .sort(compareText);
  const matchedTrials = commonKeys.map((identity) => {
    const older = olderByKey.get(identity)!;
    const newer = newerByKey.get(identity)!;
    return {
      sampleId: older.sampleId,
      trial: older.trial,
      categories: older.categories,
      older,
      newer,
    };
  });
  const commonOlder = matchedTrials.map((entry) => entry.older);
  const commonNewer = matchedTrials.map((entry) => entry.newer);

  const unmatched: UnmatchedVersionRecord[] =
    report.unmatchedTrials.map(fromUnmatched);
  for (const trial of olderTrials) {
    if (!newerByKey.has(key(trial))) {
      for (const observation of [trial.withoutHint, trial.withHint])
        unmatched.push({
          agent: trial.agent,
          agentVersion: trial.agentVersion,
          sampleId: trial.sampleId,
          trial: trial.trial,
          condition: observation.condition,
          reason: "missing-version",
          detail: `no fully matched counterpart in ${newerVersion}`,
        });
    }
  }
  for (const trial of newerTrials) {
    if (!olderByKey.has(key(trial))) {
      for (const observation of [trial.withoutHint, trial.withHint])
        unmatched.push({
          agent: trial.agent,
          agentVersion: trial.agentVersion,
          sampleId: trial.sampleId,
          trial: trial.trial,
          condition: observation.condition,
          reason: "missing-version",
          detail: `no fully matched counterpart in ${olderVersion}`,
        });
    }
  }
  unmatched.sort(
    (a, b) =>
      compareText(a.agentVersion, b.agentVersion) ||
      compareText(a.sampleId, b.sampleId) ||
      compareText(a.trial ?? "", b.trial ?? "") ||
      compareText(a.condition, b.condition) ||
      compareText(a.reason, b.reason),
  );

  const byCategory = Object.fromEntries(
    CATEGORIES.map((category) => {
      const entries = matchedTrials.filter((entry) =>
        entry.categories.includes(category),
      );
      return [
        category,
        {
          common: counts(entries.map((entry) => entry.older)),
          older: counts(entries.map((entry) => entry.older)),
          newer: counts(entries.map((entry) => entry.newer)),
        },
      ];
    }),
  ) as SearchHintVersionComparison["byCategory"];

  return {
    metadata: {
      holdNote: "HOLD pending #186 and #86.",
      syntheticNotice:
        "Offline calculation only. Any observations in tests are invented fixtures, not agent measurements.",
      agent,
      olderVersion,
      newerVersion,
    },
    common: counts(commonOlder),
    older: counts(commonOlder),
    newer: counts(commonNewer),
    byCategory,
    matchedTrials,
    unmatched,
  };
}

export function formatSearchHintVersionComparisonMarkdown(
  report: SearchHintVersionComparison,
): string {
  const { olderVersion, newerVersion, agent } = report.metadata;
  const lines = [
    "# Search-hint effect by recorded version",
    "",
    report.metadata.holdNote,
    report.metadata.syntheticNotice,
    "",
    `Agent: ${escapeCell(agent)}; versions: ${escapeCell(olderVersion)} and ${escapeCell(newerVersion)}.`,
    "",
    "Gained/lost searches and gained/lost acceptable selections are separate counts.",
    "",
    "| Scope | Common trials | Older gained searches | Older lost searches | Older selection gained | Older selection lost | Newer gained searches | Newer lost searches | Newer selection gained | Newer selection lost |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const rows: readonly (readonly [
    string,
    { readonly older: EffectCounts; readonly newer: EffectCounts },
  ])[] = [
    ["all", { older: report.older, newer: report.newer }],
    ...CATEGORIES.map(
      (category) => [category, report.byCategory[category]] as const,
    ),
  ];
  for (const [scope, row] of rows) {
    lines.push(
      `| ${scope} | ${row.older.pairedTrials} | ${row.older.searchesGained} | ${row.older.searchesLost} | ${row.older.selectionGained} | ${row.older.selectionLost} | ${row.newer.searchesGained} | ${row.newer.searchesLost} | ${row.newer.selectionGained} | ${row.newer.selectionLost} |`,
    );
  }
  lines.push("", "## Unmatched or ambiguous records", "");
  if (report.unmatched.length === 0) lines.push("None.");
  else {
    lines.push(
      "| Version | Sample | Trial | Condition | Reason | Detail |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const entry of report.unmatched)
      lines.push(
        `| ${escapeCell(entry.agentVersion)} | ${escapeCell(entry.sampleId)} | ${escapeCell(entry.trial ?? "—")} | ${entry.condition} | ${entry.reason} | ${escapeCell(entry.detail)} |`,
      );
  }
  return `${lines.join("\n")}\n`;
}
