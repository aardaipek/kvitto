export interface Settings {
  idleHours: number;
  hideOnShare: boolean;
}

export const DEFAULTS: Settings = { idleHours: 24, hideOnShare: true };

/** The settings `config` shows and changes. hideOnShare is stored, but nothing shares yet. */
export const SETTING_NAMES = { "idle-hours": "idleHours" } as const;

export const IDLE_HOURS_MIN = 1;
export const IDLE_HOURS_MAX = 720;

/** null: not a value this setting can take. */
export function parseSetting<K extends keyof Settings>(key: K, value: string): Settings[K] | null {
  if (key === "idleHours") {
    // A whole number of hours, written in digits only.
    const hours = /^[0-9]{1,3}$/.test(value) ? Number(value) : 0;
    return (hours >= IDLE_HOURS_MIN && hours <= IDLE_HOURS_MAX ? hours : null) as Settings[K] | null;
  }
  return (value === "on" ? true : value === "off" ? false : null) as Settings[K] | null;
}

export const settingText = (value: Settings[keyof Settings]): string =>
  typeof value === "boolean" ? (value ? "on" : "off") : String(value);
