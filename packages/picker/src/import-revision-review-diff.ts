/**
 * Read-only comparison between two import preview snapshots of a local belt
 * file. Pairs skills by repository and folder and tools by server and name.
 * Never downloads items, stores a belt, mutates snapshots, or reuses a
 * continue action.
 */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type SkillRow = Extract<ImportRow, { kind: "skill" }>;
export type ToolRow = Extract<ImportRow, { kind: "tool" }>;

export type MetadataField =
  "name" | "version" | "description" | "license" | "category" | "tasks";

export type MetadataFieldChange = {
  readonly field: MetadataField;
  readonly previous: string | null;
  readonly current: string | null;
};

export type SkillMemberAdded = {
  readonly kind: "skill";
  readonly repo: string;
  readonly path: string;
  readonly name: string;
  readonly provider: string;
  readonly commit: string;
};

export type SkillMemberRemoved = {
  readonly kind: "skill";
  readonly repo: string;
  readonly path: string;
  readonly name: string;
  readonly provider: string;
  readonly commit: string;
};

export type SkillMemberChanged = {
  readonly kind: "skill";
  readonly repo: string;
  readonly path: string;
  readonly previousName: string;
  readonly currentName: string;
  readonly nameChanged: boolean;
  readonly previousProvider: string;
  readonly currentProvider: string;
  readonly providerChanged: boolean;
  readonly previousCommit: string;
  readonly currentCommit: string;
  readonly commitChanged: boolean;
};

export type ToolMemberAdded = {
  readonly kind: "tool";
  readonly server: string;
  readonly tool: string;
  readonly fingerprint: string;
  readonly address: string | null;
};

export type ToolMemberRemoved = {
  readonly kind: "tool";
  readonly server: string;
  readonly tool: string;
  readonly fingerprint: string;
  readonly address: string | null;
};

export type ToolMemberChanged = {
  readonly kind: "tool";
  readonly server: string;
  readonly tool: string;
  readonly previousFingerprint: string;
  readonly currentFingerprint: string;
  readonly fingerprintChanged: boolean;
  readonly previousAddress: string | null;
  readonly currentAddress: string | null;
  readonly addressChanged: boolean;
};

export type MemberAdded = SkillMemberAdded | ToolMemberAdded;
export type MemberRemoved = SkillMemberRemoved | ToolMemberRemoved;
export type MemberChanged = SkillMemberChanged | ToolMemberChanged;

export type DuplicateEntry = {
  readonly kind: ImportRow["kind"];
  readonly label: string;
  readonly count: number;
};

export type ImportRevisionUnavailableReason =
  "previous-not-preview" | "current-not-preview" | "both-not-preview";

export type ImportRevisionComparison =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly hasChanges: boolean;
      readonly hasMemberChanges: boolean;
      readonly hasMetadataChanges: boolean;
      readonly reordered: boolean;
      readonly metadataChanges: readonly MetadataFieldChange[];
      readonly added: readonly MemberAdded[];
      readonly removed: readonly MemberRemoved[];
      readonly changed: readonly MemberChanged[];
      readonly unchangedCount: number;
    }
  | {
      readonly status: "unavailable";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly reason: ImportRevisionUnavailableReason;
      readonly message: string;
      readonly metadataChanges: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly changed: readonly [];
      readonly unchangedCount: 0;
    }
  | {
      readonly status: "ambiguous";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly message: string;
      readonly duplicates: readonly DuplicateEntry[];
      readonly metadataChanges: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly changed: readonly [];
      readonly unchangedCount: 0;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function pairKey(row: ImportRow): string {
  if (row.kind === "skill") {
    return JSON.stringify(["skill", row.repo, row.path]);
  }
  return JSON.stringify(["tool", row.server, row.tool]);
}

function duplicateLabel(row: ImportRow): string {
  if (row.kind === "skill") {
    return `${row.repo}/${row.path}`;
  }
  return `${row.server} / ${row.tool}`;
}

function indexRows(rows: readonly ImportRow[]): {
  readonly map: Map<string, ImportRow>;
  readonly order: string[];
  readonly duplicates: DuplicateEntry[];
} {
  const map = new Map<string, ImportRow>();
  const counts = new Map<
    string,
    { kind: ImportRow["kind"]; label: string; count: number }
  >();
  const order: string[] = [];

  for (const row of rows) {
    const key = pairKey(row);
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    counts.set(key, {
      kind: row.kind,
      label: duplicateLabel(row),
      count: 1,
    });
    map.set(key, row);
    order.push(key);
  }

  const duplicates: DuplicateEntry[] = [];
  for (const entry of counts.values()) {
    if (entry.count > 1) {
      duplicates.push(entry);
    }
  }
  duplicates.sort(
    (a, b) =>
      compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.label, b.label),
  );

  return { map, order, duplicates };
}

function compareMemberSortKey(
  left: MemberAdded | MemberRemoved | MemberChanged,
  right: MemberAdded | MemberRemoved | MemberChanged,
): number {
  if (left.kind !== right.kind) {
    return left.kind === "skill" ? -1 : 1;
  }
  if (left.kind === "skill" && right.kind === "skill") {
    return (
      compareCodeUnits(left.repo, right.repo) ||
      compareCodeUnits(left.path, right.path)
    );
  }
  if (left.kind === "tool" && right.kind === "tool") {
    return (
      compareCodeUnits(left.server, right.server) ||
      compareCodeUnits(left.tool, right.tool)
    );
  }
  return 0;
}

function optionalText(value: string | undefined): string | null {
  if (value === undefined) return null;
  return value;
}

function formatTasks(tasks: readonly string[] | undefined): string | null {
  if (tasks === undefined || tasks.length === 0) return null;
  return tasks.join(", ");
}

function compareMetadata(
  previous: ImportPreviewResult,
  current: ImportPreviewResult,
): MetadataFieldChange[] {
  const fields: ReadonlyArray<{
    readonly field: MetadataField;
    readonly previous: string | null;
    readonly current: string | null;
  }> = [
    { field: "name", previous: previous.belt.name, current: current.belt.name },
    {
      field: "version",
      previous: previous.belt.version,
      current: current.belt.version,
    },
    {
      field: "description",
      previous: optionalText(previous.belt.description),
      current: optionalText(current.belt.description),
    },
    {
      field: "license",
      previous: optionalText(previous.belt.license),
      current: optionalText(current.belt.license),
    },
    {
      field: "category",
      previous: optionalText(previous.belt.category),
      current: optionalText(current.belt.category),
    },
    {
      field: "tasks",
      previous: formatTasks(previous.belt.tasks),
      current: formatTasks(current.belt.tasks),
    },
  ];

  const changes: MetadataFieldChange[] = [];
  for (const entry of fields) {
    if (entry.previous !== entry.current) {
      changes.push({
        field: entry.field,
        previous: entry.previous,
        current: entry.current,
      });
    }
  }
  return changes;
}

function toAdded(row: ImportRow): MemberAdded {
  if (row.kind === "skill") {
    return {
      kind: "skill",
      repo: row.repo,
      path: row.path,
      name: row.name,
      provider: row.provider,
      commit: row.commit,
    };
  }
  return {
    kind: "tool",
    server: row.server,
    tool: row.tool,
    fingerprint: row.fingerprint,
    address: row.address,
  };
}

function toRemoved(row: ImportRow): MemberRemoved {
  if (row.kind === "skill") {
    return {
      kind: "skill",
      repo: row.repo,
      path: row.path,
      name: row.name,
      provider: row.provider,
      commit: row.commit,
    };
  }
  return {
    kind: "tool",
    server: row.server,
    tool: row.tool,
    fingerprint: row.fingerprint,
    address: row.address,
  };
}

function unavailableComparison(
  reason: ImportRevisionUnavailableReason,
  message: string,
): ImportRevisionComparison {
  return {
    status: "unavailable",
    readOnly: true,
    requiresFullReview: true,
    reason,
    message,
    metadataChanges: [],
    added: [],
    removed: [],
    changed: [],
    unchangedCount: 0,
  };
}

/**
 * Compare two import preview snapshots without side effects.
 * Skills are paired by repository and folder; tools are paired by server and name.
 */
export function compareImportPreviews(
  previous: ImportResult,
  current: ImportResult,
): ImportRevisionComparison {
  const prevOk = previous.status === "preview";
  const currOk = current.status === "preview";

  if (!prevOk && !currOk) {
    return unavailableComparison(
      "both-not-preview",
      "Comparison unavailable because neither the previous nor current file could be previewed.",
    );
  }
  if (!prevOk) {
    return unavailableComparison(
      "previous-not-preview",
      "Comparison unavailable because the previous preview is not valid. Review the full current preview.",
    );
  }
  if (!currOk) {
    return unavailableComparison(
      "current-not-preview",
      "Comparison unavailable because the revised file could not be previewed. The previous preview cannot be reused.",
    );
  }

  const prevIndex = indexRows(previous.rows);
  const currIndex = indexRows(current.rows);

  if (prevIndex.duplicates.length > 0 || currIndex.duplicates.length > 0) {
    const merged = new Map<string, DuplicateEntry>();
    for (const dup of [...prevIndex.duplicates, ...currIndex.duplicates]) {
      const key = `${dup.kind}:${dup.label}`;
      const existing = merged.get(key);
      if (!existing || dup.count > existing.count) {
        merged.set(key, dup);
      }
    }
    const duplicates = [...merged.values()].sort(
      (a, b) =>
        compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.label, b.label),
    );
    return {
      status: "ambiguous",
      readOnly: true,
      requiresFullReview: true,
      message:
        "Comparison unavailable because duplicate entries share the same pairing key. Review every item in the current preview.",
      duplicates,
      metadataChanges: [],
      added: [],
      removed: [],
      changed: [],
      unchangedCount: 0,
    };
  }

  const added: MemberAdded[] = [];
  const removed: MemberRemoved[] = [];
  const changed: MemberChanged[] = [];
  let unchangedCount = 0;

  for (const [key, prevRow] of prevIndex.map.entries()) {
    const currRow = currIndex.map.get(key);
    if (!currRow) {
      removed.push(toRemoved(prevRow));
      continue;
    }

    if (prevRow.kind === "skill" && currRow.kind === "skill") {
      const nameChanged = prevRow.name !== currRow.name;
      const providerChanged = prevRow.provider !== currRow.provider;
      const commitChanged = prevRow.commit !== currRow.commit;
      if (nameChanged || providerChanged || commitChanged) {
        changed.push({
          kind: "skill",
          repo: prevRow.repo,
          path: prevRow.path,
          previousName: prevRow.name,
          currentName: currRow.name,
          nameChanged,
          previousProvider: prevRow.provider,
          currentProvider: currRow.provider,
          providerChanged,
          previousCommit: prevRow.commit,
          currentCommit: currRow.commit,
          commitChanged,
        });
      } else {
        unchangedCount += 1;
      }
    } else if (prevRow.kind === "tool" && currRow.kind === "tool") {
      const fingerprintChanged = prevRow.fingerprint !== currRow.fingerprint;
      const addressChanged = prevRow.address !== currRow.address;
      if (fingerprintChanged || addressChanged) {
        changed.push({
          kind: "tool",
          server: prevRow.server,
          tool: prevRow.tool,
          previousFingerprint: prevRow.fingerprint,
          currentFingerprint: currRow.fingerprint,
          fingerprintChanged,
          previousAddress: prevRow.address,
          currentAddress: currRow.address,
          addressChanged,
        });
      } else {
        unchangedCount += 1;
      }
    }
  }

  for (const [key, currRow] of currIndex.map.entries()) {
    if (!prevIndex.map.has(key)) {
      added.push(toAdded(currRow));
    }
  }

  added.sort(compareMemberSortKey);
  removed.sort(compareMemberSortKey);
  changed.sort(compareMemberSortKey);

  const sharedPrevOrder = prevIndex.order.filter((key) =>
    currIndex.map.has(key),
  );
  const sharedCurrOrder = currIndex.order.filter((key) =>
    prevIndex.map.has(key),
  );
  const reordered = sharedPrevOrder.some(
    (key, index) => sharedCurrOrder[index] !== key,
  );

  const metadataChanges = compareMetadata(previous, current);
  const hasMemberChanges =
    added.length > 0 || removed.length > 0 || changed.length > 0;
  const hasMetadataChanges = metadataChanges.length > 0;

  return {
    status: "compared",
    readOnly: true,
    requiresFullReview: true,
    hasChanges: hasMemberChanges || hasMetadataChanges,
    hasMemberChanges,
    hasMetadataChanges,
    reordered,
    metadataChanges,
    added,
    removed,
    changed,
    unchangedCount,
  };
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

function formatOptionalValue(value: string | null): string {
  if (value === null || value.trim().length === 0) {
    return "Not provided";
  }
  return cleanText(value);
}

function metadataFieldLabel(field: MetadataField): string {
  switch (field) {
    case "name":
      return "Belt name";
    case "version":
      return "Belt version";
    case "description":
      return "Description";
    case "license":
      return "License";
    case "category":
      return "Category";
    case "tasks":
      return "Tasks";
  }
}

function renderValuePair(
  label: string,
  previous: string,
  current: string,
  code = false,
): ViewNode[] {
  const prevNode: ViewNode = code ? el("code", {}, previous) : previous;
  const currNode: ViewNode = code ? el("code", {}, current) : current;
  return [
    el("dt", {}, `Previous ${label}`),
    el("dd", {}, prevNode),
    el("dt", {}, `Current ${label}`),
    el("dd", {}, currNode),
  ];
}

function renderAddedItem(entry: MemberAdded): ViewNode {
  if (entry.kind === "skill") {
    return el(
      "li",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Status"),
        el("dd", {}, "Added skill"),
        el("dt", {}, "Label"),
        el("dd", {}, cleanText(entry.name)),
        el("dt", {}, "Provider"),
        el("dd", {}, cleanText(entry.provider)),
        el("dt", {}, "Repository"),
        el("dd", {}, cleanText(entry.repo)),
        el("dt", {}, "Folder"),
        el("dd", {}, cleanText(entry.path)),
        el("dt", {}, "Commit"),
        el("dd", {}, el("code", {}, cleanText(entry.commit))),
      ),
    );
  }

  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Status"),
      el("dd", {}, "Added tool"),
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(entry.server)),
      el("dt", {}, "Tool"),
      el("dd", {}, cleanText(entry.tool)),
      el("dt", {}, "Address"),
      el("dd", {}, formatAddress(entry.address)),
      el("dt", {}, "Fingerprint"),
      el("dd", {}, el("code", {}, cleanText(entry.fingerprint))),
    ),
  );
}

function renderRemovedItem(entry: MemberRemoved): ViewNode {
  if (entry.kind === "skill") {
    return el(
      "li",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Status"),
        el("dd", {}, "Removed skill"),
        el("dt", {}, "Previous label"),
        el("dd", {}, cleanText(entry.name)),
        el("dt", {}, "Previous provider"),
        el("dd", {}, cleanText(entry.provider)),
        el("dt", {}, "Repository"),
        el("dd", {}, cleanText(entry.repo)),
        el("dt", {}, "Folder"),
        el("dd", {}, cleanText(entry.path)),
        el("dt", {}, "Previous commit"),
        el("dd", {}, el("code", {}, cleanText(entry.commit))),
      ),
    );
  }

  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Status"),
      el("dd", {}, "Removed tool"),
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(entry.server)),
      el("dt", {}, "Tool"),
      el("dd", {}, cleanText(entry.tool)),
      el("dt", {}, "Previous address"),
      el("dd", {}, formatAddress(entry.address)),
      el("dt", {}, "Previous fingerprint"),
      el("dd", {}, el("code", {}, cleanText(entry.fingerprint))),
    ),
  );
}

function renderChangedItem(entry: MemberChanged): ViewNode {
  if (entry.kind === "skill") {
    const details: ViewNode[] = [
      el("dt", {}, "Status"),
      el(
        "dd",
        {},
        entry.nameChanged && !entry.commitChanged && !entry.providerChanged
          ? "Skill label renamed"
          : "Changed skill",
      ),
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(entry.repo)),
      el("dt", {}, "Folder"),
      el("dd", {}, cleanText(entry.path)),
    ];
    if (entry.nameChanged) {
      details.push(
        ...renderValuePair(
          "label",
          cleanText(entry.previousName),
          cleanText(entry.currentName),
        ),
      );
    } else {
      details.push(
        el("dt", {}, "Label"),
        el("dd", {}, cleanText(entry.currentName)),
      );
    }
    if (entry.providerChanged) {
      details.push(
        ...renderValuePair(
          "provider",
          cleanText(entry.previousProvider),
          cleanText(entry.currentProvider),
        ),
      );
    }
    if (entry.commitChanged) {
      details.push(
        ...renderValuePair(
          "commit",
          cleanText(entry.previousCommit),
          cleanText(entry.currentCommit),
          true,
        ),
      );
    }
    return el("li", {}, el("dl", {}, ...details));
  }

  const details: ViewNode[] = [
    el("dt", {}, "Status"),
    el("dd", {}, "Changed tool"),
    el("dt", {}, "Server"),
    el("dd", {}, cleanText(entry.server)),
    el("dt", {}, "Tool"),
    el("dd", {}, cleanText(entry.tool)),
  ];
  if (entry.fingerprintChanged) {
    details.push(
      ...renderValuePair(
        "fingerprint",
        cleanText(entry.previousFingerprint),
        cleanText(entry.currentFingerprint),
        true,
      ),
    );
  }
  if (entry.addressChanged) {
    details.push(
      ...renderValuePair(
        "address",
        formatAddress(entry.previousAddress),
        formatAddress(entry.currentAddress),
      ),
    );
  }
  return el("li", {}, el("dl", {}, ...details));
}

function renderMetadataChange(change: MetadataFieldChange): ViewNode {
  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Field"),
      el("dd", {}, metadataFieldLabel(change.field)),
      ...renderValuePair(
        "value",
        formatOptionalValue(change.previous),
        formatOptionalValue(change.current),
      ),
    ),
  );
}

/**
 * Render a strictly read-only section describing what changed between two
 * import preview snapshots. Contains no forms, buttons, or continue actions.
 */
export function importRevisionDiffSection(
  comparison: ImportRevisionComparison,
): ViewElement {
  const children: ViewNode[] = [el("h3", {}, "Changes since previous preview")];

  if (comparison.status === "unavailable") {
    children.push(
      el("p", { class: "error" }, cleanText(comparison.message)),
      el(
        "p",
        {},
        "This section is read-only. No previous preview or continue action can be reused.",
      ),
    );
    return el("section", { "aria-label": "Revision comparison" }, ...children);
  }

  if (comparison.status === "ambiguous") {
    children.push(
      el("p", { class: "error" }, cleanText(comparison.message)),
      el(
        "ul",
        {},
        ...comparison.duplicates.map((dup) =>
          el(
            "li",
            {},
            `${dup.kind}: ${cleanText(dup.label)} (${dup.count} entries)`,
          ),
        ),
      ),
      el(
        "p",
        {},
        "This section is read-only. Review every item in the current preview before continuing.",
      ),
    );
    return el("section", { "aria-label": "Revision comparison" }, ...children);
  }

  if (!comparison.hasChanges) {
    children.push(
      el(
        "p",
        {},
        comparison.reordered
          ? "No item or metadata changes. Only the order of items changed."
          : "No item or metadata changes between these previews.",
      ),
    );
  } else {
    const summaryParts: string[] = [];
    if (comparison.added.length > 0) {
      summaryParts.push(`${comparison.added.length} added`);
    }
    if (comparison.removed.length > 0) {
      summaryParts.push(`${comparison.removed.length} removed`);
    }
    if (comparison.changed.length > 0) {
      summaryParts.push(`${comparison.changed.length} changed`);
    }
    if (comparison.metadataChanges.length > 0) {
      summaryParts.push(
        `${comparison.metadataChanges.length} metadata ${comparison.metadataChanges.length === 1 ? "field" : "fields"} changed`,
      );
    }
    if (comparison.unchangedCount > 0) {
      summaryParts.push(`${comparison.unchangedCount} unchanged`);
    }
    children.push(el("p", {}, `Summary: ${summaryParts.join(", ")}.`));
  }

  if (comparison.metadataChanges.length > 0) {
    children.push(
      el("h4", {}, "Metadata changes"),
      el("ul", {}, ...comparison.metadataChanges.map(renderMetadataChange)),
    );
  }

  if (comparison.added.length > 0) {
    children.push(
      el("h4", {}, `Added (${comparison.added.length})`),
      el("ul", {}, ...comparison.added.map(renderAddedItem)),
    );
  }

  if (comparison.removed.length > 0) {
    children.push(
      el("h4", {}, `Removed (${comparison.removed.length})`),
      el("ul", {}, ...comparison.removed.map(renderRemovedItem)),
    );
  }

  if (comparison.changed.length > 0) {
    children.push(
      el("h4", {}, `Changed (${comparison.changed.length})`),
      el("ul", {}, ...comparison.changed.map(renderChangedItem)),
    );
  }

  children.push(
    el(
      "p",
      {},
      "This comparison is read-only. Review every item in the current preview before continuing.",
    ),
  );

  return el("section", { "aria-label": "Revision comparison" }, ...children);
}

/**
 * Build the full current import review view with a read-only revision
 * comparison section attached. The full current review and current preview
 * binding always remain mandatory.
 */
export function importRevisionReviewView(
  previous: ImportResult,
  current: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const comparison = compareImportPreviews(previous, current);
  const currentView = importReviewView(current, options);
  const diffSection = importRevisionDiffSection(comparison);

  let announcement = currentView.announcement;
  if (announcement !== null) {
    if (comparison.status === "compared") {
      announcement = comparison.hasChanges
        ? `${announcement} Revision changes detected.`
        : `${announcement} No revision changes detected.`;
    } else {
      announcement = `${announcement} Revision comparison unavailable.`;
    }
  }

  return {
    title: currentView.title,
    body: [diffSection, ...currentView.body],
    announcement,
  };
}

/**
 * Validate a cancel or continue action strictly against the current snapshot.
 * A continue action bound to a previous preview is refused when the current
 * snapshot differs or is not previewable.
 */
export function readImportRevisionReviewAction(
  values: ActionValues,
  previous: ImportResult,
  current: ImportResult,
  options?: ImportReviewScreenOptions,
): ImportReviewActionResult {
  const outcome = readImportReviewAction(values, current, options);
  if (outcome.status === "continue") {
    return outcome;
  }

  const comparison = compareImportPreviews(previous, current);
  const diffSection = importRevisionDiffSection(comparison);
  return {
    ...outcome,
    view: {
      title: outcome.view.title,
      body: [diffSection, ...outcome.view.body],
      announcement: outcome.view.announcement,
    },
  };
}
