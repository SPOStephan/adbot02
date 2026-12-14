import { redirect } from "next/navigation";

import { MetaAccountHistoryProbe } from "@/components/MetaAccountHistoryProbe";
import { isSiteAdmin } from "@/lib/auth/site-admin";
import {
  listProbeConnections,
  type ProbeConnection,
} from "@/lib/meta/account-history-probe";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function KontoAnalysePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?next=/dashboard/konto-analyse");
  }
  if (!(await isSiteAdmin(user.id))) {
    redirect("/dashboard");
  }

  let connections: ProbeConnection[] = [];
  let loadError: string | null = null;
  try {
    connections = await listProbeConnections();
  } catch (error) {
    loadError =
      error instanceof Error ? error.message : "Verbindungen nicht verfügbar.";
  }

  return (
    <>
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-600">
          Admin
        </p>
        <h1 className="mt-2 text-3xl font-extrabold tracking-tight">
          Konto-Analyse
        </h1>
        <p className="mt-2 max-w-3xl text-slate-500">
          Prüft nur lesend, wie weit Meta für ein Werbekonto zurückreicht: das
          Änderungsprotokoll (wer hat wann was geändert) und die Leistungsdaten.
          Es wird nichts gespeichert und nichts an Meta geändert.
        </p>
      </div>
      <div className="mt-8">
        {loadError ? (
          <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {loadError}
          </p>
        ) : (
          <MetaAccountHistoryProbe connections={connections} />
        )}
      </div>
    </>
  );
}
