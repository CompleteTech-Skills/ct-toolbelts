import type { ScreenView } from "./screen.ts";

export type LongRowInspectionIntent = { type: "return"; rowId: string };

export type LongRowInspection = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(view: ScreenView): void;
};

const UNSAFE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u;

function clean(value: string): string {
  return value
    .replace(UNSAFE, " ")
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)?)/gu, " ");
}

function graphemeWidth(grapheme: string): number {
  let width = 0;
  for (const character of grapheme) {
    const point = character.codePointAt(0) ?? 0;
    if (/\p{Mark}/u.test(character) || point === 0x200d || point === 0xfe0f)
      continue;
    width +=
      EMOJI_PRESENTATION_RE.test(character) ||
      (point >= 0x1100 &&
        (point <= 0x115f ||
          (point >= 0x231a && point <= 0x231b) ||
          point === 0x2329 ||
          point === 0x232a ||
          (point >= 0x2e80 && point <= 0xa4cf && point !== 0x303f) ||
          (point >= 0xac00 && point <= 0xd7a3) ||
          (point >= 0xf900 && point <= 0xfaff) ||
          (point >= 0xfe10 && point <= 0xfe6f) ||
          (point >= 0xff00 && point <= 0xff60) ||
          (point >= 0xffe0 && point <= 0xffe6) ||
          (point >= 0x1f300 && point <= 0x1faff) ||
          (point >= 0x20000 && point <= 0x3fffd)))
        ? 2
        : 1;
  }
  return width;
}

function wrapParagraph(paragraph: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  for (const { segment } of segmenter.segment(paragraph)) {
    const size = graphemeWidth(segment);
    if (used > 0 && used + size > width) {
      lines.push(line);
      line = "";
      used = 0;
    }
    line += segment;
    used += size;
  }
  lines.push(line);
  return lines;
}

function rowContent(row: ScreenView["rows"][number]): string {
  const text = clean(row.text);
  const detail = row.detail === undefined ? "" : clean(row.detail);
  return detail.length > 0 ? `${text}\n${detail}` : text;
}

export function createLongRowInspection(
  initialView: ScreenView,
  rowId: string,
  emit: (intent: LongRowInspectionIntent) => void = () => {},
): LongRowInspection {
  let content = rowContent(
    initialView.rows.find((row) => row.id === rowId) ?? {
      id: rowId,
      text: "",
      selected: false,
    },
  );
  let removed = !initialView.rows.some((row) => row.id === rowId);
  let firstLine = 0;
  let lastPageSize = 5;

  function linesFor(width: number): string[] {
    const safeWidth = Number.isFinite(width)
      ? Math.max(1, Math.floor(width))
      : 1;
    return content
      .split("\n")
      .flatMap((paragraph) => wrapParagraph(paragraph, safeWidth));
  }

  function render(width: number): string[] {
    const safeWidth = Number.isFinite(width)
      ? Math.max(1, Math.floor(width))
      : 1;
    const allLines = linesFor(Math.max(1, safeWidth - 2));
    const pageSize = Math.max(1, Math.min(8, safeWidth > 40 ? 8 : 5));
    lastPageSize = pageSize;
    const pageCount = Math.max(1, Math.ceil(allLines.length / pageSize));
    firstLine = Math.min(Math.max(firstLine, 0), allLines.length - 1);
    const page = Math.floor(firstLine / pageSize) + 1;
    const visible = allLines.slice(firstLine, firstLine + pageSize);
    const logical = [`Row details · ${clean(rowId)}`];
    if (removed)
      logical.push(
        "This row is no longer available after refresh; showing its last details.",
      );
    logical.push(
      ...visible.map((line) => (safeWidth > 2 ? `  ${line}` : line)),
    );
    logical.push(
      `Page ${page}/${pageCount} · lines ${Math.min(firstLine + 1, allLines.length)}-${Math.min(firstLine + visible.length, allLines.length)} of ${allLines.length}`,
    );
    logical.push(
      "Up/Down: line · PgUp/PgDn: page · Home/End: first/last · Esc: return",
    );
    return logical.flatMap((line) => wrapParagraph(line, safeWidth));
  }

  function handleInput(data: string): void {
    if (data === "\x1b") {
      emit({ type: "return", rowId });
      return;
    }
    if (data === "\x1b[A") firstLine = Math.max(0, firstLine - 1);
    if (data === "\x1b[B") firstLine += 1;
    if (data === "\x1b[5~") firstLine = Math.max(0, firstLine - lastPageSize);
    if (data === "\x1b[6~") firstLine += lastPageSize;
    if (data === "\x1b[H" || data === "\x1b[1~") firstLine = 0;
    if (data === "\x1b[F" || data === "\x1b[4~")
      firstLine = Number.MAX_SAFE_INTEGER;
  }

  function refresh(view: ScreenView): void {
    const row = view.rows.find((candidate) => candidate.id === rowId);
    removed = row === undefined;
    if (row) content = rowContent(row);
  }

  return { render, handleInput, refresh };
}
