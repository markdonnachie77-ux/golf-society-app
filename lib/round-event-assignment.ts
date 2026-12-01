import { computeCourseHandicap } from "@/lib/golf-math";

/**
 * Pure helpers for retroactively assigning an existing round to an event
 * (app/actions/scorecards.ts's assignRoundToEvent). The same rules
 * createScorecard applies when a round is linked at submission time —
 * kept here, separate from the server action, so they can be unit tested
 * without a database.
 */

export type EventPlayingHandicapResult =
  | { ok: true; playingHandicap: number }
  | { ok: false; error: string };

/**
 * The playing handicap a round should be scored off once it belongs to
 * an event.
 *
 * - Event doesn't use Competition Handicap Index: the round keeps the
 *   playing handicap it was already played off, unchanged.
 * - Event does: the round's tee must match the event's tee, and the
 *   playing handicap becomes the Course Handicap from the round's
 *   ORDINARY handicap, falling back to that ordinary handicap when the
 *   course isn't rated for the event's tee — exactly createScorecard's
 *   behaviour.
 *
 * `normalHandicap` is the round's own stored playing_handicap: for a
 * round that wasn't linked to an event, that IS the ordinary handicap
 * it was played off. It is deliberately not the player's current
 * handicap, which may have moved since (including because of this very
 * round, if it was already approved).
 */
export function resolveEventPlayingHandicap(input: {
  usesCompetitionHandicapIndex: boolean;
  eventTeeColor: string;
  roundTeeColor: string;
  normalHandicap: number;
  courseRating: number | null;
  slopeRating: number | null;
  par: number;
}): EventPlayingHandicapResult {
  if (!input.usesCompetitionHandicapIndex) {
    return { ok: true, playingHandicap: input.normalHandicap };
  }

  if (input.roundTeeColor !== input.eventTeeColor) {
    return {
      ok: false,
      error: `This event uses ${input.eventTeeColor} tees for its Competition Handicap, but this round was played off the ${input.roundTeeColor} tees.`,
    };
  }

  if (input.courseRating != null && input.slopeRating != null) {
    return {
      ok: true,
      playingHandicap: computeCourseHandicap(
        input.normalHandicap,
        input.slopeRating,
        input.courseRating,
        input.par
      ),
    };
  }

  return { ok: true, playingHandicap: input.normalHandicap };
}

/**
 * The handicap change an APPROVED round should have applied after its
 * numbers are recalculated.
 *
 * If the admin originally approved it exactly as proposed, the new
 * proposal simply replaces it. If the admin had overridden the amount at
 * approval (applied differs from proposed), that was a deliberate manual
 * decision, so it is left alone rather than silently replaced by a
 * recalculation.
 */
export function resolveAppliedChangeAfterRecalc(input: {
  oldProposed: number | null;
  oldApplied: number;
  newProposed: number;
}): number {
  const wasAsProposed =
    input.oldProposed !== null && Math.abs(input.oldApplied - input.oldProposed) < 0.005;
  return wasAsProposed ? input.newProposed : input.oldApplied;
}
