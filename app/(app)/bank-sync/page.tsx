import { getCurrentUser } from "@/lib/db/auth";
import { fetchBankAccounts, fetchBankConnection } from "@/lib/db/queries";
import { BankSyncPanel } from "@/components/bank-sync-panel";

export default async function BankSyncPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const [connection, accounts] = await Promise.all([
    fetchBankConnection(user.id),
    fetchBankAccounts(user.id),
  ]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold">Bank Sync</h1>
        <p className="text-sm text-muted-foreground">
          Automatically pull posted expenses from SimpleFIN Bridge.
        </p>
      </div>

      <BankSyncPanel connection={connection} accounts={accounts} />
    </div>
  );
}
