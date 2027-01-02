/** Read-only schema inspection from exact version matches. */
import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";
import { toolSchemaComparisonSection } from "./notice-tool-schema-comparison.ts";
import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
  renderNoticeUnreadChangeReturnView,
  type NoticeUnreadChangeReturnState,
  type ResolvedUnreadChange,
} from "./notice-unread-change-return.ts";
import {
  applyNoticeVersionFindAction,
  FIND_NOTICE_VERSION_ACTION,
  renderNoticeVersionFindView,
} from "./notice-version-find.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  actionForm,
  el,
  PICKER_MAIN_ID,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export type NoticeSchemaDefinitions = {
  readonly before?: ToolDefinition | null;
  readonly after?: ToolDefinition | null;
};

// The shared picker restores matching controls. Here Back is replaced by
// Inspect, so focus the selected row's button after the results are redrawn.
const searchScript = `${PICKER_SCRIPT}
const searchMain = document.getElementById("${PICKER_MAIN_ID}");
new MutationObserver(() => {
  searchMain.querySelector('li[aria-current="true"] button')?.focus();
}).observe(searchMain, { childList: true });`;

async function schemaDetails(
  entry: ResolvedUnreadChange,
  definitions: ReadonlyMap<string, NoticeSchemaDefinitions>,
  compare: typeof toolSchemaComparisonSection,
): Promise<ViewElement> {
  try {
    const pair = definitions.get(entry.changeKey);
    if (pair?.before && pair.after) {
      // Both fingerprint checks and the subsequent diff must see the same data.
      const { before, after } = structuredClone({
        before: pair.before,
        after: pair.after,
      });
      const section = await compare(entry.notice, before, after);
      // The comparator's fallback paragraph repeats the existing notice text.
      if (section && section.tag !== "p") {
        return el("section", {}, el("h3", {}, "Schema changes"), section);
      }
    }
  } catch {
    // Keep the warning usable even if the local evidence cannot be compared.
  }
  return el("p", {}, "Schema details are unavailable.");
}

function restoredMatches(
  matches: PickerView,
  index: number,
  announcement: string | null,
): PickerView {
  return {
    ...matches,
    announcement,
    body: matches.body.map((node) => {
      if (typeof node === "string" || node.tag !== "ol") return node;
      return {
        ...node,
        children: node.children.map((row, i) => {
          if (i !== index || typeof row === "string") return row;
          return el(
            "li",
            { ...row.attrs, "aria-current": "true" },
            el("strong", {}, "Last viewed"),
            ...row.children,
          );
        }),
      };
    }),
  };
}

/**
 * Search one unread snapshot. Local definition pairs are keyed by changeKey
 * (item identity and both ordered versions), never by a shared fingerprint.
 */
export function createNoticeSchemaFindReturn(
  unread: NoticeUnreadChangeReturnState,
  definitions: ReadonlyMap<string, NoticeSchemaDefinitions>,
  compare = toolSchemaComparisonSection,
): PickerHandlers {
  let matches = renderNoticeVersionFindView([]);
  let view = matches;
  const initial = createNoticeUnreadChangeReturn([]);
  let selection = initial;

  return {
    page: async () => renderPage(view),
    script: searchScript,
    style: PICKER_STYLE,
    actions: {
      async [FIND_NOTICE_VERSION_ACTION](values) {
        const found = applyNoticeVersionFindAction(unread, values);
        if (found) {
          // Resolve inspection and return positions within the filtered list.
          selection = {
            ...initial,
            entries: found.results.map((result) => result.entry),
          };
          matches = found.view;
          view = matches;
        }
        return renderUpdate(view);
      },

      async [OPEN_CHANGE_COMPARISON_ACTION](values) {
        const detail = applyNoticeUnreadChangeReturnAction(selection, values);
        if (
          detail === selection ||
          detail.mode !== "detail" ||
          detail.activeIndex === null
        ) {
          return renderUpdate(view);
        }
        selection = detail;
        const entry = detail.entries[detail.activeIndex];
        const warning = renderNoticeUnreadChangeReturnView(detail);
        const back = actionForm(
          RETURN_TO_CHANGE_LIST_ACTION,
          {},
          el(
            "button",
            { type: "submit" },
            `Back to match ${detail.activeIndex + 1} of ${detail.entries.length}`,
          ),
        );
        const body = warning.body.filter(
          (node) => typeof node === "string" || node.tag !== "form",
        );
        view = { ...warning, body: [...body, back] };

        if (
          entry.kind === "tool" &&
          entry.notice.changedFields.some(
            (field) => field === "inputSchema" || field === "outputSchema",
          )
        ) {
          const section = await schemaDetails(entry, definitions, compare);
          // Each open creates a new detail object, even for a reopened change.
          if (selection === detail) {
            view = { ...warning, body: [...body, section, back] };
          }
        }
        return renderUpdate(view);
      },

      async [RETURN_TO_CHANGE_LIST_ACTION](values) {
        if (selection.mode === "detail") {
          const returned = applyNoticeUnreadChangeReturnAction(
            selection,
            values,
          );
          if (
            returned.lastOutcome === "restored" &&
            returned.activeIndex !== null
          ) {
            selection = returned;
            view = restoredMatches(
              matches,
              returned.activeIndex,
              returned.message,
            );
          }
        }
        return renderUpdate(view);
      },
    },
  };
}
