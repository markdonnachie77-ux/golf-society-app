"use server";

import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { getCurrentSocietyId } from "@/lib/tenant";
import type { ActionResult } from "@/app/actions/auth";
import { findPossibleDuplicates } from "@/lib/registration-duplicates";

// ---------- Admin registration queue ----------

export interface PendingRegistrationRow {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  initialHandicap: number;
  registeredAt: string;
  /** Existing members or other pending registrations that look like the
   * same person. */
  possibleDuplicates: {
    id: string;
    name: string;
    status: "pending" | "approved";
    handicap: number;
    reason: string;
  }[];
}

/** Oldest first, each with any likely duplicates already worked out. */
export async function listPendingRegistrations(): Promise<PendingRegistrationRow[]> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();

  const { data } = await supabase
    .from("players")
    .select("id, first_name, last_name, email, current_handicap, status, created_at")
    .eq("society_id", societyId);

  const everyone = data ?? [];
  const people = everyone.map((p) => ({
    id: p.id,
    firstName: p.first_name,
    lastName: p.last_name,
    email: p.email,
  }));
  const byId = new Map(everyone.map((p) => [p.id, p]));

  return everyone
    .filter((p) => p.status === "pending")
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((p) => ({
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
      email: p.email,
      initialHandicap: p.current_handicap,
      registeredAt: p.created_at,
      possibleDuplicates: findPossibleDuplicates(
        { id: p.id, firstName: p.first_name, lastName: p.last_name, email: p.email },
        people
      ).map((m) => {
        const other = byId.get(m.id)!;
        return {
          id: m.id,
          name: `${other.first_name} ${other.last_name}`,
          status: other.status as "pending" | "approved",
          handicap: other.current_handicap,
          reason: m.reason,
        };
      }),
    }));
}

/** For the dashboard badge. Admin-only; 0 for anyone else's call. */
export async function countPendingRegistrations(): Promise<number> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  const supabase = createServiceClient();
  const { count } = await supabase
    .from("players")
    .select("id", { count: "exact", head: true })
    .eq("society_id", societyId)
    .eq("status", "pending");
  return count ?? 0;
}

const idSchema = z.string().uuid();

export async function approveRegistration(playerId: string): Promise<ActionResult> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  if (!idSchema.safeParse(playerId).success) return { ok: false, error: "Invalid registration." };
  const supabase = createServiceClient();

  // Scoped to this society AND to still-pending, in the update itself:
  // a registration from another tenant is never touched, and approving
  // twice (a double click, two admins) is harmless — the second finds
  // nothing pending and reports it.
  const { data, error } = await supabase
    .from("players")
    .update({ status: "approved" })
    .eq("id", playerId)
    .eq("society_id", societyId)
    .eq("status", "pending")
    .select("id");

  if (error) return { ok: false, error: "Could not approve this registration." };
  if (!data || data.length === 0) {
    return { ok: false, error: "That registration is no longer waiting for approval." };
  }
  return { ok: true };
}

/**
 * Deletes a pending registration. Only ever a pending one — the status
 * filter is in the delete itself, so this can never remove an approved
 * member however it's called. A pending player has no rounds, event
 * registrations or handicap history, so nothing else needs cleaning up.
 */
export async function rejectRegistration(playerId: string): Promise<ActionResult> {
  await requireAdmin();
  const societyId = await getCurrentSocietyId();
  if (!idSchema.safeParse(playerId).success) return { ok: false, error: "Invalid registration." };
  const supabase = createServiceClient();

  const { data, error } = await supabase
    .from("players")
    .delete()
    .eq("id", playerId)
    .eq("society_id", societyId)
    .eq("status", "pending")
    .select("id");

  if (error) return { ok: false, error: "Could not reject this registration." };
  if (!data || data.length === 0) {
    return { ok: false, error: "That registration is no longer waiting for approval." };
  }
  return { ok: true };
}
