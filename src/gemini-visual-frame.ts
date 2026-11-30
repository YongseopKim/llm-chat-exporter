/**
 * Content script for Gemini's visual frames (see gemini-visual.ts)
 *
 * Declared in manifest.json for `*.scf.usercontent.goog` with
 * `match_origin_as_fallback`, so it also runs in the blob: document the
 * visual is displayed in.
 */

import { answerGeminiVisualRequests } from './gemini-visual';

answerGeminiVisualRequests(window);
