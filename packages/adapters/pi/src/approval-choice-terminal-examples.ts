/** Read-only Pi keyboard help screen for existing approval choice examples. */

import {
  buildApprovalChoiceExamples,
  type ApprovalChoiceExamples,
  type ApprovalChoiceExampleTarget,
  type ApprovalScenarioExample,
} from "../../../picker/src/approval-choice-examples.ts";
import type { ApprovalSetting } from "../../../core/src/approval-decisions.ts";

export type ApprovalChoiceHelpSection = "choices" | "scenarios";

export type ApprovalChoiceHelpScenario = ApprovalScenarioExample["scenario"];

export type ApprovalChoiceTerminalHelpEvent = {
  readonly type: "return";
  readonly target: {
    readonly scope: ApprovalChoiceExamples["scope"];
    readonly subjectId: string;
    readonly subjectName: string;
  };
};

export type ApprovalChoiceTerminalHelpState = {
  readonly readOnly: true;
  readonly submitted: false;
  readonly preselectedSetting: null;
  readonly scope: ApprovalChoiceExamples["scope"];
  readonly subjectId: string;
  readonly subjectName: string;
  readonly approvedVersion: string;
  readonly nextVersion: string;
  readonly focusedSection: ApprovalChoiceHelpSection;
  readonly focusedChoiceSetting: ApprovalSetting;
  readonly focusedScenario: ApprovalChoiceHelpScenario;
  readonly choicesCount: number;
  readonly scenariosCount: number;
  readonly returned: boolean;
};

export type ApprovalChoiceTerminalHelp = {
  render(width: number): string[];
  handleInput(data: string): void;
  setTarget(target: ApprovalChoiceExampleTarget): void;
  state(): ApprovalChoiceTerminalHelpState;
  examples(): ApprovalChoiceExamples;
  returned(): boolean;
};

const ANSI_OSC_RE = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c)/g;
const ANSI_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ANSI_ESC_RE = /\x1b[@-Z\\-_]/g;
const UNSAFE_CHARS_RE =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/g;

const WIDE_CODE_POINT_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x2e99],
  [0x2e9b, 0x2ef3],
  [0x2f00, 0x2fd5],
  [0x2ff0, 0x2ffb],
  [0x3000, 0x303e],
  [0x3041, 0x3096],
  [0x3099, 0x30ff],
  [0x3105, 0x312f],
  [0x3131, 0x318e],
  [0x3190, 0x31e3],
  [0x31f0, 0x321e],
  [0x3220, 0x3247],
  [0x3250, 0x4dbf],
  [0x4e00, 0xa48c],
  [0xa490, 0xa4c6],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4],
  [0x16ff0, 0x16ff1],
  [0x17000, 0x187f7],
  [0x18800, 0x18cd5],
  [0x18d00, 0x18d08],
  [0x1aff0, 0x1aff3],
  [0x1aff5, 0x1affb],
  [0x1affd, 0x1affe],
  [0x1b000, 0x1b122],
  [0x1b132, 0x1b132],
  [0x1b150, 0x1b152],
  [0x1b155, 0x1b155],
  [0x1b164, 0x1b167],
  [0x1b170, 0x1b2fb],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f202],
  [0x1f210, 0x1f23b],
  [0x1f240, 0x1f248],
  [0x1f250, 0x1f251],
  [0x1f260, 0x1f265],
  [0x1f300, 0x1f320],
  [0x1f32d, 0x1f335],
  [0x1f337, 0x1f37c],
  [0x1f37e, 0x1f393],
  [0x1f3a0, 0x1f3ca],
  [0x1f3cf, 0x1f3d3],
  [0x1f3e0, 0x1f3f0],
  [0x1f3f4, 0x1f3f4],
  [0x1f3f8, 0x1f43e],
  [0x1f440, 0x1f440],
  [0x1f442, 0x1f4fc],
  [0x1f4ff, 0x1f53d],
  [0x1f54b, 0x1f54e],
  [0x1f550, 0x1f567],
  [0x1f57a, 0x1f57a],
  [0x1f595, 0x1f596],
  [0x1f5a4, 0x1f5a4],
  [0x1f5fb, 0x1f64f],
  [0x1f680, 0x1f6c5],
  [0x1f6cc, 0x1f6cc],
  [0x1f6d0, 0x1f6d2],
  [0x1f6d5, 0x1f6d7],
  [0x1f6dc, 0x1f6df],
  [0x1f6eb, 0x1f6ec],
  [0x1f6f4, 0x1f6fc],
  [0x1f7e0, 0x1f7eb],
  [0x1f7f0, 0x1f7f0],
  [0x1f90c, 0x1f93a],
  [0x1f93c, 0x1f945],
  [0x1f947, 0x1f9ff],
  [0x1fa70, 0x1fa7c],
  [0x1fa80, 0x1fa88],
  [0x1fa90, 0x1fabd],
  [0x1fabf, 0x1fac5],
  [0x1face, 0x1fadb],
  [0x1fae0, 0x1fae8],
  [0x1faf0, 0x1faf8],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];
const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u;

function sanitizeDisplay(text: string): string {
  return text
    .replace(ANSI_OSC_RE, " ")
    .replace(ANSI_CSI_RE, " ")
    .replace(ANSI_ESC_RE, " ")
    .replace(UNSAFE_CHARS_RE, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

function renderRowLine(marker: string, text: string): string {
  return `${marker} ${sanitizeDisplay(text)}`;
}

function codePointWidth(ch: string): number {
  const codePoint = ch.codePointAt(0) ?? 0;
  if (/\p{Mark}/u.test(ch) || codePoint === 0x200d) {
    return 0;
  }
  if (
    EMOJI_PRESENTATION_RE.test(ch) ||
    WIDE_CODE_POINT_RANGES.some(
      ([first, last]) => codePoint >= first && codePoint <= last,
    )
  ) {
    return 2;
  }
  return 1;
}

function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += codePointWidth(ch);
  }
  return width;
}

function hardWrapWord(word: string, maxWidth: number): string[] {
  const out: string[] = [];
  let current = "";
  let currentWidth = 0;
  for (const ch of word) {
    const chWidth = codePointWidth(ch);
    if (chWidth > maxWidth) {
      if (currentWidth > 0) {
        out.push(current);
        current = "";
        currentWidth = 0;
      }
      out.push("?");
      continue;
    }
    if (currentWidth + chWidth > maxWidth) {
      out.push(current);
      current = ch;
      currentWidth = chWidth;
    } else {
      current += ch;
      currentWidth += chWidth;
    }
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

function wrapLine(text: string, width: number): string[] {
  const leadingMatch = /^ +/.exec(text);
  const leading =
    leadingMatch && leadingMatch[0].length < width ? leadingMatch[0] : "";
  const clean = sanitizeDisplay(text);
  if (clean.length === 0) {
    return [""];
  }
  const available = Math.max(1, width - leading.length);
  const words = clean.split(" ");
  const out: string[] = [];
  let current = "";
  let currentWidth = 0;

  for (const word of words) {
    const wordWidth = textWidth(word);
    if (wordWidth > available) {
      if (current.length > 0) {
        out.push(current);
        current = "";
        currentWidth = 0;
      }
      const chunks = hardWrapWord(word, available);
      for (let i = 0; i < chunks.length - 1; i += 1) {
        out.push(chunks[i]!);
      }
      current = chunks[chunks.length - 1] ?? "";
      currentWidth = textWidth(current);
      continue;
    }
    if (current.length === 0) {
      current = word;
      currentWidth = wordWidth;
    } else if (currentWidth + 1 + wordWidth <= available) {
      current += ` ${word}`;
      currentWidth += 1 + wordWidth;
    } else {
      out.push(current);
      current = word;
      currentWidth = wordWidth;
    }
  }

  if (current.length > 0 || out.length === 0) {
    out.push(current);
  }
  return out.map((line) => `${leading}${line}`);
}

function buildSnapshot(
  target: ApprovalChoiceExampleTarget,
): ApprovalChoiceExamples {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    return buildApprovalChoiceExamples(target);
  }
  return buildApprovalChoiceExamples({
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
    ...(target.approvedVersion === undefined
      ? {}
      : { approvedVersion: target.approvedVersion }),
    ...(target.nextVersion === undefined
      ? {}
      : { nextVersion: target.nextVersion }),
    ...(target.itemId === undefined ? {} : { itemId: target.itemId }),
    ...(target.siblingItemId === undefined
      ? {}
      : { siblingItemId: target.siblingItemId }),
    ...(target.siblingItemName === undefined
      ? {}
      : { siblingItemName: target.siblingItemName }),
  });
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, index));
}

function toggleSection(
  section: ApprovalChoiceHelpSection,
): ApprovalChoiceHelpSection {
  return section === "choices" ? "scenarios" : "choices";
}

/**
 * Create a read-only Pi keyboard help screen presenting the shared approval
 * choice examples. Never preselects "never-ask" and never submits an answer.
 */
export function createApprovalChoiceTerminalHelp(
  initialTarget: ApprovalChoiceExampleTarget,
  onEvent?: (event: ApprovalChoiceTerminalHelpEvent) => void,
): ApprovalChoiceTerminalHelp {
  let currentExamples = buildSnapshot(initialTarget);
  let focusedSection: ApprovalChoiceHelpSection = "choices";
  let choiceIndex = 0;
  let scenarioIndex = 0;
  let wasReturned = false;

  function activeRow() {
    return (
      currentExamples.rows[
        clampIndex(choiceIndex, currentExamples.rows.length)
      ] ?? currentExamples.rows[0]!
    );
  }

  function activeScenario() {
    const row = activeRow();
    return (
      row.scenarios[clampIndex(scenarioIndex, row.scenarios.length)] ??
      row.scenarios[0]!
    );
  }

  function emitReturn(): void {
    if (wasReturned) return;
    wasReturned = true;
    onEvent?.({
      type: "return",
      target: Object.freeze({
        scope: currentExamples.scope,
        subjectId: currentExamples.subjectId,
        subjectName: currentExamples.subjectName,
      }),
    });
  }

  function moveWithinFocused(delta: -1 | 1): void {
    if (focusedSection === "choices") {
      choiceIndex = clampIndex(
        choiceIndex + delta,
        currentExamples.rows.length,
      );
      scenarioIndex = clampIndex(scenarioIndex, activeRow().scenarios.length);
      return;
    }
    scenarioIndex = clampIndex(
      scenarioIndex + delta,
      activeRow().scenarios.length,
    );
  }

  function jumpInFocused(edge: "start" | "end"): void {
    if (focusedSection === "choices") {
      choiceIndex = edge === "start" ? 0 : currentExamples.rows.length - 1;
      scenarioIndex = clampIndex(scenarioIndex, activeRow().scenarios.length);
      return;
    }
    scenarioIndex = edge === "start" ? 0 : activeRow().scenarios.length - 1;
  }

  function render(width: number): string[] {
    const safeWidth = Number.isFinite(width)
      ? Math.max(1, Math.floor(width))
      : 1;
    const row = activeRow();
    const scenario = activeScenario();
    const logicalLines: string[] = [];

    logicalLines.push(
      `Approval choices help (read-only): ${currentExamples.subjectName}`,
    );
    logicalLines.push(
      `Scope: ${currentExamples.scope} | Repeat: ${currentExamples.approvedVersion} | Update: ${currentExamples.nextVersion}`,
    );
    logicalLines.push("Read-only help. Nothing is selected or submitted here.");
    logicalLines.push("");

    const choicesPrefix = focusedSection === "choices" ? "[focus]" : "";
    logicalLines.push(
      `Choices (${currentExamples.rows.length}) ${choicesPrefix}`.trim(),
    );
    for (let i = 0; i < currentExamples.rows.length; i += 1) {
      const candidate = currentExamples.rows[i]!;
      const marker = i === choiceIndex ? ">" : " ";
      logicalLines.push(
        renderRowLine(marker, `${candidate.label}: ${candidate.sentence}`),
      );
    }
    logicalLines.push("");

    const scenariosPrefix = focusedSection === "scenarios" ? "[focus]" : "";
    logicalLines.push(
      `Examples for ${row.label} (${row.scenarios.length}) ${scenariosPrefix}`.trim(),
    );
    for (let i = 0; i < row.scenarios.length; i += 1) {
      const candidate = row.scenarios[i]!;
      const marker = i === scenarioIndex ? ">" : " ";
      logicalLines.push(
        renderRowLine(marker, `${candidate.label}: ${candidate.summary}`),
      );
    }
    logicalLines.push(`Why: ${scenario.reason}`);
    logicalLines.push("");

    logicalLines.push(currentExamples.downloadNote);
    logicalLines.push(currentExamples.failedCheck.summary);
    logicalLines.push(currentExamples.failedCheck.reason);
    logicalLines.push(
      "Keys: Tab switch section | Up/Down move | Left/Right example | Enter/Esc/q return to question",
    );

    const rendered: string[] = [];
    for (const line of logicalLines) {
      for (const wrapped of wrapLine(line, safeWidth)) {
        rendered.push(wrapped);
      }
    }
    return rendered;
  }

  function handleInput(data: string): void {
    if (data.length === 0) return;

    if (data === "\t" || data === "\x1b[Z") {
      focusedSection = toggleSection(focusedSection);
      return;
    }

    if (data === "\x1b[A" || data === "k") {
      moveWithinFocused(-1);
      return;
    }

    if (data === "\x1b[B" || data === "j") {
      moveWithinFocused(1);
      return;
    }

    if (data === "\x1b[D" || data === "h") {
      scenarioIndex = clampIndex(
        scenarioIndex - 1,
        activeRow().scenarios.length,
      );
      return;
    }

    if (data === "\x1b[C" || data === "l") {
      scenarioIndex = clampIndex(
        scenarioIndex + 1,
        activeRow().scenarios.length,
      );
      return;
    }

    if (data === "\x1b[H") {
      jumpInFocused("start");
      return;
    }

    if (data === "\x1b[F") {
      jumpInFocused("end");
      return;
    }

    if (
      data === "\x1b" ||
      data === "q" ||
      data === "Q" ||
      data === "\r" ||
      data === "\n"
    ) {
      emitReturn();
    }
    // All other input (space, numbers, text, unknown escapes) is ignored:
    // this help screen never selects or submits an approval choice.
  }

  function setTarget(nextTarget: ApprovalChoiceExampleTarget): void {
    currentExamples = buildSnapshot(nextTarget);
    focusedSection = "choices";
    choiceIndex = 0;
    scenarioIndex = 0;
    wasReturned = false;
  }

  function state(): ApprovalChoiceTerminalHelpState {
    const row = activeRow();
    const scenario = activeScenario();
    return Object.freeze({
      readOnly: true,
      submitted: false,
      preselectedSetting: null,
      scope: currentExamples.scope,
      subjectId: currentExamples.subjectId,
      subjectName: currentExamples.subjectName,
      approvedVersion: currentExamples.approvedVersion,
      nextVersion: currentExamples.nextVersion,
      focusedSection,
      focusedChoiceSetting: row.setting,
      focusedScenario: scenario.scenario,
      choicesCount: currentExamples.rows.length,
      scenariosCount: row.scenarios.length,
      returned: wasReturned,
    });
  }

  return {
    render,
    handleInput,
    setTarget,
    state,
    examples: () => currentExamples,
    returned: () => wasReturned,
  };
}
