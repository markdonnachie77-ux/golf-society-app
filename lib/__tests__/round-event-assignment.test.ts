import { describe, it, expect } from "vitest";
import {
  resolveEventPlayingHandicap,
  resolveAppliedChangeAfterRecalc,
} from "@/lib/round-event-assignment";
import { computeCourseHandicap } from "@/lib/golf-math";

const base = {
  eventTeeColor: "white",
  roundTeeColor: "white",
  normalHandicap: 27,
  courseRating: 70.1,
  slopeRating: 128,
  par: 72,
};

describe("resolveEventPlayingHandicap", () => {
  it("keeps the round's own playing handicap when the event doesn't use Competition Handicap Index", () => {
    const r = resolveEventPlayingHandicap({
      ...base,
      usesCompetitionHandicapIndex: false,
      // tee mismatch is irrelevant when the toggle is off
      roundTeeColor: "yellow",
    });
    expect(r).toEqual({ ok: true, playingHandicap: 27 });
  });

  it("computes the Course Handicap from the round's ordinary handicap when the toggle is on", () => {
    const r = resolveEventPlayingHandicap({ ...base, usesCompetitionHandicapIndex: true });
    expect(r).toEqual({
      ok: true,
      playingHandicap: computeCourseHandicap(27, 128, 70.1, 72),
    });
  });

  it("rejects a tee mismatch when the toggle is on", () => {
    const r = resolveEventPlayingHandicap({
      ...base,
      usesCompetitionHandicapIndex: true,
      roundTeeColor: "yellow",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/white tees/);
  });

  it("falls back to the ordinary handicap when the course isn't rated for the tee", () => {
    const r = resolveEventPlayingHandicap({
      ...base,
      usesCompetitionHandicapIndex: true,
      courseRating: null,
    });
    expect(r).toEqual({ ok: true, playingHandicap: 27 });
  });

  it("falls back when only the slope is missing", () => {
    const r = resolveEventPlayingHandicap({
      ...base,
      usesCompetitionHandicapIndex: true,
      slopeRating: null,
    });
    expect(r).toEqual({ ok: true, playingHandicap: 27 });
  });
});

describe("resolveAppliedChangeAfterRecalc", () => {
  it("replaces the applied change when it was approved exactly as proposed", () => {
    expect(
      resolveAppliedChangeAfterRecalc({ oldProposed: 0.4, oldApplied: 0.4, newProposed: 0 })
    ).toBe(0);
  });

  it("leaves a manually overridden approval alone", () => {
    expect(
      resolveAppliedChangeAfterRecalc({ oldProposed: 0.4, oldApplied: 0.1, newProposed: 0 })
    ).toBe(0.1);
  });

  it("treats a missing original proposal as an override", () => {
    expect(
      resolveAppliedChangeAfterRecalc({ oldProposed: null, oldApplied: -0.5, newProposed: 0.2 })
    ).toBe(-0.5);
  });

  it("is a no-op when nothing changes", () => {
    expect(
      resolveAppliedChangeAfterRecalc({ oldProposed: -0.6, oldApplied: -0.6, newProposed: -0.6 })
    ).toBe(-0.6);
  });
});
