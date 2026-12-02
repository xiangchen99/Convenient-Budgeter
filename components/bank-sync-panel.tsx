"use client";

import * as React from "react";
import Link from "next/link";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Landmark,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  connectSimpleFin,
  disconnectSimpleFin,
  syncBankTransactions,
  toggleBankAccountSync,
  type BankSyncActionResult,
} from "@/app/(app)/bank-sync/actions";
import type { BankAccount, BankConnection } from "@/lib/types";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const INITIAL_STATE: BankSyncActionResult = {
  ok: false,
  error: null,
  message: null,
};

function ConnectSubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending ? "Connecting & syncing..." : "Connect SimpleFIN Bridge"}
    </Button>
  );
}

function SyncNowButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="gap-2">
      <RefreshCw className={cn("size-4", pending && "animate-spin")} />
      {pending ? "Syncing..." : "Sync now"}
    </Button>
  );
}

function ToggleAccountButton({ enabled }: { enabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      size="sm"
      variant={enabled ? "default" : "outline"}
      disabled={pending}
    >
      {pending ? "Saving..." : enabled ? "Syncing" : "Paused"}
    </Button>
  );
}

function formatSyncedTimestamp(iso: string | null): string {
  if (!iso) return "Never synced";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function BankSyncPanel({
  connection,
  accounts,
}: {
  connection: BankConnection | null;
  accounts: BankAccount[];
}) {
  const [connectState, connectAction] = useActionState(
    connectSimpleFin,
    INITIAL_STATE
  );
  const [syncState, syncAction] = useActionState(
    syncBankTransactions,
    INITIAL_STATE
  );
  const [confirmDisconnect, setConfirmDisconnect] = React.useState(false);

  if (!connection) {
    return (
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Landmark className="size-4 text-primary" />
              Connect SimpleFIN Bridge
            </CardTitle>
            <CardDescription>
              Pull posted expenses from Capital One, Chase, Bank of America, and
              other US banks automatically.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
              <li>
                Open{" "}
                <a
                  href="https://beta-bridge.simplefin.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4"
                >
                  SimpleFIN Bridge
                  <ExternalLink className="size-3" />
                </a>{" "}
                and link your bank accounts or credit cards.
              </li>
              <li>
                In SimpleFIN Bridge, create a new{" "}
                <span className="font-medium text-foreground">
                  App Connection / Setup Token
                </span>{" "}
                and copy it.
              </li>
              <li>
                Paste the one-time token below to claim it and import your last
                30 days of posted expenses.
              </li>
            </ol>

            <form action={connectAction} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="setup_token">SimpleFIN Setup Token</Label>
                <Input
                  id="setup_token"
                  name="setup_token"
                  type="text"
                  placeholder="Paste base64 setup token"
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </div>

              {connectState.error && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <span>{connectState.error}</span>
                </div>
              )}

              <ConnectSubmitButton />
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  const hasErrorStatus = connection.last_sync_status === "error";
  const hasPartialStatus = connection.last_sync_status === "partial";

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Landmark className="size-4 text-primary" />
                SimpleFIN Bridge
              </CardTitle>
              <CardDescription className="mt-1">
                Last synced: {formatSyncedTimestamp(connection.last_synced_at)}
              </CardDescription>
            </div>
            <span
              className={cn(
                "rounded-full px-2.5 py-0.5 text-xs font-medium",
                hasErrorStatus
                  ? "bg-destructive/15 text-destructive"
                  : hasPartialStatus
                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                    : "bg-primary/15 text-primary"
              )}
            >
              {hasErrorStatus
                ? "Sync error"
                : hasPartialStatus
                  ? "Partial sync"
                  : "Connected"}
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {connection.last_sync_error && !syncState.message && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{connection.last_sync_error}</span>
            </div>
          )}

          {syncState.error && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{syncState.error}</span>
            </div>
          )}

          {syncState.message && (
            <div className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/10 p-3 text-sm text-foreground">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>{syncState.message}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <form action={syncAction}>
              <SyncNowButton />
            </form>

            <Link
              href="/transactions?category=__none"
              className="inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              Review uncategorized
            </Link>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Linked Accounts</CardTitle>
          <CardDescription>
            Choose which accounts import expenses into your budget.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No accounts found yet. Click &ldquo;Sync now&rdquo; to discover
              accounts from SimpleFIN.
            </p>
          ) : (
            <div className="divide-y">
              {accounts.map((account) => (
                <div
                  key={account.id}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {account.name}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[
                        account.institution,
                        account.balance !== null
                          ? formatCurrency(account.balance)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || account.currency}
                    </p>
                  </div>

                  <form action={toggleBankAccountSync}>
                    <input type="hidden" name="id" value={account.id} />
                    <input
                      type="hidden"
                      name="sync_enabled"
                      value={account.sync_enabled ? "0" : "1"}
                    />
                    <ToggleAccountButton enabled={account.sync_enabled} />
                  </form>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            Only posted outflows are imported. Pending charges, payments, and
            deleted expenses are skipped. Repeat merchants auto-match your last
            used category.
          </p>

          {!confirmDisconnect ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setConfirmDisconnect(true)}
            >
              <Trash2 className="size-4" />
              Disconnect
            </Button>
          ) : (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmDisconnect(false)}
              >
                Cancel
              </Button>
              <form action={disconnectSimpleFin}>
                <Button type="submit" variant="destructive" size="sm">
                  Confirm disconnect
                </Button>
              </form>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
