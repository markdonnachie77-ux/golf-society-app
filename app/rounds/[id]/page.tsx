import { notFound } from "next/navigation";
import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { getScorecardDetail, getRoundEventAssignmentOptions } from "@/app/actions/scorecards";
import { AdminAssignEventPanel } from "@/components/admin-assign-event-panel";
import { AdminApprovalPanel } from "@/components/admin-approval-panel";
import { AdminDeleteRoundPanel } from "@/components/admin-delete-round-panel";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SCORECARD_STATUS_LABEL, SCORECARD_STATUS_STYLE } from "@/lib/scorecard-status";
import { BrandEyebrow } from "@/components/brand-eyebrow";

interface ScoreRow {
  id: string;
  hole_id: string;
  gross_strokes: number | null;
  net_strokes: number | null;
  stableford_points: number;
  picked_up: boolean;
  holes: { hole_number: number; par: number; stroke_index: number } | null;
}

export default async function ScorecardDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireSession();
  const result = await getScorecardDetail(id);

  if (!result) {
    notFound();
  }

  const { scorecard, course, scores, appliedChange, event } = result;
  const rows = scores as unknown as ScoreRow[];
  const pickedUpCount = rows.filter((r) => r.picked_up).length;
  const assignmentOptions =
    session.role === "admin" && !scorecard.event_id
      ? await getRoundEventAssignmentOptions(scorecard.id)
      : null;

  return (
    <main className="min-h-screen bg-background px-4 py-12">
      <div className="mx-auto max-w-2xl">
        <div className="mb-8 flex items-center justify-between">
          <div>
            <BrandEyebrow />
            <h1 className="font-display mt-1 text-3xl font-semibold">
              {course?.name ?? "Round"}
            </h1>
          </div>
          <span
            className={cn(
              "rounded-full px-3 py-1 text-xs font-medium",
              SCORECARD_STATUS_STYLE[scorecard.status]
            )}
          >
            {SCORECARD_STATUS_LABEL[scorecard.status]}
          </span>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Result</CardTitle>
            <CardDescription>
              Played {new Date(scorecard.played_at).toLocaleDateString()} · {scorecard.tee_color}{" "}
              tees · playing handicap {scorecard.playing_handicap}
            </CardDescription>
            {event && (
              <p className="text-sm text-muted-foreground">
                Played in{" "}
                <Link href={`/events/${event.id}`} className="font-medium text-foreground underline">
                  {event.name}
                </Link>
              </p>
            )}
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-4 font-numeral">
              <div>
                <p className="text-2xl font-semibold">{scorecard.total_gross_stroke_play}</p>
                <p className="text-xs text-muted-foreground">Gross</p>
              </div>
              <div>
                <p className="text-2xl font-semibold">{scorecard.total_net_stroke_play}</p>
                <p className="text-xs text-muted-foreground">Net</p>
              </div>
              <div>
                <p className="text-2xl font-semibold">{scorecard.total_stableford_points}</p>
                <p className="text-xs text-muted-foreground">Stableford pts</p>
              </div>
            </div>

            {pickedUpCount > 0 && (
              <p className="mt-3 text-xs text-muted-foreground">
                Gross/Net totals exclude {pickedUpCount} picked-up hole{pickedUpCount === 1 ? "" : "s"}.
              </p>
            )}

            <p className="mt-4 text-sm text-muted-foreground">
              {scorecard.status === "pending_approval" &&
                `Proposed handicap change (pending admin approval): ${
                  scorecard.proposed_handicap_change! > 0 ? "+" : ""
                }${scorecard.proposed_handicap_change}`}
              {scorecard.status === "approved" &&
                `Applied handicap change: ${appliedChange! > 0 ? "+" : ""}${appliedChange}`}
              {scorecard.status === "rejected" && "This round was rejected — no handicap change was applied."}
            </p>
          </CardContent>
        </Card>

        {session.role === "admin" && scorecard.status === "pending_approval" && (
          <div className="mt-6">
            <AdminApprovalPanel
              scorecardId={scorecard.id}
              proposedChange={scorecard.proposed_handicap_change ?? 0}
            />
          </div>
        )}

        {assignmentOptions && (
          <div className="mt-6">
            <AdminAssignEventPanel
              scorecardId={scorecard.id}
              status={scorecard.status}
              options={assignmentOptions}
            />
          </div>
        )}

        <div className="mt-6 overflow-x-auto rounded-lg border border-border bg-card">
          <div className="grid grid-cols-[3rem_3rem_3rem_3rem_3rem_1fr] gap-2 px-4 py-2 text-xs uppercase tracking-wide text-muted-foreground">
            <span>Hole</span>
            <span>Par</span>
            <span>SI</span>
            <span>Gross</span>
            <span>Net</span>
            <span>Pts</span>
          </div>
          {rows.map((row, i) => (
            <div key={row.id}>
              {i > 0 && <div className="ledger-rule" />}
              <div className="grid grid-cols-[3rem_3rem_3rem_3rem_3rem_1fr] items-center gap-2 px-4 py-2 font-numeral text-sm">
                <span>{row.holes?.hole_number}</span>
                <span className="text-muted-foreground">{row.holes?.par}</span>
                <span className="text-muted-foreground">{row.holes?.stroke_index}</span>
                {row.picked_up ? (
                  <span className="col-span-2 text-xs uppercase tracking-wide text-muted-foreground">
                    Picked up
                  </span>
                ) : (
                  <>
                    <span>{row.gross_strokes}</span>
                    <span className="text-muted-foreground">{row.net_strokes}</span>
                  </>
                )}
                <span className="font-semibold">{row.stableford_points}</span>
              </div>
            </div>
          ))}
        </div>

        {session.role === "admin" && (
          <div className="mt-6">
            <AdminDeleteRoundPanel scorecardId={scorecard.id} status={scorecard.status} />
          </div>
        )}

        <div className="mt-6 flex gap-3">
          <Button asChild variant="outline">
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/rounds">All rounds</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
