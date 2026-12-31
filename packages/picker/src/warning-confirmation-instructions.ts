import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

const CLICK_INSTRUCTION = "Confirm with a click before loading.";
const WAITING_INSTRUCTION =
  "Waiting for a person to confirm before loading, or request fewer items.";

export function confirmationInstruction(warning: ScoreWarning): string | null {
  switch (warning.confirm) {
    case "click":
      return CLICK_INSTRUCTION;
    case "waiting":
      return WAITING_INSTRUCTION;
    case "none":
      return null;
  }
}

export function warningTextWithConfirmationInstructions(
  warning: ScoreWarning,
): string {
  const base = scoreWarningText(warning);
  const instruction = confirmationInstruction(warning);
  return instruction === null ? base : `${base} ${instruction}`;
}
