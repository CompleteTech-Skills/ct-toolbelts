/** Pure read-only episodes of consecutive soft warnings across revision diffs. */

import type { ApprovalSetting } from "./approval-decisions.ts";
import {
  buildApprovalQuestionReturnHistory,
  type ApprovalQuestionMemberHistory,
} from "./approval-question-return-history.ts";
import {
  compareApprovalRevisionWarningChanges,
  type ApprovalRevisionWarningChange,
} from "./approval-revision-warning-changes.ts";
import type { ApprovalRevisionQuestionDiff } from "./approval-revision-question-diff.ts";

export interface BuildApprovalReturnWarningEpisodesInput {
  readonly diffs: readonly ApprovalRevisionQuestionDiff[];
}

export type ApprovalReturnWarningEpisodeEnd =
  | "requires-question"
  | "lost-evidence"
  | "member-removed"
  | "warning-ended"
  | "uncertain"
  | "sequence-ended";

export interface ApprovalReturnWarningEpisode {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly setting: ApprovalSetting;
  readonly operation: ApprovalRevisionQuestionDiff["operation"];
  readonly scope: ApprovalRevisionQuestionDiff["scope"];
  readonly scopeId: string;
  readonly stepIndices: readonly number[];
  readonly startVersion: string | null;
  readonly endVersion: string | null;
  readonly nextStep: ApprovalReturnWarningEpisodeEnd;
  readonly nextStepIndex: number | null;
}

export interface ApprovalReturnWarningEpisodes {
  readonly operation: ApprovalRevisionQuestionDiff["operation"];
  readonly scope: ApprovalRevisionQuestionDiff["scope"];
  readonly scopeId: string;
  readonly episodes: readonly ApprovalReturnWarningEpisode[];
  readonly summary: {
    readonly episodeCount: number;
    readonly memberCount: number;
    readonly anyRequiresQuestion: boolean;
    readonly anyLostEvidence: boolean;
    readonly anyMemberRemoved: boolean;
    readonly anyUncertainty: boolean;
  };
}

interface ActiveEpisode {
  readonly member: Pick<
    ApprovalQuestionMemberHistory,
    "kind" | "rowKey" | "itemId" | "name" | "repo" | "path" | "server"
  >;
  readonly setting: ApprovalSetting;
  readonly stepIndices: number[];
  readonly startVersion: string | null;
  endVersion: string | null;
}

function endReason(
  change: ApprovalRevisionWarningChange | undefined,
): ApprovalReturnWarningEpisodeEnd {
  if (change?.kind === "replaced-by-question") return "requires-question";
  if (change?.kind === "unavailable") return "lost-evidence";
  if (
    change?.membershipChange === "removed" ||
    change?.afterPresent === false
  ) {
    return "member-removed";
  }
  return "warning-ended";
}

/**
 * Summarize consecutive warning transitions using the validated question
 * history and warning classifications from the same sequence of diffs.
 * Unavailable and ambiguous steps always end an episode. This function never
 * grants permissions, persists choices, or changes approval decisions.
 */
export function buildApprovalReturnWarningEpisodes(
  input: BuildApprovalReturnWarningEpisodesInput,
): ApprovalReturnWarningEpisodes {
  const history = buildApprovalQuestionReturnHistory(input);
  const changes = input.diffs.map((diff) =>
    compareApprovalRevisionWarningChanges(diff),
  );
  const episodes: ApprovalReturnWarningEpisode[] = [];

  for (const member of history.members) {
    for (const setting of history.settings) {
      const memberSetting = member.settings[setting];
      let active: ActiveEpisode | null = null;

      const finish = (
        nextStep: ApprovalReturnWarningEpisodeEnd,
        nextStepIndex: number | null,
      ): void => {
        if (active === null) return;
        episodes.push(
          Object.freeze({
            ...active.member,
            setting,
            operation: history.operation,
            scope: history.scope,
            scopeId: history.scopeId,
            stepIndices: Object.freeze([...active.stepIndices]),
            startVersion: active.startVersion,
            endVersion: active.endVersion,
            nextStep,
            nextStepIndex,
          }),
        );
        active = null;
      };

      for (
        let stepIndex = 0;
        stepIndex < memberSetting.steps.length;
        stepIndex += 1
      ) {
        const step = memberSetting.steps[stepIndex]!;
        const warning = changes[stepIndex]!.bySetting[setting];
        const change = [
          ...warning.newWarning,
          ...warning.stillWarning,
          ...warning.warningEnded,
          ...warning.replacedByQuestion,
          ...warning.replacedByPause,
          ...warning.otherOutcome,
          ...warning.unavailable,
        ].find((candidate) => candidate.rowKey === member.rowKey);

        if (step.status === "unavailable" || step.status === "ambiguous") {
          finish(
            step.status === "unavailable" ? "lost-evidence" : "uncertain",
            stepIndex,
          );
          continue;
        }

        if (
          change?.kind === "new-warning" ||
          change?.kind === "still-warning"
        ) {
          const joinsActive =
            change.kind === "still-warning" &&
            active !== null &&
            active.stepIndices.at(-1) === stepIndex - 1 &&
            active.endVersion === change.beforeVersion;
          if (active !== null && !joinsActive) {
            finish("warning-ended", stepIndex);
          }
          if (active === null) {
            active = {
              member: {
                kind: member.kind,
                rowKey: member.rowKey,
                itemId: member.itemId,
                name: member.name,
                repo: member.repo,
                path: member.path,
                server: member.server,
              },
              setting,
              stepIndices: [],
              startVersion: change.beforeVersion,
              endVersion: change.afterVersion,
            };
          }
          active.stepIndices.push(stepIndex);
          active.endVersion = change.afterVersion;
          continue;
        }

        if (active !== null) {
          finish(endReason(change), stepIndex);
        }
      }
      finish("sequence-ended", null);
    }
  }

  const sortedEpisodes = episodes.sort((left, right) => {
    const memberOrder =
      left.rowKey < right.rowKey ? -1 : left.rowKey > right.rowKey ? 1 : 0;
    return (
      memberOrder ||
      left.setting.localeCompare(right.setting) ||
      left.stepIndices[0]! - right.stepIndices[0]!
    );
  });
  const uniqueMembers = new Set(
    sortedEpisodes.map((episode) => episode.rowKey),
  );
  return Object.freeze({
    operation: history.operation,
    scope: history.scope,
    scopeId: history.scopeId,
    episodes: Object.freeze(sortedEpisodes),
    summary: Object.freeze({
      episodeCount: sortedEpisodes.length,
      memberCount: uniqueMembers.size,
      anyRequiresQuestion: sortedEpisodes.some(
        (episode) => episode.nextStep === "requires-question",
      ),
      anyLostEvidence: sortedEpisodes.some(
        (episode) => episode.nextStep === "lost-evidence",
      ),
      anyMemberRemoved: sortedEpisodes.some(
        (episode) => episode.nextStep === "member-removed",
      ),
      anyUncertainty: sortedEpisodes.some(
        (episode) => episode.nextStep === "uncertain",
      ),
    }),
  });
}
