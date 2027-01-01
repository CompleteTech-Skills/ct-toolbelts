import {
  el,
  renderPage,
  renderUpdate,
  type PickerUpdate,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import type { SourceScore } from "../../connectors/src/connector-contract.ts";

function isElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function isolateAuto(value: string): ViewElement {
  return el("span", { dir: "auto" }, value);
}

function isolateScore(score: SourceScore & { source: string }): ViewElement {
  const children: ViewNode[] = [
    isolateAuto(score.source),
    ": ",
    isolateAuto(score.label),
    " ",
    el(
      "span",
      { dir: typeof score.value === "number" ? "ltr" : "auto" },
      String(score.value),
    ),
  ];
  if (score.max !== undefined) {
    children.push(" / ", el("span", { dir: "ltr" }, String(score.max)));
  }
  return el("li", {}, ...children);
}

function isolateSources(sources: readonly string[]): ViewNode[] {
  const children: ViewNode[] = [];
  sources.forEach((source, index) => {
    if (index > 0) children.push(", ");
    children.push(isolateAuto(source));
  });
  return children;
}

function transformSearchForm(node: ViewElement): ViewElement {
  return {
    ...node,
    children: node.children.map((child) => {
      if (
        isElement(child) &&
        child.tag === "input" &&
        child.attrs.id === "search-text"
      ) {
        return {
          ...child,
          attrs: { ...child.attrs, dir: "auto" },
        };
      }
      return child;
    }),
  };
}

function transformSkippedSection(
  node: ViewElement,
  skipped: readonly SkippedSource[],
): ViewElement {
  return {
    ...node,
    children: node.children.map((child) => {
      if (!isElement(child) || child.tag !== "ul") return child;
      return {
        ...child,
        children: child.children.map((item, index) => {
          const entry = skipped[index];
          if (
            !entry ||
            !isElement(item) ||
            item.tag !== "li" ||
            item.attrs.id !== `skipped-${index}`
          ) {
            return item;
          }
          const raw = item.children[0];
          const prefix = `${entry.source}: `;
          const suffix =
            typeof raw === "string" && raw.startsWith(prefix)
              ? raw.slice(entry.source.length)
              : "";
          return {
            ...item,
            children: [isolateAuto(entry.source), suffix],
          };
        }),
      };
    }),
  };
}

function transformDefinitionList(dl: ViewElement, row: ResultRow): ViewElement {
  let currentLabel = "";
  return {
    ...dl,
    children: dl.children.map((child) => {
      if (!isElement(child)) return child;
      if (child.tag === "dt") {
        currentLabel =
          typeof child.children[0] === "string" ? child.children[0] : "";
        return child;
      }
      if (child.tag !== "dd") return child;
      if (currentLabel === "Provider" && row.provider !== null) {
        return { ...child, children: [isolateAuto(row.provider)] };
      }
      if (currentLabel === "Sources" && row.sources.length > 0) {
        return { ...child, children: isolateSources(row.sources) };
      }
      if (currentLabel === "Trust") {
        return { ...child, children: [isolateAuto(row.trust)] };
      }
      return child;
    }),
  };
}

function transformResultRow(
  item: ViewElement,
  index: number,
  row: ResultRow,
): ViewElement {
  const checkboxId = `result-item-${index}`;
  return {
    ...item,
    children: item.children.map((child) => {
      if (!isElement(child)) return child;
      if (child.tag === "h3" && child.attrs.id === `result-name-${index}`) {
        return { ...child, children: [isolateAuto(row.name)] };
      }
      if (
        child.tag === "p" &&
        child.attrs.id === `result-description-${index}` &&
        row.description !== undefined
      ) {
        return { ...child, children: [isolateAuto(row.description)] };
      }
      if (child.tag === "dl") {
        return transformDefinitionList(child, row);
      }
      if (child.tag === "ul" && child.attrs.id === `result-scores-${index}`) {
        return {
          ...child,
          children: row.scores.map((score) => isolateScore(score)),
        };
      }
      if (child.tag === "div") {
        return {
          ...child,
          children: child.children.map((inner) => {
            if (
              isElement(inner) &&
              inner.tag === "label" &&
              inner.attrs.for === checkboxId &&
              inner.children[0] === "Select "
            ) {
              return {
                ...inner,
                children: ["Select ", isolateAuto(row.name)],
              };
            }
            return inner;
          }),
        };
      }
      return child;
    }),
  };
}

function transformResultsList(
  ol: ViewElement,
  rows: readonly ResultRow[],
): ViewElement {
  return {
    ...ol,
    children: ol.children.map((item, index) => {
      const row = rows[index];
      if (
        !row ||
        !isElement(item) ||
        item.tag !== "li" ||
        item.attrs.id !== `result-${index}`
      ) {
        return item;
      }
      return transformResultRow(item, index, row);
    }),
  };
}

/**
 * Composes the existing search view and isolates user-visible values with
 * supported elements and direction attributes so adjoining labels, numeric
 * scores, and source names keep their reading order.
 */
export function mixedDirectionSearchView(state: SearchState): PickerView {
  const base = searchView(state);
  const body = base.body.map((node) => {
    if (!isElement(node)) return node;
    if (node.tag === "form") {
      return transformSearchForm(node);
    }
    if (state.state === "loading" && node.tag === "p") {
      if (node.children[0] === "Searching for ") {
        return {
          ...node,
          children: ["Searching for ", isolateAuto(state.text), "..."],
        };
      }
      return node;
    }
    if (
      state.state === "error" &&
      node.tag === "p" &&
      node.attrs.class === "error"
    ) {
      if (node.children[0] === "Search failed: ") {
        return {
          ...node,
          children: ["Search failed: ", isolateAuto(state.message)],
        };
      }
      return node;
    }
    if (state.state === "results" || state.state === "offline") {
      if (
        node.tag === "section" &&
        node.attrs["aria-label"] === "Skipped sources"
      ) {
        return transformSkippedSection(node, state.skipped);
      }
      if (node.tag === "ol" && node.attrs.id === "search-results") {
        return transformResultsList(node, state.rows);
      }
    }
    return node;
  });

  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}

export function renderMixedDirectionSearchPage(state: SearchState): string {
  return renderPage(mixedDirectionSearchView(state));
}

export function renderMixedDirectionSearchUpdate(
  state: SearchState,
): PickerUpdate {
  return renderUpdate(mixedDirectionSearchView(state));
}
