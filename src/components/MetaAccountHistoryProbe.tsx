"use client";

import { useEffect, useState } from "react";

import {
  activityObjectLabel,
  describeActivityActor,
} from "@/lib/meta/account-history-probe-core";
import type {
  AccountHistoryProbeResult,
  ProbeAdAccount,
  ProbeConnection,
} from "@/lib/meta/account-history-probe";

type Props = { connections: ProbeConnection[] };

function connectionLabel(connection: ProbeConnection): string {
  return [connection.ownerEmail, connection.accountName]
    .filter(Boolean)
    .join(" · ") || connection.platformAccountId;
}

function monthsLabel(months: number): string {
  if (months === 0) return "letzte 7 Tage";
  return months === 1 ? "vor 1 Monat" : `vor ${months} Monaten`;
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
}

export function MetaAccountHistoryProbe({ connections }: Props) {
  const [connectionId, setConnectionId] = useState(
    connections[0]?.platformAccountId ?? "",
  );
  const [adAccounts, setAdAccounts] = useState<ProbeAdAccount[]>([]);
  const [adAccountId, setAdAccountId] = useState("");
  const [loadingAccounts, setLoadingAccounts] = useState(
    Boolean(connections[0]?.platformAccountId),
  );
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconnectRequired, setReconnectRequired] = useState(false);
  const [result, setResult] = useState<AccountHistoryProbeResult | null>(null);

  useEffect(() => {
    if (!connectionId) return;
    let cancelled = false;
    fetch(
      `/api/admin/meta-account-history?platformAccountId=${encodeURIComponent(connectionId)}`,
      { credentials: "same-origin" },
    )
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          message?: string;
          adAccounts?: ProbeAdAccount[];
        };
        if (cancelled) return;
        if (!response.ok || !payload.ok) {
          setReconnectRequired(payload.code === "meta_reconnect_required");
          setError(payload.message ?? "Werbekonten konnten nicht geladen werden.");
          return;
        }
        const list = payload.adAccounts ?? [];
        setAdAccounts(list);
        const preferred = connections.find(
          (c) => c.platformAccountId === connectionId,
        )?.marketingAdAccountId;
        const match = list.find(
          (a) => preferred && a.id.replace(/^act_/, "") === preferred.replace(/^act_/, ""),
        );
        setAdAccountId(match?.id ?? list[0]?.id ?? "");
      })
      .catch(() => {
        if (!cancelled) setError("Werbekonten konnten nicht geladen werden.");
      })
      .finally(() => {
        if (!cancelled) setLoadingAccounts(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, connections]);

  function selectConnection(id: string) {
    setConnectionId(id);
    setLoadingAccounts(Boolean(id));
    setError(null);
    setReconnectRequired(false);
    setAdAccounts([]);
    setAdAccountId("");
    setResult(null);
  }

  async function runProbe() {
    setRunning(true);
    setError(null);
    setReconnectRequired(false);
    setResult(null);
    try {
      const response = await fetch("/api/admin/meta-account-history", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platformAccountId: connectionId, adAccountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: string;
        message?: string;
        result?: AccountHistoryProbeResult;
      };
      if (!response.ok || !payload.ok || !payload.result) {
        setReconnectRequired(payload.code === "meta_reconnect_required");
        setError(payload.message ?? "Analyse fehlgeschlagen.");
        return;
      }
      setResult(payload.result);
    } catch {
      setError("Analyse fehlgeschlagen.");
    } finally {
      setRunning(false);
    }
  }

  const selectedConnection = connections.find(
    (connection) => connection.platformAccountId === connectionId,
  );

  if (connections.length === 0) {
    return (
      <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
        Keine aktive Meta-Verbindung gefunden.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <label className="text-sm font-semibold text-slate-700">
          Meta-Verbindung
          <select
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
            value={connectionId}
            onChange={(event) => selectConnection(event.target.value)}
          >
            {connections.map((connection) => (
              <option key={connection.platformAccountId} value={connection.platformAccountId}>
                {connectionLabel(connection)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Werbekonto
          <select
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
            value={adAccountId}
            disabled={loadingAccounts || adAccounts.length === 0}
            onChange={(event) => setAdAccountId(event.target.value)}
          >
            {loadingAccounts ? <option>Lädt …</option> : null}
            {adAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name ?? account.id} ({account.id.replace(/^act_/, "")})
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          disabled={running || !adAccountId}
          onClick={runProbe}
        >
          {running ? "Prüft … (bis 1 Min.)" : "Analyse starten"}
        </button>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p>{error}</p>
          {reconnectRequired ? (
            selectedConnection?.ownedByViewer ? (
              <form action="/api/connectors/meta/start" method="post">
                <button
                  type="submit"
                  className="mt-3 rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white hover:bg-red-800"
                >
                  Meta neu verbinden
                </button>
              </form>
            ) : (
              <p className="mt-2 text-xs">
                Neu verbinden kann nur der Inhaber dieser Verbindung, angemeldet mit
                seinem eigenen Adbot-Zugang.
              </p>
            )
          ) : null}
        </div>
      ) : null}

      {result ? <ProbeResult result={result} /> : null}
    </div>
  );
}

function ProbeResult({ result }: { result: AccountHistoryProbeResult }) {
  const { activities, insights, campaigns } = result;
  const deepest = activities.reach.deepestMonthsWithData;
  return (
    <div className="space-y-6">
      <section className="grid gap-4 md:grid-cols-3">
        <Stat
          title="Änderungsprotokoll reicht bis"
          value={deepest === null ? "keine Einträge" : monthsLabel(deepest)}
          hint={`Ältester gefundener Eintrag: ${formatDateTime(activities.reach.oldestEventTime)}`}
        />
        <Stat
          title="Leistungsdaten ab"
          value={insights.reach.firstMonthWithDelivery ?? (insights.ok ? "keine Auslieferung" : "Fehler")}
          hint={`${insights.reach.monthsWithDelivery} Monate mit Auslieferung, Ausgaben gesamt ${insights.reach.totalSpend.toLocaleString("de-DE")}`}
        />
        <Stat
          title="Kampagnen"
          value={
            campaigns.allStatusesCount === null
              ? "–"
              : `${campaigns.allStatusesCount} insgesamt`
          }
          hint={
            campaigns.error ??
            `inkl. archivierter, ohne gelöschte · im Standardabruf sichtbar: ${campaigns.defaultCount ?? "–"}`
          }
        />
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold">Änderungsprotokoll je Zeitfenster</h2>
        <p className="mt-1 text-sm text-slate-500">
          Je ein 7-Tage-Fenster, höchstens 25 Einträge pro Fenster als Stichprobe.
        </p>
        <div className="mt-4 space-y-4">
          {activities.windows.map((window) => (
            <details key={window.monthsAgo} className="rounded-xl border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-semibold">
                {monthsLabel(window.monthsAgo)} ({window.since} bis {window.until}):{" "}
                {window.ok
                  ? `${window.count}${window.hasMore ? "+" : ""} Einträge`
                  : `Fehler – ${window.error}`}
              </summary>
              {window.samples.length > 0 ? (
                <ul className="mt-3 space-y-2 text-sm">
                  {window.samples.map((activity, index) => (
                    <li key={index} className="rounded-lg bg-slate-50 p-2">
                      <div className="font-semibold">
                        {formatDateTime(activity.eventTime)} ·{" "}
                        {activity.translatedEventType ?? activity.eventType}
                      </div>
                      <div className="text-slate-600">
                        {activityObjectLabel(activity.objectType)} „{activity.objectName ?? "–"}“ · von{" "}
                        {describeActivityActor(activity)}
                      </div>
                      {activity.extraData ? (
                        <code className="mt-1 block break-all text-xs text-slate-500">
                          {activity.extraData}
                        </code>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
          ))}
        </div>
        {activities.reach.eventTypes.length > 0 ? (
          <div className="mt-4 text-sm">
            <h3 className="font-semibold">Gefundene Änderungsarten</h3>
            <ul className="mt-2 flex flex-wrap gap-2">
              {activities.reach.eventTypes.map((type) => (
                <li key={type.eventType} className="rounded-full bg-slate-100 px-3 py-1">
                  {type.label ?? type.eventType} ({type.count})
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold">Leistungsdaten je Monat</h2>
        <p className="mt-1 text-sm text-slate-500">
          Abgefragt: {insights.since} bis {insights.until} (Kontoebene).
        </p>
        {insights.error ? (
          <p className="mt-3 text-sm text-red-700">{insights.error}</p>
        ) : (
          <table className="mt-4 w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Monat</th>
                <th className="py-1 text-right">Ausgaben</th>
                <th className="py-1 text-right">Impressionen</th>
                <th className="py-1 text-right">Klicks</th>
              </tr>
            </thead>
            <tbody>
              {insights.months.map((month) => (
                <tr key={month.month} className="border-t border-slate-100">
                  <td className="py-1">{month.month}</td>
                  <td className="py-1 text-right">{month.spend.toLocaleString("de-DE")}</td>
                  <td className="py-1 text-right">{month.impressions.toLocaleString("de-DE")}</td>
                  <td className="py-1 text-right">{month.clicks.toLocaleString("de-DE")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Stat({ title, value, hint }: { title: string; value: string; hint: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">{title}</p>
      <p className="mt-2 text-2xl font-extrabold">{value}</p>
      <p className="mt-1 text-xs text-slate-500">{hint}</p>
    </div>
  );
}
