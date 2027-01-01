import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";
import type { ResolvedUnreadChange } from "./notice-unread-change-return.ts";
import { toolSchemaComparisonSection } from "./notice-tool-schema-comparison.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type NoticeToolDefinitionKey = {
  readonly server: string;
  readonly tool: string;
  readonly previousFingerprint: string;
  readonly currentFingerprint: string;
};

export type NoticeToolDefinitionPair = NoticeToolDefinitionKey & {
  readonly before: ToolDefinition;
  readonly after: ToolDefinition;
};

export type NoticeToolDefinitionReader = (
  key: NoticeToolDefinitionKey,
) => NoticeToolDefinitionPair | null | Promise<NoticeToolDefinitionPair | null>;

function sameKey(
  left: NoticeToolDefinitionKey,
  right: NoticeToolDefinitionKey,
): boolean {
  return (
    left.server === right.server &&
    left.tool === right.tool &&
    left.previousFingerprint === right.previousFingerprint &&
    left.currentFingerprint === right.currentFingerprint
  );
}

/** Read an offline definition pair only when every notice identity field matches. */
export async function inspectNoticeToolInputs(
  entry: ResolvedUnreadChange,
  readDefinitions?: NoticeToolDefinitionReader,
): Promise<ViewElement | null> {
  if (entry.kind !== "tool") return null;

  const key: NoticeToolDefinitionKey = {
    server: entry.server ?? "",
    tool: entry.name,
    previousFingerprint: entry.previousVersion,
    currentFingerprint: entry.currentVersion,
  };
  let supplied: NoticeToolDefinitionPair | null;
  try {
    supplied = readDefinitions ? await readDefinitions(key) : null;
  } catch {
    supplied = null;
  }
  if (supplied === null || !sameKey(key, supplied)) {
    return el(
      "p",
      {},
      entry.notice.changedFields.length > 0
        ? `Changed fields: ${entry.notice.changedFields.join(", ")}.`
        : "No comparison is available.",
    );
  }
  return toolSchemaComparisonSection(
    entry.notice,
    supplied.before,
    supplied.after,
  );
}
