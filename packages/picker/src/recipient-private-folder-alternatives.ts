/**
 * Explain what happens to a recipient's remainder when several unavailable
 * skills share a repository but only some folders become available on recheck.
 * Uses only existing availability results without testing access, assuming that
 * one successful folder implies access to siblings, loading items, looking up
 * accounts, or persisting state.
 */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  UnavailableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  type RecipientChoice,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";

export type RecipientAvailabilityStatus = "available" | "unavailable";

export type RecipientRemainderTransition =
  "returned" | "left-out" | "remained-available" | "remained-unavailable";

export type RecipientSkillFolderComparison<T extends LoadableItem = BeltItem> =
  {
    readonly kind: "skill";
    readonly key: string;
    readonly name: string;
    readonly repo: string;
    readonly path: string;
    readonly commit: string;
    readonly initialStatus: RecipientAvailabilityStatus;
    readonly latestStatus: RecipientAvailabilityStatus;
    readonly transition: RecipientRemainderTransition;
    readonly initialReason: UnavailableReason | null;
    readonly initialReasonLabel: string | null;
    readonly initialMessage: string | null;
    readonly latestReason: UnavailableReason | null;
    readonly latestReasonLabel: string | null;
    readonly latestMessage: string | null;
    readonly item: Extract<T, { kind: "skill" }>;
  };

export type RecipientServerToolSummary = {
  readonly name: string;
  readonly fingerprint: string;
};

export type RecipientServerComparison<T extends LoadableItem = BeltItem> = {
  readonly kind: "tool";
  readonly key: string;
  readonly server: string;
  readonly source: string;
  readonly tools: readonly RecipientServerToolSummary[];
  readonly initialStatus: RecipientAvailabilityStatus;
  readonly latestStatus: RecipientAvailabilityStatus;
  readonly transition: RecipientRemainderTransition;
  readonly initialReason: UnavailableReason | null;
  readonly initialReasonLabel: string | null;
  readonly initialMessage: string | null;
  readonly latestReason: UnavailableReason | null;
  readonly latestReasonLabel: string | null;
  readonly latestMessage: string | null;
  readonly item: Extract<T, { kind: "tool" }>;
};

export type RecipientRemainderRowComparison<T extends LoadableItem = BeltItem> =
  RecipientSkillFolderComparison<T> | RecipientServerComparison<T>;

export type RecipientPrivateRepoGroup<T extends LoadableItem = BeltItem> = {
  readonly repo: string;
  readonly folders: readonly RecipientSkillFolderComparison<T>[];
  readonly returning: readonly RecipientSkillFolderComparison<T>[];
  readonly leftOut: readonly RecipientSkillFolderComparison<T>[];
  readonly remainedAvailable: readonly RecipientSkillFolderComparison<T>[];
  readonly remainedUnavailable: readonly RecipientSkillFolderComparison<T>[];
  readonly partialRecovery: boolean;
  readonly siblingAccessNotImplied: boolean;
  readonly note: string;
};

export type RecipientPrivateFolderAlternatives<
  T extends LoadableItem = BeltItem,
> = {
  readonly beltName: string;
  readonly beltVersion: string;
  readonly initialReviewId: string;
  readonly latestReviewId: string;
  readonly initialRemainderCount: number;
  readonly latestRemainderCount: number;
  readonly netRemainderChange: number;
  readonly exchangedAtConstantCount: boolean;
  readonly emptyRemainder: boolean;
  readonly latestChoices: readonly RecipientChoice[];
  readonly returningRows: readonly RecipientRemainderRowComparison<T>[];
  readonly leftOutRows: readonly RecipientRemainderRowComparison<T>[];
  readonly repositoryGroups: readonly RecipientPrivateRepoGroup<T>[];
  readonly missingServers: readonly RecipientServerComparison<T>[];
  readonly servers: readonly RecipientServerComparison<T>[];
  readonly summary: string;
};

type IndexedSideEntry<T extends LoadableItem> =
  | {
      readonly status: "available";
      readonly item: T;
    }
  | {
      readonly status: "unavailable";
      readonly item: T;
      readonly entry: UnavailableItem<T>;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function reasonLabel(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository not accessible";
    case "repo-not-checked":
      return "Repository access could not be checked";
    case "server-without-address":
      return "Local server not present and has no address";
    case "server-presence-not-checked":
      return "Local server presence could not be checked";
  }
}

function serverSource(item: Extract<LoadableItem, { kind: "tool" }>): string {
  if (item.package !== undefined) return item.package;
  if (item.url !== undefined) return item.url;
  return "Local server";
}

/**
 * Exact item key preserving repo casing, folder path, commit, and skill name
 * for skills, and server address plus ordered tools and fingerprints for tools.
 */
function exactItemKey(item: LoadableItem): string {
  if (item.kind === "skill") {
    return JSON.stringify([
      "skill",
      item.name,
      item.repo,
      item.path,
      item.commit,
    ]);
  }
  return JSON.stringify([
    "tool",
    item.server,
    item.package ?? null,
    item.url ?? null,
    item.tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

function transitionFor(
  initialStatus: RecipientAvailabilityStatus,
  latestStatus: RecipientAvailabilityStatus,
): RecipientRemainderTransition {
  if (initialStatus === "unavailable" && latestStatus === "available") {
    return "returned";
  }
  if (initialStatus === "available" && latestStatus === "unavailable") {
    return "left-out";
  }
  if (initialStatus === "available" && latestStatus === "available") {
    return "remained-available";
  }
  return "remained-unavailable";
}

function indexReview<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  side: "initial" | "latest",
): Map<string, IndexedSideEntry<T>> {
  const index = new Map<string, IndexedSideEntry<T>>();
  const record = (item: T, value: IndexedSideEntry<T>): void => {
    const key = exactItemKey(item);
    if (index.has(key)) {
      throw new RangeError(
        `Duplicate item identity in ${side} availability review: ${key}`,
      );
    }
    index.set(key, value);
  };

  for (const item of review.availability.available) {
    record(item, { status: "available", item });
  }
  for (const entry of review.availability.unavailable) {
    record(entry.item, { status: "unavailable", item: entry.item, entry });
  }
  return index;
}

function buildRepoNote<T extends LoadableItem>(
  repo: string,
  returning: readonly RecipientSkillFolderComparison<T>[],
  leftOut: readonly RecipientSkillFolderComparison<T>[],
  remainedAvailable: readonly RecipientSkillFolderComparison<T>[],
  remainedUnavailable: readonly RecipientSkillFolderComparison<T>[],
): string {
  const parts: string[] = [];
  if (returning.length > 0) {
    parts.push(
      `Returned: ${returning.map((row) => `${row.path} (${row.commit})`).join(", ")}.`,
    );
  }
  if (leftOut.length > 0) {
    parts.push(
      `Left out: ${leftOut.map((row) => `${row.path} (${row.commit})`).join(", ")}.`,
    );
  }
  if (remainedUnavailable.length > 0) {
    parts.push(
      `Still unavailable: ${remainedUnavailable.map((row) => `${row.path} (${row.commit})`).join(", ")}.`,
    );
  }
  if (
    remainedAvailable.length > 0 &&
    returning.length === 0 &&
    leftOut.length === 0 &&
    remainedUnavailable.length === 0
  ) {
    parts.push(`All folders in ${repo} remained available.`);
  }
  const latestAvailableCount = returning.length + remainedAvailable.length;
  const latestUnavailableCount = leftOut.length + remainedUnavailable.length;
  if (latestAvailableCount > 0 && latestUnavailableCount > 0) {
    parts.push(
      `Access to one folder in ${repo} does not imply access to sibling folders in the same repository.`,
    );
  }
  return parts.join(" ");
}

function buildSummary(
  initialRemainderCount: number,
  latestRemainderCount: number,
  returningCount: number,
  leftOutCount: number,
  exchangedAtConstantCount: boolean,
  missingServerCount: number,
): string {
  const parts: string[] = [];
  if (latestRemainderCount === 0) {
    parts.push(
      `Latest remainder is empty (down from ${countWord(initialRemainderCount, "item", "items")}); only cancel is offered.`,
    );
  } else if (exchangedAtConstantCount) {
    parts.push(
      `Remainder stayed at a constant remainder count of ${countWord(latestRemainderCount, "item", "items")}, but ${countWord(returningCount, "previously omitted row", "previously omitted rows")} would now return and ${countWord(leftOutCount, "previously available row", "previously available rows")} would be left out.`,
    );
  } else {
    parts.push(
      `Remainder changed from ${countWord(initialRemainderCount, "item", "items")} to ${countWord(latestRemainderCount, "item", "items")}: ${countWord(returningCount, "previously omitted row", "previously omitted rows")} would now return and ${countWord(leftOutCount, "previously available row", "previously available rows")} would be left out.`,
    );
  }

  if (missingServerCount > 0) {
    parts.push(
      `${countWord(missingServerCount, "unrelated missing server remains", "unrelated missing servers remain")} visible.`,
    );
  }
  return parts.join(" ");
}

/**
 * Compare an initially proposed recipient remainder with the latest one using
 * existing availability results only. Groups skills by exact repo string,
 * preserves distinct folders and commits, warns when a folder succeeds while
 * siblings remain unavailable, and keeps unrelated missing servers visible.
 */
export function explainRecipientPrivateFolderAlternatives<
  T extends LoadableItem = BeltItem,
>(
  initial: RecipientChoiceReview<T>,
  latest: RecipientChoiceReview<T>,
): RecipientPrivateFolderAlternatives<T> {
  if (
    initial.beltName !== latest.beltName ||
    initial.beltVersion !== latest.beltVersion
  ) {
    throw new RangeError(
      "Cannot compare availability reviews from different belts.",
    );
  }

  const initialIndex = indexReview(initial, "initial");
  const latestIndex = indexReview(latest, "latest");

  if (initialIndex.size !== latestIndex.size) {
    throw new RangeError(
      "Cannot compare availability reviews with different item sets.",
    );
  }
  for (const key of initialIndex.keys()) {
    if (!latestIndex.has(key)) {
      throw new RangeError(
        `Cannot compare availability reviews with mismatched item identity: ${key}`,
      );
    }
  }

  const repoBuckets = new Map<string, RecipientSkillFolderComparison<T>[]>();
  const servers: RecipientServerComparison<T>[] = [];
  const returningRows: RecipientRemainderRowComparison<T>[] = [];
  const leftOutRows: RecipientRemainderRowComparison<T>[] = [];

  for (const [key, initEntry] of initialIndex) {
    const lateEntry = latestIndex.get(key)!;
    const transition = transitionFor(initEntry.status, lateEntry.status);
    const initialReason =
      initEntry.status === "unavailable" ? initEntry.entry.reason : null;
    const initialMessage =
      initEntry.status === "unavailable" ? initEntry.entry.message : null;
    const latestReason =
      lateEntry.status === "unavailable" ? lateEntry.entry.reason : null;
    const latestMessage =
      lateEntry.status === "unavailable" ? lateEntry.entry.message : null;

    if (initEntry.item.kind === "skill") {
      const skill = initEntry.item as Extract<T, { kind: "skill" }>;
      const row: RecipientSkillFolderComparison<T> = Object.freeze({
        kind: "skill",
        key,
        name: skill.name,
        repo: skill.repo,
        path: skill.path,
        commit: skill.commit,
        initialStatus: initEntry.status,
        latestStatus: lateEntry.status,
        transition,
        initialReason,
        initialReasonLabel:
          initialReason === null ? null : reasonLabel(initialReason),
        initialMessage,
        latestReason,
        latestReasonLabel:
          latestReason === null ? null : reasonLabel(latestReason),
        latestMessage,
        item: skill,
      });

      const bucket = repoBuckets.get(skill.repo);
      if (bucket === undefined) {
        repoBuckets.set(skill.repo, [row]);
      } else {
        bucket.push(row);
      }

      if (transition === "returned") returningRows.push(row);
      if (transition === "left-out") leftOutRows.push(row);
      continue;
    }

    const toolItem = initEntry.item as Extract<T, { kind: "tool" }>;
    const row: RecipientServerComparison<T> = Object.freeze({
      kind: "tool",
      key,
      server: toolItem.server,
      source: serverSource(toolItem),
      tools: Object.freeze(
        toolItem.tools.map((tool) =>
          Object.freeze({
            name: tool.name,
            fingerprint: tool.fingerprint,
          }),
        ),
      ),
      initialStatus: initEntry.status,
      latestStatus: lateEntry.status,
      transition,
      initialReason,
      initialReasonLabel:
        initialReason === null ? null : reasonLabel(initialReason),
      initialMessage,
      latestReason,
      latestReasonLabel:
        latestReason === null ? null : reasonLabel(latestReason),
      latestMessage,
      item: toolItem,
    });
    servers.push(row);

    if (transition === "returned") returningRows.push(row);
    if (transition === "left-out") leftOutRows.push(row);
  }

  const repositoryGroups: RecipientPrivateRepoGroup<T>[] = [];
  for (const [repo, folders] of repoBuckets) {
    const returning = folders.filter((row) => row.transition === "returned");
    const leftOut = folders.filter((row) => row.transition === "left-out");
    const remainedAvailable = folders.filter(
      (row) => row.transition === "remained-available",
    );
    const remainedUnavailable = folders.filter(
      (row) => row.transition === "remained-unavailable",
    );
    const latestAvailableCount = returning.length + remainedAvailable.length;
    const latestUnavailableCount = leftOut.length + remainedUnavailable.length;
    const siblingAccessNotImplied =
      latestAvailableCount > 0 && latestUnavailableCount > 0;
    const partialRecovery = returning.length > 0 && latestUnavailableCount > 0;

    repositoryGroups.push(
      Object.freeze({
        repo,
        folders: Object.freeze(folders),
        returning: Object.freeze(returning),
        leftOut: Object.freeze(leftOut),
        remainedAvailable: Object.freeze(remainedAvailable),
        remainedUnavailable: Object.freeze(remainedUnavailable),
        partialRecovery,
        siblingAccessNotImplied,
        note: buildRepoNote(
          repo,
          returning,
          leftOut,
          remainedAvailable,
          remainedUnavailable,
        ),
      }),
    );
  }

  const missingServers = servers.filter(
    (server) => server.latestStatus === "unavailable",
  );
  const initialRemainderCount = initial.availability.available.length;
  const latestRemainderCount = latest.availability.available.length;
  const netRemainderChange = latestRemainderCount - initialRemainderCount;
  const exchangedAtConstantCount =
    netRemainderChange === 0 &&
    (returningRows.length > 0 || leftOutRows.length > 0);
  const emptyRemainder = latestRemainderCount === 0;

  return Object.freeze({
    beltName: latest.beltName,
    beltVersion: latest.beltVersion,
    initialReviewId: initial.reviewId,
    latestReviewId: latest.reviewId,
    initialRemainderCount,
    latestRemainderCount,
    netRemainderChange,
    exchangedAtConstantCount,
    emptyRemainder,
    latestChoices: Object.freeze([...latest.availability.choices]),
    returningRows: Object.freeze(returningRows),
    leftOutRows: Object.freeze(leftOutRows),
    repositoryGroups: Object.freeze(repositoryGroups),
    missingServers: Object.freeze(missingServers),
    servers: Object.freeze(servers),
    summary: buildSummary(
      initialRemainderCount,
      latestRemainderCount,
      returningRows.length,
      leftOutRows.length,
      exchangedAtConstantCount,
      missingServers.length,
    ),
  });
}

function transitionLabel(transition: RecipientRemainderTransition): string {
  switch (transition) {
    case "returned":
      return "Previously omitted; would now return";
    case "left-out":
      return "Previously available; would be left out";
    case "remained-available":
      return "Remained available";
    case "remained-unavailable":
      return "Remained unavailable";
  }
}

function renderRowSummary<T extends LoadableItem>(
  row: RecipientRemainderRowComparison<T>,
): ViewNode {
  if (row.kind === "skill") {
    return el(
      "li",
      {},
      el("strong", {}, cleanText(row.name)),
      el(
        "dl",
        {},
        el("dt", {}, "Repository"),
        el("dd", {}, cleanText(row.repo)),
        el("dt", {}, "Path"),
        el("dd", {}, cleanText(row.path)),
        el("dt", {}, "Commit"),
        el("dd", {}, el("code", {}, cleanText(row.commit))),
        ...(row.initialReasonLabel !== null
          ? [
              el("dt", {}, "Previous reason"),
              el("dd", {}, row.initialReasonLabel),
            ]
          : []),
        ...(row.latestReasonLabel !== null
          ? [el("dt", {}, "Latest reason"), el("dd", {}, row.latestReasonLabel)]
          : []),
      ),
    );
  }

  return el(
    "li",
    {},
    el("strong", {}, cleanText(row.server)),
    el(
      "dl",
      {},
      el("dt", {}, "Source"),
      el("dd", {}, cleanText(row.source)),
      el("dt", {}, "Tools"),
      el(
        "dd",
        {},
        row.tools.length === 0
          ? "None listed."
          : el(
              "ul",
              {},
              ...row.tools.map((tool) => el("li", {}, cleanText(tool.name))),
            ),
      ),
      ...(row.latestReasonLabel !== null
        ? [el("dt", {}, "Latest reason"), el("dd", {}, row.latestReasonLabel)]
        : []),
    ),
  );
}

function renderRepoGroup<T extends LoadableItem>(
  group: RecipientPrivateRepoGroup<T>,
): ViewNode {
  return el(
    "section",
    {},
    el("h4", {}, cleanText(group.repo)),
    el("p", {}, cleanText(group.note)),
    el(
      "ul",
      {},
      ...group.folders.map((folder) =>
        el(
          "li",
          {},
          el("strong", {}, cleanText(folder.name)),
          el(
            "dl",
            {},
            el("dt", {}, "Path"),
            el("dd", {}, cleanText(folder.path)),
            el("dt", {}, "Commit"),
            el("dd", {}, el("code", {}, cleanText(folder.commit))),
            el("dt", {}, "Status"),
            el("dd", {}, transitionLabel(folder.transition)),
            ...(folder.latestReasonLabel !== null
              ? [el("dt", {}, "Reason"), el("dd", {}, folder.latestReasonLabel)]
              : folder.initialReasonLabel !== null
                ? [
                    el("dt", {}, "Previous reason"),
                    el("dd", {}, folder.initialReasonLabel),
                  ]
                : []),
          ),
        ),
      ),
    ),
  );
}

function renderMissingServer<T extends LoadableItem>(
  server: RecipientServerComparison<T>,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(server.server)),
    el(
      "dl",
      {},
      el("dt", {}, "Source"),
      el("dd", {}, cleanText(server.source)),
      el("dt", {}, "Status"),
      el("dd", {}, transitionLabel(server.transition)),
      ...(server.latestReasonLabel !== null
        ? [el("dt", {}, "Reason"), el("dd", {}, server.latestReasonLabel)]
        : []),
      ...(server.latestMessage !== null
        ? [
            el("dt", {}, "Explanation"),
            el("dd", {}, cleanText(server.latestMessage)),
          ]
        : []),
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        server.tools.length === 0
          ? "None listed."
          : el(
              "ul",
              {},
              ...server.tools.map((tool) => el("li", {}, cleanText(tool.name))),
            ),
      ),
    ),
  );
}

function renderExplanationSection<T extends LoadableItem>(
  explanation: RecipientPrivateFolderAlternatives<T>,
): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, "Remainder comparison by repository"),
    el("p", {}, cleanText(explanation.summary)),
    el(
      "p",
      {},
      "No access checks, loads, account lookups, or saved changes were performed. Continue or cancel explicitly using the latest choices below.",
    ),
  ];

  children.push(
    el(
      "section",
      {},
      el(
        "h4",
        {},
        `Previously omitted rows that would now return (${explanation.returningRows.length})`,
      ),
      explanation.returningRows.length === 0
        ? el("p", {}, "None.")
        : el("ul", {}, ...explanation.returningRows.map(renderRowSummary)),
    ),
    el(
      "section",
      {},
      el(
        "h4",
        {},
        `Previously available rows that would be left out (${explanation.leftOutRows.length})`,
      ),
      explanation.leftOutRows.length === 0
        ? el("p", {}, "None.")
        : el("ul", {}, ...explanation.leftOutRows.map(renderRowSummary)),
    ),
  );

  if (explanation.repositoryGroups.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, "Folders grouped by exact repository"),
        ...explanation.repositoryGroups.map(renderRepoGroup),
      ),
    );
  }

  if (explanation.missingServers.length > 0) {
    children.push(
      el(
        "section",
        {},
        el(
          "h4",
          {},
          `Unrelated missing servers (${explanation.missingServers.length})`,
        ),
        el("ul", {}, ...explanation.missingServers.map(renderMissingServer)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Render the latest recipient choice screen accompanied by the exact
 * repository-grouped remainder comparison. Never changes the latest offered
 * choices or binds forms to the initial review ID.
 */
export function recipientPrivateFolderAlternativesView<
  T extends LoadableItem = BeltItem,
>(
  initial: RecipientChoiceReview<T>,
  latest: RecipientChoiceReview<T>,
  options?: RecipientChoiceScreenOptions,
): PickerView {
  const explanation = explainRecipientPrivateFolderAlternatives(
    initial,
    latest,
  );
  const latestView = recipientChoiceView(latest, options);
  const section = renderExplanationSection(explanation);

  const announcement =
    latestView.announcement === null
      ? explanation.summary
      : `${explanation.summary} ${latestView.announcement}`;

  return {
    title: latestView.title,
    body: [section, ...latestView.body],
    announcement,
  };
}

/**
 * Resolve an explicit continue or cancel action strictly against the latest
 * availability review, keeping the repository-grouped comparison visible on
 * cancellation, refusal, or stale submissions. Never loads items or persists
 * state.
 */
export function readRecipientPrivateFolderAlternativeAction<
  T extends LoadableItem = BeltItem,
>(
  values: ActionValues,
  initial: RecipientChoiceReview<T>,
  latest: RecipientChoiceReview<T>,
  options?: RecipientChoiceScreenOptions,
): RecipientChoiceActionResult<T> {
  const result = readRecipientChoice(values, latest, options);
  if (result.status === "continue") {
    return result;
  }
  return {
    ...result,
    view: recipientPrivateFolderAlternativesView(initial, latest, {
      ...options,
      notice: result.message,
    }),
  };
}
