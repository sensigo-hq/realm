// unsaved-tries.ts: what a try of an agent step had already done before its result was saved, so that
// it can still be read when the program that drove the step is gone. Kept BESIDE the run record, never
// in it: a save writes nothing to the run, and no rule of the engine reads it.
//
// Core declares the port and its one decision, which tries a step keeps (`triesToDrop`); a store does
// the I/O around it.
import type { DriveFailureModelText } from '../types/run-record.js';
import type { PerRunArtifactStore } from './per-run-artifact-store.js';

/** How many tries of one step a store keeps ({@link triesToDrop}). */
export const UNSAVED_TRIES_KEPT = 5;

/**
 * One tool call of a try. `answered` is false while the tool has not answered, as far as the last save
 * knew. A store gives back every other field it was given, as JSON keeps it.
 * @beta
 */
export interface UnsavedToolCall {
  readonly name: string;
  readonly answered: boolean;
  readonly [field: string]: unknown;
}

/**
 * One try of one agent step, as its driver saves it before the step's result is on the record.
 * `try_id` tells the tries of a step apart; `tools` has every call, in order; `model_text` is the text
 * of the try's model requests, absent when it is not kept.
 * @beta
 */
export interface UnsavedTryRequest {
  readonly run_id: string;
  readonly step_id: string;
  readonly try_id: string;
  readonly tools: readonly UnsavedToolCall[];
  readonly model_text?: DriveFailureModelText;
}

/**
 * A saved try. `started_at` is the store's time when the try was first saved, `saved_at` its time at
 * the last save.
 * @beta
 */
export interface UnsavedTry extends UnsavedTryRequest {
  readonly started_at: string;
  readonly saved_at: string;
}

/**
 * What a save answers: `run_not_found` when the store has no such run, and then nothing is written, so
 * that no row outlives a purged run.
 * @beta
 */
export type UnsavedTryResult =
  { readonly saved: true } | { readonly saved: false; readonly reason: 'run_not_found' };

/**
 * A store's tries that are not on the record yet (`RunStore.unsavedTries`). Its purge pair deletes and
 * measures a run's rows with the run. Nothing here writes the run: its `version` and `updated_at` stay.
 * @beta
 */
export interface UnsavedTryStore extends PerRunArtifactStore {
  /**
   * Adds the try, or replaces it whole. Takes one raw reading of the store's clock. In the same write
   * the step keeps at most 5 tries: the ones without a tool call go first, then the oldest, never the
   * one just saved.
   */
  save(request: UnsavedTryRequest): Promise<UnsavedTryResult>;
  /** Deletes one try; one that is not there is fine. */
  clear(runId: string, stepId: string, tryId: string): Promise<void>;
  /** The run's tries, by `started_at`, then `step_id`, then `try_id`. */
  read(runId: string): Promise<UnsavedTry[]>;
}

/** What {@link triesToDrop} reads of a try. */
export interface KeptTry {
  readonly try_id: string;
  readonly started_at: string;
  /** How many tool calls it has. */
  readonly calls: number;
}

/**
 * The tries of one step a store drops after it saved `savedId`, so that {@link UNSAVED_TRIES_KEPT} are
 * left: those without a tool call first, then the oldest (`try_id` decides between equal times); never
 * `savedId`. `tries` holds all of the step's, the saved one included.
 */
export function triesToDrop(tries: readonly KeptTry[], savedId: string): string[] {
  const order = (t: KeptTry): string => `${t.calls === 0 ? 0 : 1} ${t.started_at} ${t.try_id}`;
  return tries
    .filter((t) => t.try_id !== savedId)
    .sort((a, b) => (order(a) < order(b) ? -1 : 1))
    .slice(0, Math.max(0, tries.length - UNSAVED_TRIES_KEPT))
    .map((t) => t.try_id);
}
