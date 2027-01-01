import { isAbsolute, resolve } from "node:path";
import {
  checkBeltNotice,
  needsRefresh,
  readBeltNotices,
  safeBeltNoticeText,
  type BeltNoticeList,
  type NoticeCheck,
} from "./belt-notices.ts";
import { SettingsFileError, type SettingsFiles } from "./settings-file.ts";

export type SavedBeltNotices = {
  list: BeltNoticeList;
  checkedAt: string;
};

export type NoticeCacheOptions = {
  path: string;
  files: SettingsFiles;
  now: () => Date;
  maxAgeMs: number;
  supplier: () => unknown | Promise<unknown>;
};

export type NoticeCacheCheckInput = {
  belt: string;
  version: string;
};

export type NoticeCacheResult = {
  noticeCheck: NoticeCheck;
  saved: SavedBeltNotices | null;
  refreshed: boolean;
  source: "cache" | "supplier" | "none";
  refreshError: string | null;
};

export type NoticeCacheReopen = {
  check(input: NoticeCacheCheckInput): Promise<NoticeCacheResult>;
};

const savedFields = new Set(["list", "checkedAt"]);

function requireAbsolutePath(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new TypeError("Notice cache file path must be absolute");
  }
  return resolve(path);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidDateString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

function readNow(clock: () => Date): Date {
  const value = clock();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError("now must return a valid Date");
  }
  return new Date(value.getTime());
}

function validateSaved(value: unknown): SavedBeltNotices | null {
  if (value === null) return null;
  if (!isPlainRecord(value)) {
    throw new TypeError("Saved belt notice cache must be an object or null");
  }
  const keys = Object.keys(value);
  if (
    keys.length !== savedFields.size ||
    keys.some((key) => !savedFields.has(key))
  ) {
    throw new TypeError("Saved belt notice cache has unexpected fields");
  }
  if (!isValidDateString(value.checkedAt)) {
    throw new TypeError("Saved belt notice cache has invalid checkedAt");
  }
  return {
    list: readBeltNotices(value.list),
    checkedAt: value.checkedAt,
  };
}

function parseEnvelope(text: string, path: string): SavedBeltNotices | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SettingsFileError(`Damaged settings file: ${path}`);
  }
  if (
    !isPlainRecord(parsed) ||
    Object.keys(parsed).length !== 2 ||
    !Object.hasOwn(parsed, "format") ||
    !Object.hasOwn(parsed, "value") ||
    parsed.format !== 1
  ) {
    throw new SettingsFileError(`Invalid settings file: ${path}`);
  }
  try {
    return validateSaved(parsed.value);
  } catch {
    throw new SettingsFileError(`Invalid settings file: ${path}`);
  }
}

function formatError(error: unknown): string {
  const raw =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "Notice list refresh failed.";
  return safeBeltNoticeText(raw).slice(0, 500);
}

/**
 * Offline cache coordinator around `readBeltNotices`, `needsRefresh`, and
 * `checkBeltNotice`. Reuses a fresh saved copy, validates any replacement
 * before saving its check date, and preserves the last good copy when the
 * injected fixture supplier fails or returns malformed data.
 */
export function createNoticeCacheReopen(
  options: NoticeCacheOptions,
): NoticeCacheReopen {
  const filePath = requireAbsolutePath(options.path);
  if (typeof options.now !== "function") {
    throw new TypeError("now must be a function");
  }
  if (!Number.isFinite(options.maxAgeMs) || options.maxAgeMs <= 0) {
    throw new TypeError("maxAgeMs must be positive and finite");
  }
  if (typeof options.supplier !== "function") {
    throw new TypeError("supplier must be a function");
  }
  if (
    options.files === null ||
    typeof options.files !== "object" ||
    typeof options.files.read !== "function" ||
    typeof options.files.replace !== "function" ||
    typeof options.files.withLock !== "function"
  ) {
    throw new TypeError("files must provide read, replace, and withLock");
  }

  const { files, maxAgeMs, now, supplier } = options;

  async function readSaved(): Promise<SavedBeltNotices | null> {
    const text = await files.read(filePath);
    if (text === null) return null;
    return parseEnvelope(text, filePath);
  }

  return {
    async check(input: NoticeCacheCheckInput): Promise<NoticeCacheResult> {
      if (!isPlainRecord(input)) {
        throw new TypeError("Belt name and version must be strings");
      }
      const belt = input.belt;
      const version = input.version;
      if (typeof belt !== "string" || typeof version !== "string") {
        throw new TypeError("Belt name and version must be strings");
      }

      return files.withLock(filePath, async () => {
        const saved = await readSaved();
        const currentNow = readNow(now);
        const stale = needsRefresh(saved, currentNow, maxAgeMs);

        if (saved !== null && !stale) {
          const noticeCheck = checkBeltNotice({
            belt,
            version,
            saved,
            now: currentNow,
            maxAgeMs,
          });
          return {
            noticeCheck,
            saved: structuredClone(saved),
            refreshed: false,
            source: "cache",
            refreshError: null,
          };
        }

        let nextList: BeltNoticeList | null = null;
        let refreshError: string | null = null;
        try {
          const raw = await supplier();
          nextList = readBeltNotices(raw);
        } catch (error) {
          refreshError = formatError(error);
        }

        if (
          nextList !== null &&
          saved !== null &&
          Date.parse(nextList.generated_at) <
            Date.parse(saved.list.generated_at)
        ) {
          nextList = null;
          refreshError = "Notice list refresh returned an older publication.";
        }

        if (nextList !== null) {
          const completedAt = readNow(now);
          const nextSaved: SavedBeltNotices = {
            list: nextList,
            checkedAt: completedAt.toISOString(),
          };
          const text = `${JSON.stringify({ format: 1, value: nextSaved })}\n`;
          await files.replace(filePath, text);
          const noticeCheck = checkBeltNotice({
            belt,
            version,
            saved: nextSaved,
            now: completedAt,
            maxAgeMs,
          });
          return {
            noticeCheck,
            saved: structuredClone(nextSaved),
            refreshed: true,
            source: "supplier",
            refreshError: null,
          };
        }

        const noticeCheck = checkBeltNotice({
          belt,
          version,
          saved,
          now: currentNow,
          maxAgeMs,
        });
        return {
          noticeCheck,
          saved: saved === null ? null : structuredClone(saved),
          refreshed: false,
          source: saved === null ? "none" : "cache",
          refreshError,
        };
      });
    },
  };
}
