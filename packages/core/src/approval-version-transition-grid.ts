/** Pure side-by-side comparison of a mixed belt across the three approval settings. */

import type {
  ApprovalEvidence,
  ApprovalOperation,
  ApprovalOutcome,
  ApprovalScope,
  ApprovalSetting,
} from "./approval-decisions.ts";
import type { Belt } from "./belt-reader.ts";
import {
  decideMixedBelt,
  type MixedBeltDecision,
  type MixedSkillFact,
  type MixedToolFact,
} from "./mixed-belt-decisions.ts";

export const APPROVAL_TRANSITION_SETTINGS: readonly ApprovalSetting[] =
  Object.freeze(["one-time", "one-time-plus-updates", "never-ask"]);

export interface ApprovalVersionTransitionColumnInput {
  readonly evidence?: ApprovalEvidence;
  readonly skillFacts: readonly MixedSkillFact[];
  readonly toolFacts: readonly MixedToolFact[];
}

export type ApprovalVersionTransitionColumns = Partial<
  Record<ApprovalSetting, ApprovalVersionTransitionColumnInput>
>;

export interface ApprovalVersionTransitionGridInput {
  readonly belt: Pick<Belt, "items">;
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly columns: ApprovalVersionTransitionColumns;
}

export interface ApprovalVersionTransitionCell {
  readonly setting: ApprovalSetting;
  readonly present: boolean;
  readonly outcome: ApprovalOutcome;
  readonly requiresHumanApproval: boolean;
  readonly reason: string;
  readonly decision: MixedBeltDecision | null;
}

export interface ApprovalVersionTransitionRow {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly version: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly cells: Readonly<
    Record<ApprovalSetting, ApprovalVersionTransitionCell>
  >;
  readonly outcomes: Readonly<Record<ApprovalSetting, ApprovalOutcome>>;
  readonly requiresHumanApproval: Readonly<Record<ApprovalSetting, boolean>>;
  readonly differsAcrossSettings: boolean;
}

export interface ApprovalVersionTransitionGrid {
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly settings: readonly ApprovalSetting[];
  readonly rows: readonly ApprovalVersionTransitionRow[];
  readonly missingSettings: readonly ApprovalSetting[];
  readonly summary: {
    readonly totalRows: number;
    readonly differingRows: number;
    readonly anyHumanApprovalRequired: boolean;
  };
}

interface RowBase {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly version: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
}

const MISSING_COLUMN_REASON =
  "No independent evidence or facts were supplied for this setting.";
const MISSING_DECISION_REASON =
  "Decision is missing for this belt member under this setting.";

function identityPart(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.trim() === value &&
    !value.includes("/")
  );
}

function rowKeyForSkill(repo: string, path: string): string {
  return `skill:${repo}\0${path}`;
}

function rowKeyForTool(server: string, name: string): string {
  return `tool:${server}\0${name}`;
}

function decisionRowKey(decision: MixedBeltDecision): string {
  return decision.kind === "skill"
    ? rowKeyForSkill(decision.repo ?? "", decision.path ?? "")
    : rowKeyForTool(decision.server ?? "", decision.name);
}

function collectRowBases(items: readonly unknown[]): RowBase[] {
  const rows: RowBase[] = [];
  for (const beltItem of items) {
    if (!beltItem || typeof beltItem !== "object") continue;
    const item = beltItem as Record<string, unknown>;
    if (item.kind === "skill") {
      const repo = typeof item.repo === "string" ? item.repo : "";
      const path = typeof item.path === "string" ? item.path : "";
      const name = typeof item.name === "string" ? item.name : "";
      const commit = typeof item.commit === "string" ? item.commit : "";
      rows.push({
        kind: "skill",
        rowKey: rowKeyForSkill(repo, path),
        itemId: `${repo}/${path}`,
        name,
        version: commit,
        repo,
        path,
        server: null,
      });
      continue;
    }
    if (item.kind === "tool") {
      if (!Array.isArray(item.tools)) continue;
      const server = typeof item.server === "string" ? item.server : "";
      for (const toolItem of item.tools) {
        const tool =
          toolItem && typeof toolItem === "object"
            ? (toolItem as Record<string, unknown>)
            : null;
        const name = typeof tool?.name === "string" ? tool.name : "";
        const fingerprint =
          typeof tool?.fingerprint === "string" ? tool.fingerprint : "";
        const itemId =
          identityPart(server) && identityPart(name) ? `${server}/${name}` : "";
        rows.push({
          kind: "tool",
          rowKey: rowKeyForTool(server, name),
          itemId,
          name,
          version: fingerprint,
          repo: null,
          path: null,
          server,
        });
      }
    }
  }
  return rows;
}

function indexDecisionsByRowKey(
  decisions: readonly MixedBeltDecision[],
): Map<string, MixedBeltDecision[]> {
  const indexed = new Map<string, MixedBeltDecision[]>();
  for (const decision of decisions) {
    const key = decisionRowKey(decision);
    const list = indexed.get(key) ?? [];
    list.push(decision);
    indexed.set(key, list);
  }
  return indexed;
}

function missingCell(setting: ApprovalSetting): ApprovalVersionTransitionCell {
  return Object.freeze({
    setting,
    present: false,
    outcome: "unverified",
    requiresHumanApproval: true,
    reason: MISSING_COLUMN_REASON,
    decision: null,
  });
}

function cellFromDecision(
  setting: ApprovalSetting,
  decision: MixedBeltDecision | undefined,
): ApprovalVersionTransitionCell {
  if (decision === undefined) {
    return Object.freeze({
      setting,
      present: true,
      outcome: "unverified",
      requiresHumanApproval: true,
      reason: MISSING_DECISION_REASON,
      decision: null,
    });
  }
  return Object.freeze({
    setting,
    present: true,
    outcome: decision.outcome,
    requiresHumanApproval: decision.requiresHumanApproval,
    reason: decision.reason,
    decision,
  });
}

function rowDiffers(
  cells: Record<ApprovalSetting, ApprovalVersionTransitionCell>,
): boolean {
  const first = cells["one-time"];
  return APPROVAL_TRANSITION_SETTINGS.some((setting) => {
    const cell = cells[setting];
    return (
      cell.outcome !== first.outcome ||
      cell.requiresHumanApproval !== first.requiresHumanApproval
    );
  });
}

/**
 * Evaluate the same mixed belt independently across the three approval settings
 * using `decideMixedBelt` for each supplied column. Never borrows evidence
 * between columns, synthesizes grants, or persists any decision.
 */
export function compareApprovalVersionTransitions(
  input: ApprovalVersionTransitionGridInput,
): ApprovalVersionTransitionGrid {
  if (
    input === null ||
    typeof input !== "object" ||
    input.belt === null ||
    typeof input.belt !== "object" ||
    !Array.isArray(input.belt.items)
  ) {
    throw new TypeError("A belt with an items array is required.");
  }
  if (input.columns === null || typeof input.columns !== "object") {
    throw new TypeError("A columns object is required.");
  }

  const missingSettings: ApprovalSetting[] = [];
  const decisionsBySetting = new Map<
    ApprovalSetting,
    Map<string, MixedBeltDecision[]>
  >();

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const hasColumn = Object.hasOwn(input.columns, setting);
    const column = hasColumn ? input.columns[setting] : undefined;
    if (column === undefined || column === null || typeof column !== "object") {
      missingSettings.push(setting);
      continue;
    }
    const decisions = decideMixedBelt({
      belt: input.belt,
      operation: input.operation,
      scope: input.scope,
      scopeId: input.scopeId,
      setting,
      ...(column.evidence === undefined ? {} : { evidence: column.evidence }),
      skillFacts: column.skillFacts,
      toolFacts: column.toolFacts,
    });
    decisionsBySetting.set(setting, indexDecisionsByRowKey(decisions));
  }

  const rowBases = collectRowBases(input.belt.items);
  const consumed = new Map<ApprovalSetting, Map<string, number>>();
  for (const setting of decisionsBySetting.keys()) {
    consumed.set(setting, new Map());
  }

  let differingRows = 0;
  let anyHumanApprovalRequired = false;

  const rows: ApprovalVersionTransitionRow[] = rowBases.map((base) => {
    const cells = {} as Record<ApprovalSetting, ApprovalVersionTransitionCell>;
    const outcomes = {} as Record<ApprovalSetting, ApprovalOutcome>;
    const requiresHumanApproval = {} as Record<ApprovalSetting, boolean>;

    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      const columnDecisions = decisionsBySetting.get(setting);
      let cell: ApprovalVersionTransitionCell;
      if (columnDecisions === undefined) {
        cell = missingCell(setting);
      } else {
        const seen = consumed.get(setting)!;
        const idx = seen.get(base.rowKey) ?? 0;
        seen.set(base.rowKey, idx + 1);
        const decision = columnDecisions.get(base.rowKey)?.[idx];
        cell = cellFromDecision(setting, decision);
      }
      cells[setting] = cell;
      outcomes[setting] = cell.outcome;
      requiresHumanApproval[setting] = cell.requiresHumanApproval;
      if (cell.requiresHumanApproval) anyHumanApprovalRequired = true;
    }

    const differsAcrossSettings = rowDiffers(cells);
    if (differsAcrossSettings) differingRows += 1;

    return Object.freeze({
      ...base,
      cells: Object.freeze(cells),
      outcomes: Object.freeze(outcomes),
      requiresHumanApproval: Object.freeze(requiresHumanApproval),
      differsAcrossSettings,
    });
  });

  return Object.freeze({
    operation: input.operation,
    scope: input.scope,
    scopeId: input.scopeId,
    settings: APPROVAL_TRANSITION_SETTINGS,
    rows: Object.freeze(rows),
    missingSettings: Object.freeze(missingSettings),
    summary: Object.freeze({
      totalRows: rows.length,
      differingRows,
      anyHumanApprovalRequired,
    }),
  });
}
