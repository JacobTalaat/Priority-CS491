"use client";

import { useSyncExternalStore } from "react";
import {
  THEME_CHANGE_EVENT,
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "@/lib/theme";
import styles from "./settings.module.css";

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

// The server can't see this browser's setting, so it renders System and the
// browser corrects it right after hydration.
const serverSnapshot = (): ThemePreference => "system";

// System, Light or Dark for this browser, the same choice the iOS app offers.
export function Appearance() {
  const preference = useSyncExternalStore(subscribe, readThemePreference, serverSnapshot);

  return (
    <section className={styles.section} aria-labelledby="appearance-heading">
      <div className={styles.sectionHeader}>
        <h2 id="appearance-heading" className={styles.sectionTitle}>
          Appearance
        </h2>
      </div>
      <p className={styles.sectionNote}>Saved in this browser. The iOS app has its own setting.</p>
      <div className={styles.preferenceForm}>
        <fieldset className={styles.preferenceOptions}>
          <legend className={styles.preferenceLegend}>Theme</legend>
          {THEME_OPTIONS.map(({ value, label, description }) => (
            <label className={styles.preferenceOption} key={value}>
              <span className={styles.preferenceText}>
                <span className={styles.preferenceLabel}>{label}</span>
                <span className={styles.preferenceDescription}>{description}</span>
              </span>
              <input
                type="radio"
                name="appearance"
                value={value}
                checked={preference === value}
                onChange={() => saveThemePreference(value)}
              />
            </label>
          ))}
        </fieldset>
      </div>
    </section>
  );
}
