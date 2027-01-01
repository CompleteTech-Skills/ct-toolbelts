/** Picker form for the core BeltUpdateOffer model. */

import {
  readBelt,
  type Belt,
  type BeltItem,
  type ReadBeltResult,
} from "../../core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  beltUpdateDestination,
  type BeltUpdateLibrary,
  type BeltUpdateOffer,
  type BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import { qualifiedSkillLabel } from "../../core/src/distinct-belt-item-summary.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const UPDATE_BELT_ACTION = "update-belt-answer";

export type UpdateBeltViewState = {
  name?: string;
  message?: string;
  requiresFreshOffer?: boolean;
};

export type UpdateBeltSubmitOptions = {
  requiresFreshOffer?: boolean;
  /** Copies close by default except on an existing conflict form.
   * Set false to keep the form and check freshness before enabling Update. */
  closeOnSave?: boolean;
};

export type UpdateBeltSubmission = {
  result: BeltUpdateResult;
  view: PickerView;
  requiresFreshOffer: boolean;
};

const CHANGED_MESSAGE =
  "The original belt changed during review. Request a fresh update offer before retrying.";

function one(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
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
    return `Belt "${result.entry.name}" updated to version ${result.entry.version}.`;
  }
  if (result.status === "saved") {
    return `Belt saved as "${result.entry.name}" at version ${result.entry.version}.`;
  }
  if (result.status === "changed") {
    return CHANGED_MESSAGE;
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

/** Show the final outcome when the dialog will accept no further choices. */
export function updateBeltStatusView(
  outcome: BeltUpdateResult | string,
): PickerView {
  const message = typeof outcome === "string" ? outcome : messageFor(outcome);
  return {
    title: "Update belt",
    body: [el("p", { role: "status" }, message)],
    announcement: message,
  };
}

// Keep plain names available for ambiguity checks. Add exact qualified
// aliases only for display so they never enter the belt saved on submit.
function conflictLookupItems(offer: BeltUpdateOffer): BeltItem[] {
  if (offer.conflicts.length === 0) return offer.items;
  const labels = new Set([...offer.gained, ...offer.conflicts]);
  const items = [...offer.items];
  for (const item of offer.items) {
    if (item.kind !== "skill") continue;
    const name = qualifiedSkillLabel(item);
    if (labels.has(name)) items.push({ ...item, name });
  }
  return items;
}

/** Translate picker form values into the core answerBeltUpdate contract. */
export function updateBeltAnswer(
  offer: BeltUpdateOffer,
  values: ActionValues,
): unknown {
  if (one(values, "action") !== UPDATE_BELT_ACTION) {
    return { choice: "invalid-action" };
  }

  const choice = one(values, "choice");
  if (choice === "update" && offer.choices.includes("update")) {
    return { choice: "update" };
  }
  if (choice === "update" && offer.updateUnavailableReason) {
    return { choice: "update" };
  }
  if (choice === "not-now" && offer.choices.includes("not-now")) {
    return { choice: "not-now" };
  }
  if (choice === "save-as-new" && offer.choices.includes("save-as-new")) {
    return { choice: "save-as-new", name: one(values, "name") ?? "" };
  }
  return { choice: "invalid-action" };
}

type ConflictMatch =
  | { kind: "skill"; repo: string; path: string; commit: string }
  | { kind: "tool"; server: string; fingerprint: string }
  | { kind: "tool-server"; server: string };

function findConflictMatches(
  label: string,
  items: readonly BeltItem[],
): ConflictMatch[] {
  const matches: ConflictMatch[] = [];
  for (const item of items) {
    if (item.kind === "skill") {
      if (item.name === label) {
        matches.push({
          kind: "skill",
          repo: item.repo,
          path: item.path,
          commit: item.commit,
        });
      }
      continue;
    }

    if (item.server === label) {
      matches.push({ kind: "tool-server", server: item.server });
    }
    for (const tool of item.tools) {
      if (`${item.server}/${tool.name}` === label) {
        matches.push({
          kind: "tool",
          server: item.server,
          fingerprint: tool.fingerprint,
        });
      }
    }
  }
  return matches;
}

function conflictNodes(label: string, items: readonly BeltItem[]): ViewNode[] {
  const matches = findConflictMatches(label, items);
  if (matches.length === 0) {
    return [
      label,
      " — retained item details unavailable (no matching record in offer items)",
    ];
  }
  if (matches.length > 1) {
    return [
      label,
      ` — ambiguous conflict label (${matches.length} matching retained items; cannot identify which original record matched)`,
    ];
  }

  const match = matches[0]!;
  if (match.kind === "skill") {
    return [
      label,
      " — retained skill: ",
      el("code", {}, match.repo),
      " path ",
      el("code", {}, match.path),
      ", commit ",
      el("code", {}, match.commit),
    ];
  }
  if (match.kind === "tool") {
    return [
      label,
      " — retained tool: server ",
      el("code", {}, match.server),
      ", fingerprint ",
      el("code", {}, match.fingerprint),
    ];
  }
  return [
    label,
    " — retained tool server: ",
    el("code", {}, match.server),
    " (no single tool specified)",
  ];
}

function readOriginal(offer: BeltUpdateOffer) {
  return readBelt(
    offer.entry.text,
    offer.entry.origin === "imported" ? "portable" : "local",
  );
}

function destinationProblem(
  offer: BeltUpdateOffer,
  original: ReadBeltResult,
  copyName?: string,
): string | null {
  if (!original.ok) return "The reviewed belt could not be read.";
  const { text, origin } = beltUpdateDestination(
    offer,
    original.belt,
    copyName,
  );
  const result = readBelt(text, origin === "imported" ? "portable" : "local");
  return result.ok
    ? null
    : messageFor({ status: "invalid", problems: result.problems });
}

function addedItemNodes(offer: BeltUpdateOffer): ViewNode[] {
  const original = readOriginal(offer);
  if (!original.ok) {
    return [
      el(
        "li",
        {},
        "Added item details unavailable because the original belt could not be read.",
      ),
    ];
  }

  const originalSkills = new Set(
    original.belt.items
      .filter((item) => item.kind === "skill")
      .map((item) => `${item.repo}\0${item.path}`),
  );
  const originalServers = new Map(
    original.belt.items
      .filter((item) => item.kind === "tool")
      .map((item) => [item.server, item]),
  );
  const nodes: ViewNode[] = [];

  for (const item of offer.items) {
    if (item.kind === "skill") {
      if (originalSkills.has(`${item.repo}\0${item.path}`)) continue;
      nodes.push(
        el(
          "li",
          {},
          el("strong", {}, item.name),
          " — repository ",
          el("code", {}, item.repo),
          ", folder ",
          el("code", {}, item.path),
          ", commit ",
          el("code", {}, item.commit),
        ),
      );
      continue;
    }

    const originalServer = originalServers.get(item.server);
    const originalToolNames = new Set(
      originalServer?.tools.map((tool) => tool.name) ?? [],
    );
    const addedTools = item.tools.filter(
      (tool) => !originalToolNames.has(tool.name),
    );
    if (addedTools.length === 0) continue;

    nodes.push(
      el(
        "li",
        {},
        el("strong", {}, item.server),
        ...(item.package ? [" — package ", el("code", {}, item.package)] : []),
        ...(item.url ? [" — address ", el("code", {}, item.url)] : []),
        el(
          "ul",
          {},
          ...addedTools.map((tool) =>
            el(
              "li",
              {},
              "Tool ",
              el("code", {}, tool.name),
              ", fingerprint ",
              el("code", {}, tool.fingerprint),
            ),
          ),
        ),
      ),
    );
  }

  return nodes.length > 0
    ? nodes
    : [el("li", {}, "No added item details are available.")];
}

/** Show the items that will be added and the original versions that will be kept. */
export function updateBeltItemSections(offer: BeltUpdateOffer): ViewNode[] {
  const conflictItems = conflictLookupItems(offer);
  return [
    el(
      "section",
      {},
      el("h3", {}, "Added items"),
      el("ul", {}, ...addedItemNodes(offer)),
    ),
    el(
      "section",
      {},
      el("h3", {}, "Conflicts"),
      ...(offer.conflicts.length > 0
        ? [
            el("p", {}, "Keeping the original item versions for:"),
            el(
              "ul",
              {},
              ...offer.conflicts.map((item) =>
                el("li", {}, ...conflictNodes(item, conflictItems)),
              ),
            ),
          ]
        : [el("p", {}, "None.")]),
    ),
  ];
}

/** Render the update offer with original name, versions, gains, conflicts, and actions. */
export function updateBeltView(
  offer: BeltUpdateOffer,
  state: UpdateBeltViewState = {},
): PickerView {
  const name = state.name ?? "";
  const requiresFreshOffer = state.requiresFreshOffer === true;
  const canUpdate = offer.choices.includes("update");
  const original = readOriginal(offer);
  // A user can correct the name. Check whether even a one-letter name would fail.
  const copyProblem = destinationProblem(
    offer,
    original,
    offer.entry.name === "a" ? "b" : "a",
  );
  const updateProblem =
    offer.updateUnavailableReason ??
    (requiresFreshOffer || !canUpdate
      ? "Request a fresh offer to update the original."
      : destinationProblem(offer, original));
  const children: ViewNode[] = [el("h2", {}, "Update belt?")];
  if (offer.gained.length > 0) {
    children.push(el("p", {}, "Gained: ", offer.gained.join(", ")));
  }

  if (state.message !== undefined && state.message.length > 0) {
    children.push(el("p", { class: "error", role: "status" }, state.message));
  }

  children.push(
    el(
      "dl",
      {},
      el("dt", {}, "Original belt"),
      el("dd", {}, offer.entry.name),
      el("dt", {}, "Version at review"),
      el("dd", {}, offer.entry.version),
    ),
    ...updateBeltItemSections(offer),
    el(
      "dl",
      {},
      el("dt", {}, "Save as new"),
      el(
        "dd",
        { id: "belt-copy-outcome" },
        copyProblem
          ? `Unavailable. ${copyProblem}`
          : `Creates a copy at version 1.0.0 with the name you enter. Leaves ${offer.entry.name} unchanged.`,
      ),
      el("dt", {}, "Update belt"),
      el(
        "dd",
        { id: "belt-update-outcome" },
        updateProblem
          ? `Unavailable. ${updateProblem}`
          : `Updates ${offer.entry.name} in place to version ${offer.nextVersion} and keeps its name.`,
      ),
      el("dt", {}, "Not now"),
      el(
        "dd",
        { id: "belt-dismiss-outcome" },
        `Leaves ${offer.entry.name} unchanged and creates no copy.`,
      ),
    ),
    el(
      "label",
      {},
      "New belt name (Save as new only)",
      el("input", {
        type: "text",
        name: "name",
        value: name,
        maxlength: "64",
        required: true,
        ...(copyProblem ? { disabled: true } : {}),
        "aria-describedby": "belt-copy-outcome",
      }),
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "save-as-new",
        ...(copyProblem ? { disabled: true } : {}),
        "aria-describedby": "belt-copy-outcome",
      },
      "Save as new",
    ),
    ...(canUpdate
      ? [
          el(
            "button",
            {
              type: "submit",
              name: "choice",
              value: "update",
              formnovalidate: true,
              ...(updateProblem ? { disabled: true } : {}),
              "aria-describedby": "belt-update-outcome",
            },
            "Update belt",
          ),
        ]
      : []),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "not-now",
        formnovalidate: true,
        "aria-describedby": "belt-dismiss-outcome",
      },
      "Not now",
    ),
  );

  return {
    title: "Update belt",
    body: [actionForm(UPDATE_BELT_ACTION, {}, ...children)],
    announcement: state.message ?? null,
  };
}

export function entryMatchesReview(
  reviewed: BeltUpdateOffer["entry"],
  current: BeltUpdateOffer["entry"] | undefined,
): boolean {
  return (
    current?.id === reviewed.id &&
    current.origin === reviewed.origin &&
    current.name === reviewed.name &&
    current.version === reviewed.version &&
    current.storedAt === reviewed.storedAt &&
    current.text === reviewed.text
  );
}

export async function originalMatchesReview(
  offer: BeltUpdateOffer,
  library: BeltUpdateLibrary,
): Promise<boolean> {
  try {
    return entryMatchesReview(offer.entry, await library.get(offer.entry.id));
  } catch {
    // An unreadable original cannot establish that the reviewed offer is current.
    return false;
  }
}

/** Apply the choice before the caller decides whether another form is valid. */
export async function submitUpdateBeltChoice(
  offer: BeltUpdateOffer,
  belt: Belt,
  values: ActionValues,
  library: BeltUpdateLibrary,
  requiresFreshOffer: boolean,
): Promise<BeltUpdateResult> {
  if (
    requiresFreshOffer &&
    one(values, "action") === UPDATE_BELT_ACTION &&
    one(values, "choice") === "update"
  ) {
    return { status: "changed" };
  }
  const answer = updateBeltAnswer(offer, values);
  return answerBeltUpdate({ offer, belt, answer, library });
}

export function updateBeltFollowupView(
  offer: BeltUpdateOffer,
  values: ActionValues,
  result: BeltUpdateResult,
  requiresFreshOffer: boolean,
): PickerView {
  const shouldKeepName =
    result.status === "changed" ||
    (one(values, "choice") === "save-as-new" && result.status !== "saved");
  return updateBeltView(offer, {
    name: shouldKeepName ? (one(values, "name") ?? "") : "",
    message: messageFor(result),
    requiresFreshOffer,
  });
}

/** Submit a picker action through the existing core belt update handler. */
export async function submitUpdateBelt(
  offer: BeltUpdateOffer,
  belt: Belt,
  values: ActionValues,
  library: BeltUpdateLibrary,
  options: UpdateBeltSubmitOptions = {},
): Promise<UpdateBeltSubmission> {
  let requiresFreshOffer = options.requiresFreshOffer === true;
  const result = await submitUpdateBeltChoice(
    offer,
    belt,
    values,
    library,
    requiresFreshOffer,
  );
  // Confirm a completed copy without waiting for another library read.
  // An existing conflict form can stay open with Update already disabled.
  const closeOnSave = options.closeOnSave ?? !requiresFreshOffer;
  if (
    result.status === "updated" ||
    result.status === "not-saved" ||
    (result.status === "saved" && closeOnSave)
  ) {
    return {
      result,
      requiresFreshOffer,
      view: updateBeltStatusView(result),
    };
  }

  requiresFreshOffer ||=
    result.status === "changed" ||
    !(await originalMatchesReview(offer, library));
  return {
    result,
    requiresFreshOffer,
    view: updateBeltFollowupView(offer, values, result, requiresFreshOffer),
  };
}
