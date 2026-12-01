/**
 * Flags pending registrations that look like someone already known — the
 * reason this queue exists is people registering more than once, so the
 * admin should see that at a glance rather than having to compare names
 * by eye. Pure, so it's unit tested without a database.
 */

export interface RegistrationPerson {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
}

export interface DuplicateMatch {
  id: string;
  /** "same name", "same email", or both joined. */
  reason: string;
}

function normaliseName(first: string, last: string): string {
  return `${first} ${last}`.trim().toLowerCase().replace(/\s+/g, " ");
}

function normaliseEmail(email: string | null): string | null {
  const e = (email ?? "").trim().toLowerCase();
  return e === "" ? null : e;
}

/** Everyone in `others` who shares the candidate's full name (ignoring
 * case and extra spaces) or email address. The candidate itself is never
 * matched against itself. */
export function findPossibleDuplicates(
  candidate: RegistrationPerson,
  others: RegistrationPerson[]
): DuplicateMatch[] {
  const name = normaliseName(candidate.firstName, candidate.lastName);
  const email = normaliseEmail(candidate.email);
  const matches: DuplicateMatch[] = [];

  for (const o of others) {
    if (o.id === candidate.id) continue;
    const reasons: string[] = [];
    if (normaliseName(o.firstName, o.lastName) === name) reasons.push("same name");
    if (email !== null && normaliseEmail(o.email) === email) reasons.push("same email");
    if (reasons.length > 0) matches.push({ id: o.id, reason: reasons.join(" and ") });
  }
  return matches;
}
