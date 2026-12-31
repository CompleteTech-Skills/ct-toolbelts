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
   * Reuse one object per terminal input stream across sessions. This defaults
   * to onScreenChange, so supply it if that callback changes or is shared.
   */
  terminal?: object;
  /**
   * Mount in the Pi terminal only. A null screen dismisses the reminder.
   * If routing switches before an async mount or clear finishes, call
   * takeInput at the switch. First input to a screen also signals handoff.
   * While Pi owns input, pass chunks to observeTerminalInput, switching to
   * the new controller when the next session starts.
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

// Only paste framing survives a session. Never retain a keyboard or its
// callbacks on a long-lived terminal.
type PasteState = { marker: string; prefix: string };
const terminalPastes = new WeakMap<object, PasteState>();

type PendingKey = {
  keyboard: PiIdleReminderScreen;
  prefix: string;
  mixed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

function createReminderInput(terminal: object) {
  const start = "\x1b[200~";
  const end = "\x1b[201~";
  const escape = "\x1b";
  const controlKey = /^\x1b\[[0-?]*[ -/]*[@-~]$/u;
  const navigation = /[\t\b\x7f]|\x1b(?:\[[ABCDFHZ]|\[[134]~|O[ABCDFH])/gu;
  // Escape and ESC [ are already possible paste delimiters.
  const partialNavigation = /^\x1b(?:\[[134]|O)$/u;

  function hasInterruptedKey(segment: string): boolean {
    // A trailing prefix is buffered before forwarding. Any prefix left here
    // ended at a control character or the start of another escape sequence.
    for (const [prefix] of segment.matchAll(/\x1b[^\x00-\x1f\x7f-\x9f]*/gu)) {
      if (start.startsWith(prefix) || partialNavigation.test(prefix))
        return true;
    }
    return false;
  }

  // Take a copy so even a retained observer or a failed clear from the
  // previous session can no longer change the new session's framing.
  const paste = { marker: start, prefix: "", ...terminalPastes.get(terminal) };
  terminalPastes.set(terminal, paste);
  let pendingKey: PendingKey | undefined;

  function detach() {
    clearTimeout(pendingKey?.timer);
    pendingKey = undefined;
  }

  function handleInput(keyboard: PiIdleReminderScreen | null, data: string) {
    let key = pendingKey?.keyboard === keyboard ? pendingKey : undefined;
    detach();
    let remaining = (key?.prefix ?? paste.prefix) + data;
    if (
      !key &&
      paste.prefix &&
      paste.marker === start &&
      !remaining.startsWith(start)
    ) {
      // Across keyboards only a possible paste opener can continue.
      if (start.startsWith(remaining)) {
        paste.prefix = remaining;
        return;
      }
      remaining = data;
    }
    paste.prefix = "";

    function forward(segment: string, suffix = "") {
      if (!keyboard) return;
      // Split only complete runs of navigation and editing keys. Never extract a
      // Return or a movement from a chunk of mixed text.
      const moves = segment.match(navigation);
      const onlyMoves = moves && moves.join("") === segment;
      if (suffix) {
        // A split key can still resolve to Escape after text, but its
        // continuation must not turn mixed input into navigation.
        pendingKey = {
          keyboard,
          prefix: suffix,
          mixed: key?.mixed || (!!segment && !onlyMoves),
        };
        if (suffix === escape) {
          pendingKey.timer = setTimeout(() => keyboard.handleInput(escape), 30);
        }
      }
      if (!segment) return;
      if (onlyMoves) {
        if (key?.mixed) return;
        // The screen expects CSI for Up and Down in either cursor key mode.
        for (const move of moves)
          keyboard.handleInput(move.replace("\x1bO", "\x1b["));
        return;
      }
      const startsWithMove = moves && segment.startsWith(moves[0]);
      if (
        hasInterruptedKey(segment) ||
        (key && !startsWithMove && !controlKey.test(segment))
      ) {
        keyboard.handleInput(escape);
      } else if (!suffix || segment !== "\r") {
        keyboard.handleInput(segment);
      }
    }

    // Skip paste bodies, including complete pastes between ordinary keys.
    let index;
    while ((index = remaining.indexOf(paste.marker)) >= 0) {
      if (paste.marker === start) forward(remaining.slice(0, index));
      key = undefined;
      remaining = remaining.slice(index + paste.marker.length);
      paste.marker = paste.marker === start ? end : start;
    }

    const lastEscape = remaining.lastIndexOf(escape);
    const suffix = lastEscape < 0 ? "" : remaining.slice(lastEscape);
    if (paste.marker.startsWith(suffix)) paste.prefix = suffix;
    if (paste.marker === end || !keyboard) return;
    if (paste.prefix || partialNavigation.test(suffix)) {
      forward(remaining.slice(0, lastEscape), suffix);
    } else {
      forward(remaining);
    }
  }

  return { handleInput, detach };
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
  const input = createReminderInput(options.terminal ?? onScreenChange);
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
    input.detach();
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
            input.handleInput(active === screen ? keyboard : null, data);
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
      if (!inputScreen && data) input.handleInput(null, data);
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
