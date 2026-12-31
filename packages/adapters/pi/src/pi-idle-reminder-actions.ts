import type { ActionValues } from "../../../picker/src/picker-view.ts";
import {
  startReminderIdleDelivery,
  type ReminderIdleDeliveryOptions,
} from "../../../picker/src/reminder-idle-delivery.ts";
import {
  repoPage,
  type ReminderMessage,
} from "../../../picker/src/star-reminder-view.ts";
import { createScreen, type ScreenView } from "./screen.ts";

export type PiIdleReminderScreen = Pick<
  ReturnType<typeof createScreen>,
  "render" | "handleInput"
>;

export type PiIdleReminderOptions = Omit<
  ReminderIdleDeliveryOptions,
  "show" | "cancelQueuedDisplay"
> & {
  /**
   * Mount in the Pi terminal only. A null screen dismisses the reminder.
   * If routing switches before an async mount or clear finishes, call
   * takeInput at the switch. First input to a screen also signals handoff.
   * While Pi owns input, pass its chunks to observeTerminalInput so a
   * paste can end between reminders.
   */
  onScreenChange(
    screen: PiIdleReminderScreen | null,
    takeInput: () => void,
  ): void | Promise<void>;
  openDestination(url: string): void | Promise<void>;
};

function reminderView(title: string, message: ReminderMessage): ScreenView {
  return {
    title,
    query: "",
    notices: [message.text],
    rows: [
      {
        id: "repository",
        text: message.repo,
        detail: "Opens separately on GitHub",
        selected: false,
      },
    ],
    actions: [
      { id: "star", label: title, enabled: true, confirm: false },
      { id: "not-now", label: "Not now", enabled: true, confirm: false },
      {
        id: "never",
        label: "Don't ask again",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

// A paste and its split delimiters belong to the terminal stream. A null
// keyboard tracks framing while Pi owns input without dispatching any keys.
function createReminderInput() {
  const start = "\x1b[200~";
  const end = "\x1b[201~";
  const escape = "\x1b";
  // A split control sequence such as Down or Shift+Tab is also a single key.
  const controlKey = /^\x1b\[[0-?]*[ -/]*[@-~]$/u;
  const navigation = /\t|\x1b(?:\[[ABCDFHZ]|\[[14]~|O[CDFH])/gu;
  let marker = start;
  let prefix = "";
  let owner: PiIdleReminderScreen | null = null;
  let escapeTimer: ReturnType<typeof setTimeout> | undefined;

  return (keyboard: PiIdleReminderScreen | null, data: string) => {
    clearTimeout(escapeTimer);
    let remaining = prefix + data;
    if (prefix && marker === start) {
      // Keep the original Escape and keyboard until the prefix resolves.
      if (remaining !== start && start.startsWith(remaining)) {
        prefix = remaining;
        return;
      }
      // Across screens only a possible paste delimiter can continue.
      if (owner !== keyboard && !remaining.startsWith(start)) remaining = data;
    }
    let splitEscape = owner !== null && owner === keyboard;
    prefix = "";
    owner = null;

    function forward(segment: string) {
      if (!keyboard || !segment) return;
      // Split only complete runs of navigation keys. Never extract a
      // Return or a movement from a chunk of mixed text.
      const moves = segment.match(navigation);
      if (moves && moves.join("") === segment) {
        for (const move of moves) keyboard.handleInput(move);
        return;
      }
      // A delimiter or a control character such as Return ends a standalone
      // Escape. Never forward the pair as a single unknown key.
      if (
        /\x1b(?:$|[\x00-\x1f\x7f])/u.test(segment) ||
        (splitEscape && !controlKey.test(segment))
      ) {
        keyboard.handleInput(escape);
      } else {
        keyboard.handleInput(segment);
      }
    }

    // Skip paste bodies, including complete pastes between ordinary keys.
    let index;
    while ((index = remaining.indexOf(marker)) >= 0) {
      if (marker === start) forward(remaining.slice(0, index));
      splitEscape = false;
      remaining = remaining.slice(index + marker.length);
      marker = marker === start ? end : start;
    }

    const lastEscape = remaining.lastIndexOf(escape);
    if (lastEscape >= 0 && marker.startsWith(remaining.slice(lastEscape))) {
      prefix = remaining.slice(lastEscape);
      remaining = remaining.slice(0, lastEscape);
    }
    if (marker === end) return;
    if (prefix) owner = keyboard;
    if (keyboard && prefix === escape) {
      // The timeout belongs to this keyboard. A replacement may still
      // receive the rest of the opener after this timer fires.
      escapeTimer = setTimeout(() => keyboard.handleInput(escape), 30);
    }
    forward(remaining);
  };
}

/** The host signals work resumption with markWorkStarted and disposes on exit. */
export function startPiIdleReminderActions(options: PiIdleReminderOptions) {
  const {
    onScreenChange,
    openDestination,
    getMessage,
    onError,
    isAgentWorking,
  } = options;
  const handleInput = createReminderInput();
  let active: PiIdleReminderScreen | null = null;
  let pending: { message: ReminderMessage; cancel(): void } | undefined;

  function report(error: unknown): void {
    try {
      onError?.(error);
    } catch {
      // An optional reminder must not interrupt the session.
    }
  }

  // Invalidate input immediately, but give the host only one change at a time.
  let hostScreen: PiIdleReminderScreen | null = null;
  let inputScreen: PiIdleReminderScreen | null = null;
  let handoff: (() => void) | undefined;
  let changing = false;
  const waiting: (() => void)[] = [];
  const settled: (() => void)[] = [];

  async function changeScreen(
    mount: {
      screen: PiIdleReminderScreen;
      cancelled: Promise<void>;
      recheck: () => Promise<boolean>;
    } | null,
  ): Promise<void> {
    const next = mount?.screen ?? null;
    const queued = changing;
    if (queued) await new Promise<void>((resume) => waiting.push(resume));
    changing = true;
    try {
      // A replacement can supersede a queued clear as well as a mount.
      if (next === hostScreen || next !== active) return;
      if (queued && mount) {
        // Only eligibility is interruptible. The host still owns the terminal
        // until its actual mount or clear callback settles.
        const eligible = await Promise.race([mount.recheck(), mount.cancelled]);
        if (next !== active) return;
        if (!eligible || (isAgentWorking && isAgentWorking() !== false)) {
          dismiss();
          return;
        }
      }
      // Keep the old input route through a pending or failed host change.
      // Only a handoff to the still-active mount ends its cancellation window.
      hostScreen = next;
      const takeInput = () => {
        if (handoff !== takeInput) return;
        handoff = undefined;
        inputScreen = next;
        if (next && active === next) pending = undefined;
      };
      handoff = takeInput;
      const update = onScreenChange(next, takeInput);
      if (update) await update;
      takeInput();
    } catch (error) {
      // Queue cleanup before releasing anyone waiting for the terminal.
      if (next && next === active) dismiss();
      throw error;
    } finally {
      handoff = undefined;
      const resume = waiting.shift();
      if (resume) resume();
      else {
        changing = false;
        for (const resolve of settled.splice(0)) resolve();
      }
    }
  }

  function retire(): void {
    active = null;
    pending?.cancel();
    pending = undefined;
  }

  function dismiss(values?: ActionValues): void {
    if (!active) return;
    retire();
    // The host may dispose synchronously when it unmounts the screen.
    if (values) void delivery.handleAnswer(values).catch(report);
    void changeScreen(null).catch(report);
  }

  const delivery = startReminderIdleDelivery({
    ...options,
    cancelQueuedDisplay() {
      const queued = pending?.message;
      if (queued) dismiss();
      return queued;
    },
    async getMessage() {
      // Keep the destination and both answers bound to the same snapshot.
      const message = await getMessage();
      return message && { ...message };
    },
    async show(view, message, cancelBeforeDisplay, recheck) {
      const destination = repoPage(message.repo);
      let opening = false;
      async function open(): Promise<void> {
        if (opening) return;
        opening = true;
        try {
          await openDestination(destination);
        } catch (error) {
          report(error);
        } finally {
          opening = false;
        }
      }

      const keyboard = createScreen(
        reminderView(view.title, message),
        (event) => {
          // A retired keyboard may still receive input or a delayed Escape.
          if (active !== screen) return;
          if (event.type === "close") {
            dismiss();
          } else if (event.type === "action") {
            if (event.actionId === "star") {
              void open();
            } else {
              dismiss({ message: [message.id], answer: [event.actionId] });
            }
          }
        },
      );

      // A host may retain an old screen across dismissal or replacement.
      const screen: PiIdleReminderScreen = {
        render: (width) => (active === screen ? keyboard.render(width) : []),
        handleInput(data) {
          // Until handoff the host still routes paste delimiters here.
          // Only the active screen can act on the resulting events.
          if (!data) return;
          if (hostScreen === screen) handoff?.();
          if (inputScreen === screen)
            handleInput(active === screen ? keyboard : null, data);
        },
      };
      retire();
      active = screen;
      const cancelled = new Promise<void>((resolve) => {
        pending = {
          message,
          cancel() {
            cancelBeforeDisplay();
            resolve();
          },
        };
      });
      await changeScreen({ screen, cancelled, recheck });
    },
  });

  return {
    subscribed: delivery.subscribed,
    ...(!delivery.subscribed && { reason: delivery.reason }),
    /** Observe paste delimiters on Pi's input route between screens. */
    observeTerminalInput(data: string) {
      if (!inputScreen && data) handleInput(null, data);
    },
    /** Signal changes to either presence or the opt-out preference. */
    invalidateEligibility: delivery.invalidateEligibility,
    markWorkStarted() {
      delivery.markWorkStarted();
      dismiss();
    },
    /** Safe to await inside onScreenChange, even during dismissal. */
    dispose() {
      const disposed = delivery.dispose();
      dismiss();
      return disposed;
    },
    /** After dispose(), await this outside onScreenChange before reusing the terminal. */
    waitForScreenUpdates(): Promise<void> {
      if (!changing) return Promise.resolve();
      return new Promise((resolve) => settled.push(resolve));
    },
  };
}
