import type { ApprovalOperation } from "../../core/src/approval-decisions.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";

export type NoticeVersionChainObservation = {
  readonly operation: ApprovalOperation;
  /** Exact skill folder. Omit for tools, which use server and tool name. */
  readonly folder?: string;
  readonly notice: UpdateNotice;
};

export type NoticeVersionChainBreak = {
  readonly expectedVersion: string;
  readonly observedPreviousVersion: string;
};

export type NoticeVersionChainEntry = {
  readonly notice: UpdateNotice;
  readonly breakBefore: NoticeVersionChainBreak | null;
};

export type NoticeVersionChain = {
  readonly kind: UpdateNotice["kind"];
  readonly folder: string | null;
  readonly server: string | null;
  readonly name: string;
  readonly operation: ApprovalOperation;
  readonly entries: readonly NoticeVersionChainEntry[];
};

function identityKey(observation: NoticeVersionChainObservation): string {
  const { notice, operation } = observation;
  return notice.kind === "skill"
    ? JSON.stringify(["skill", observation.folder ?? "", operation])
    : JSON.stringify(["tool", notice.server ?? "", notice.name, operation]);
}

/** Group notices by exact item identity and operation, preserving observation order. */
export function reviewNoticeVersionChains(
  observations: readonly NoticeVersionChainObservation[],
): readonly NoticeVersionChain[] {
  const groups = new Map<
    string,
    {
      kind: UpdateNotice["kind"];
      folder: string | null;
      server: string | null;
      name: string;
      operation: ApprovalOperation;
      notices: UpdateNotice[];
    }
  >();

  for (const observation of observations) {
    const { notice, operation } = observation;
    const key = identityKey(observation);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        kind: notice.kind,
        folder: notice.kind === "skill" ? (observation.folder ?? "") : null,
        server: notice.kind === "tool" ? notice.server : null,
        name: notice.name,
        operation,
        notices: [],
      };
      groups.set(key, group);
    }
    group.notices.push(notice);
  }

  return Object.freeze(
    [...groups.values()].map((group) => {
      let previousCurrentVersion: string | null = null;
      const entries = group.notices.map((notice) => {
        const breakBefore =
          previousCurrentVersion !== null &&
          notice.previousVersion !== previousCurrentVersion
            ? Object.freeze({
                expectedVersion: previousCurrentVersion,
                observedPreviousVersion: notice.previousVersion,
              })
            : null;
        previousCurrentVersion = notice.currentVersion;
        return Object.freeze({ notice, breakBefore });
      });
      return Object.freeze({ ...group, entries: Object.freeze(entries) });
    }),
  );
}
