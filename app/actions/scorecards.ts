"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { requireSession, requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { getCurrentSocietyId } from "@/lib/tenant";
import { computeRound, proposedHandicapChange, computeCourseHandicap, type RoundType } from "@/lib/golf-math";
import { filterHolesForRoundType } from "@/lib/round-setup";
import type { ActionResult } from "@/app/actions/auth";
import { getAppSettings } from "@/lib/app-settings";
import {
  resolveEventPlayingHandicap,
  resolveAppliedChangeAfterRecalc,
} from "@/lib/round-event-assignment";

// ---------- Course/hole lookups used while building the scorecard form ----------

export async function listCoursesForRound() {
  await requireSession();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("courses")
    .select("id, name, location, hole_count, handicap_cut_per_point, handicap_increase_per_point")
    .eq("society_id", societyId)
    .order("name", { ascending: true });

  if (error) return [];
  return data;
}

export async function getHolesForRound(courseId: string, roundType: RoundType) {
  await requireSession();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  // Scoping by society_id here (not just course_id) matters: without it,
  // a courseId belonging to a different tenant would still return that
  // tenant's hole layout — leaking their course setup into this one.
  const { data: holes, error } = await supabase
    .from("holes")
    .select("id, hole_number, par, stroke_index")
    .eq("course_id", courseId)
    .eq("society_id", societyId)
    .order("hole_number", { ascending: true });

  if (error || !holes) return [];
  return filterHolesForRoundType(holes, roundType);
}

// ---------- Submission ----------

const scoreRowSchema = z
  .object({
    holeId: z.string().uuid(),
    grossStrokes: z.number().int().min(1).max(20).nullable(),
    pickedUp: z.boolean(),
  })
  .refine(
    (row) => (row.pickedUp && row.grossStrokes === null) || (!row.pickedUp && row.grossStrokes !== null),
    { message: "Each hole needs either a gross score (1-20) or to be marked picked up." }
  );

const submitSchema = z.object({
  courseId: z.string().uuid("Select a course"),
  teeColor: z.enum(["white", "yellow"]),
  roundType: z.enum(["full_18", "front_9", "back_9"]),
  playedAt: z.string().min(1, "Select the date you played"),
  playingHandicap: z.number({ invalid_type_error: "Enter your playing handicap" }),
});

export async function createScorecard(formData: FormData): Promise<ActionResult> {
  const session = await requireSession();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  if (session.role !== "admin") {
    const settings = await getAppSettings();
    if (!settings.playersCanLogOwnRounds) {
      return {
        ok: false,
        error: "Round logging is currently restricted to admins — ask an admin to log this round for you.",
      };
    }
  }

  // Admins can log a round on behalf of another player (e.g. a member
  // without a phone handy, or entering a paper scorecard). Everyone else
  // can only ever submit for themselves — this is enforced here, not just
  // hidden in the UI, so a non-admin can't submit a crafted request to
  // attribute a round to someone else.
  const onBehalfRaw = String(formData.get("onBehalfOfPlayerId") ?? "").trim();
  let targetPlayerId = session.playerId;

  if (onBehalfRaw && onBehalfRaw !== session.playerId) {
    if (session.role !== "admin") {
      return { ok: false, error: "Only admins can log a round on behalf of another player." };
    }
    if (!z.string().uuid().safeParse(onBehalfRaw).success) {
      return { ok: false, error: "Invalid player selected." };
    }
    // Confirm the target player actually belongs to THIS admin's own
    // society — without this check, an admin could log a round for a
    // player id belonging to a completely different tenant, if they
    // somehow obtained it (a leaked URL, a guessed id, etc.).
    const { data: targetPlayer } = await supabase
      .from("players")
      .select("id")
      .eq("id", onBehalfRaw)
      .eq("society_id", societyId)
      .eq("status", "approved")
      .maybeSingle();
    if (!targetPlayer) {
      return { ok: false, error: "Invalid player selected." };
    }
    targetPlayerId = onBehalfRaw;
  }

  const parsed = submitSchema.safeParse({
    courseId: String(formData.get("courseId") ?? ""),
    teeColor: String(formData.get("teeColor") ?? ""),
    roundType: String(formData.get("roundType") ?? ""),
    playedAt: String(formData.get("playedAt") ?? ""),
    playingHandicap: Number(formData.get("playingHandicap")),
  });

  if (!parsed.success) {
    return { ok: false, error: "Please fill in every field before submitting." };
  }

  let scoreRows: { holeId: string; grossStrokes: number | null; pickedUp: boolean }[] = [];
  try {
    const rawScores = JSON.parse(String(formData.get("scoresJson") ?? "[]"));
    const scoresParsed = z.array(scoreRowSchema).safeParse(rawScores);
    if (!scoresParsed.success) {
      return {
        ok: false,
        error: "Enter a valid gross score (1-20 strokes) or mark picked up for every hole.",
      };
    }
    scoreRows = scoresParsed.data;
  } catch {
    return { ok: false, error: "Enter a score for every hole before submitting." };
  }

  const { courseId, teeColor, roundType, playedAt, playingHandicap: submittedPlayingHandicap } =
    parsed.data;
  // Reassigned below when the round is linked to an event that uses
  // Competition Handicap Index — the client-submitted value is only
  // ever the starting point, never trusted outright, matching how the
  // rest of this function re-derives every score total server-side
  // rather than accepting what the client computed.
  let playingHandicap = submittedPlayingHandicap;

  // Optional: this round can be tagged as played "for" an event the
  // target player (self, or the admin's on-behalf target) is registered
  // for. Validated fully here, not trusted from the client — the course
  // and date must genuinely match the event, and the target player must
  // actually be registered, or a crafted request could tag any round to
  // any event and pollute its leaderboard.
  const eventIdRaw = String(formData.get("eventId") ?? "").trim();
  let linkedEventId: string | null = null;
  // Set below, inside the event-linking block, only when the linked
  // event has a non-zero override for that specific rate — null here
  // means "no override, use the course's own rate", the normal case
  // for the vast majority of rounds (not linked to an event at all, or
  // linked to one that doesn't override either rate).
  let cutPerPointOverride: number | null = null;
  let increasePerPointOverride: number | null = null;
  // Independent of override_handicap_rates above — an event can set a
  // custom cut-side Stableford target without touching the course's own
  // rates at all, or vice versa. Null means "use the course's own
  // cut_target value" (0028), which itself defaults to 36 at the
  // database level — NOT straight to the hardcoded standard, brought in
  // line with increaseTargetOverride below per the user's explicit
  // follow-up request. Passed, once resolved against the course's
  // value, to proposedHandicapChange's own cutTargetOverride parameter,
  // which is where the actual "cut wins in the gap" logic lives.
  let cutTargetOverride: number | null = null;
  // Identical shape to cutTargetOverride now, entirely independent of
  // it — an event overriding the increase threshold has no bearing on
  // the cut side, and vice versa (see proposedHandicapChange's own doc
  // comment in lib/golf-math.ts for the full reasoning). Null means "use
  // the course's own increase_threshold value", which itself defaults
  // to 36 at the database level, so the end result for an untouched
  // course is identical either way.
  let increaseTargetOverride: number | null = null;

  if (eventIdRaw) {
    if (!z.string().uuid().safeParse(eventIdRaw).success) {
      return { ok: false, error: "Invalid event selected." };
    }

    const { data: event } = await supabase
      .from("events")
      .select(
        "id, course_id, event_date, status, uses_competition_handicap_index, tee_color, override_handicap_rates, handicap_cut_per_point, handicap_increase_per_point, cut_target_override, increase_threshold_override, courses(white_course_rating, white_slope_rating, yellow_course_rating, yellow_slope_rating)"
      )
      .eq("id", eventIdRaw)
      .eq("society_id", societyId)
      .maybeSingle();

    if (!event || event.status !== "published") {
      return { ok: false, error: "That event could not be found." };
    }
    if (event.course_id !== courseId || event.event_date !== playedAt) {
      return {
        ok: false,
        error: "This round's course and date don't match the selected event.",
      };
    }

    const { data: registration } = await supabase
      .from("event_registrations")
      .select("id")
      .eq("event_id", eventIdRaw)
      .eq("player_id", targetPlayerId)
      .eq("society_id", societyId)
      .maybeSingle();

    if (!registration) {
      return { ok: false, error: "This player isn't registered for that event." };
    }

    // Per-event override of the course's own handicap cut/increase
    // rates, gated on the explicit override_handicap_rates flag rather
    // than a "nonzero means override" sentinel (an earlier version of
    // this feature used that scheme; confirmed directly with the user
    // to replace it, since it meant an event could never override a
    // course's nonzero rate down to exactly 0 — a real limitation, no
    // way to disable handicap adjustment entirely for a "fun day"
    // event). When the flag is true, both rates are guaranteed non-null
    // by the form's own mandatory validation (see eventDetailsSchema's
    // superRefine in app/actions/events.ts) — the `?? course...`
    // fallback below is defensive only, for the case those columns
    // were somehow null despite the flag being true, not the expected
    // path. Independent of the Competition Handicap Index logic below —
    // an event can override these rates whether or not it also uses
    // Competition Handicap Index.
    if (event.override_handicap_rates) {
      cutPerPointOverride = event.handicap_cut_per_point;
      increasePerPointOverride = event.handicap_increase_per_point;
    }
    // Independent of override_handicap_rates above — set whenever the
    // event has one, regardless of whether the rate-override checkbox
    // is also on.
    cutTargetOverride = event.cut_target_override;
    increaseTargetOverride = event.increase_threshold_override;

    // Confirmed directly with the user: an event using Competition
    // Handicap Index requires the round's own tee to match the event's
    // tee (everyone plays the same tee for the calculation to mean
    // anything), and the Playing Handicap field is fully server-computed
    // here — never the client-submitted value — falling back to the
    // player's ordinary handicap when the course isn't rated for that
    // tee rather than blocking submission entirely.
    if (event.uses_competition_handicap_index) {
      if (teeColor !== event.tee_color) {
        return {
          ok: false,
          error: `This event uses ${event.tee_color} tees for its Competition Handicap — round submissions must use the same tee.`,
        };
      }

      const { data: targetPlayer } = await supabase
        .from("players")
        .select("current_handicap")
        .eq("id", targetPlayerId)
        .eq("society_id", societyId)
        .maybeSingle();
      const normalHandicap = targetPlayer?.current_handicap ?? playingHandicap;

      const course = event.courses as unknown as {
        white_course_rating: number | null;
        white_slope_rating: number | null;
        yellow_course_rating: number | null;
        yellow_slope_rating: number | null;
      } | null;
      const courseRating =
        event.tee_color === "white" ? course?.white_course_rating : course?.yellow_course_rating;
      const slopeRating =
        event.tee_color === "white" ? course?.white_slope_rating : course?.yellow_slope_rating;

      if (courseRating != null && slopeRating != null) {
        const { data: eventHoleRows } = await supabase
          .from("holes")
          .select("par")
          .eq("course_id", event.course_id)
          .eq("society_id", societyId);
        const eventCoursePar = (eventHoleRows ?? []).reduce((sum, h) => sum + h.par, 0);
        playingHandicap = computeCourseHandicap(
          normalHandicap,
          slopeRating,
          courseRating,
          eventCoursePar
        );
      } else {
        playingHandicap = normalHandicap;
      }
    }

    linkedEventId = eventIdRaw;
  }

  // Re-fetch the course + holes server-side — never trust totals computed
  // on the client. This is the authoritative calculation that gets
  // stored. Scoping by society_id here means a courseId belonging to a
  // different tenant is treated as not found, not as "found, and let's
  // use their rates/hole layout."
  const { data: course, error: courseError } = await supabase
    .from("courses")
    .select("id, hole_count, handicap_cut_per_point, handicap_increase_per_point, increase_threshold, cut_target")
    .eq("id", courseId)
    .eq("society_id", societyId)
    .single();

  if (courseError || !course) {
    return { ok: false, error: "That course could not be found." };
  }

  const { data: allHoles, error: holesError } = await supabase
    .from("holes")
    .select("id, hole_number, par, stroke_index")
    .eq("course_id", courseId)
    .eq("society_id", societyId);

  if (holesError || !allHoles) {
    return { ok: false, error: "Could not load this course's holes." };
  }

  const expectedHoles = filterHolesForRoundType(allHoles, roundType);

  if (expectedHoles.length === 0) {
    return { ok: false, error: "This course doesn't support that round type." };
  }

  const expectedHoleIds = new Set(expectedHoles.map((h) => h.id));
  const submittedHoleIds = new Set(scoreRows.map((s) => s.holeId));

  if (
    expectedHoleIds.size !== submittedHoleIds.size ||
    ![...expectedHoleIds].every((id) => submittedHoleIds.has(id))
  ) {
    return { ok: false, error: "Scores don't match this round's holes. Please try again." };
  }

  const scoreByHoleId = new Map(scoreRows.map((s) => [s.holeId, s]));

  const holeInputs = expectedHoles.map((h) => {
    const score = scoreByHoleId.get(h.id)!;
    return {
      holeId: h.id,
      par: h.par,
      strokeIndex: h.stroke_index,
      grossStrokes: score.grossStrokes,
      pickedUp: score.pickedUp,
    };
  });

  const { holeResults, summary } = computeRound(holeInputs, playingHandicap, roundType);
  // Both overrides resolve identically now: null unless an event
  // explicitly set one, falling back to the course's own value (which
  // always has a concrete default of 36) — brought in line per the
  // user's explicit follow-up request, so cutTargetOverride and
  // increaseTargetOverride behave the same shape, not one falling back
  // to a course value and the other straight to the hardcoded standard.
  const change = proposedHandicapChange(
    summary.totalStablefordPoints,
    roundType,
    {
      handicapCutPerPoint: cutPerPointOverride ?? course.handicap_cut_per_point,
      handicapIncreasePerPoint: increasePerPointOverride ?? course.handicap_increase_per_point,
    },
    cutTargetOverride ?? course.cut_target,
    increaseTargetOverride ?? course.increase_threshold
  );

  const { data: scorecard, error: scorecardError } = await supabase
    .from("scorecards")
    .insert({
      player_id: targetPlayerId,
      course_id: courseId,
      tee_color: teeColor,
      round_type: roundType,
      playing_handicap: playingHandicap,
      played_at: playedAt,
      total_gross_stroke_play: summary.totalGrossStrokePlay,
      total_net_stroke_play: summary.totalNetStrokePlay,
      total_stableford_points: summary.totalStablefordPoints,
      proposed_handicap_change: change,
      status: "pending_approval",
      society_id: societyId,
      event_id: linkedEventId,
    })
    .select("id")
    .single();

  if (scorecardError || !scorecard) {
    return { ok: false, error: "Could not save your scorecard. Please try again." };
  }

  const { error: scoresError } = await supabase.from("scores").insert(
    holeResults.map((h) => ({
      scorecard_id: scorecard.id,
      hole_id: h.holeId,
      gross_strokes: h.grossStrokes,
      net_strokes: h.netStrokes,
      stableford_points: h.stablefordPoints,
      picked_up: h.pickedUp,
      society_id: societyId,
    }))
  );

  if (scoresError) {
    await supabase.from("scorecards").delete().eq("id", scorecard.id);
    return { ok: false, error: "Could not save your hole-by-hole scores. Please try again." };
  }

  redirect(`/rounds/${scorecard.id}`);
}

// ---------- Retrieval ----------

export async function getScorecardDetail(scorecardId: string) {
  await requireSession(); // just needs to be logged in — see note below
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  // Scoping this by society_id is the critical line in this function: an
  // authenticated player from ANY society can view ANY scorecard's detail
  // (see the Phase 7 note below) — but only within their OWN society.
  // Without this filter, that Phase 7 openness would leak across tenants
  // entirely, not just within one society.
  const { data: scorecard, error } = await supabase
    .from("scorecards")
    .select(
      "id, player_id, course_id, tee_color, round_type, playing_handicap, played_at, total_gross_stroke_play, total_net_stroke_play, total_stableford_points, proposed_handicap_change, status, reviewed_at, event_id"
    )
    .eq("id", scorecardId)
    .eq("society_id", societyId)
    .single();

  if (error || !scorecard) return null;

  // Phase 7 note: this used to be owner-or-admin only. Once /rounds became
  // a society-wide feed (see listSocietyRounds below), gating detail pages
  // to the owner would mean every non-owner click 404s — so this is now
  // open to any authenticated society member, matching how the rest of
  // the app already treats handicaps and results as shared/visible within
  // the society rather than private to each player. "Within the society"
  // is the operative phrase — see the society_id filter above.

  const { data: course } = await supabase
    .from("courses")
    .select("id, name, location, hole_count")
    .eq("id", scorecard.course_id)
    .eq("society_id", societyId)
    .single();

  const { data: scores } = await supabase
    .from("scores")
    .select("id, hole_id, gross_strokes, net_strokes, stableford_points, picked_up, holes(hole_number, par, stroke_index)")
    .eq("scorecard_id", scorecardId)
    .eq("society_id", societyId);

  // See the comment in app/actions/approvals.ts's listPendingScorecards for
  // why this cast (of the whole array, before any property access) is
  // needed rather than casting row.holes after accessing it.
  interface RawScoreRow {
    id: string;
    hole_id: string;
    gross_strokes: number | null;
    net_strokes: number | null;
    stableford_points: number;
    picked_up: boolean;
    holes: { hole_number: number; par: number; stroke_index: number } | null;
  }
  const rawScores = (scores ?? []) as unknown as RawScoreRow[];

  const sortedScores = rawScores.slice().sort((a, b) => {
    const aNum = a.holes?.hole_number ?? 0;
    const bNum = b.holes?.hole_number ?? 0;
    return aNum - bNum;
  });

  // proposed_handicap_change on the scorecard itself is never mutated by an
  // admin override (see supabase/migrations/0008_approval_functions.sql) —
  // it's kept as the original calculated proposal for audit purposes. If
  // this round was approved, the actually-applied amount lives on the
  // handicap_history row the approval created instead.
  let appliedChange: number | null = null;
  if (scorecard.status === "approved") {
    const { data: historyRow } = await supabase
      .from("handicap_history")
      .select("adjustment_amount")
      .eq("scorecard_id", scorecardId)
      .eq("society_id", societyId)
      .maybeSingle();
    appliedChange = historyRow?.adjustment_amount ?? null;
  }

  // The event this round was played for, if any — shown on the round
  // page so everyone can see which competition it counts towards.
  let event: { id: string; name: string } | null = null;
  if (scorecard.event_id) {
    const { data: eventRow } = await supabase
      .from("events")
      .select("id, name")
      .eq("id", scorecard.event_id)
      .eq("society_id", societyId)
      .maybeSingle();
    event = eventRow ?? null;
  }

  return { scorecard, course, scores: sortedScores, appliedChange, event };
}

// ---------- Society-wide feed ----------

export interface SocietyRoundRow {
  id: string;
  played_at: string;
  status: string;
  total_stableford_points: number | null;
  proposed_handicap_change: number | null;
  player_name: string;
  course_name: string;
}

export interface PaginatedRounds {
  rounds: SocietyRoundRow[];
  page: number;
  totalPages: number;
  totalCount: number;
}

const ROUNDS_PER_PAGE = 20;

/** Most recent rounds across the whole society, any status — this is a
 * shared feed, not a per-player one, so it isn't filtered to "my rounds"
 * or "approved only". Was a flat cap-at-50 with no way to see anything
 * older; now genuinely paginated via Supabase's .range(), 20 per page,
 * with an exact total count so the UI knows how many pages exist. */
export interface RoundsFilter {
  playerId?: string;
  courseId?: string;
  /** Both inclusive, "YYYY-MM-DD" — played_at is a plain `date` column
   * (supabase/migrations/0004_create_scorecards.sql), not a timestamp,
   * so a simple string .gte()/.lte() range works cleanly with no
   * time-of-day boundary considerations. Validated here (isValidDateString)
   * rather than trusted from the query string — a malformed value should
   * be ignored, not sent through to Postgres as a broken filter. */
  dateFrom?: string;
  dateTo?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  // Date.parse alone isn't enough — it silently "rolls over" an
  // impossible calendar date (e.g. Feb 30 becomes March 2) rather than
  // rejecting it. Constructing the date and checking the result's
  // actual year/month/day match what was asked for catches that.
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export async function listSocietyRounds(
  page = 1,
  filters: RoundsFilter = {},
  sortByScore?: "asc" | "desc"
): Promise<PaginatedRounds> {
  await requireSession();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  // Guard against a garbage/negative/non-integer page value reaching the
  // query — e.g. someone hand-editing the URL's ?page= param.
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const from = (safePage - 1) * ROUNDS_PER_PAGE;
  const to = from + ROUNDS_PER_PAGE - 1;

  let query = supabase
    .from("scorecards")
    .select(
      "id, played_at, status, total_stableford_points, proposed_handicap_change, players!scorecards_player_id_fkey(first_name, last_name), courses(name)",
      { count: "exact" }
    )
    .eq("society_id", societyId);

  if (filters.playerId) {
    query = query.eq("player_id", filters.playerId);
  }
  if (filters.courseId) {
    query = query.eq("course_id", filters.courseId);
  }
  if (filters.dateFrom && isValidDateString(filters.dateFrom)) {
    query = query.gte("played_at", filters.dateFrom);
  }
  if (filters.dateTo && isValidDateString(filters.dateTo)) {
    query = query.lte("played_at", filters.dateTo);
  }

  // total_stableford_points is a direct column on scorecards, so this
  // sorts natively with no join/embed complications — unlike sorting by
  // player or course name would be, since those only exist on the
  // related players/courses tables. PostgREST doesn't actually support
  // ordering a parent row by an embedded table's column (a long-standing,
  // still-open limitation: it only orders rows *within* a nested array,
  // not the parent rows), so a name-based sort would need a real fix
  // (e.g. a flattening view) — out of scope here since this is score-only.
  if (sortByScore) {
    query = query.order("total_stableford_points", {
      ascending: sortByScore === "asc",
      nullsFirst: false,
    });
  }

  const { data, error, count } = await query
    .order("played_at", { ascending: false })
    .order("created_at", { ascending: false })
    .range(from, to);

  const empty: PaginatedRounds = { rounds: [], page: safePage, totalPages: 1, totalCount: 0 };

  if (error) {
    console.error("listSocietyRounds query failed:", error);
    return empty;
  }
  if (!data) return empty;

  interface RawRow {
    id: string;
    played_at: string;
    status: string;
    total_stableford_points: number | null;
    proposed_handicap_change: number | null;
    players: { first_name: string; last_name: string } | null;
    courses: { name: string } | null;
  }
  const rows = data as unknown as RawRow[];

  const rounds = rows.map((row) => {
    const player = row.players;
    const course = row.courses;
    return {
      id: row.id,
      played_at: row.played_at,
      status: row.status,
      total_stableford_points: row.total_stableford_points,
      proposed_handicap_change: row.proposed_handicap_change,
      player_name: player ? `${player.first_name} ${player.last_name}` : "Unknown player",
      course_name: course?.name ?? "Unknown course",
    };
  });

  const totalCount = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / ROUNDS_PER_PAGE));

  return { rounds, page: safePage, totalPages, totalCount };
}

// ---------- Deletion (admin only) ----------

export async function deleteRound(scorecardId: string): Promise<ActionResult> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  // The delete_round RPC operates purely by scorecard id, with no
  // tenant awareness of its own — so the ownership check has to happen
  // here, before calling it. Without this, an admin could delete ANY
  // scorecard in ANY society just by knowing/guessing its id, since the
  // RPC itself would happily act on it.
  const { data: target } = await supabase
    .from("scorecards")
    .select("id")
    .eq("id", scorecardId)
    .eq("society_id", societyId)
    .maybeSingle();

  if (!target) {
    return { ok: false, error: "Round not found." };
  }

  // Cast bypasses TypeScript's .rpc() argument-shape check — see the
  // identical comment in app/actions/approvals.ts's approveScorecard for
  // why. No effect at runtime.
  const { error } = await (supabase.rpc as any)("delete_round", {
    p_scorecard_id: scorecardId,
  });

  if (error) {
    return { ok: false, error: error.message || "Could not delete this round." };
  }

  return { ok: true };
}

// ---------- Retroactively assigning a round to an event (admin only) ----------

export interface RoundEventAssignmentPreview {
  playingHandicap: { before: number; after: number };
  stablefordPoints: { before: number; after: number };
  netStrokes: { before: number | null; after: number | null };
  /** Proposed change for a pending/rejected round, the change actually
   * applied for an approved one. */
  handicapChange: { before: number | null; after: number | null };
  /** Non-zero only for an approved round whose applied change moves: how
   * much the player's CURRENT handicap will shift. */
  playerHandicapDelta: number;
}

export interface RoundEventAssignmentOption {
  eventId: string;
  eventName: string;
  /** Set when this event can't take the round — shown to the admin so
   * they know what to fix, rather than the event silently not appearing. */
  blockedReason: string | null;
  preview: RoundEventAssignmentPreview | null;
}

interface PreparedAssignment {
  eventId: string;
  eventName: string;
  expectedStatus: string;
  expectedApplied: number | null;
  playingHandicap: number;
  totalGross: number | null;
  totalNet: number | null;
  totalStableford: number;
  newProposed: number;
  newApplied: number | null;
  scoresJson: { hole_id: string; net_strokes: number | null; stableford_points: number }[];
  preview: RoundEventAssignmentPreview;
}

/**
 * Validates a round/event pairing and recalculates the round as if it
 * had been linked at submission time. Mirrors createScorecard's
 * event-linking block (same checks, same per-event overrides, same
 * Competition Handicap Index rules via lib/round-event-assignment.ts) —
 * if one changes, check the other. Scores are recomputed from the
 * STORED gross scores, never from anything client-supplied.
 */
async function prepareAssignment(
  societyId: string,
  scorecardId: string,
  eventId: string
): Promise<{ ok: true; prepared: PreparedAssignment } | { ok: false; reason: string }> {
  const supabase = createServiceClient();

  const { data: scorecard } = await supabase
    .from("scorecards")
    .select(
      "id, player_id, course_id, tee_color, round_type, playing_handicap, played_at, total_gross_stroke_play, total_net_stroke_play, total_stableford_points, proposed_handicap_change, status, event_id"
    )
    .eq("id", scorecardId)
    .eq("society_id", societyId)
    .maybeSingle();
  if (!scorecard) return { ok: false, reason: "Round not found." };
  if (scorecard.event_id) return { ok: false, reason: "This round is already linked to an event." };

  const { data: event } = await supabase
    .from("events")
    .select(
      "id, name, course_id, event_date, status, leaderboard_confirmed_at, uses_competition_handicap_index, tee_color, override_handicap_rates, handicap_cut_per_point, handicap_increase_per_point, cut_target_override, increase_threshold_override, courses(white_course_rating, white_slope_rating, yellow_course_rating, yellow_slope_rating)"
    )
    .eq("id", eventId)
    .eq("society_id", societyId)
    .maybeSingle();
  if (!event || event.status !== "published") {
    return { ok: false, reason: "That event could not be found." };
  }
  if (event.course_id !== scorecard.course_id || event.event_date !== scorecard.played_at) {
    return { ok: false, reason: "This round's course and date don't match the event." };
  }
  if (event.leaderboard_confirmed_at) {
    return {
      ok: false,
      reason:
        "This event's leaderboard has already been confirmed, so its result is locked. Rounds can't be added after confirmation.",
    };
  }

  const { data: registration } = await supabase
    .from("event_registrations")
    .select("id")
    .eq("event_id", eventId)
    .eq("player_id", scorecard.player_id)
    .eq("society_id", societyId)
    .maybeSingle();
  if (!registration) {
    return {
      ok: false,
      reason:
        "This player isn't registered for the event. Register them from the event page first, then come back.",
    };
  }

  const { data: existing } = await supabase
    .from("scorecards")
    .select("id")
    .eq("event_id", eventId)
    .eq("player_id", scorecard.player_id)
    .eq("society_id", societyId)
    .neq("status", "rejected")
    .limit(1);
  if (existing && existing.length > 0) {
    return { ok: false, reason: "This player already has a round linked to this event." };
  }

  const { data: course } = await supabase
    .from("courses")
    .select("id, handicap_cut_per_point, handicap_increase_per_point, increase_threshold, cut_target")
    .eq("id", scorecard.course_id)
    .eq("society_id", societyId)
    .maybeSingle();
  if (!course) return { ok: false, reason: "That course could not be found." };

  const { data: allHoles } = await supabase
    .from("holes")
    .select("id, hole_number, par, stroke_index")
    .eq("course_id", scorecard.course_id)
    .eq("society_id", societyId);
  if (!allHoles) return { ok: false, reason: "Could not load this course's holes." };

  const expectedHoles = filterHolesForRoundType(allHoles, scorecard.round_type as RoundType);
  const par = allHoles.reduce((sum, h) => sum + h.par, 0);

  const { data: storedScores } = await supabase
    .from("scores")
    .select("hole_id, gross_strokes, picked_up")
    .eq("scorecard_id", scorecardId)
    .eq("society_id", societyId);
  const scoreByHoleId = new Map((storedScores ?? []).map((r) => [r.hole_id, r]));
  if (
    expectedHoles.length === 0 ||
    scoreByHoleId.size !== expectedHoles.length ||
    !expectedHoles.every((h) => scoreByHoleId.has(h.id))
  ) {
    return {
      ok: false,
      reason: "This round's stored scores no longer match the course's holes, so it can't be recalculated.",
    };
  }

  const eventCourse = event.courses as unknown as {
    white_course_rating: number | null;
    white_slope_rating: number | null;
    yellow_course_rating: number | null;
    yellow_slope_rating: number | null;
  } | null;
  const courseRating =
    event.tee_color === "white" ? eventCourse?.white_course_rating : eventCourse?.yellow_course_rating;
  const slopeRating =
    event.tee_color === "white" ? eventCourse?.white_slope_rating : eventCourse?.yellow_slope_rating;

  const hc = resolveEventPlayingHandicap({
    usesCompetitionHandicapIndex: event.uses_competition_handicap_index,
    eventTeeColor: event.tee_color,
    roundTeeColor: scorecard.tee_color,
    normalHandicap: scorecard.playing_handicap,
    courseRating: courseRating ?? null,
    slopeRating: slopeRating ?? null,
    par,
  });
  if (!hc.ok) return { ok: false, reason: hc.error };

  const roundType = scorecard.round_type as RoundType;
  const { holeResults, summary } = computeRound(
    expectedHoles.map((h) => {
      const stored = scoreByHoleId.get(h.id)!;
      return {
        holeId: h.id,
        par: h.par,
        strokeIndex: h.stroke_index,
        grossStrokes: stored.gross_strokes,
        pickedUp: stored.picked_up,
      };
    }),
    hc.playingHandicap,
    roundType
  );

  const newProposed = proposedHandicapChange(
    summary.totalStablefordPoints,
    roundType,
    {
      handicapCutPerPoint: event.override_handicap_rates
        ? (event.handicap_cut_per_point ?? course.handicap_cut_per_point)
        : course.handicap_cut_per_point,
      handicapIncreasePerPoint: event.override_handicap_rates
        ? (event.handicap_increase_per_point ?? course.handicap_increase_per_point)
        : course.handicap_increase_per_point,
    },
    event.cut_target_override ?? course.cut_target,
    event.increase_threshold_override ?? course.increase_threshold
  );

  let oldApplied: number | null = null;
  let newApplied: number | null = null;
  if (scorecard.status === "approved") {
    const { data: history } = await supabase
      .from("handicap_history")
      .select("adjustment_amount")
      .eq("scorecard_id", scorecardId)
      .eq("society_id", societyId)
      .order("effective_date", { ascending: false })
      .limit(1);
    oldApplied = history?.[0]?.adjustment_amount ?? null;
    if (oldApplied === null) {
      return { ok: false, reason: "This approved round has no handicap history to correct." };
    }
    newApplied = resolveAppliedChangeAfterRecalc({
      oldProposed: scorecard.proposed_handicap_change,
      oldApplied,
      newProposed,
    });
  }

  const playerHandicapDelta =
    oldApplied !== null && newApplied !== null
      ? Math.round((newApplied - oldApplied) * 100) / 100
      : 0;

  return {
    ok: true,
    prepared: {
      eventId,
      eventName: event.name,
      expectedStatus: scorecard.status,
      expectedApplied: oldApplied,
      playingHandicap: hc.playingHandicap,
      totalGross: summary.totalGrossStrokePlay,
      totalNet: summary.totalNetStrokePlay,
      totalStableford: summary.totalStablefordPoints,
      newProposed,
      newApplied,
      scoresJson: holeResults.map((h) => ({
        hole_id: h.holeId,
        net_strokes: h.netStrokes,
        stableford_points: h.stablefordPoints,
      })),
      preview: {
        playingHandicap: { before: scorecard.playing_handicap, after: hc.playingHandicap },
        stablefordPoints: {
          before: scorecard.total_stableford_points ?? 0,
          after: summary.totalStablefordPoints,
        },
        netStrokes: { before: scorecard.total_net_stroke_play, after: summary.totalNetStrokePlay },
        handicapChange:
          scorecard.status === "approved"
            ? { before: oldApplied, after: newApplied }
            : { before: scorecard.proposed_handicap_change, after: newProposed },
        playerHandicapDelta,
      },
    },
  };
}

/**
 * Every published event on this round's course and date, each either
 * assignable (with a before/after preview) or blocked with the reason.
 * Empty when the round is already linked to an event.
 */
export async function getRoundEventAssignmentOptions(
  scorecardId: string
): Promise<RoundEventAssignmentOption[]> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  const { data: scorecard } = await supabase
    .from("scorecards")
    .select("id, course_id, played_at, event_id")
    .eq("id", scorecardId)
    .eq("society_id", societyId)
    .maybeSingle();
  if (!scorecard || scorecard.event_id) return [];

  const { data: events } = await supabase
    .from("events")
    .select("id, name")
    .eq("society_id", societyId)
    .eq("status", "published")
    .eq("course_id", scorecard.course_id)
    .eq("event_date", scorecard.played_at)
    .order("name", { ascending: true });

  const options: RoundEventAssignmentOption[] = [];
  for (const e of events ?? []) {
    const result = await prepareAssignment(societyId, scorecardId, e.id);
    options.push(
      result.ok
        ? { eventId: e.id, eventName: e.name, blockedReason: null, preview: result.prepared.preview }
        : { eventId: e.id, eventName: e.name, blockedReason: result.reason, preview: null }
    );
  }
  return options;
}

export async function assignRoundToEvent(
  scorecardId: string,
  eventId: string
): Promise<ActionResult> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  if (
    !z.string().uuid().safeParse(scorecardId).success ||
    !z.string().uuid().safeParse(eventId).success
  ) {
    return { ok: false, error: "Invalid round or event." };
  }

  // prepareAssignment scopes the round AND the event to this society
  // before anything is passed to the RPC, which has no tenant awareness
  // of its own (same reasoning as deleteRound above).
  const result = await prepareAssignment(societyId, scorecardId, eventId);
  if (!result.ok) return { ok: false, error: result.reason };
  const p = result.prepared;

  // Cast bypasses TypeScript's .rpc() argument-shape check — see the
  // identical comment in approveScorecard (app/actions/approvals.ts).
  const { error } = await (supabase.rpc as any)("assign_round_to_event", {
    p_scorecard_id: scorecardId,
    p_event_id: eventId,
    p_event_name: p.eventName,
    p_expected_status: p.expectedStatus,
    p_expected_applied: p.expectedApplied,
    p_playing_handicap: p.playingHandicap,
    p_total_gross: p.totalGross,
    p_total_net: p.totalNet,
    p_total_stableford: p.totalStableford,
    p_new_proposed: p.newProposed,
    p_new_applied: p.newApplied,
    p_scores: p.scoresJson,
  });

  if (error) {
    return { ok: false, error: error.message || "Could not assign this round to the event." };
  }

  return { ok: true };
}
