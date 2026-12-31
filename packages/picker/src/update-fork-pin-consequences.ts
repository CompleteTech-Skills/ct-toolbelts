/**
 * Read-only explanation of how saved pins behave when choosing between
 * updating a belt in place and saving a copy under a new name.
 * Uses existing BeltUpdateOffer, BeltUpdateResult, PinAgent, and SavedPin
 * types without modifying either store.
 */

import type {
  BeltUpdateOffer,
  BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type UpdateForkPinScope = {
  readonly agent: PinAgent;
  readonly project: string | null;
  readonly label: string;
};

export type UpdateForkPinConsequencesOptions = {
  readonly proposedName?: string;
  readonly existingNames?: readonly string[];
  readonly existingEntries?: readonly Pick<LibraryEntry, "id" | "name">[];
  readonly result?: BeltUpdateResult;
};

export type UpdateChoicePinImpact = {
  readonly choice: "update";
  readonly name: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly versionChanges: true;
  readonly affectedPins: readonly UpdateForkPinScope[];
  readonly summary: string;
};

export type SaveAsNewChoicePinImpact = {
  readonly choice: "save-as-new";
  readonly originalName: string;
  readonly originalVersion: string;
  readonly proposedName: string | null;
  readonly newVersion: "1.0.0";
  readonly nameInUse: boolean;
  readonly nameMatchesOriginal: boolean;
  readonly nameTakenByResult: boolean;
  readonly nameMatchesExistingLibrary: boolean;
  readonly originalPinsRemain: readonly UpdateForkPinScope[];
  readonly existingProposedNamePins: readonly UpdateForkPinScope[];
  readonly inheritsPins: false;
  readonly summary: string;
};

export type UpdateForkPinConsequences = {
  readonly readOnly: true;
  readonly originalName: string;
  readonly originalVersion: string;
  readonly nextVersion: string;
  readonly isPinned: boolean;
  readonly originalPins: readonly UpdateForkPinScope[];
  readonly update: UpdateChoicePinImpact;
  readonly saveAsNew: SaveAsNewChoicePinImpact;
  readonly sessionReloadNote: string;
  readonly resultNote: string | null;
};

const GLOBAL_SCOPE_LABEL = "Global (all projects)";
const SESSION_RELOAD_NOTE =
  "Running sessions do not reload automatically after either choice.";

function normalizeProjectKey(project: string | null): string {
  if (project === null) return "";
  return process.platform === "win32" ? project.toLowerCase() : project;
}

function scopeLabel(project: string | null): string {
  return project === null ? GLOBAL_SCOPE_LABEL : project;
}

function compareScopes(a: UpdateForkPinScope, b: UpdateForkPinScope): number {
  if (a.agent !== b.agent) {
    return a.agent < b.agent ? -1 : 1;
  }
  if (a.project === null && b.project !== null) return -1;
  if (a.project !== null && b.project === null) return 1;
  const aKey = normalizeProjectKey(a.project);
  const bKey = normalizeProjectKey(b.project);
  if (aKey !== bKey) {
    return aKey < bKey ? -1 : 1;
  }
  return 0;
}

function pinsForBelt(
  savedPins: readonly SavedPin[],
  beltKeys: readonly string[],
): readonly UpdateForkPinScope[] {
  const keys = new Set(beltKeys);
  const seen = new Set<string>();
  const scopes: UpdateForkPinScope[] = [];

  for (const pin of savedPins) {
    if (!keys.has(pin.belt)) continue;
    const key = `${pin.agent}\0${pin.project === null ? "global" : "project"}\0${normalizeProjectKey(pin.project)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    scopes.push({
      agent: pin.agent,
      project: pin.project,
      label: scopeLabel(pin.project),
    });
  }

  scopes.sort(compareScopes);
  return scopes;
}

function formatResultNote(
  offer: BeltUpdateOffer,
  result: BeltUpdateResult | undefined,
): string | null {
  if (result === undefined) return null;
  if (result.status === "updated") {
    return `Result: Updated "${result.entry.name}" to version ${result.entry.version}. Existing saved pins still refer to "${result.entry.name}", and running sessions do not reload automatically.`;
  }
  if (result.status === "saved") {
    return `Result: Saved a new copy as "${result.entry.name}" (version ${result.entry.version}). The original "${offer.entry.name}" stays at version ${offer.entry.version}, existing pins still refer to "${offer.entry.name}", the new copy did not inherit those pins, and running sessions do not reload automatically.`;
  }
  if (result.status === "name-taken") {
    return "Result: That proposed belt name is already taken. Neither the library nor saved pins were changed.";
  }
  if (result.status === "changed") {
    return "Result: The original belt changed before the update ran. Neither the library nor saved pins were changed.";
  }
  if (result.status === "not-saved") {
    return "Result: Nothing was saved. Both the library and saved pins remain unchanged.";
  }
  return "Result: The belt was not saved because the submission was invalid. Both the library and saved pins remain unchanged.";
}

function buildUpdateSummary(
  originalName: string,
  originalVersion: string,
  nextVersion: string,
  pinCount: number,
): string {
  const versionPart = `Updating keeps the name "${originalName}" and changes its version from ${originalVersion} to ${nextVersion}.`;
  if (pinCount === 0) {
    return `${versionPart} There are no existing saved pins for "${originalName}".`;
  }
  const noun = pinCount === 1 ? "saved pin" : "saved pins";
  return `${versionPart} All ${pinCount} existing ${noun} for "${originalName}" continue to refer to that name under the new version.`;
}

function buildSaveAsNewSummary(
  originalName: string,
  originalVersion: string,
  proposedName: string | null,
  pinCount: number,
  flags: {
    nameMatchesOriginal: boolean;
    nameInUse: boolean;
    existingProposedPinCount: number;
  },
): string {
  const originalPart =
    pinCount === 0
      ? `Saving a copy leaves "${originalName}" unchanged at version ${originalVersion}; there are no existing saved pins for "${originalName}".`
      : `Saving a copy leaves "${originalName}" unchanged at version ${originalVersion}, and all ${pinCount} existing ${pinCount === 1 ? "saved pin" : "saved pins"} continue to refer to "${originalName}".`;
  const copyPart = "Saving a new copy does not inherit or copy existing pins.";

  if (proposedName === null) {
    return `${originalPart} The new copy starts at version 1.0.0 under its chosen name. ${copyPart}`;
  }
  if (flags.nameMatchesOriginal) {
    return `${originalPart} A copy must use a different name from "${originalName}". ${copyPart}`;
  }
  if (flags.nameInUse) {
    const pinWarning =
      flags.existingProposedPinCount > 0
        ? ` (${flags.existingProposedPinCount} existing ${flags.existingProposedPinCount === 1 ? "pin already refers" : "pins already refer"} to "${proposedName}".)`
        : "";
    return `${originalPart} The proposed name "${proposedName}" is already in use${pinWarning} Choose another name before saving. ${copyPart}`;
  }
  return `${originalPart} The newly named belt "${proposedName}" starts at version 1.0.0. ${copyPart}`;
}

/**
 * Compute a read-only summary comparing how saved pins behave under "update"
 * versus "save-as-new" for the supplied update offer and pin snapshot.
 */
export function analyzeUpdateForkPinConsequences(
  offer: BeltUpdateOffer,
  savedPins: readonly SavedPin[],
  options: UpdateForkPinConsequencesOptions = {},
): UpdateForkPinConsequences {
  const originalName = offer.entry.name;
  const originalVersion = offer.entry.version;
  const nextVersion = offer.nextVersion;
  const rawProposed = options.proposedName?.trim() ?? "";
  const proposedName = rawProposed.length > 0 ? rawProposed : null;

  const originalPins = pinsForBelt(savedPins, [offer.entry.id, originalName]);
  const nameMatchesOriginal =
    proposedName !== null && proposedName === originalName;
  const nameMatchesExistingLibrary =
    proposedName !== null &&
    options.existingNames !== undefined &&
    options.existingNames.includes(proposedName);
  const existingProposedNamePins =
    proposedName !== null && !nameMatchesOriginal
      ? pinsForBelt(savedPins, [
          proposedName,
          ...(options.existingEntries ?? [])
            .filter((entry) => entry.name === proposedName)
            .map((entry) => entry.id),
        ])
      : [];
  const nameTakenByResult = options.result?.status === "name-taken";
  const nameInUse =
    nameMatchesOriginal ||
    nameMatchesExistingLibrary ||
    nameTakenByResult ||
    existingProposedNamePins.length > 0;

  return {
    readOnly: true,
    originalName,
    originalVersion,
    nextVersion,
    isPinned: originalPins.length > 0,
    originalPins,
    update: {
      choice: "update",
      name: originalName,
      fromVersion: originalVersion,
      toVersion: nextVersion,
      versionChanges: true,
      affectedPins: originalPins,
      summary: buildUpdateSummary(
        originalName,
        originalVersion,
        nextVersion,
        originalPins.length,
      ),
    },
    saveAsNew: {
      choice: "save-as-new",
      originalName,
      originalVersion,
      proposedName,
      newVersion: "1.0.0",
      nameInUse,
      nameMatchesOriginal,
      nameTakenByResult,
      nameMatchesExistingLibrary,
      originalPinsRemain: originalPins,
      existingProposedNamePins,
      inheritsPins: false,
      summary: buildSaveAsNewSummary(
        originalName,
        originalVersion,
        proposedName,
        originalPins.length,
        {
          nameMatchesOriginal,
          nameInUse,
          existingProposedPinCount: existingProposedNamePins.length,
        },
      ),
    },
    sessionReloadNote: SESSION_RELOAD_NOTE,
    resultNote: formatResultNote(offer, options.result),
  };
}

function renderScopeList(
  scopes: readonly UpdateForkPinScope[],
  emptyText: string,
): ViewNode {
  if (scopes.length === 0) {
    return el("p", {}, emptyText);
  }
  return el(
    "ul",
    {},
    ...scopes.map((scope) =>
      el("li", {}, el("code", {}, scope.agent), " — ", scope.label),
    ),
  );
}

/**
 * Render a read-only section explaining pin consequences for both update and
 * save-as-new choices without forms, controls, or store mutations.
 */
export function updateForkPinConsequencesSection(
  offer: BeltUpdateOffer,
  savedPins: readonly SavedPin[],
  options: UpdateForkPinConsequencesOptions = {},
): ViewElement {
  const analysis = analyzeUpdateForkPinConsequences(offer, savedPins, options);
  const { update, saveAsNew } = analysis;

  const saveAsNewChildren: ViewNode[] = [
    el("h3", {}, "If you save a copy"),
    el("p", {}, saveAsNew.summary),
    el(
      "dl",
      {},
      el("dt", {}, "Original belt (unchanged)"),
      el(
        "dd",
        {},
        el("code", {}, saveAsNew.originalName),
        ` (version ${saveAsNew.originalVersion})`,
      ),
      el("dt", {}, "Newly named belt"),
      el(
        "dd",
        {},
        saveAsNew.proposedName !== null
          ? el("code", {}, saveAsNew.proposedName)
          : "Not chosen yet",
        ` (starts at version ${saveAsNew.newVersion})`,
      ),
      el("dt", {}, "Pins inherited by copy"),
      el("dd", {}, "No — the copy does not inherit existing pins."),
    ),
  ];

  if (saveAsNew.nameInUse && saveAsNew.proposedName !== null) {
    saveAsNewChildren.push(
      el(
        "p",
        { class: "error" },
        saveAsNew.nameMatchesOriginal
          ? `The proposed name "${saveAsNew.proposedName}" matches the original belt. Choose a different name.`
          : `The proposed name "${saveAsNew.proposedName}" is already in use. Choose another name.`,
      ),
    );
  }

  saveAsNewChildren.push(
    el("p", {}, `Saved pins that still refer to "${saveAsNew.originalName}":`),
    renderScopeList(
      saveAsNew.originalPinsRemain,
      `No saved pins currently refer to "${saveAsNew.originalName}".`,
    ),
  );

  if (saveAsNew.existingProposedNamePins.length > 0 && saveAsNew.proposedName) {
    saveAsNewChildren.push(
      el(
        "p",
        {},
        `Existing pins already referring to "${saveAsNew.proposedName}":`,
      ),
      renderScopeList(
        saveAsNew.existingProposedNamePins,
        `No saved pins currently refer to "${saveAsNew.proposedName}".`,
      ),
    );
  }

  const children: ViewNode[] = [
    el("h2", {}, "Pin consequences"),
    el(
      "p",
      {},
      "Read-only preview based on your current pin snapshot. Viewing this section does not change the belt library or saved pins.",
    ),
  ];

  if (analysis.resultNote !== null) {
    children.push(el("p", { role: "status" }, analysis.resultNote));
  }

  children.push(
    el(
      "section",
      { "aria-label": "If you update this belt" },
      el("h3", {}, "If you update this belt"),
      el("p", {}, update.summary),
      el(
        "dl",
        {},
        el("dt", {}, "Belt name"),
        el("dd", {}, el("code", {}, update.name)),
        el("dt", {}, "Version change"),
        el("dd", {}, `${update.fromVersion} to ${update.toVersion}`),
      ),
      el(
        "p",
        {},
        `Saved pins that still refer to "${update.name}" (under version ${update.toVersion}):`,
      ),
      renderScopeList(
        update.affectedPins,
        `No saved pins currently refer to "${update.name}".`,
      ),
    ),
    el("section", { "aria-label": "If you save a copy" }, ...saveAsNewChildren),
    el("p", {}, analysis.sessionReloadNote),
  );

  return el("section", { "aria-label": "Pin consequences" }, ...children);
}
