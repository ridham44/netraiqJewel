// Theme (light / dark) for the whole app, kept in localStorage, and the app's text (English only, lib/i18n.ts).
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { UI, type UiKey } from "@/lib/i18n";
import { THEME_KEY } from "@/lib/theme";

export type Theme = "light" | "dark";

type Prefs = { theme: Theme; setTheme: (t: Theme) => void; t: (k: UiKey) => string };
const Ctx = createContext<Prefs | null>(null);

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("light");
  useEffect(() => {
    document.documentElement.lang = "en";
    setThemeState(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  }, []);
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  }, []);
  const t = useCallback((k: UiKey) => UI[k] ?? k, []);
  return <Ctx.Provider value={{ theme, setTheme, t }}>{children}</Ctx.Provider>;
}

export function usePrefs(): Prefs {
  const p = useContext(Ctx);
  if (!p) throw new Error("usePrefs outside PrefsProvider");
  return p;
}
