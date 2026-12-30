import {
  decideApproval,
  type ApprovalEvidence,
  type ApprovalScope,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";
import { toolFingerprint, type ToolDefinition } from "./tool-fingerprint.ts";

export type ExpectedTool = {
  name: string;
  fingerprint: string;
  previous?: ToolDefinition;
  isNewItem: boolean;
  evidence?: ApprovalEvidence;
};

export type ToolFieldChange = {
  field: "description" | "inputSchema" | "outputSchema" | "annotations";
  before: string | null;
  after: string | null;
};

export type ToolReview = {
  name: string;
  outcome: "load" | "load-with-warning" | "held" | "missing";
  reason: string;
  expectedFingerprint: string;
  currentFingerprint: string | null;
  changes: ToolFieldChange[];
};

const fields = [
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
] as const;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function fieldText(
  tool: ToolDefinition,
  field: (typeof fields)[number],
): string | null {
  const value = tool[field];
  return value === undefined ? null : canonicalJson(value);
}

function compareFields(
  previous: ToolDefinition,
  current: ToolDefinition,
): ToolFieldChange[] {
  const changes: ToolFieldChange[] = [];
  for (const field of fields) {
    const before = fieldText(previous, field);
    const after = fieldText(current, field);
    if (before !== after) changes.push({ field, before, after });
  }
  return changes;
}

/** Review current server definitions against the versions named by a belt. */
export async function reviewTools(o: {
  server: string;
  expected: readonly ExpectedTool[];
  current: readonly ToolDefinition[];
  scope: ApprovalScope;
  scopeId: string;
  setting: ApprovalSetting;
  scan: (tool: ToolDefinition) => Promise<ScanEvidence>;
}): Promise<ToolReview[]> {
  const reviews: ToolReview[] = [];
  for (const expected of o.expected) {
    const matches = o.current.filter((tool) => tool?.name === expected.name);
    if (matches.length === 0) {
      reviews.push({
        name: expected.name,
        outcome: "missing",
        reason: `Tool ${expected.name} is missing from the server.`,
        expectedFingerprint: expected.fingerprint,
        currentFingerprint: null,
        changes: [],
      });
      continue;
    }

    const scanned = await Promise.all(
      matches.map(async (tool) => {
        let fingerprint: string | null = null;
        let invalid = false;
        try {
          fingerprint = await toolFingerprint(tool);
        } catch {
          invalid = true;
        }
        let scan: ScanEvidence;
        try {
          scan = await o.scan(tool);
        } catch {
          scan = "failed";
        }
        return { tool, fingerprint, invalid, scan };
      }),
    );
    const current = scanned[0];
    let previousMatches = false;
    if (expected.previous !== undefined) {
      try {
        previousMatches =
          (await toolFingerprint(expected.previous)) === expected.fingerprint;
      } catch {
        previousMatches = false;
      }
    }
    const changes =
      previousMatches && current.fingerprint !== null
        ? compareFields(expected.previous as ToolDefinition, current.tool)
        : [];
    const unavailable = !previousMatches;
    const baseReason = unavailable ? "The old definition is unavailable." : "";
    const currentFingerprint = current.fingerprint;

    if (matches.length > 1) {
      reviews.push({
        name: expected.name,
        outcome: "held",
        reason: `More than one current definition is named ${expected.name}.${baseReason ? ` ${baseReason}` : ""}`,
        expectedFingerprint: expected.fingerprint,
        currentFingerprint,
        changes,
      });
      continue;
    }
    if (current.invalid || currentFingerprint === null) {
      reviews.push({
        name: expected.name,
        outcome: "held",
        reason:
          `The current definition for ${expected.name} is invalid. ${baseReason}`.trim(),
        expectedFingerprint: expected.fingerprint,
        currentFingerprint: null,
        changes: [],
      });
      continue;
    }

    const decision = decideApproval({
      operation: "load",
      itemId: `${o.server}/${expected.name}`,
      currentVersion: currentFingerprint,
      isNewItem: expected.isNewItem,
      scan: current.scan,
      scope: o.scope,
      scopeId: o.scopeId,
      setting: o.setting,
      evidence: expected.evidence,
      tableRowDisclosed: true,
    });
    const exactUpdateApproval =
      expected.evidence?.itemId === `${o.server}/${expected.name}` &&
      expected.evidence.approvedVersion === currentFingerprint;
    let outcome: ToolReview["outcome"];
    if (decision.outcome === "allowed") {
      outcome =
        currentFingerprint !== expected.fingerprint && !exactUpdateApproval
          ? "load-with-warning"
          : "load";
    } else if (decision.outcome === "soft-warning") {
      outcome = "load-with-warning";
    } else {
      outcome = "held";
    }
    reviews.push({
      name: expected.name,
      outcome,
      reason: `${decision.reason}${baseReason ? ` ${baseReason}` : ""}`,
      expectedFingerprint: expected.fingerprint,
      currentFingerprint,
      changes,
    });
  }
  return reviews;
}
