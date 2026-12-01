import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listPendingRegistrations } from "@/app/actions/registrations";
import { AdminRegistrationActions } from "@/components/admin-registration-actions";
import { Card, CardContent } from "@/components/ui/card";
import { BrandEyebrow } from "@/components/brand-eyebrow";

export default async function AdminRegistrationsPage() {
  await requireAdmin();
  const pending = await listPendingRegistrations();

  return (
    <main className="min-h-screen bg-background px-4 py-12">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8">
          <BrandEyebrow />
          <h1 className="font-display mt-1 text-3xl font-semibold">Registrations</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {pending.length === 0
              ? "Nobody is waiting for approval."
              : `${pending.length} registration${pending.length === 1 ? "" : "s"} awaiting approval, oldest first. They can't log in until you approve them.`}
          </p>
        </div>

        {pending.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground">
              All caught up.
            </CardContent>
          </Card>
        ) : (
          <div className="rounded-lg border border-border bg-card">
            {pending.map((row, i) => (
              <div key={row.id}>
                {i > 0 && <div className="ledger-rule" />}
                <div className="flex items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {row.firstName} {row.lastName}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {row.email ?? "No email"} · handicap{" "}
                      <span className="font-numeral">{row.initialHandicap}</span> ·{" "}
                      {new Date(row.registeredAt).toLocaleDateString()}
                    </p>
                    {row.possibleDuplicates.length > 0 && (
                      <div className="mt-2 rounded-md border border-accent/40 bg-accent/10 p-2 text-sm">
                        <p className="font-medium">Possible duplicate</p>
                        <ul className="mt-1 space-y-0.5 text-muted-foreground">
                          {row.possibleDuplicates.map((d) => (
                            <li key={d.id}>
                              {d.status === "approved" ? (
                                <Link href={`/players/${d.id}`} className="underline">
                                  {d.name}
                                </Link>
                              ) : (
                                d.name
                              )}{" "}
                              ({d.status === "approved" ? "existing member" : "also waiting"},
                              handicap <span className="font-numeral">{d.handicap}</span>) —{" "}
                              {d.reason}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                  <AdminRegistrationActions playerId={row.id} />
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="mt-6">
          <Link href="/dashboard" className="text-sm text-muted-foreground underline">
            Back to dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
