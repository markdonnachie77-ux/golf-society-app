"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  assignRoundToEvent,
  type RoundEventAssignmentOption,
} from "@/app/actions/scorecards";

function signed(n: number | null): string {
  if (n === null) return "—";
  return `${n > 0 ? "+" : ""}${n}`;
}

function Row({ label, before, after }: { label: string; before: string; after: string }) {
  const changed = before !== after;
  return (
    <div className="grid grid-cols-[1fr_auto] gap-3 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-numeral">
        {changed ? (
          <>
            <span className="text-muted-foreground line-through">{before}</span>
            {" → "}
            <span className="font-semibold">{after}</span>
          </>
        ) : (
          <span>{after}</span>
        )}
      </span>
    </div>
  );
}

export function AdminAssignEventPanel({
  scorecardId,
  status,
  options,
}: {
  scorecardId: string;
  status: string;
  options: RoundEventAssignmentOption[];
}) {
  const router = useRouter();
  const firstAssignable = options.find((o) => !o.blockedReason)?.eventId ?? null;
  const [selected, setSelected] = React.useState<string | null>(firstAssignable);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const current = options.find((o) => o.eventId === selected && !o.blockedReason) ?? null;
  const preview = current?.preview ?? null;
  const isApproved = status === "approved";

  async function handleAssign() {
    if (!current) return;
    setPending(true);
    setError(null);
    const result = await assignRoundToEvent(scorecardId, current.eventId);
    if (!result.ok) {
      setError(result.error ?? "Something went wrong.");
      setPending(false);
      return;
    }
    // The page re-renders with the round linked, which unmounts this
    // panel — no need to reset pending here.
    router.refresh();
  }

  return (
    <div className="rounded-lg border border-border bg-card p-5">
      <p className="text-xs uppercase tracking-widest text-muted-foreground">Assign to event</p>

      {options.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          This round isn&apos;t linked to an event, and there&apos;s no published event on this
          course and date to link it to.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-muted-foreground">
            This round wasn&apos;t tagged to an event when it was entered. Assigning it adds it to
            that event&apos;s leaderboard and recalculates it under the event&apos;s rules.
          </p>

          <div className="mt-4 space-y-2">
            {options.map((o) => {
              const blocked = o.blockedReason !== null;
              return (
                <label
                  key={o.eventId}
                  className={`block rounded-md border p-3 text-sm ${
                    blocked
                      ? "border-border opacity-70"
                      : selected === o.eventId
                        ? "border-primary bg-primary/5"
                        : "border-border"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="assign-event"
                      className="h-4 w-4"
                      disabled={blocked || pending}
                      checked={selected === o.eventId}
                      onChange={() => {
                        setSelected(o.eventId);
                        setError(null);
                      }}
                    />
                    <span className="font-medium">{o.eventName}</span>
                  </span>
                  {blocked && (
                    <span className="mt-1 block pl-6 text-xs text-muted-foreground">
                      {o.blockedReason}
                    </span>
                  )}
                </label>
              );
            })}
          </div>

          {preview && (
            <div className="mt-4 rounded-md bg-muted/40 p-3">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                What will change
              </p>
              <div className="mt-1">
                <Row
                  label="Playing handicap"
                  before={String(preview.playingHandicap.before)}
                  after={String(preview.playingHandicap.after)}
                />
                <Row
                  label="Stableford points"
                  before={String(preview.stablefordPoints.before)}
                  after={String(preview.stablefordPoints.after)}
                />
                <Row
                  label="Net strokes"
                  before={String(preview.netStrokes.before ?? "—")}
                  after={String(preview.netStrokes.after ?? "—")}
                />
                <Row
                  label={isApproved ? "Applied handicap change" : "Proposed handicap change"}
                  before={signed(preview.handicapChange.before)}
                  after={signed(preview.handicapChange.after)}
                />
              </div>
              {isApproved && preview.playerHandicapDelta !== 0 && (
                <p className="mt-2 text-sm">
                  This round is already approved, so the player&apos;s current handicap will move by{" "}
                  <span className="font-semibold">{signed(preview.playerHandicapDelta)}</span> to
                  correct for it.
                </p>
              )}
              {isApproved && preview.playerHandicapDelta === 0 && (
                <p className="mt-2 text-sm text-muted-foreground">
                  The player&apos;s handicap won&apos;t change.
                </p>
              )}
            </div>
          )}

          {error && <p className="mt-3 text-sm text-destructive">{error}</p>}

          <div className="mt-4">
            <Button type="button" onClick={handleAssign} disabled={pending || !current}>
              {pending ? "Assigning…" : "Assign round to event"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
