/** Reconcile a stale BeltUpdateOffer against a refreshed offer for the same library entry. */

import type { Belt, BeltItem } from "../../core/src/belt-reader.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  type BeltUpdateLibrary,
  type BeltUpdateOffer,
  type BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const UPDATE_OFFER_REFRESH_ACTION = "update-offer-refresh-answer";

export type ReconcileUpdateOffersOptions = {
  /** Latest library entry version when no fresh offer exists (no remaining gains). */
  latestVersion?: string;
  /** Latest belt used to verify gains and conflicts when no fresh offer remains. */
  latestBelt?: Belt;
  /** Conflicts detected against the latest entry when no fresh offer exists. */
  conflicts?: readonly string[];
};

export type OfferReconciliation = {
  entryId: string;
  entryName: string;
  previousBaseVersion: string;
  previousProposedVersion: string;
  newBaseVersion: string | null;
  newProposedVersion: string | null;
  alreadyIncorporated: string[];
  stillOutstanding: string[];
  newConflicts: string[];
  resolvedConflicts: string[];
  newlyProposedGains: string[];
  hasRemainingGains: boolean;
};

export type RefreshReconciliationViewState = {
  typedName?: string;
  message?: string;
};

export type RefreshReconciliationSubmission = {
  result: BeltUpdateResult;
  view: PickerView;
  reconciliation: OfferReconciliation;
  /** Kept as plain editable text; never carries forward a submit choice. */
  typedName: string;
};

function one(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function skillIdentity(item: Extract<BeltItem, { kind: "skill" }>): string {
  return JSON.stringify(["skill", item.repo, item.path]);
}

function gainedItemForLabel(
  offer: BeltUpdateOffer,
  label: string,
): BeltItem | undefined {
  if (label.includes("/")) {
    const [server, ...nameParts] = label.split("/");
    const name = nameParts.join("/");
    if (!server || !name) return undefined;
    const item = offer.items.find(
      (candidate) =>
        candidate.kind === "tool" &&
        candidate.server === server &&
        candidate.tools.some((tool) => tool.name === name),
    );
    return item;
  }
  // mergeBeltItems appends gained items after the existing items. Names are
  // labels only; the last same-named skill is the item represented by a gain.
  return [...offer.items]
    .reverse()
    .find((item) => item.kind === "skill" && item.name === label);
}

function legacySkillGains(offer: BeltUpdateOffer): {
  items: BeltItem[];
  ambiguousLabels: string[];
} {
  const parsed = readBelt(
    offer.entry.text,
    offer.entry.origin === "imported" ? "portable" : "local",
  );
  const baseIdentities = new Set(
    parsed.ok
      ? parsed.belt.items
          .filter(
            (item): item is Extract<BeltItem, { kind: "skill" }> =>
              item.kind === "skill",
          )
          .map(skillIdentity)
      : [],
  );
  const items: BeltItem[] = [];
  const ambiguousLabels: string[] = [];
  for (const label of unique(offer.gained)) {
    if (label.includes("/")) {
      const item = gainedItemForLabel(offer, label);
      if (item) items.push(item);
      continue;
    }
    const candidates = offer.items.filter(
      (item) =>
        item.kind === "skill" &&
        item.name === label &&
        !baseIdentities.has(skillIdentity(item)),
    );
    if (candidates.length === 1) {
      items.push(candidates[0]!);
    } else {
      ambiguousLabels.push(`${label} (ambiguous legacy gain identity)`);
    }
  }
  return { items, ambiguousLabels };
}

function gainedLabel(item: BeltItem): string {
  return item.kind === "skill"
    ? item.name
    : item.tools.map((tool) => `${item.server}/${tool.name}`).join(", ");
}

function skillForIdentity(
  items: readonly BeltItem[],
  identity: string,
): Extract<BeltItem, { kind: "skill" }> | undefined {
  return items.find(
    (item): item is Extract<BeltItem, { kind: "skill" }> =>
      item.kind === "skill" && skillIdentity(item) === identity,
  );
}

function matchesFreshGain(
  rejectedItem: BeltItem | undefined,
  label: string,
  freshItems: readonly BeltItem[],
  freshLabels: readonly string[],
): boolean {
  if (rejectedItem?.kind === "skill") {
    return freshItems.some(
      (item) =>
        item.kind === "skill" &&
        skillIdentity(item) === skillIdentity(rejectedItem) &&
        item.commit === rejectedItem.commit,
    );
  }
  if (rejectedItem?.kind === "tool") {
    const [server, ...nameParts] = label.split("/");
    const name = nameParts.join("/");
    const rejectedTool = rejectedItem.tools.find((tool) => tool.name === name);
    if (!server || !name || !rejectedTool) return false;
    return freshItems.some(
      (item) =>
        item.kind === "tool" &&
        item.server === server &&
        item.tools.some(
          (tool) =>
            tool.name === name && tool.fingerprint === rejectedTool.fingerprint,
        ),
    );
  }
  return freshLabels.includes(label);
}

function changedGainDetail(
  rejectedItem: BeltItem | undefined,
  label: string,
  fresh: BeltUpdateOffer,
): string | null {
  if (rejectedItem?.kind === "skill") {
    const changed = skillForIdentity(fresh.items, skillIdentity(rejectedItem));
    if (!changed || changed.commit === rejectedItem.commit) return null;
    return changed.name !== rejectedItem.name
      ? `${label} (conflicts with ${changed.name})`
      : `${label} (commit ${rejectedItem.commit} → ${changed.commit})`;
  }
  if (rejectedItem?.kind === "tool") {
    const [, ...nameParts] = label.split("/");
    const name = nameParts.join("/");
    const rejectedTool = rejectedItem.tools.find((tool) => tool.name === name);
    const changed = fresh.items.find(
      (item) =>
        item.kind === "tool" &&
        item.server === rejectedItem.server &&
        item.tools.some(
          (tool) =>
            tool.name === name &&
            tool.fingerprint !== rejectedTool?.fingerprint,
        ),
    );
    const freshTool =
      changed?.kind === "tool"
        ? changed.tools.find((tool) => tool.name === name)
        : undefined;
    return rejectedTool && freshTool
      ? `${label} (fingerprint ${rejectedTool.fingerprint} → ${freshTool.fingerprint})`
      : null;
  }
  return null;
}

function hasChangedIdentityConflict(
  rejectedItem: BeltItem | undefined,
  label: string,
  fresh: BeltUpdateOffer,
): boolean {
  if (rejectedItem?.kind === "skill") {
    return fresh.items.some(
      (item) =>
        item.kind === "skill" &&
        skillIdentity(item) === skillIdentity(rejectedItem) &&
        item.commit !== rejectedItem.commit,
    );
  }
  if (rejectedItem?.kind === "tool") {
    const [server, ...nameParts] = label.split("/");
    const name = nameParts.join("/");
    const rejectedTool = rejectedItem.tools.find((tool) => tool.name === name);
    if (!server || !name || !rejectedTool) return false;
    return fresh.items.some(
      (item) =>
        item.kind === "tool" &&
        item.server === server &&
        item.tools.some(
          (tool) =>
            tool.name === name && tool.fingerprint !== rejectedTool.fingerprint,
        ),
    );
  }
  return false;
}

function problemText(problem: unknown): string {
  if (typeof problem === "string") return problem;
  if (problem && typeof problem === "object") {
    const record = problem as Record<string, unknown>;
    const message = typeof record.message === "string" ? record.message : "";
    const fix = typeof record.fix === "string" ? record.fix : "";
    return [message, fix].filter(Boolean).join(" ");
  }
  return String(problem);
}

function messageFor(result: BeltUpdateResult): string {
  if (result.status === "updated") {
    return `Belt updated to version ${result.entry.version}.`;
  }
  if (result.status === "saved") {
    return `Belt saved as "${result.entry.name}".`;
  }
  if (result.status === "changed") {
    return "The original belt changed again during review. Request a fresh update offer before retrying.";
  }
  if (result.status === "name-taken") {
    return "That belt name is already taken.";
  }
  if (result.status === "invalid") {
    return (
      result.problems.map(problemText).join(" ") ||
      "The belt could not be saved."
    );
  }
  return "Nothing was saved.";
}

function assertSameEntry(
  rejected: BeltUpdateOffer,
  fresh: BeltUpdateOffer,
): void {
  if (
    fresh.entry.id !== rejected.entry.id ||
    fresh.entry.name !== rejected.entry.name ||
    fresh.entry.origin !== rejected.entry.origin
  ) {
    throw new Error(
      "Fresh update offer does not match the rejected library entry.",
    );
  }
}

/**
 * Compare a rejected BeltUpdateOffer against a fresh offer (or null when no gains remain)
 * for the same library entry.
 */
export function reconcileUpdateOffers(
  rejected: BeltUpdateOffer,
  fresh: BeltUpdateOffer | null,
  options: ReconcileUpdateOffersOptions = {},
): OfferReconciliation {
  if (fresh !== null) {
    assertSameEntry(rejected, fresh);
  }

  const rejectedGained = unique(rejected.gained);
  const rejectedConflicts = unique(rejected.conflicts);
  const rejectedGainedSet = new Set(rejectedGained);
  const rejectedConflictSet = new Set(rejectedConflicts);

  const freshGained = fresh ? unique(fresh.gained) : [];
  const freshLegacyGains =
    fresh && !fresh.gainedItems
      ? legacySkillGains(fresh)
      : { items: fresh?.gainedItems ?? [], ambiguousLabels: [] };
  const legacyGains = rejected.gainedItems
    ? { items: rejected.gainedItems, ambiguousLabels: [] }
    : legacySkillGains(rejected);
  const rejectedGainedItems = legacyGains.items;

  // A source can drop a tool even when other gains keep the offer open.
  // Recheck only tools absent from the proposal, so a new proposed fingerprint
  // is never mistaken for one already stored in the belt.
  const latestItems = fresh?.items ?? options.latestBelt?.items;
  const gainsToCheck = fresh
    ? rejectedGainedItems.filter(
        (item) =>
          item.kind === "tool" && !freshGained.includes(gainedLabel(item)),
      )
    : rejectedGainedItems;
  const latestMerge =
    latestItems && gainsToCheck.length > 0
      ? mergeBeltItems(
          latestItems,
          gainsToCheck.map((item): BeltItem => {
            if (item.kind !== "tool") return item;
            const server = rejected.items.find(
              (candidate) =>
                candidate.kind === "tool" && candidate.server === item.server,
            );
            // Restore the server origin without rechecking its base tools.
            return server?.kind === "tool"
              ? { ...server, tools: item.tools }
              : item;
          }),
        )
      : null;
  const freshConflicts = unique([
    ...(fresh?.conflicts ?? []),
    ...(latestMerge?.conflicts ?? []),
    ...(fresh ? [] : (options.conflicts ?? [])),
    ...legacyGains.ambiguousLabels,
    ...freshLegacyGains.ambiguousLabels,
  ]);
  const freshConflictSet = new Set(freshConflicts);

  const alreadyIncorporated: string[] = [];
  const stillOutstanding: string[] = unique([
    ...legacyGains.ambiguousLabels,
    ...freshLegacyGains.ambiguousLabels,
  ]);

  const duplicateSkillNames = new Set(
    rejectedGainedItems
      .filter(
        (item): item is Extract<BeltItem, { kind: "skill" }> =>
          item.kind === "skill",
      )
      .filter((item, index, all) =>
        all.some(
          (other, otherIndex) =>
            otherIndex !== index && other.name === item.name,
        ),
      )
      .map((item) => item.name),
  );
  for (const rejectedItem of rejectedGainedItems) {
    const baseLabel = gainedLabel(rejectedItem);
    const label =
      rejectedItem.kind === "skill" && duplicateSkillNames.has(baseLabel)
        ? `${baseLabel} (${rejectedItem.repo}/${rejectedItem.path})`
        : baseLabel;
    if (
      fresh &&
      matchesFreshGain(rejectedItem, label, freshLegacyGains.items, freshGained)
    ) {
      stillOutstanding.push(label);
    } else if (
      fresh &&
      rejectedItem?.kind === "skill" &&
      skillForIdentity(fresh.items, skillIdentity(rejectedItem))?.commit ===
        rejectedItem.commit
    ) {
      alreadyIncorporated.push(label);
    } else if (rejectedItem.kind === "tool" && !freshGained.includes(label)) {
      if (freshConflictSet.has(label)) continue;
      // The merge adds missing tools and flags origin or fingerprint changes.
      // Only an exact server, name and fingerprint match leaves it unchanged.
      if (!latestMerge || latestMerge.gained.includes(label)) {
        stillOutstanding.push(label);
      } else {
        alreadyIncorporated.push(label);
      }
    } else if (fresh && changedGainDetail(rejectedItem, label, fresh)) {
      stillOutstanding.push(
        changedGainDetail(rejectedItem, label, fresh) ?? label,
      );
    } else if (
      fresh &&
      rejectedItem?.kind === "skill" &&
      freshGained.includes(label)
    ) {
      const freshItem = gainedItemForLabel(fresh, label);
      stillOutstanding.push(
        freshItem?.kind === "skill" &&
          skillIdentity(freshItem) !== skillIdentity(rejectedItem)
          ? freshItem.name === label
            ? `${label} (conflicts with a different skill identity)`
            : `${label} (conflicts with ${freshItem.name})`
          : label,
      );
    } else if (
      fresh &&
      rejectedItem?.kind === "skill" &&
      (freshConflictSet.has(label) ||
        hasChangedIdentityConflict(rejectedItem, label, fresh))
    ) {
      const conflict = freshConflicts.find((candidate) => candidate === label);
      stillOutstanding.push(
        conflict && conflict !== label
          ? `${label} (conflicts with ${conflict})`
          : `${label} (conflict)`,
      );
    } else if (!fresh && rejectedItem?.kind === "skill" && options.latestBelt) {
      const latest = skillForIdentity(
        options.latestBelt.items,
        skillIdentity(rejectedItem),
      );
      if (latest?.commit === rejectedItem.commit) {
        alreadyIncorporated.push(label);
      } else if (latest) {
        stillOutstanding.push(`${label} (conflict)`);
      } else {
        stillOutstanding.push(label);
      }
    } else if (!freshConflictSet.has(label)) {
      stillOutstanding.push(label);
    }
  }

  const newConflicts = freshConflicts.filter(
    (label) => !rejectedConflictSet.has(label),
  );
  const resolvedConflicts = rejectedConflicts.filter(
    (label) => !freshConflictSet.has(label),
  );
  const newlyProposedGains = freshGained.filter(
    (label) => !rejectedGainedSet.has(label),
  );

  return {
    entryId: rejected.entry.id,
    entryName: rejected.entry.name,
    previousBaseVersion: rejected.entry.version,
    previousProposedVersion: rejected.nextVersion,
    newBaseVersion: fresh
      ? fresh.entry.version
      : (options.latestVersion ?? null),
    newProposedVersion: fresh ? fresh.nextVersion : null,
    alreadyIncorporated,
    stillOutstanding,
    newConflicts,
    resolvedConflicts,
    newlyProposedGains,
    hasRemainingGains: fresh !== null && freshGained.length > 0,
  };
}

function labelList(labels: readonly string[], emptyText: string): ViewNode {
  if (labels.length === 0) {
    return el("p", {}, emptyText);
  }
  return el("ul", {}, ...labels.map((label) => el("li", {}, label)));
}

/**
 * Render the reconciliation between a rejected update offer and its fresh replacement.
 * Any typed save-as-new name is kept as editable text without carrying forward a submit choice.
 */
export function updateOfferRefreshView(
  reconciliation: OfferReconciliation,
  fresh: BeltUpdateOffer | null,
  state: RefreshReconciliationViewState = {},
): PickerView {
  const typedName = state.typedName ?? "";
  const children: ViewNode[] = [el("h2", {}, "Original belt changed")];

  if (state.message !== undefined && state.message.length > 0) {
    children.push(el("p", { class: "error", role: "status" }, state.message));
  }

  const versionItems: ViewNode[] = [
    el("dt", {}, "Original belt"),
    el("dd", {}, reconciliation.entryName),
    el("dt", {}, "Previous base version"),
    el("dd", {}, reconciliation.previousBaseVersion),
    el("dt", {}, "Previous proposed version"),
    el("dd", {}, reconciliation.previousProposedVersion),
    el("dt", {}, "New base version"),
    el("dd", {}, reconciliation.newBaseVersion ?? "Unknown"),
    el("dt", {}, "New proposed version"),
    el(
      "dd",
      {},
      reconciliation.newProposedVersion ??
        (reconciliation.stillOutstanding.length > 0 ||
        reconciliation.newConflicts.length > 0
          ? "No refreshed update available"
          : "No update needed (no remaining gains)"),
    ),
  ];

  children.push(
    el("dl", {}, ...versionItems),
    el(
      "section",
      {},
      el("h3", {}, "Already incorporated"),
      labelList(
        reconciliation.alreadyIncorporated,
        "None of the previously proposed gains were incorporated by the other change.",
      ),
    ),
    el(
      "section",
      {},
      el("h3", {}, "Still outstanding"),
      labelList(
        reconciliation.stillOutstanding,
        "No previously proposed gains remain outstanding.",
      ),
    ),
    el(
      "section",
      {},
      el("h3", {}, "New conflicts"),
      labelList(reconciliation.newConflicts, "None."),
    ),
  );

  if (reconciliation.newlyProposedGains.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, "Newly proposed gains"),
        labelList(reconciliation.newlyProposedGains, "None."),
      ),
    );
  }

  if (reconciliation.resolvedConflicts.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, "Resolved conflicts"),
        labelList(reconciliation.resolvedConflicts, "None."),
      ),
    );
  }

  children.push(
    el(
      "label",
      {},
      "New belt name",
      el("input", {
        type: "text",
        name: "name",
        value: typedName,
        maxlength: "64",
      }),
    ),
  );

  const canApplyFresh =
    fresh !== null &&
    reconciliation.hasRemainingGains &&
    fresh.choices.includes("update");
  const canSaveAsNew = fresh !== null && fresh.choices.includes("save-as-new");

  if (canSaveAsNew) {
    children.push(
      el(
        "button",
        { type: "submit", name: "choice", value: "save-as-new" },
        "Save as new",
      ),
    );
  }

  children.push(
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "update",
        formnovalidate: true,
        ...(canApplyFresh ? {} : { disabled: true }),
      },
      "Update belt",
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "not-now",
        formnovalidate: true,
      },
      "Not now",
    ),
  );

  return {
    title: "Review refreshed belt update",
    body: [actionForm(UPDATE_OFFER_REFRESH_ACTION, {}, ...children)],
    announcement: state.message ?? null,
  };
}

/**
 * Handle an explicit user action submitted from the refreshed update review view.
 * Refuses stale actions, missing choices, or update attempts when no fresh offer remains.
 */
export async function submitRefreshedUpdateOffer(o: {
  rejected: BeltUpdateOffer;
  fresh: BeltUpdateOffer | null;
  latestBelt?: Belt;
  values: ActionValues;
  library: BeltUpdateLibrary;
  options?: ReconcileUpdateOffersOptions;
}): Promise<RefreshReconciliationSubmission> {
  const reconciliation = reconcileUpdateOffers(o.rejected, o.fresh, {
    ...o.options,
    ...(o.latestBelt ? { latestBelt: o.latestBelt } : {}),
  });
  const enteredName = one(o.values, "name") ?? "";
  const action = one(o.values, "action");
  const choice = one(o.values, "choice");

  if (action !== UPDATE_OFFER_REFRESH_ACTION) {
    const result: BeltUpdateResult = { status: "not-saved" };
    return {
      result,
      reconciliation,
      typedName: enteredName,
      view: updateOfferRefreshView(reconciliation, o.fresh, {
        typedName: enteredName,
        message: "Review the refreshed update before choosing an action.",
      }),
    };
  }

  if (choice === "not-now") {
    const result: BeltUpdateResult = { status: "not-saved" };
    return {
      result,
      reconciliation,
      typedName: enteredName,
      view: updateOfferRefreshView(reconciliation, o.fresh, {
        typedName: enteredName,
        message: messageFor(result),
      }),
    };
  }

  if (o.fresh === null || o.latestBelt === undefined) {
    const result: BeltUpdateResult = { status: "not-saved" };
    return {
      result,
      reconciliation,
      typedName: enteredName,
      view: updateOfferRefreshView(reconciliation, o.fresh, {
        typedName: enteredName,
        message: "No remaining gains to save. Nothing was saved.",
      }),
    };
  }

  if (choice === "update" && reconciliation.hasRemainingGains) {
    const result = await answerBeltUpdate({
      offer: o.fresh,
      belt: o.latestBelt,
      answer: { choice: "update" },
      library: o.library,
    });
    const nextTypedName = result.status === "updated" ? "" : enteredName;
    return {
      result,
      reconciliation,
      typedName: nextTypedName,
      view: updateOfferRefreshView(reconciliation, o.fresh, {
        typedName: nextTypedName,
        message: messageFor(result),
      }),
    };
  }

  if (choice === "save-as-new") {
    const result = await answerBeltUpdate({
      offer: o.fresh,
      belt: o.latestBelt,
      answer: { choice: "save-as-new", name: enteredName },
      library: o.library,
    });
    const nextTypedName = result.status === "saved" ? "" : enteredName;
    return {
      result,
      reconciliation,
      typedName: nextTypedName,
      view: updateOfferRefreshView(reconciliation, o.fresh, {
        typedName: nextTypedName,
        message: messageFor(result),
      }),
    };
  }

  const result: BeltUpdateResult = { status: "not-saved" };
  return {
    result,
    reconciliation,
    typedName: enteredName,
    view: updateOfferRefreshView(reconciliation, o.fresh, {
      typedName: enteredName,
      message: messageFor(result),
    }),
  };
}
