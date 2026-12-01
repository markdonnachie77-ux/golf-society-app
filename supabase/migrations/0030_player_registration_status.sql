-- 0030_player_registration_status.sql
--
-- Self-registrations now wait for admin approval (/admin/registrations).
--
-- The default is 'approved' ON PURPOSE: every player who exists when this
-- runs keeps working exactly as before, and anything that inserts a
-- player without saying otherwise (an admin adding someone, direct SQL)
-- is approved. Only the public registration form sets 'pending'.
--
-- APPLY THIS BEFORE DEPLOYING THE CODE THAT USES IT: the app now filters
-- on this column, so without it the login list and member directory
-- would come back empty.
--
-- Rejecting a pending registration deletes the row — a pending player
-- has no rounds, registrations or handicap history to lose.

alter table players
  add column if not exists status text not null default 'approved'
    check (status in ('pending', 'approved'));

comment on column players.status is
  'pending = self-registered, awaiting admin approval (cannot log in, not listed); approved = full member. Default approved so existing and admin-created players are unaffected.';

create index if not exists idx_players_society_status on players(society_id, status);
