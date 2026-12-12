import { useCallback, useEffect, useState, useRef } from "react";

export type BrowseTab = "likes" | "feed" | "favorites" | "history" | "explorer";
export type Tab = BrowseTab | "admin" | "sync" | "collect";
type Page = {
  tab: Tab;
  homeBrowse: boolean;
  folder: string;
  sourceId: string;
  setup?: "source" | "cloud";
};
const home: Page = { tab: "feed", homeBrowse: false, folder: "", sourceId: "" };

// Only navigation belongs in history. Media lists and form values stay in memory.
export function useNavigation() {
  const [page, setPage] = useState(home);
  const [restore, setRestore] = useState<number | null>(null);
  useEffect(() => {
    history.replaceState({ page: home }, "");
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const pop = (e: PopStateEvent) => {
      setPage(e.state?.page ?? home);
      setRestore(e.state?.y ?? 0);
    };
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("popstate", pop);
      history.scrollRestoration = previous;
    };
  }, []);
  const go = useCallback((next: Page, replace = false) => {
    if (replace) history.replaceState({ page: next }, "");
    else {
      history.replaceState({ ...history.state, y: window.scrollY }, "");
      history.pushState({ page: next }, "");
    }
    setPage(next);
    setRestore(0);
  }, []);
  return { page, go, restore, setRestore };
}

// Only the innermost overlay should consume a Back event.
const layers: Array<() => boolean | void> = [];
let unwinding = 0;
function onLayerBack(event: PopStateEvent) {
  event.stopImmediatePropagation();
  if (unwinding) unwinding--;
  else {
    const dismiss = layers.at(-1);
    if (dismiss?.() === false)
      history.pushState({ ...history.state, overlay: true }, "");
    else layers.pop();
  }
  if (!layers.length && !unwinding)
    window.removeEventListener("popstate", onLayerBack, true);
}

export function useBackLayer(open: boolean, dismiss: () => boolean | void) {
  const handler = useRef(dismiss);
  handler.current = dismiss;
  useEffect(() => {
    if (!open) return;
    const back = () => handler.current();
    const timer = window.setTimeout(() => {
      history.pushState({ ...history.state, overlay: true }, "");
      layers.push(back);
      window.addEventListener("popstate", onLayerBack, true);
    }, 0);
    return () => {
      clearTimeout(timer);
      const i = layers.indexOf(back);
      if (i < 0) return;
      layers.splice(i, 1);
      if (history.state?.overlay) {
        unwinding++;
        history.back();
      }
    };
  }, [open, handler]);
}
