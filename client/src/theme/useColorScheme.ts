import { useLayoutEffect, useSyncExternalStore } from "react";
import { useStore, type DiffTheme } from "../stores/useStore";

export type ColorScheme = "light" | "dark";
export type AppearanceMode = ColorScheme | "system";

function subscribe(callback: () => void) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export function useColorScheme(): ColorScheme {
  const mode = useStore((state) => state.appearanceMode);
  const systemDark = useSyncExternalStore(subscribe, () => window.matchMedia("(prefers-color-scheme: dark)").matches, () => false);
  return mode === "system" ? (systemDark ? "dark" : "light") : mode;
}

export function useApplyColorScheme() {
  const scheme = useColorScheme();
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = scheme;
    document.documentElement.style.colorScheme = scheme;
  }, [scheme]);
}

export function useCodeTheme(): DiffTheme {
  const preferred = useStore((state) => state.diffTheme);
  return useColorScheme() === "light" ? "github-light" : preferred === "github-light" ? "github-dark" : preferred;
}
