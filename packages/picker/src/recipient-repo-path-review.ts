/**
 * Read-only detail view for repository access problems in a recipient
 * availability review. Groups affected skills by exact repository while
 * keeping every folder path, commit, and access distinction (reported denial
 * vs unknown access) intact. Uses only the supplied Availability result and
 * never requests access, reads files, or loads items.
 */

import type {
  Availability,
  LoadableItem,
  UnavailableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type RepoAccessReason = "repo-no-access" | "repo-not-checked";

export type RepoAccessStatus = "no-access" | "not-checked" | "mixed";

export type RecipientRepoSkillDetail<T extends LoadableItem = LoadableItem> = {
  readonly item: T;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly reason: RepoAccessReason;
  readonly accessLabel: string;
  readonly message: string;
};

export type RecipientAffectedRepository<T extends LoadableItem = LoadableItem> =
  {
    readonly repo: string;
    readonly accessStatus: RepoAccessStatus;
    readonly accessSummary: string;
    readonly deniedCount: number;
    readonly unknownCount: number;
    readonly commits: readonly string[];
    readonly skills: readonly RecipientRepoSkillDetail<T>[];
  };

export type RecipientRepoPathReview<T extends LoadableItem = LoadableItem> = {
  readonly repositories: readonly RecipientAffectedRepository<T>[];
  readonly otherUnavailable: readonly UnavailableItem<T>[];
  readonly available: readonly T[];
  readonly choices: readonly Availability<T>["choices"][number][];
  readonly summary: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function repoAccessLabel(reason: RepoAccessReason): string {
  return reason === "repo-no-access"
    ? "Repository access denied (reported)"
    : "Repository access unknown (could not be checked)";
}

function otherReasonLabel(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository access denied (reported)";
    case "repo-not-checked":
      return "Repository access unknown (could not be checked)";
    case "server-without-address":
      return "Local server not present and has no address";
    case "server-presence-not-checked":
      return "Local server presence could not be checked";
  }
}

function choiceLabel(choice: Availability<LoadableItem>["choices"][number]) {
  switch (choice) {
    case "load-all":
      return "Load all items";
    case "load-rest":
      return "Load remaining items";
    case "cancel":
      return "Cancel import";
  }
}

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function isRepoAccessReason(
  reason: UnavailableReason,
): reason is RepoAccessReason {
  return reason === "repo-no-access" || reason === "repo-not-checked";
}

function describeRepoAccessStatus(
  deniedCount: number,
  unknownCount: number,
): { status: RepoAccessStatus; summary: string } {
  if (deniedCount > 0 && unknownCount > 0) {
    return {
      status: "mixed",
      summary: `Mixed access (${countWord(deniedCount, "reported denial", "reported denials")}, ${countWord(unknownCount, "unknown", "unknown")})`,
    };
  }
  if (deniedCount > 0) {
    return {
      status: "no-access",
      summary: "Reported access denial",
    };
  }
  return {
    status: "not-checked",
    summary: "Access unknown (could not be checked)",
  };
}

function buildSummary<T extends LoadableItem>(
  repositories: readonly RecipientAffectedRepository<T>[],
  otherUnavailable: readonly UnavailableItem<T>[],
  available: readonly T[],
  choices: readonly Availability<T>["choices"][number][],
): string {
  const parts: string[] = [];

  if (repositories.length === 0) {
    parts.push("No repository access issues");
  } else {
    let denied = 0;
    let unknown = 0;
    for (const repo of repositories) {
      denied += repo.deniedCount;
      unknown += repo.unknownCount;
    }
    const totalSkills = denied + unknown;
    const breakdown: string[] = [];
    if (denied > 0) {
      breakdown.push(`${denied} reported denial`);
    }
    if (unknown > 0) {
      breakdown.push(`${unknown} unknown`);
    }
    parts.push(
      `${countWord(repositories.length, "repository", "repositories")} affected (${countWord(totalSkills, "skill", "skills")}: ${breakdown.join(", ")})`,
    );
  }

  if (otherUnavailable.length > 0) {
    parts.push(
      `${countWord(otherUnavailable.length, "other unavailable item", "other unavailable items")}`,
    );
  }

  parts.push(
    `${countWord(available.length, "item", "items")} remain available`,
  );
  parts.push(`choices: ${choices.map(choiceLabel).join(", ")}`);
  return `${parts.join("; ")}.`;
}

/**
 * Build a read-only repository and path detail breakdown from an existing
 * Availability result. Does not mutate the input, request access, or load
 * any items.
 */
export function buildRecipientRepoPathReview<T extends LoadableItem>(
  availability: Availability<T>,
): RecipientRepoPathReview<T> {
  const repoBuckets = new Map<
    string,
    {
      repo: string;
      deniedCount: number;
      unknownCount: number;
      commits: string[];
      commitSet: Set<string>;
      skills: RecipientRepoSkillDetail<T>[];
    }
  >();
  const otherUnavailable: UnavailableItem<T>[] = [];

  for (const entry of availability.unavailable) {
    if (entry.item.kind === "skill" && isRepoAccessReason(entry.reason)) {
      let bucket = repoBuckets.get(entry.item.repo);
      if (bucket === undefined) {
        bucket = {
          repo: entry.item.repo,
          deniedCount: 0,
          unknownCount: 0,
          commits: [],
          commitSet: new Set<string>(),
          skills: [],
        };
        repoBuckets.set(entry.item.repo, bucket);
      }

      if (entry.reason === "repo-no-access") {
        bucket.deniedCount += 1;
      } else {
        bucket.unknownCount += 1;
      }

      if (!bucket.commitSet.has(entry.item.commit)) {
        bucket.commitSet.add(entry.item.commit);
        bucket.commits.push(entry.item.commit);
      }

      bucket.skills.push({
        item: entry.item,
        name: entry.item.name,
        repo: entry.item.repo,
        path: entry.item.path,
        commit: entry.item.commit,
        reason: entry.reason,
        accessLabel: repoAccessLabel(entry.reason),
        message: entry.message,
      });
      continue;
    }

    otherUnavailable.push({
      item: entry.item,
      label: entry.label,
      tools: [...entry.tools],
      reason: entry.reason,
      message: entry.message,
    });
  }

  const repositories: RecipientAffectedRepository<T>[] = [];
  for (const bucket of repoBuckets.values()) {
    const status = describeRepoAccessStatus(
      bucket.deniedCount,
      bucket.unknownCount,
    );
    repositories.push({
      repo: bucket.repo,
      accessStatus: status.status,
      accessSummary: status.summary,
      deniedCount: bucket.deniedCount,
      unknownCount: bucket.unknownCount,
      commits: [...bucket.commits],
      skills: [...bucket.skills],
    });
  }

  const available = [...availability.available];
  const choices = [...availability.choices];

  return {
    repositories,
    otherUnavailable,
    available,
    choices,
    summary: buildSummary(repositories, otherUnavailable, available, choices),
  };
}

function renderAffectedRepo<T extends LoadableItem>(
  repo: RecipientAffectedRepository<T>,
): ViewNode {
  const commitSummary =
    repo.commits.length === 1
      ? `1 commit referenced`
      : `${repo.commits.length} commits referenced`;

  return el(
    "section",
    {},
    el("h3", {}, cleanText(repo.repo)),
    el(
      "p",
      {},
      `${repo.accessSummary} — ${countWord(repo.skills.length, "skill", "skills")}, ${commitSummary}.`,
    ),
    el(
      "ul",
      {},
      ...repo.skills.map((skill) =>
        el(
          "li",
          {},
          el("strong", {}, cleanText(skill.name)),
          el(
            "dl",
            {},
            el("dt", {}, "Access"),
            el("dd", {}, skill.accessLabel),
            el("dt", {}, "Folder"),
            el("dd", {}, el("code", {}, cleanText(skill.path))),
            el("dt", {}, "Commit"),
            el("dd", {}, el("code", {}, cleanText(skill.commit))),
            el("dt", {}, "Explanation"),
            el("dd", {}, cleanText(skill.message)),
          ),
        ),
      ),
    ),
  );
}

function renderOtherUnavailable<T extends LoadableItem>(
  entry: UnavailableItem<T>,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Reason"),
    el("dd", {}, otherReasonLabel(entry.reason)),
    el("dt", {}, "Explanation"),
    el("dd", {}, cleanText(entry.message)),
  ];
  if (entry.tools.length > 0) {
    details.push(
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        el(
          "ul",
          {},
          ...entry.tools.map((tool) => el("li", {}, cleanText(tool))),
        ),
      ),
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, cleanText(entry.label)),
    el("dl", {}, ...details),
  );
}

function renderAvailableItem(item: LoadableItem): ViewNode {
  if (item.kind === "skill") {
    return el(
      "li",
      {},
      el("strong", {}, cleanText(item.name)),
      el(
        "dl",
        {},
        el("dt", {}, "Kind"),
        el("dd", {}, "skill"),
        el("dt", {}, "Repository"),
        el("dd", {}, cleanText(item.repo)),
        el("dt", {}, "Folder"),
        el("dd", {}, el("code", {}, cleanText(item.path))),
        el("dt", {}, "Commit"),
        el("dd", {}, el("code", {}, cleanText(item.commit))),
      ),
    );
  }

  const source =
    item.package !== undefined
      ? cleanText(item.package)
      : item.url !== undefined
        ? cleanText(item.url)
        : "Local server";

  return el(
    "li",
    {},
    el("strong", {}, cleanText(item.server)),
    el(
      "dl",
      {},
      el("dt", {}, "Kind"),
      el("dd", {}, "tool"),
      el("dt", {}, "Source"),
      el("dd", {}, source),
      el("dt", {}, "Tools"),
      el(
        "dd",
        {},
        item.tools.length === 0
          ? "None listed."
          : el(
              "ul",
              {},
              ...item.tools.map((tool) => el("li", {}, cleanText(tool.name))),
            ),
      ),
    ),
  );
}

/**
 * Render a read-only PickerView showing each affected repository with the
 * exact folder and commit for every affected skill, distinguishing unknown
 * access from reported denial, while preserving unrelated unavailable items,
 * remaining items, and the existing choices. Emits no forms or load actions.
 */
export function recipientRepoPathReviewView<T extends LoadableItem>(
  availability: Availability<T>,
): PickerView {
  const review = buildRecipientRepoPathReview(availability);
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only detail view from the supplied availability result. No access is requested and no items are loaded.",
    ),
  ];

  if (review.repositories.length === 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Affected repositories (0)"),
        el("p", {}, "No repository access issues remain."),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, `Affected repositories (${review.repositories.length})`),
        ...review.repositories.map(renderAffectedRepo),
      ),
    );
  }

  if (review.otherUnavailable.length > 0) {
    body.push(
      el(
        "section",
        {},
        el(
          "h2",
          {},
          `Other unavailable items (${review.otherUnavailable.length})`,
        ),
        el("ul", {}, ...review.otherUnavailable.map(renderOtherUnavailable)),
      ),
    );
  }

  if (review.available.length === 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Items that remain (0)"),
        el("p", {}, "No items remain available to load."),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, `Items that remain (${review.available.length})`),
        el("ul", {}, ...review.available.map(renderAvailableItem)),
      ),
    );
  }

  body.push(
    el(
      "section",
      {},
      el("h2", {}, "Available choices"),
      el(
        "ul",
        {},
        ...review.choices.map((choice) => el("li", {}, choiceLabel(choice))),
      ),
    ),
  );

  return {
    title: "Repository access details",
    body,
    announcement: review.summary,
  };
}
