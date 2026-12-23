import { useState, type ComponentType } from 'react';
import { Monitor, Moon, Sun, type LucideProps } from 'lucide-react';

import { Segmented } from './settings';

export type ThemeChoice = 'light' | 'dark' | 'system';
const KEY = 'clipply.theme';
const CHOICES: Array<{ value: ThemeChoice; label: string; icon: ComponentType<LucideProps> }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

/** A per-device display preference, so it lives in local storage (it is not synced). */
export function loadTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'dark' || v === 'system' ? v : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(choice: ThemeChoice): void {
  document.documentElement.dataset.theme = choice;
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    // Storage blocked: the choice still applies until the app restarts.
  }
}

export function ThemeSwitcher() {
  const [choice, setChoice] = useState<ThemeChoice>(loadTheme);
  return (
    <Segmented
      label="Appearance"
      className="w-full sm:w-auto"
      options={CHOICES}
      value={choice}
      onChange={(c) => {
        setChoice(c);
        applyTheme(c);
      }}
    />
  );
}
