// capture-evidence.ts — `captureEvidence` as programs outside the engine call it: an entry that names no
// workflow text. The engine's own places use `./snapshot.js`, where the definition must be said.
import type { EvidenceSnapshot } from '../types/run-record.js';
import {
  captureEvidence as captureEngineEvidence,
  type CaptureEvidenceParams,
} from './snapshot.js';

/** Builds an EvidenceSnapshot from step execution parameters, including a SHA-256 content hash. */
export function captureEvidence(params: CaptureEvidenceParams): EvidenceSnapshot {
  return captureEngineEvidence({ ...params, definition: undefined });
}
