"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { RefreshCw } from "lucide-react";
import {
  syncBankTransactions,
  type BankSyncActionResult,
} from "@/app/(app)/bank-sync/actions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const INITIAL_STATE: BankSyncActionResult = {
  ok: false,
  error: null,
  message: null,
};

function SubmitSyncButton() {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant="outline"
      size="sm"
      disabled={pending}
      className="gap-1.5"
    >
      <RefreshCw className={cn("size-3.5", pending && "animate-spin")} />
      {pending ? "Syncing..." : "Sync bank"}
    </Button>
  );
}

export function SyncBankButton() {
  const [state, action] = useActionState(syncBankTransactions, INITIAL_STATE);

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={action}>
        <SubmitSyncButton />
      </form>
      {state.error && (
        <p className="max-w-52 text-right text-xs text-destructive">
          {state.error}
        </p>
      )}
      {state.message && (
        <p className="max-w-52 text-right text-xs text-muted-foreground">
          {state.message}
        </p>
      )}
    </div>
  );
}
