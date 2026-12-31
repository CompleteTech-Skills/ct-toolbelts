import type { UpdateNotice } from "../../core/src/update-notice.ts";

export type DefinitionChangeEntry = {
  readonly warningIndex: number;
  readonly server: string | null;
  readonly name: string;
  readonly previousFingerprint: string;
  readonly currentFingerprint: string;
  readonly warningText: string;
};

export type UnavailableDefinitionChangeEntry = DefinitionChangeEntry & {
  readonly fields: readonly string[];
};

export type DefinitionChangeSection<T> = {
  readonly count: number;
  readonly entries: readonly T[];
};

export type NoticeDefinitionChangeFrequency = {
  readonly inputSchema: DefinitionChangeSection<DefinitionChangeEntry>;
  readonly outputSchema: DefinitionChangeSection<DefinitionChangeEntry>;
  readonly description: DefinitionChangeSection<DefinitionChangeEntry>;
  readonly annotations: DefinitionChangeSection<DefinitionChangeEntry>;
  readonly unavailable: DefinitionChangeSection<UnavailableDefinitionChangeEntry>;
};

const fieldSections = {
  inputSchema: "inputSchema",
  outputSchema: "outputSchema",
  description: "description",
  annotations: "annotations",
} as const;

function emptySection<T>(): DefinitionChangeSection<T> {
  return { count: 0, entries: [] };
}

/** Derive a read-only field frequency index from the supplied warning list. */
export function indexNoticeDefinitionChanges(
  notices: readonly UpdateNotice[] | null | undefined,
): NoticeDefinitionChangeFrequency {
  const entries: Record<keyof typeof fieldSections, DefinitionChangeEntry[]> = {
    inputSchema: [],
    outputSchema: [],
    description: [],
    annotations: [],
  };
  const unavailable: UnavailableDefinitionChangeEntry[] = [];

  if (notices !== null && notices !== undefined) {
    notices.forEach((notice, warningIndex) => {
      if (notice.kind !== "tool") return;

      const fields = [...new Set(notice.changedFields)];
      const base: DefinitionChangeEntry = {
        warningIndex,
        server: notice.server,
        name: notice.name,
        previousFingerprint: notice.previousVersion,
        currentFingerprint: notice.currentVersion,
        warningText: notice.text,
      };
      const recognized = new Set<string>();
      for (const [section, field] of Object.entries(fieldSections) as [
        keyof typeof fieldSections,
        (typeof fieldSections)[keyof typeof fieldSections],
      ][]) {
        if (fields.includes(field)) {
          entries[section].push(base);
          recognized.add(field);
        }
      }

      const unavailableFields = fields.filter(
        (field) => !recognized.has(field),
      );
      if (unavailableFields.length > 0 || fields.length === 0) {
        unavailable.push({ ...base, fields: unavailableFields });
      }
    });
  }

  return {
    inputSchema: {
      count: entries.inputSchema.length,
      entries: entries.inputSchema,
    },
    outputSchema: {
      count: entries.outputSchema.length,
      entries: entries.outputSchema,
    },
    description: {
      count: entries.description.length,
      entries: entries.description,
    },
    annotations: {
      count: entries.annotations.length,
      entries: entries.annotations,
    },
    unavailable: { count: unavailable.length, entries: unavailable },
  };
}
