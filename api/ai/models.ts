// FILE: api/ai/models.ts

/**
 * Ordered by preference. We try each model in sequence and fall back on failures.
 * Verified for this API key via ListModels (v1beta + generateContent).
 */
export const GEMINI_MODELS = [
  "gemini-3-flash-preview",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
] as const;

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
