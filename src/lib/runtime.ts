/**
 * True only in Vite's dev server (`bun run dev`). Used to gate the ID/EN
 * preview toggle; production builds and tests always stay on Bahasa Indonesia.
 */
export function isDevPreview(): boolean {
  return import.meta.env?.DEV === true
}
