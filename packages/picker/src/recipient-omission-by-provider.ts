/**
 * Read-only breakdown of available and unavailable belt items by supplied
 * provider facts (for skills) and by server (for tools), rendered alongside
 * the existing recipient availability review without altering choice handling
 * or invoking loads.
 */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  Availability,
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";

export const UNKNOWN_PROVIDER_LABEL = "No provider fact";

export type RecipientSkillIdentity = {
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type RecipientProviderIdentity = {
  readonly id: string;
  readonly displayName: string;
};

export type RecipientSkillProviderFact = {
  readonly skill: RecipientSkillIdentity;
  readonly provider: RecipientProviderIdentity | null;
};

export type RecipientProviderSkillOmission = {
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly reason: UnavailableReason;
  readonly reasonLabel: string;
  readonly message: string;
};

export type RecipientSkillProviderGroup = {
  readonly providerId: string | null;
  readonly displayName: string;
  readonly label: string;
  readonly availableCount: number;
  readonly unavailableCount: number;
  readonly omissions: readonly RecipientProviderSkillOmission[];
};

export type RecipientServerToolOmission = {
  readonly server: string;
  readonly toolName: string | null;
  readonly reason: UnavailableReason;
  readonly reasonLabel: string;
  readonly message: string;
};

export type RecipientToolServerGroup = {
  readonly server: string;
  readonly availableCount: number;
  readonly unavailableCount: number;
  readonly availableServerCount: number;
  readonly unavailableServerCount: number;
  readonly omissions: readonly RecipientServerToolOmission[];
};

export type RecipientOmissionByProviderSummary = {
  readonly skillProviders: readonly RecipientSkillProviderGroup[];
  readonly toolServers: readonly RecipientToolServerGroup[];
  readonly availableCount: number;
  readonly unavailableCount: number;
  readonly availableSkillCount: number;
  readonly unavailableSkillCount: number;
  readonly availableToolCount: number;
  readonly unavailableToolCount: number;
  readonly availableServerCount: number;
  readonly unavailableServerCount: number;
  readonly affectedSkillProviderCount: number;
  readonly affectedToolServerCount: number;
  readonly nothingCanLoad: boolean;
  readonly allAvailable: boolean;
  readonly choices: Availability<LoadableItem>["choices"];
};

type ResolvedProvider = {
  readonly id: string | null;
  readonly displayName: string;
};

type MutableSkillProviderGroup = {
  readonly providerId: string | null;
  displayName: string;
  displayNameConflict: boolean;
  availableCount: number;
  unavailableCount: number;
  readonly omissions: RecipientProviderSkillOmission[];
};

type MutableToolServerGroup = {
  readonly server: string;
  availableCount: number;
  unavailableCount: number;
  availableServerCount: number;
  unavailableServerCount: number;
  readonly omissions: RecipientServerToolOmission[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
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

function skillIdentityKey(skill: RecipientSkillIdentity): string {
  return JSON.stringify([skill.name, skill.repo, skill.path, skill.commit]);
}

function normalizeProvider(
  provider: RecipientProviderIdentity | null | undefined,
): ResolvedProvider | null {
  if (provider === null || provider === undefined) {
    return null;
  }
  const id = cleanText(provider.id).trim();
  if (id.length === 0) {
    return null;
  }
  const cleanedDisplayName = cleanText(provider.displayName).trim();
  return {
    id,
    displayName: cleanedDisplayName.length > 0 ? cleanedDisplayName : id,
  };
}

function indexProviderFacts(
  facts: readonly RecipientSkillProviderFact[],
): Map<string, ResolvedProvider | null> {
  const index = new Map<string, ResolvedProvider | null>();
  for (const fact of facts) {
    const key = skillIdentityKey(fact.skill);
    const resolved = normalizeProvider(fact.provider);
    if (!index.has(key)) {
      index.set(key, resolved);
      continue;
    }
    const existing = index.get(key) ?? null;
    if (existing === null && resolved === null) {
      continue;
    }
    if (
      existing !== null &&
      resolved !== null &&
      existing.id === resolved.id &&
      existing.displayName === resolved.displayName
    ) {
      continue;
    }
    // Conflicting provider facts for the same exact skill identity stay unknown.
    index.set(key, null);
  }
  return index;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function buildProviderLabels(
  groups: readonly MutableSkillProviderGroup[],
): Map<string | null, string> {
  const displayNameCounts = new Map<string, number>();
  for (const group of groups) {
    if (group.providerId === null) continue;
    if (group.displayName === UNKNOWN_PROVIDER_LABEL) {
      displayNameCounts.set(
        group.displayName,
        (displayNameCounts.get(group.displayName) ?? 0) + 1,
      );
      continue;
    }
    const current = displayNameCounts.get(group.displayName) ?? 0;
    displayNameCounts.set(group.displayName, current + 1);
  }

  const labels = new Map<string | null, string>();
  for (const group of groups) {
    if (group.providerId === null) {
      labels.set(null, UNKNOWN_PROVIDER_LABEL);
      continue;
    }
    const count = displayNameCounts.get(group.displayName) ?? 0;
    labels.set(
      group.providerId,
      count > 1
        ? `${group.displayName} (${group.providerId})`
        : group.displayName === UNKNOWN_PROVIDER_LABEL
          ? `${group.displayName} (${group.providerId})`
          : group.displayName,
    );
  }
  return labels;
}

/**
 * Summarize a RecipientChoiceReview by supplied provider facts (tied to exact
 * skill identities) and separately by tool server. Never infers access from
 * provider names or invokes loads.
 */
export function summarizeRecipientOmissionsByProvider<
  T extends LoadableItem = BeltItem,
>(
  review: RecipientChoiceReview<T>,
  providerFacts: readonly RecipientSkillProviderFact[] = [],
): RecipientOmissionByProviderSummary {
  const factIndex = indexProviderFacts(providerFacts);
  const providerGroups = new Map<string, MutableSkillProviderGroup>();
  let unknownProviderGroup: MutableSkillProviderGroup | undefined;
  const serverGroups = new Map<string, MutableToolServerGroup>();

  let availableSkillCount = 0;
  let unavailableSkillCount = 0;
  let availableToolCount = 0;
  let unavailableToolCount = 0;
  let availableServerCount = 0;
  let unavailableServerCount = 0;

  function getProviderGroup(
    resolved: ResolvedProvider | null,
  ): MutableSkillProviderGroup {
    if (resolved === null || resolved.id === null) {
      if (unknownProviderGroup === undefined) {
        unknownProviderGroup = {
          providerId: null,
          displayName: UNKNOWN_PROVIDER_LABEL,
          displayNameConflict: false,
          availableCount: 0,
          unavailableCount: 0,
          omissions: [],
        };
      }
      return unknownProviderGroup;
    }

    const key = resolved.id;
    let group = providerGroups.get(key);
    if (group === undefined) {
      group = {
        providerId: resolved.id,
        displayName: resolved.displayName,
        displayNameConflict: false,
        availableCount: 0,
        unavailableCount: 0,
        omissions: [],
      };
      providerGroups.set(key, group);
    } else if (group.displayName !== resolved.displayName) {
      // A provider ID with inconsistent names has no stable display name.
      // Use its ID so the heading is independent of item availability/order.
      group.displayNameConflict = true;
      group.displayName = resolved.id;
    }
    return group;
  }

  function getServerGroup(server: string): MutableToolServerGroup {
    let group = serverGroups.get(server);
    if (group === undefined) {
      group = {
        server,
        availableCount: 0,
        unavailableCount: 0,
        availableServerCount: 0,
        unavailableServerCount: 0,
        omissions: [],
      };
      serverGroups.set(server, group);
    }
    return group;
  }

  for (const item of review.availability.available) {
    if (item.kind === "skill") {
      availableSkillCount += 1;
      const resolved = factIndex.get(skillIdentityKey(item)) ?? null;
      const group = getProviderGroup(resolved);
      group.availableCount += 1;
      continue;
    }

    availableServerCount += 1;
    availableToolCount += item.tools.length;
    const group = getServerGroup(item.server);
    group.availableServerCount += 1;
    group.availableCount += item.tools.length;
  }

  for (const entry of review.availability.unavailable) {
    const { item } = entry;
    if (item.kind === "skill") {
      unavailableSkillCount += 1;
      const resolved = factIndex.get(skillIdentityKey(item)) ?? null;
      const group = getProviderGroup(resolved);
      group.unavailableCount += 1;
      group.omissions.push(
        Object.freeze({
          name: cleanText(item.name),
          repo: cleanText(item.repo),
          path: cleanText(item.path),
          commit: cleanText(item.commit),
          reason: entry.reason,
          reasonLabel: reasonLabel(entry.reason),
          message: cleanText(entry.message),
        }),
      );
      continue;
    }

    unavailableServerCount += 1;
    const affectedTools =
      entry.tools.length > 0
        ? entry.tools
        : item.tools.map((tool) => tool.name);
    unavailableToolCount += affectedTools.length;
    const group = getServerGroup(item.server);
    group.unavailableServerCount += 1;
    group.unavailableCount += affectedTools.length;
    if (affectedTools.length === 0) {
      group.omissions.push(
        Object.freeze({
          server: cleanText(item.server),
          toolName: null,
          reason: entry.reason,
          reasonLabel: reasonLabel(entry.reason),
          message: cleanText(entry.message),
        }),
      );
    } else {
      for (const toolName of affectedTools) {
        group.omissions.push(
          Object.freeze({
            server: cleanText(item.server),
            toolName: cleanText(toolName),
            reason: entry.reason,
            reasonLabel: reasonLabel(entry.reason),
            message: cleanText(entry.message),
          }),
        );
      }
    }
  }

  const orderedProviders = [
    ...providerGroups.values(),
    ...(unknownProviderGroup === undefined ? [] : [unknownProviderGroup]),
  ].sort((left, right) => {
    if (left.providerId === null) return right.providerId === null ? 0 : 1;
    if (right.providerId === null) return -1;
    const nameOrder = compareCodeUnits(left.displayName, right.displayName);
    if (nameOrder !== 0) return nameOrder;
    return compareCodeUnits(left.providerId, right.providerId);
  });

  const providerLabels = buildProviderLabels(orderedProviders);

  const skillProviders: readonly RecipientSkillProviderGroup[] = Object.freeze(
    orderedProviders.map((group) => {
      const label =
        group.providerId === null
          ? UNKNOWN_PROVIDER_LABEL
          : group.displayNameConflict
            ? group.providerId
            : (providerLabels.get(group.providerId) ?? group.displayName);
      return Object.freeze({
        providerId: group.providerId,
        displayName: group.displayName,
        label,
        availableCount: group.availableCount,
        unavailableCount: group.unavailableCount,
        omissions: Object.freeze([...group.omissions]),
      });
    }),
  );

  const toolServers: readonly RecipientToolServerGroup[] = Object.freeze(
    [...serverGroups.values()]
      .sort((left, right) => compareCodeUnits(left.server, right.server))
      .map((group) =>
        Object.freeze({
          server: cleanText(group.server),
          availableCount: group.availableCount,
          unavailableCount: group.unavailableCount,
          availableServerCount: group.availableServerCount,
          unavailableServerCount: group.unavailableServerCount,
          omissions: Object.freeze([...group.omissions]),
        }),
      ),
  );

  const availableCount = review.availability.available.length;
  const unavailableCount = review.availability.unavailable.length;
  const affectedSkillProviderCount = skillProviders.filter(
    (group) => group.unavailableCount > 0,
  ).length;
  const affectedToolServerCount = toolServers.filter(
    (group) => group.unavailableServerCount > 0,
  ).length;

  return Object.freeze({
    skillProviders,
    toolServers,
    availableCount,
    unavailableCount,
    availableSkillCount,
    unavailableSkillCount,
    availableToolCount,
    unavailableToolCount,
    availableServerCount,
    unavailableServerCount,
    affectedSkillProviderCount,
    affectedToolServerCount,
    nothingCanLoad: availableCount === 0 && unavailableCount > 0,
    allAvailable: unavailableCount === 0,
    choices: Object.freeze([
      ...review.availability.choices,
    ]) as unknown as Availability<LoadableItem>["choices"],
  });
}

function renderSkillProviderGroup(
  group: RecipientSkillProviderGroup,
): ViewNode {
  const children: ViewNode[] = [
    el("h4", {}, group.label),
    el(
      "p",
      {},
      `${group.availableCount} available, ${group.unavailableCount} unavailable`,
    ),
  ];

  if (group.omissions.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...group.omissions.map((omission) =>
          el(
            "li",
            {},
            el("strong", {}, omission.name),
            ` — ${omission.reasonLabel} (${omission.message})`,
          ),
        ),
      ),
    );
  }

  return el("li", {}, ...children);
}

function renderToolServerGroup(group: RecipientToolServerGroup): ViewNode {
  const children: ViewNode[] = [
    el("h4", {}, group.server),
    el(
      "p",
      {},
      `${countLabel(group.availableCount, "tool", "tools")} available, ${countLabel(group.unavailableCount, "tool", "tools")} unavailable`,
    ),
  ];

  if (group.omissions.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...group.omissions.map((omission) =>
          el(
            "li",
            {},
            el("strong", {}, omission.toolName ?? omission.server),
            ` — ${omission.reasonLabel} (${omission.message})`,
          ),
        ),
      ),
    );
  }

  return el("li", {}, ...children);
}

/**
 * Render a passive read-only breakdown section showing counts and omissions by
 * provider (skills) and separately by server (tools).
 */
export function recipientOmissionByProviderSection<
  T extends LoadableItem = BeltItem,
>(
  review: RecipientChoiceReview<T>,
  providerFacts: readonly RecipientSkillProviderFact[] = [],
): ViewElement {
  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  const children: ViewNode[] = [el("h3", {}, "Breakdown by provider")];

  if (summary.nothingCanLoad) {
    children.push(
      el(
        "p",
        {},
        `Nothing can load from this belt. Affected: ${countLabel(summary.affectedSkillProviderCount, "skill provider", "skill providers")} and ${countLabel(summary.affectedToolServerCount, "tool server", "tool servers")}. Only cancelling is offered.`,
      ),
    );
  } else if (summary.allAvailable) {
    children.push(
      el(
        "p",
        {},
        "No items are omitted across the listed providers and tool servers.",
      ),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `Unavailable items affect ${countLabel(summary.affectedSkillProviderCount, "skill provider", "skill providers")} and ${countLabel(summary.affectedToolServerCount, "tool server", "tool servers")}. Provider names never grant access or trigger loads.`,
      ),
    );
  }

  if (summary.skillProviders.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, `Skill providers (${summary.skillProviders.length})`),
        el("ul", {}, ...summary.skillProviders.map(renderSkillProviderGroup)),
      ),
    );
  }

  if (summary.toolServers.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, `Tool servers (${summary.toolServers.length})`),
        el("ul", {}, ...summary.toolServers.map(renderToolServerGroup)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Render the existing recipient availability review alongside the read-only
 * provider and server breakdown, preserving original choice handling.
 */
export function recipientOmissionByProviderView<
  T extends LoadableItem = BeltItem,
>(
  review: RecipientChoiceReview<T>,
  providerFacts: readonly RecipientSkillProviderFact[] = [],
  options?: RecipientChoiceScreenOptions,
): PickerView {
  const base = recipientChoiceView(review, options);
  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  const section = recipientOmissionByProviderSection(review, providerFacts);

  const body = [...base.body];
  const insertAt = Math.max(
    0,
    body.length - review.availability.choices.length,
  );
  body.splice(insertAt, 0, section);

  const announcement = summary.nothingCanLoad
    ? `Nothing can load from ${cleanText(review.beltName)}. Affected: ${countLabel(summary.affectedSkillProviderCount, "skill provider", "skill providers")} and ${countLabel(summary.affectedToolServerCount, "tool server", "tool servers")}.`
    : base.announcement;

  return {
    title: base.title,
    body,
    announcement,
  };
}

/**
 * Delegate submitted choice handling to readRecipientChoice while keeping the
 * provider breakdown visible on any returned view.
 */
export function readRecipientOmissionByProviderChoice<
  T extends LoadableItem = BeltItem,
>(
  values: ActionValues,
  review: RecipientChoiceReview<T>,
  providerFacts: readonly RecipientSkillProviderFact[] = [],
  options?: RecipientChoiceScreenOptions,
): RecipientChoiceActionResult<T> {
  const result = readRecipientChoice(values, review, options);
  if (result.status === "continue") {
    return result;
  }
  return {
    ...result,
    view: recipientOmissionByProviderView(review, providerFacts, {
      ...options,
      notice: result.message,
    }),
  };
}
