"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { approveRegistration, rejectRegistration } from "@/app/actions/registrations";

export function AdminRegistrationActions({ playerId }: { playerId: string }) {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const [confirmingReject, setConfirmingReject] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function run(action: (id: string) => Promise<{ ok: boolean; error?: string }>) {
    setPending(true);
    setError(null);
    const result = await action(playerId);
    if (!result.ok) {
      setError(result.error ?? "Something went wrong.");
      setPending(false);
      // Already handled by someone else? Refresh so the row disappears.
      router.refresh();
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col items-end gap-2">
      {!confirmingReject ? (
        <div className="flex gap-2">
          <Button size="sm" disabled={pending} onClick={() => run(approveRegistration)}>
            {pending ? "Working…" : "Approve"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => setConfirmingReject(true)}
          >
            Reject
          </Button>
        </div>
      ) : (
        <div className="flex flex-col items-end gap-2">
          <p className="text-xs text-muted-foreground">
            Deletes this registration. They can register again.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => run(rejectRegistration)}
            >
              {pending ? "Working…" : "Yes, reject"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmingReject(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
