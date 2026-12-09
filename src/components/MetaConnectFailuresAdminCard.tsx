import { listRecentMetaConnectFailures } from "@/lib/meta/connect-failures";

const dateFormatter = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Europe/Berlin",
});

/** Admin-only warning: failed Meta connects of any customer in the last 7 days. */
export async function MetaConnectFailuresAdminCard() {
  const { failures, available } = await listRecentMetaConnectFailures(7, 20);

  if (!available) {
    return (
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
        <p className="font-bold text-slate-900">Admin: Meta-Verbindungsfehler</p>
        <p className="mt-1">
          Tabelle <code>meta_connect_failures</code> fehlt noch. Migration
          20261209070000_meta_connect_failures.sql ausführen.
        </p>
      </section>
    );
  }

  if (!failures.length) {
    return null;
  }

  return (
    <section
      className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-5 text-amber-950"
      role="alert"
    >
      <p className="text-xs font-extrabold uppercase tracking-[0.18em]">Admin-Warnung</p>
      <h2 className="mt-1 text-lg font-extrabold">
        {failures.length} fehlgeschlagene Meta-Verbindung
        {failures.length === 1 ? "" : "en"} in den letzten 7 Tagen
      </h2>
      <ul className="mt-3 space-y-2 text-sm">
        {failures.map((failure) => (
          <li className="rounded-xl border border-amber-200 bg-white/70 px-3 py-2" key={failure.id}>
            <p className="font-semibold">
              {dateFormatter.format(new Date(failure.created_at))} · {failure.reason}
              {failure.stage ? ` · Schritt ${failure.stage}` : ""}
              {failure.user_id ? ` · Nutzer ${failure.user_id.slice(0, 8)}` : ""}
            </p>
            {failure.diagnostics ? (
              <p className="mt-1 break-all font-mono text-xs text-amber-900">
                {failure.diagnostics}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
