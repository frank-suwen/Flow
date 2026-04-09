/**
 * Ordered by preference. We try each model in sequence and fall back on failures.
 * Verify ids via ListModels (v1beta + generateContent) if a preview model changes.
 */
export const GEMINI_MODELS = [
  "gemini-3.1-flash-lite-preview",
  "gemini-3-flash-preview",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
] as const;

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
