"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BellRing, Check, ExternalLink, MessageCircle } from "lucide-react";

import type { MetaAdCommentSyncView, MetaAdCommentView } from "@/lib/meta/ad-comments-view";

type Props = {
  comments: readonly MetaAdCommentView[];
  sync: MetaAdCommentSyncView;
};

const CATEGORY_BADGE: Record<MetaAdCommentView["category"], string> = {
  abusive: "bg-red-50 text-red-800 ring-red-200",
  spam: "bg-orange-50 text-orange-800 ring-orange-200",
  criticism: "bg-amber-50 text-amber-800 ring-amber-200",
  question: "bg-blue-50 text-blue-800 ring-blue-200",
  positive: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
};

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
}

export function MetaAdCommentsPanel({ comments, sync }: Props) {
  const router = useRouter();
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = comments.filter((comment) => comment.needsAttention && !comment.acknowledged);
  const alarms = open.filter((comment) => comment.category === "abusive" || comment.category === "spam");
  const shown = showAll ? comments : open;

  async function acknowledge(commentId: string) {
    setBusy(commentId);
    setError(null);
    try {
      const response = await fetch("/api/meta/ad-comments/acknowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commentId }),
      });
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!response.ok || !result.ok) {
        throw new Error(result.message ?? "Das hat nicht geklappt.");
      }
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Das hat nicht geklappt.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-labelledby="ad-comments-title"
      className="mt-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
      id="kommentare"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-600">Community</p>
          <h2 className="mt-2 text-xl font-extrabold tracking-tight" id="ad-comments-title">
            Kommentare unter deinen Anzeigen
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
            Adbot liest stündlich die Kommentare unter deinen laufenden Anzeigen und markiert,
            was du dir ansehen solltest: Beleidigungen, Spam, Kritik und Fragen. Antworten,
            Ausblenden oder Löschen machst du direkt beim Beitrag – über „Kommentare ansehen“.
          </p>
        </div>
        {alarms.length > 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1 text-xs font-bold text-white">
            <BellRing className="size-3.5" />
            {alarms.length} {alarms.length === 1 ? "Alarm" : "Alarme"}
          </span>
        ) : null}
      </div>

      {sync.status === "missing_permission" ? (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          <p className="font-bold">Meta liefert die Kommentare hier noch nicht automatisch.</p>
          <p className="mt-1 leading-6">
            Öffne die Kommentare über „Kommentare ansehen“ bei der jeweiligen Anzeige unten.
            Du musst nichts neu verbinden – deine Kampagnen laufen unverändert weiter.
          </p>
        </div>
      ) : null}
      {sync.instagramStatus === "missing_permission" ? (
        <p className="mt-3 text-xs text-slate-500">
          Instagram-Kommentare kann Adbot mit der aktuellen Verbindung noch nicht lesen – nutze dort
          den Link „Kommentare ansehen“ bei der Anzeige.
        </p>
      ) : null}
      {sync.status === "never" ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-sm text-slate-600">
          Die erste Abfrage läuft mit dem nächsten stündlichen Abruf von Meta.
        </p>
      ) : null}

      {sync.status !== "never" && sync.status !== "missing_permission" ? (
        shown.length > 0 ? (
          <ul className="mt-5 grid gap-3">
            {shown.map((comment) => (
              <li className="rounded-xl border border-slate-200 bg-slate-50 p-4" key={comment.id}>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`rounded-full px-2 py-0.5 font-bold ring-1 ${CATEGORY_BADGE[comment.category]}`}
                  >
                    {comment.categoryLabel}
                  </span>
                  <span className="font-medium text-slate-700">
                    {comment.authorName ?? "Unbekannt"} · {comment.surface === "instagram" ? "Instagram" : "Facebook"}
                  </span>
                  <span className="text-slate-500">{formatDate(comment.createdAt)}</span>
                  {comment.isHidden ? <span className="text-slate-500">· ausgeblendet</span> : null}
                </div>
                <p className="mt-2 whitespace-pre-line break-words text-sm leading-6 text-slate-900">
                  {comment.message || "(nur Bild oder Sticker)"}
                </p>
                {comment.reason ? <p className="mt-1 text-xs text-slate-500">{comment.reason}</p> : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {comment.url ? (
                    <a
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-blue-700 ring-1 ring-slate-200 hover:bg-slate-100"
                      href={comment.url}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      <ExternalLink className="size-3.5" />
                      Kommentare ansehen
                    </a>
                  ) : null}
                  {comment.needsAttention && !comment.acknowledged ? (
                    <button
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100 disabled:opacity-60"
                      disabled={busy === comment.id}
                      onClick={() => acknowledge(comment.id)}
                      type="button"
                    >
                      <Check className="size-3.5" />
                      Erledigt
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-5 flex items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-sm text-slate-600">
            <MessageCircle className="size-4" />
            {showAll
              ? "Noch keine Kommentare unter deinen Anzeigen."
              : "Nichts zu tun – keine offenen Kommentare, die deine Aufmerksamkeit brauchen."}
          </p>
        )
      ) : null}

      {error ? <p className="mt-3 text-sm font-medium text-red-700">{error}</p> : null}

      {comments.length > 0 && sync.status !== "missing_permission" ? (
        <button
          className="mt-4 text-xs font-bold text-blue-700 hover:underline"
          onClick={() => setShowAll((value) => !value)}
          type="button"
        >
          {showAll ? "Nur offene anzeigen" : `Alle ${comments.length} Kommentare der letzten 30 Tage anzeigen`}
        </button>
      ) : null}
      {sync.status !== "never" ? <MetaFeedback sync={sync} /> : null}
    </section>
  );
}

/** What Meta answered on the last check – also, and especially, when it failed. */
function MetaFeedback({ sync }: { sync: MetaAdCommentSyncView }) {
  const rows: { label: string; text: string | null }[] = [
    { label: "Facebook", text: sync.facebookResult },
    { label: "Instagram", text: sync.instagramResult },
  ];
  return (
    <details
      className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600"
      open={sync.status === "error" || sync.status === "missing_permission"}
    >
      <summary className="cursor-pointer font-bold text-slate-700">
        Rückmeldung von Meta{sync.lastRunAt ? ` · zuletzt geprüft ${formatDate(sync.lastRunAt)}` : ""}
      </summary>
      {sync.detail ? <p className="mt-2 font-medium text-slate-800">{sync.detail}</p> : null}
      <dl className="mt-2 grid gap-1.5">
        {rows.map((row) =>
          row.text ? (
            <div className="grid gap-0.5 sm:grid-cols-[6rem_1fr]" key={row.label}>
              <dt className="font-bold text-slate-700">{row.label}</dt>
              <dd className="break-words">{row.text}</dd>
            </div>
          ) : null,
        )}
        {sync.authorNamesVisible === false ? (
          <div className="grid gap-0.5 sm:grid-cols-[6rem_1fr]">
            <dt className="font-bold text-slate-700">Namen</dt>
            <dd>Meta liefert die Kommentare ohne Namen der Verfasser (dafür fehlt eine Berechtigung).</dd>
          </div>
        ) : null}
      </dl>
    </details>
  );
}
