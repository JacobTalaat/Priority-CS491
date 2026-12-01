// The Appearance setting: System, Light or Dark, like the iOS app. It lives in
// this browser's localStorage, and the inline script in the root layout applies
// it to <html data-theme> before the first paint, so a light page never flashes
// dark. Dark is the design's default; globals.css overrides it for "light".

export type ThemePreference = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "priority-theme";

// Fired on window when this tab changes the setting, so every reader updates.
export const THEME_CHANGE_EVENT = "priority-theme-change";

export const THEME_OPTIONS: { value: ThemePreference; label: string; description: string }[] = [
  { value: "system", label: "System", description: "Match this device's light or dark setting." },
  { value: "light", label: "Light", description: "Always light." },
  { value: "dark", label: "Dark", description: "Always dark." },
];

// Anything other than "light" or "dark", including nothing saved, is System.
export function parseThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export function resolveTheme(preference: ThemePreference, systemPrefersLight: boolean): "light" | "dark" {
  if (preference === "system") {
    return systemPrefersLight ? "light" : "dark";
  }
  return preference;
}

// Storage can be unavailable (private windows, blocked site data), so every
// access is guarded and falls back to System.
export function readThemePreference(): ThemePreference {
  try {
    return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

function systemPrefersLight(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: light)").matches;
}

export function applyTheme(preference: ThemePreference): void {
  document.documentElement.dataset.theme = resolveTheme(preference, systemPrefersLight());
}

export function saveThemePreference(preference: ThemePreference): void {
  try {
    if (preference === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // Still applied for this page; it just won't be remembered.
  }
  applyTheme(preference);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

// Runs in <head> before anything paints. It mirrors readThemePreference and
// applyTheme, and keeps following the device while the setting is System,
// including changes made in another tab.
export const THEME_SCRIPT = `(function(){var d=document.documentElement,k=${JSON.stringify(
  THEME_STORAGE_KEY,
)},q=window.matchMedia?window.matchMedia("(prefers-color-scheme: light)"):null;function p(){try{var t=localStorage.getItem(k);return t==="light"||t==="dark"?t:"system"}catch(e){return "system"}}function a(){var t=p();d.setAttribute("data-theme",t==="system"?(q&&q.matches?"light":"dark"):t)}a();if(q&&q.addEventListener)q.addEventListener("change",a);window.addEventListener("storage",function(e){if(e.key===k||e.key===null)a()})})()`;
