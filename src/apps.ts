/** The apps sessions come from, by provider id. Also loaded by the browser. */
export const APP_NAMES = { "claude-code": "Claude Code" } as const;

/** A provider's own name; an unknown one (from a newer backup) shows as stored. */
export const appName = (id: string): string => (Object.hasOwn(APP_NAMES, id) ? APP_NAMES[id as keyof typeof APP_NAMES] : id);
