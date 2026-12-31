/**
 * Offline review of what remains after a recipient excludes unavailable items.
 *
 * Uses checkAvailability and chooseItems as the sole authority for which items
 * are excluded, which choices are offered, and whether a remainder may be
 * proposed. Leaves the original input unchanged and performs no setup,
 * download, or approval.
 */

import type { BeltItem, SkillItem, ToolServerItem } from "./belt-reader.ts";
import {
  checkAvailability,
  chooseItems,
  type Availability,
  type RecipientFacts,
  type UnavailableItem,
  type UnavailableReason,
} from "./unavailable-items.ts";

export type RecipientChoice = Availability<BeltItem>["choices"][number];

export type RemainderReviewStatus =
  "proposed" | "cancelled" | "needs-choice" | "empty";

export type RemainingToolEntry = {
  readonly name: string;
  readonly fingerprint: string;
};

export type RemainingSkillProvenance = {
  readonly kind: "skill";
  readonly itemIndex: number;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly foundOn?: readonly string[];
};

export type RemainingToolServerProvenance = {
  readonly kind: "tool";
  readonly itemIndex: number;
  readonly server: string;
  readonly package?: string;
  readonly url?: string;
  readonly source: "addressed-pending-review" | "local-present";
  readonly reviewNote: string;
  readonly tools: readonly RemainingToolEntry[];
};

export type RemainingItemProvenance =
  RemainingSkillProvenance | RemainingToolServerProvenance;

export type ExcludedItemRecord = {
  readonly itemIndex: number;
  readonly kind: BeltItem["kind"];
  readonly label: string;
  readonly reason: UnavailableReason;
  readonly message: string;
  readonly repo?: string;
  readonly path?: string;
  readonly commit?: string;
  readonly foundOn?: readonly string[];
  readonly server?: string;
  readonly tools: readonly RemainingToolEntry[];
};

export type RecipientRemainderReviewInput = {
  readonly items: readonly BeltItem[];
  readonly facts: RecipientFacts;
  readonly choice?: unknown;
};

export type RecipientRemainderProvenanceReview = {
  readonly status: RemainderReviewStatus;
  readonly proposedOnly: true;
  readonly setupPerformed: false;
  readonly downloadPerformed: false;
  readonly availability: Availability<BeltItem>;
  readonly choices: readonly RecipientChoice[];
  readonly choice: RecipientChoice | null;
  readonly proposedItems: readonly BeltItem[];
  readonly remaining: readonly RemainingItemProvenance[];
  readonly excluded: readonly ExcludedItemRecord[];
  readonly summary: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function cloneSkill(item: SkillItem): SkillItem {
  const cloned: SkillItem = {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) {
    cloned.found_on = [...item.found_on];
  }
  return cloned;
}

function cloneToolServer(item: ToolServerItem): ToolServerItem {
  const cloned: ToolServerItem = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
  if (item.package !== undefined) {
    cloned.package = item.package;
  }
  if (item.url !== undefined) {
    cloned.url = item.url;
  }
  return cloned;
}

function cloneItem(item: BeltItem): BeltItem {
  return item.kind === "skill" ? cloneSkill(item) : cloneToolServer(item);
}

function cloneToolEntries(item: ToolServerItem): RemainingToolEntry[] {
  return item.tools.map((tool) => ({
    name: tool.name,
    fingerprint: tool.fingerprint,
  }));
}

function buildIndexQueues(items: readonly BeltItem[]): Map<BeltItem, number[]> {
  const queues = new Map<BeltItem, number[]>();
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    const queue = queues.get(item);
    if (queue === undefined) {
      queues.set(item, [index]);
    } else {
      queue.push(index);
    }
  }
  return queues;
}

function takeNextIndex(
  queues: Map<BeltItem, number[]>,
  item: BeltItem,
): number {
  const queue = queues.get(item);
  if (queue === undefined || queue.length === 0) {
    throw new Error("Item index could not be matched to the supplied input");
  }
  return queue.shift()!;
}

function reasonHeading(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository access unavailable";
    case "repo-not-checked":
      return "Repository access unknown (could not be checked)";
    case "server-without-address":
      return "Local server absent and has no address";
    case "server-presence-not-checked":
      return "Local server presence unknown (could not be checked)";
  }
}

function choiceLabel(choice: RecipientChoice): string {
  switch (choice) {
    case "load-all":
      return "load-all";
    case "load-rest":
      return "load-rest";
    case "cancel":
      return "cancel";
  }
}

function formatFoundOn(foundOn: readonly string[] | undefined): string {
  if (foundOn === undefined || foundOn.length === 0) return "none";
  return foundOn.map(cleanText).join(", ");
}

function buildRemainingProvenance(
  item: BeltItem,
  itemIndex: number,
): RemainingItemProvenance {
  if (item.kind === "skill") {
    const provenance: RemainingSkillProvenance =
      item.found_on !== undefined
        ? {
            kind: "skill",
            itemIndex,
            name: item.name,
            repo: item.repo,
            path: item.path,
            commit: item.commit,
            foundOn: [...item.found_on],
          }
        : {
            kind: "skill",
            itemIndex,
            name: item.name,
            repo: item.repo,
            path: item.path,
            commit: item.commit,
          };
    return provenance;
  }

  const hasAddress = item.package !== undefined || item.url !== undefined;
  const base: RemainingToolServerProvenance = {
    kind: "tool",
    itemIndex,
    server: item.server,
    source: hasAddress ? "addressed-pending-review" : "local-present",
    reviewNote: hasAddress
      ? "Addressed server awaiting separate review and add step."
      : "Local server reported as present; no setup performed.",
    tools: cloneToolEntries(item),
  };

  if (item.package !== undefined && item.url !== undefined) {
    return { ...base, package: item.package, url: item.url };
  }
  if (item.package !== undefined) {
    return { ...base, package: item.package };
  }
  if (item.url !== undefined) {
    return { ...base, url: item.url };
  }
  return base;
}

function buildExcludedRecord(
  entry: UnavailableItem<BeltItem>,
  itemIndex: number,
): ExcludedItemRecord {
  if (entry.item.kind === "skill") {
    const base: ExcludedItemRecord = {
      itemIndex,
      kind: "skill",
      label: entry.label,
      reason: entry.reason,
      message: entry.message,
      repo: entry.item.repo,
      path: entry.item.path,
      commit: entry.item.commit,
      tools: [],
    };
    if (entry.item.found_on !== undefined) {
      return { ...base, foundOn: [...entry.item.found_on] };
    }
    return base;
  }

  return {
    itemIndex,
    kind: "tool",
    label: entry.label,
    reason: entry.reason,
    message: entry.message,
    server: entry.item.server,
    tools: cloneToolEntries(entry.item),
  };
}

function formatRemainingLine(entry: RemainingItemProvenance): string {
  if (entry.kind === "skill") {
    return `- skill ${cleanText(entry.name)} (repo: ${cleanText(entry.repo)}, folder: ${cleanText(entry.path)}, commit: ${cleanText(entry.commit)}, found_on: ${formatFoundOn(entry.foundOn)})`;
  }

  const addressParts: string[] = [];
  if (entry.package !== undefined) {
    addressParts.push(`package: ${cleanText(entry.package)}`);
  }
  if (entry.url !== undefined) {
    addressParts.push(`url: ${cleanText(entry.url)}`);
  }
  const sourceText =
    addressParts.length > 0
      ? `${addressParts.join(", ")} — awaiting separate review`
      : "local server present";
  const toolText =
    entry.tools.length === 0
      ? "none"
      : entry.tools
          .map(
            (tool) =>
              `${cleanText(tool.name)} (${cleanText(tool.fingerprint)})`,
          )
          .join(", ");
  return `- tool server ${cleanText(entry.server)} (${sourceText}; tools: ${toolText})`;
}

function formatExcludedLine(entry: ExcludedItemRecord): string {
  const heading = reasonHeading(entry.reason);
  if (entry.kind === "skill") {
    return `- skill ${cleanText(entry.label)} — ${heading} (repo: ${cleanText(entry.repo ?? "")}, folder: ${cleanText(entry.path ?? "")}, commit: ${cleanText(entry.commit ?? "")}, found_on: ${formatFoundOn(entry.foundOn)})`;
  }

  const toolText =
    entry.tools.length === 0
      ? "none"
      : entry.tools
          .map(
            (tool) =>
              `${cleanText(tool.name)} (${cleanText(tool.fingerprint)})`,
          )
          .join(", ");
  return `- tool server ${cleanText(entry.server ?? entry.label)} — ${heading} (tools: ${toolText})`;
}

function buildSummary(
  status: RemainderReviewStatus,
  remaining: readonly RemainingItemProvenance[],
  excluded: readonly ExcludedItemRecord[],
  choices: readonly RecipientChoice[],
): string {
  const lines: string[] = [];

  if (status === "cancelled") {
    lines.push("Status: Cancelled. No load proposed.");
  } else if (status === "empty") {
    lines.push("Status: Empty remainder. No load proposed.");
  } else if (status === "needs-choice") {
    lines.push(
      `Status: Choice required (${choices.map(choiceLabel).join(", ")}). No load proposed.`,
    );
  } else {
    lines.push(
      `Status: Proposed remainder (${remaining.length} ${remaining.length === 1 ? "item" : "items"}). No setup, download, or approval performed.`,
    );
  }

  if (status === "proposed" && remaining.length > 0) {
    lines.push("Remaining items:");
    for (const entry of remaining) {
      lines.push(formatRemainingLine(entry));
    }
  } else {
    lines.push("Remaining items: none.");
  }

  if (excluded.length > 0) {
    lines.push("Excluded items:");
    for (const entry of excluded) {
      lines.push(formatExcludedLine(entry));
    }
  } else {
    lines.push("Excluded items: none.");
  }

  lines.push(`Offered choices: ${choices.map(choiceLabel).join(", ")}.`);
  return lines.join("\n");
}

/**
 * Review the remainder of an imported item list after applying recipient
 * availability checks and choice selection without mutating the input or
 * performing any setup, download, or approval.
 */
export function reviewRecipientRemainderProvenance(
  input: RecipientRemainderReviewInput,
): RecipientRemainderProvenanceReview {
  if (input === null || typeof input !== "object") {
    throw new TypeError("input must be an object");
  }
  if (!Array.isArray(input.items)) {
    throw new TypeError("input.items must be an array");
  }
  if (input.facts === null || typeof input.facts !== "object") {
    throw new TypeError("input.facts must be an object");
  }

  const availability = checkAvailability(input.items, input.facts);
  const decision = chooseItems(availability, input.choice);

  const indexQueues = buildIndexQueues(input.items);
  const excluded: ExcludedItemRecord[] = [];
  for (const entry of availability.unavailable) {
    const itemIndex = takeNextIndex(indexQueues, entry.item);
    excluded.push(buildExcludedRecord(entry, itemIndex));
  }

  const choices = [...availability.choices];

  if (decision.status === "cancelled") {
    return {
      status: "cancelled",
      proposedOnly: true,
      setupPerformed: false,
      downloadPerformed: false,
      availability,
      choices,
      choice: "cancel",
      proposedItems: [],
      remaining: [],
      excluded,
      summary: buildSummary("cancelled", [], excluded, choices),
    };
  }

  if (decision.status === "needs-choice") {
    return {
      status: "needs-choice",
      proposedOnly: true,
      setupPerformed: false,
      downloadPerformed: false,
      availability,
      choices,
      choice: null,
      proposedItems: [],
      remaining: [],
      excluded,
      summary: buildSummary("needs-choice", [], excluded, choices),
    };
  }

  const chosenChoice = input.choice as RecipientChoice;
  if (decision.items.length === 0) {
    return {
      status: "empty",
      proposedOnly: true,
      setupPerformed: false,
      downloadPerformed: false,
      availability,
      choices,
      choice: chosenChoice,
      proposedItems: [],
      remaining: [],
      excluded,
      summary: buildSummary("empty", [], excluded, choices),
    };
  }

  const remaining: RemainingItemProvenance[] = [];
  const proposedItems: BeltItem[] = [];
  for (const item of decision.items) {
    const itemIndex = takeNextIndex(indexQueues, item);
    remaining.push(buildRemainingProvenance(item, itemIndex));
    proposedItems.push(cloneItem(item));
  }

  return {
    status: "proposed",
    proposedOnly: true,
    setupPerformed: false,
    downloadPerformed: false,
    availability,
    choices,
    choice: chosenChoice,
    proposedItems,
    remaining,
    excluded,
    summary: buildSummary("proposed", remaining, excluded, choices),
  };
}
