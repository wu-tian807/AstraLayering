export function t(key: string, options?: Record<string, unknown>): string;
export function escapeHtml(value: unknown): string;
export function tHtml(key: string, options?: Record<string, unknown>): string;
export function resolveLanguage(preference: string, languages: readonly string[]): string;
export function languagePicker(): string;
export function bindLanguage(refresh: () => void): void;
