import {
  buildDistinctComparisonTargets,
  type IndividualReviewNotice,
  type NoticeReviewRow,
} from "./notice-distinct-comparison-targets.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

type CommitParts = {
  readonly prefix: string;
  readonly previousMiddle: string;
  readonly currentMiddle: string;
  readonly suffix: string;
};

export type CompactVersionEntry = {
  readonly notice: IndividualReviewNotice;
  /** Display only. The notice retains the complete identifiers and destination. */
  readonly parts: CommitParts | null;
};

export type NoticeCompactVersionReading = {
  readonly entries: readonly CompactVersionEntry[];
  readonly section: ViewElement | null;
  readonly text: string;
};

function splitCommits(previous: string, current: string): CommitParts {
  const limit = Math.min(previous.length, current.length);
  let prefixLength = 0;
  while (
    prefixLength < limit &&
    previous[prefixLength] === current[prefixLength]
  )
    prefixLength++;

  // A repeated run can match at both ends. Give the prefix first claim.
  let suffixLength = 0;
  while (
    suffixLength < limit - prefixLength &&
    previous.at(-1 - suffixLength) === current.at(-1 - suffixLength)
  )
    suffixLength++;

  return {
    prefix: previous.slice(0, prefixLength),
    previousMiddle: previous.slice(
      prefixLength,
      previous.length - suffixLength,
    ),
    currentMiddle: current.slice(prefixLength, current.length - suffixLength),
    suffix: previous.slice(previous.length - suffixLength),
  };
}

function heading(notice: IndividualReviewNotice): string {
  if (notice.kind === "tool") {
    return notice.server === null
      ? `Tool ${notice.name}`
      : `Tool ${notice.name} on server ${notice.server}`;
  }
  return notice.folder === null
    ? `Skill ${notice.name}`
    : `Skill ${notice.name} (${notice.folder}) in ${notice.repository}`;
}

function renderEntry({ notice, parts }: CompactVersionEntry) {
  const title = heading(notice);
  const lines = [title];
  const details: ViewNode[] = [];
  const { previousVersion, changesUrl, changedFields } = notice;
  // Without a binding, the current value comes straight from the review row.
  const currentVersion = notice.currentVersion.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    " ",
  );

  if (parts !== null) {
    const change = `[${parts.previousMiddle || "empty"} → ${parts.currentMiddle || "empty"}]`;
    lines.push(parts.prefix + change + parts.suffix);
    details.push(
      el("code", {}, parts.prefix, el("strong", {}, change), parts.suffix),
      " ",
    );
  }

  const kind = notice.kind === "skill" ? "commit" : "fingerprint";
  const versions: ViewNode[] = [];
  if (previousVersion !== null) {
    lines.push(`Previous ${kind}: ${previousVersion}`);
    versions.push(`Previous ${kind}: `, el("code", {}, previousVersion), " ");
  }
  lines.push(`Current ${kind}: ${currentVersion}`);
  versions.push(`Current ${kind}: `, el("code", {}, currentVersion));

  if (changesUrl !== null) {
    lines.push(`Compare versions: ${changesUrl}`);
    details.push(
      el(
        "a",
        {
          href: changesUrl,
          "aria-label": `Compare versions for ${title} from ${previousVersion} to ${currentVersion}`,
        },
        "Compare versions",
      ),
    );
  } else {
    const status =
      changedFields.length > 0
        ? `Changed fields: ${changedFields.join(", ")}`
        : "Comparison unavailable.";
    lines.push(status);
    details.push(status);
  }

  return {
    row: el(
      "li",
      {},
      el("h3", {}, title),
      ...details,
      el("br", {}),
      el("small", {}, ...versions),
    ),
    text: lines.join("\n"),
  };
}

/** Preserve each bound warning in review order, even when folders share a comparison. */
export function buildNoticeCompactVersionReading(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
): NoticeCompactVersionReading {
  const { notices } = buildDistinctComparisonTargets(rows, binding);
  const entries = notices.map((notice) => ({
    notice,
    parts:
      notice.kind === "skill" && notice.previousVersion !== null
        ? splitCommits(notice.previousVersion, notice.currentVersion)
        : null,
  }));
  if (entries.length === 0) return { entries, section: null, text: "" };

  const rendered = entries.map(renderEntry);
  return {
    entries,
    section: el(
      "section",
      {},
      el("h2", {}, "Update notices"),
      ...(entries.some((entry) => entry.parts !== null)
        ? [
            el(
              "p",
              {},
              "Read each change as [previous → current]. The rest of the commit ID is shared.",
            ),
          ]
        : []),
      el("ol", {}, ...rendered.map((entry) => entry.row)),
    ),
    text: rendered.map((entry) => entry.text).join("\n\n"),
  };
}
