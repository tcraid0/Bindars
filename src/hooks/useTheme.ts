import { useEffect, useCallback, useRef } from "react";
import { storeSet, storeTryGet } from "../lib/store";
import type { Theme } from "../types";
import { useDeferredState } from "./useDeferredState";
import type { StatePause } from "./useDeferredState";

const STORE_KEY = "theme";
const THEMES: Theme[] = ["light", "sepia", "dark", "deep-dark"];

function getInitialTheme(): Theme {
  // Keep in sync with the pre-paint bootstrap script in index.html.
  // Sync check from localStorage for instant render; async Tauri store load follows
  let stored: string | null = null;
  try {
    stored = localStorage.getItem("bindars-theme") || localStorage.getItem("markdown-reader-theme");
  } catch {
    stored = null;
  }

  if (stored && THEMES.includes(stored as Theme)) {
    return stored as Theme;
  }
  if (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches) {
    return "dark";
  }
  return "light";
}

export function useTheme(pause?: StatePause) {
  const [theme, setThemeState] = useDeferredState<Theme>(getInitialTheme, pause);
  const [themeChosen, setThemeChosen] = useDeferredState(false, pause);
  // Set by the first user theme change this session. The stored value that
  // finishes loading afterwards must never overwrite that newer intent.
  const userUpdatedRef = useRef(false);
  // Tracks the last visible theme until the user acts, then tracks user intent
  // synchronously so a queued hydration update cannot become a cycle's base.
  const currentThemeRef = useRef(theme);
  // Store persistence stays disabled until the stored value has been read
  // successfully (or a user has chosen a theme), so a temporary startup
  // default cannot overwrite a saved theme after a delayed or failed read.
  const [storeWriteEnabled, setStoreWriteEnabled] = useDeferredState(false, pause);

  // Load from Tauri store on mount (overrides localStorage if present)
  useEffect(() => {
    let active = true;
    storeTryGet<Theme>(STORE_KEY).then((result) => {
      if (!active) {
        return;
      }
      if (!result.ok) {
        console.warn(`[store] Failed to get "${STORE_KEY}":`, result.error);
        return;
      }
      const stored = result.value;
      if (!userUpdatedRef.current && stored && THEMES.includes(stored)) {
        setThemeState(stored);
      }
      setStoreWriteEnabled(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme === "light" ? "" : theme);
    document.documentElement.style.backgroundColor = "var(--bg-primary)";
    if (!userUpdatedRef.current) {
      currentThemeRef.current = theme;
    }
    try {
      localStorage.setItem("bindars-theme", theme);
    } catch {
      // Storage may be unavailable in restricted environments.
    }
    if (storeWriteEnabled) {
      storeSet(STORE_KEY, theme);
    }
  }, [theme, storeWriteEnabled]);

  // User-facing theme change: record user intent so a late stored value
  // cannot overwrite it, and enable persistence for the chosen value.
  const applyUserTheme = useCallback((nextTheme: Theme) => {
    userUpdatedRef.current = true;
    currentThemeRef.current = nextTheme;
    setThemeChosen(true);
    setStoreWriteEnabled(true);
    setThemeState(nextTheme);
  }, []);

  const cycleTheme = useCallback(() => {
    const idx = THEMES.indexOf(currentThemeRef.current);
    applyUserTheme(THEMES[(idx + 1) % THEMES.length]);
  }, [applyUserTheme]);

  const setTheme = useCallback((t: Theme) => {
    applyUserTheme(t);
  }, [applyUserTheme]);

  return { theme, setTheme, cycleTheme, themeChosen };
}
