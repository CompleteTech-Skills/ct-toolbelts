import type { UpdateNotice } from "./update-notice.ts";

export type FormattedBatchUpdateNotice = UpdateNotice & {
  readonly previousLabel: string;
  readonly currentLabel: string;
};

const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const shortHexLength = 12;

function baseVersionLabel(value: string): string {
  if (fingerprintPattern.test(value)) {
    const hex = value.slice("sha256:".length);
    return `sha256:${hex.slice(0, shortHexLength)}`;
  }
  if (commitPattern.test(value)) {
    return value.slice(0, shortHexLength);
  }
  return value;
}

function buildVersionLabels(
  notices: readonly UpdateNotice[],
): ReadonlyMap<string, string> {
  const fullByBase = new Map<string, Set<string>>();

  for (const notice of notices) {
    for (const version of [notice.previousVersion, notice.currentVersion]) {
      const base = baseVersionLabel(version);
      let versions = fullByBase.get(base);
      if (versions === undefined) {
        versions = new Set<string>();
        fullByBase.set(base, versions);
      }
      versions.add(version);
    }
  }

  const labels = new Map<string, string>();
  for (const [base, versions] of fullByBase) {
    if (versions.size === 1) {
      const [onlyVersion] = versions;
      labels.set(onlyVersion, base);
    } else {
      for (const version of versions) {
        labels.set(version, version);
      }
    }
  }

  return labels;
}

function noticeDetail(notice: UpdateNotice): string {
  if (notice.changesUrl !== null) {
    return `Changes: ${notice.changesUrl}`;
  }
  if (notice.changedFields.length > 0) {
    return `Changed fields: ${notice.changedFields.join(", ")}.`;
  }
  return "No comparison is available.";
}

/**
 * Format a batch of supplied UpdateNotice values so distinct full version
 * identifiers never share an abbreviated label across rows. Equal full
 * identifiers continue to share the same label, and colliding abbreviated
 * labels expand to their full identifiers.
 */
export function formatUpdateNoticeBatch(
  notices: readonly UpdateNotice[],
): readonly FormattedBatchUpdateNotice[] {
  if (notices.length === 0) return Object.freeze([]);

  const labels = buildVersionLabels(notices);

  return Object.freeze(
    notices.map((notice) => {
      const previousLabel =
        labels.get(notice.previousVersion) ?? notice.previousVersion;
      const currentLabel =
        labels.get(notice.currentVersion) ?? notice.currentVersion;
      const changedFields = Object.freeze([...notice.changedFields]);
      const subject =
        notice.server === null
          ? notice.name
          : `${notice.name} on server ${notice.server}`;
      const text = `${subject} changed from ${previousLabel} to ${currentLabel}. ${noticeDetail(notice)}`;

      return Object.freeze({
        kind: notice.kind,
        name: notice.name,
        server: notice.server,
        previousVersion: notice.previousVersion,
        currentVersion: notice.currentVersion,
        changesUrl: notice.changesUrl,
        changedFields,
        text,
        previousLabel,
        currentLabel,
      });
    }),
  );
}
