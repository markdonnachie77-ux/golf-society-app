-- 0029_assign_round_to_event.sql
--
-- Lets an admin retroactively link an existing round to an event it was
-- played for but not tagged to at submission time.
--
-- Linking can change the round's numbers: an event using Competition
-- Handicap Index changes the playing handicap (and therefore net
-- strokes and Stableford points), and an event's own rate/threshold
-- overrides change the proposed handicap change. The application layer
-- recalculates all of that from the stored gross scores, exactly as
-- createScorecard would have, and passes the results in here so the
-- whole thing lands in ONE transaction:
--
--   * scorecard: event_id, playing handicap, totals, proposed change
--   * scores: per-hole net strokes and Stableford points
--   * if the round was already APPROVED: the handicap change it applied
--     is corrected by the difference — players.current_handicap and the
--     round's handicap_history row move together
--
-- The function re-checks everything that could have changed since the
-- application read it (round still unlinked, status unchanged, applied
-- change unchanged, event leaderboard not confirmed) while holding row
-- locks, so two admins acting at once can't double-apply a correction.
--
-- Known limitation, identical to delete_round (0011): handicap_value on
-- any OTHER handicap_history rows recorded after this round is not
-- rewritten. players.current_handicap itself always ends up correct.

create or replace function assign_round_to_event(
  p_scorecard_id uuid,
  p_event_id uuid,
  p_event_name text,
  p_expected_status text,
  p_expected_applied numeric,
  p_playing_handicap numeric,
  p_total_gross int,
  p_total_net int,
  p_total_stableford int,
  p_new_proposed numeric,
  p_new_applied numeric,
  p_scores jsonb
)
returns void as $$
declare
  v_status text;
  v_event_id uuid;
  v_player_id uuid;
  v_confirmed timestamptz;
  v_hist_id uuid;
  v_old_applied numeric;
  v_delta numeric;
  v_current numeric;
begin
  select status, event_id, player_id
    into v_status, v_event_id, v_player_id
  from scorecards
  where id = p_scorecard_id
  for update;

  if v_player_id is null then
    raise exception 'Round not found';
  end if;

  if v_event_id is not null then
    raise exception 'This round is already linked to an event';
  end if;

  if v_status is distinct from p_expected_status then
    raise exception 'This round''s status changed while you were working — reload and try again';
  end if;

  select leaderboard_confirmed_at into v_confirmed
  from events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'Event not found';
  end if;

  if v_confirmed is not null then
    raise exception 'This event''s leaderboard has already been confirmed';
  end if;

  if v_status = 'approved' then
    select id, adjustment_amount
      into v_hist_id, v_old_applied
    from handicap_history
    where scorecard_id = p_scorecard_id
    order by effective_date desc
    limit 1
    for update;

    if v_hist_id is null or p_new_applied is null then
      raise exception 'This approved round has no handicap history to correct';
    end if;

    if v_old_applied is distinct from p_expected_applied then
      raise exception 'This round''s applied handicap change changed while you were working — reload and try again';
    end if;

    v_delta := p_new_applied - v_old_applied;

    if v_delta <> 0 then
      select current_handicap into v_current
      from players
      where id = v_player_id
      for update;

      update players
      set current_handicap = round((v_current + v_delta)::numeric, 1)
      where id = v_player_id;

      update handicap_history
      set adjustment_amount = p_new_applied,
          handicap_value = round((handicap_value + v_delta)::numeric, 1),
          notes = coalesce(notes, '') || format(
            ' — recalculated when assigned to %s (was %s, now %s)',
            p_event_name, v_old_applied, p_new_applied
          )
      where id = v_hist_id;
    end if;
  end if;

  update scorecards
  set event_id = p_event_id,
      playing_handicap = p_playing_handicap,
      total_gross_stroke_play = p_total_gross,
      total_net_stroke_play = p_total_net,
      total_stableford_points = p_total_stableford,
      proposed_handicap_change = p_new_proposed
  where id = p_scorecard_id;

  update scores s
  set net_strokes = (r.value ->> 'net_strokes')::int,
      stableford_points = (r.value ->> 'stableford_points')::int
  from jsonb_array_elements(p_scores) as r(value)
  where s.scorecard_id = p_scorecard_id
    and s.hole_id = (r.value ->> 'hole_id')::uuid;
end;
$$ language plpgsql;

revoke execute on function assign_round_to_event(
  uuid, uuid, text, text, numeric, numeric, int, int, int, numeric, numeric, jsonb
) from public;
