import {
  AlertCircle,
  BarChart3,
  Clock3,
  Lightbulb,
  LockKeyhole,
  Megaphone,
  ShieldCheck,
} from "lucide-react";

import { OrganicBoostLiveRefresh } from "@/components/OrganicBoostLiveRefresh";
import { OrganicBoostPlanButton } from "@/components/OrganicBoostPlanButton";
import {
  MetaAdAccountPicker,
  type MetaAdAccountOption,
} from "@/components/MetaAdAccountPicker";
import { deliveryLabelForEffectiveStatus } from "@/lib/meta/organic-boost-delivery";

type CampaignPerformance = {
  id: string;
  name: string;
  objective: string | null;
  status: string | null;
  effectiveStatus: string | null;
  spend: number | null;
  impressions: number | null;
  linkClicks: number | null;
  linkCtr: number | null;
  linkCpc: number | null;
  leads: number | null;
  purchases: number | null;
  currency: string;
};

type CampaignRecommendation = {
  id: string;
  campaignName: string;
  ruleKey: string;
  ruleVersion: number;
  severity: string;
  priority: number;
  title: string;
  summary: string;
  evidence: Record<string, unknown>;
  windowStart: string;
  windowEnd: string;
};

export type OrganicBoostCampaignView = {
  planId: string;
  planStatus: string;
  /** Local campaigns.id when binding resolved; used to merge Abruf spend */
  campaignId?: string | null;
  campaignName: string;
  status: string | null;
  effectiveStatus: string | null;
  /** Customer-facing delivery state for traffic-light UI */
  deliveryState:
    | "active"
    | "waiting_meta"
    | "starting"
    | "queued"
    | "paused"
    | "completed"
    | "failed"
    | "unknown";
  deliveryLabel: string;
  failureDetail: string | null;
  budgetMode: "DAILY" | "LIFETIME";
  dailyBudgetMinor: number | null;
  lifetimeBudgetMinor: number | null;
  budgetRemainingMinor: number | null;
  durationDays: number | null;
  startTime: string | null;
  endTime: string | null;
  spend: number | null;
  impressions: number | null;
  postEngagements: number | null;
  currency: string;
  createdAt: string;
};

function formatMetaGraphCodeLabel(code: string): string {
  // meta_graph_100_s1815159 → #100 sub 1815159
  const match = /^meta_graph_(\d+)(?:_s(\d+))?$/.exec(code);
  if (!match) {
    return code.replace(/^meta_graph_/, "#");
  }
  return match[2] ? `#${match[1]} sub ${match[2]}` : `#${match[1]}`;
}

export function formatOrganicBoostFailureDetail(input: {
  planErrorClass?: string | null;
  planBlockedReason?: string | null;
  failedStepKey?: string | null;
  failedStepErrorCode?: string | null;
  /** Secret-safe Meta error_user_msg / title from the failed step */
  failedStepErrorDetail?: string | null;
  /** When true, never nag Freigeben — ACCOUNT ALLOW is already saved */
  writesAllowed?: boolean;
}): string | null {
  const stepCode = input.failedStepErrorCode?.trim() || null;
  const stepKey = input.failedStepKey?.trim() || null;
  const stepDetail = input.failedStepErrorDetail?.trim() || null;
  if (stepCode) {
    if (stepCode === "meta_graph_adset_budget_sharing_bid_strategy"
      || stepCode.endsWith("_s4834005")) {
      return stepDetail
        ?? "Meta hat die Anzeige abgelehnt, weil eine Gebotseinstellung fehlt. Adbot versucht es erneut.";
    }
    if (stepCode === "meta_graph_adset_budget_sharing") {
      return stepDetail
        ?? (stepKey
          ? `Meta hat „${stepKey}“ wegen einer fehlenden Budgeteinstellung abgelehnt`
          : "Meta hat die Kampagne wegen einer fehlenden Budgeteinstellung abgelehnt");
    }
    if (stepCode === "meta_graph_special_ad_categories") {
      return stepDetail ?? "Meta verlangt eine Angabe, ob die Anzeige zu einer besonderen Kategorie (z. B. Jobs, Wohnen, Kredit) gehört";
    }
    if (stepCode.startsWith("meta_graph_")) {
      const label = formatMetaGraphCodeLabel(stepCode);
      if (stepDetail) {
        return stepKey
          ? `Meta „${stepKey}“: ${stepDetail} (${label})`
          : `Meta: ${stepDetail} (${label})`;
      }
      return stepKey
        ? `Meta hat „${stepKey}“ abgelehnt (${label})`
        : `Meta hat die Änderung abgelehnt (${label})`;
    }
    return stepDetail
      ? (stepKey ? `${stepKey}: ${stepDetail}` : stepDetail)
      : stepKey
        ? `${stepKey}: ${stepCode}`
        : stepCode;
  }

  const reason = input.planBlockedReason?.trim() || null;
  if (reason === "account_operation_lease_busy") {
    return "Wartet kurz, weil gerade eine andere Änderung an Meta übergeben wird.";
  }
  if (reason === "organic_preflight_kill_switch" || reason === "writes_frozen") {
    // Never claim Meta is writing while the kill-switch soft-block is still set.
    if (input.writesAllowed) {
      return "Freigeben ist aktiv. Adbot startet die Bewerbung automatisch.";
    }
    return "Änderungen angehalten (Sicherheitsmodus). Das passiert zum Beispiel kurz, während Adbot eine andere Kampagne vorbereitet.";
  }
  if (reason?.startsWith("meta_graph_")) {
    if (stepDetail) {
      return `Meta: ${stepDetail} (${formatMetaGraphCodeLabel(reason)})`;
    }
    return `Meta hat den Boost abgelehnt (${formatMetaGraphCodeLabel(reason)})`;
  }
  if (reason === "superseded_by_marketing_snapshot") {
    return "Wird automatisch neu angestoßen";
  }
  if (reason === "organic_preflight_marketing_sync_stale") {
    return "Die Daten von Meta sind nicht mehr aktuell. Adbot holt sie neu und startet dann.";
  }
  if (reason === "organic_preflight_not_ready") {
    return "Es fehlen noch Voraussetzungen. Prüf die Einstellungen unter Autonomie.";
  }
  if (reason) {
    return reason;
  }

  const errorClass = input.planErrorClass?.trim() || null;
  return errorClass || null;
}

/**
 * Ampel labels must be wire-verified. PENDING alone never means Meta was contacted.
 */
/** Calendar days between start/end; used when plan duration_days is missing. */
export function durationDaysFromWindow(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): number | null {
  if (!startTime || !endTime) {
    return null;
  }

  const start = Date.parse(startTime);
  const end = Date.parse(endTime);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null;
  }

  return Math.max(1, Math.round((end - start) / 86_400_000));
}

/**
 * Restbudget for Beitrag-Push: planned envelope minus spend so far.
 * Meta budget_remaining is only a last resort — for daily AD_SET budgets it
 * means "left of today's cap", not remaining lifetime of the boost.
 */
export function deriveOrganicBoostRemainingMinor(input: {
  budgetMode: "DAILY" | "LIFETIME";
  dailyBudgetMinor: number | null | undefined;
  lifetimeBudgetMinor: number | null | undefined;
  durationDays: number | null | undefined;
  startTime: string | null | undefined;
  endTime: string | null | undefined;
  /** Spend in major currency units (EUR), as from insights */
  spend: number | null | undefined;
  /** Meta budget_remaining in minor units — last resort only */
  metaBudgetRemainingMinor?: number | null | undefined;
}): number | null {
  const durationDays =
    input.durationDays != null &&
    Number.isFinite(input.durationDays) &&
    input.durationDays > 0
      ? input.durationDays
      : durationDaysFromWindow(input.startTime, input.endTime);

  const plannedEnvelopeMinor =
    input.budgetMode === "LIFETIME"
      ? input.lifetimeBudgetMinor != null &&
        Number.isFinite(input.lifetimeBudgetMinor)
        ? input.lifetimeBudgetMinor
        : null
      : input.dailyBudgetMinor != null &&
          Number.isFinite(input.dailyBudgetMinor) &&
          durationDays != null
        ? input.dailyBudgetMinor * durationDays
        : null;

  if (plannedEnvelopeMinor != null) {
    const spendMinor =
      input.spend != null && Number.isFinite(input.spend)
        ? Math.round(input.spend * 100)
        : 0;
    return Math.max(plannedEnvelopeMinor - spendMinor, 0);
  }

  const meta = input.metaBudgetRemainingMinor;
  return meta != null && Number.isFinite(meta) ? Math.max(meta, 0) : null;
}

export function deriveOrganicBoostDelivery(input: {
  planStatus: string | null | undefined;
  status: string | null | undefined;
  effectiveStatus: string | null | undefined;
  /** Schedule end (plan end_time or campaign stop_time) */
  endTime?: string | null;
  /** True only when remote_object_bindings has a CAMPAIGN row for this plan */
  hasRemoteCampaignBinding?: boolean | null;
  /** True when any step reached REMOTE_APPLIED */
  anyStepRemoteApplied?: boolean | null;
  /** True when any step left NOT_DISPATCHED / has dispatch_started_at */
  anyStepDispatchStarted?: boolean | null;
}): Pick<OrganicBoostCampaignView, "deliveryState" | "deliveryLabel"> {
  const plan = (input.planStatus ?? "").toUpperCase();
  const effective = (input.effectiveStatus ?? input.status ?? "").toUpperCase();
  const hasBinding = input.hasRemoteCampaignBinding === true;
  const wireStarted =
    input.anyStepDispatchStarted === true || input.anyStepRemoteApplied === true;
  const endMs = input.endTime ? Date.parse(input.endTime) : Number.NaN;
  const scheduleEnded =
    Number.isFinite(endMs) && endMs <= Date.now();

  // Meta-facing campaign states require a verified remote campaign binding.
  if (hasBinding) {
    // Meta can still report configured status ACTIVE after stop_time.
    if (scheduleEnded && (effective === "ACTIVE" || !effective)) {
      return {
        deliveryState: "completed",
        deliveryLabel: "Laufzeit beendet",
      };
    }

    const fromEffective = deliveryLabelForEffectiveStatus(effective);
    if (fromEffective) {
      // Campaign ACTIVE alone is never enough — refresh overlays AD_PAUSED /
      // ADSET_PAUSED / DELIVERY_UNVERIFIED until the full tree is ACTIVE.
      return fromEffective;
    }
  }

  if (
    plan === "FAILED" ||
    plan === "STALE" ||
    plan === "PREFLIGHT_FAILED" ||
    plan === "COMPENSATION_REQUIRED"
  ) {
    return {
      deliveryState: "failed",
      deliveryLabel: "Fehlgeschlagen",
    };
  }

  if (plan === "BLOCKED" || plan === "HELD") {
    return {
      deliveryState: "failed",
      deliveryLabel: "Blockiert",
    };
  }

  if (wireStarted) {
    return {
      deliveryState: "starting",
      deliveryLabel: "Meta-Versand läuft",
    };
  }

  if (
    plan === "CLAIMED" ||
    plan === "RUNNING" ||
    plan === "EXECUTING" ||
    plan === "RECONCILING"
  ) {
    return {
      deliveryState: "queued",
      deliveryLabel: "Wird gerade an Meta übergeben",
    };
  }

  if (plan === "PENDING" || plan === "RETRYABLE") {
    return {
      deliveryState: "queued",
      deliveryLabel: "In Warteschlange — noch kein Meta-Versand",
    };
  }

  if (plan === "SUCCEEDED" && !hasBinding) {
    return {
      deliveryState: "waiting_meta",
      deliveryLabel: "Plan lokal fertig — Meta-Kampagne noch nicht sichtbar",
    };
  }

  if (plan === "SUCCEEDED" && hasBinding && !effective) {
    return {
      deliveryState: "waiting_meta",
      deliveryLabel: "Wartet auf Freigabe durch Meta",
    };
  }

  return {
    deliveryState: "unknown",
    deliveryLabel: effective || plan || "Status offen",
  };
}

const SUCCESS_CONTROL_RULE_KEYS = new Set([
  "abo_sibling_success_rank_7d",
]);

export type MetaCreativeOptimizationCycleView = {
  id: string;
  testKind: "FORMAT" | "CREATIVE";
  status:
    | "PLANNED"
    | "ACTIVE_TEST"
    | "PAUSE_PLANNED"
    | "COMPLETED"
    | "FAILED"
    | "CANCELLED";
  platformAdSetId: string;
  startedAt: string | null;
  measurementStartDate: string | null;
  measurementEndDate: string | null;
  completedAt: string | null;
  completionReason: string | null;
  createdAt: string;
};

const CREATIVE_CYCLE_COMPLETION_LABELS: Record<string, string> = {
  operational_traffic_dominance: "Klarer Gewinner bei den Klicks",
  insufficient_volume: "Ohne Gewinner: Mindestvolumen nicht erreicht",
  imbalanced_delivery: "Ohne Gewinner: Auslieferung nicht vergleichbar",
  no_delivery_agreement: "Ohne Gewinner: Reichweite, Ausgaben und Klicks ergeben kein klares Bild",
  no_consistent_lift: "Ohne Gewinner: Vorsprung nicht über sechs Tage stabil",
};

type MetaCampaignOverviewProps = {
  campaigns: CampaignPerformance[];
  organicBoostCampaigns: OrganicBoostCampaignView[];
  organicBoostConfigured: boolean;
  /** Effective ACCOUNT kill-switch; banner must not nag Freigeben when already ALLOW */
  killSwitchMode?: "ALLOW" | "FREEZE_WRITES" | "PAUSE_MANAGED" | null;
  /** When true with killSwitch ALLOW, success-control cards show Automatik instead of Nur Analyse */
  allowBudgetChanges?: boolean;
  allowStatusChanges?: boolean;
  organicPlannerStatus?: string | null;
  organicPlannerLastError?: string | null;
  pendingBoostCandidateCount?: number;
  counts: {
    campaigns: number;
    adSets: number;
    ads: number;
    creatives: number;
    insights: number;
  };
  currency: string;
  errorCode: string | null;
  adAccounts?: MetaAdAccountOption[];
  insightsSince: string | null;
  insightsUntil: string | null;
  lastSuccessAt: string | null;
  recommendations: CampaignRecommendation[];
  creativeOptimizationCycles?: MetaCreativeOptimizationCycleView[];
  status: string;
};

function formatDate(value: string | null) {
  if (!value) {
    return "Noch kein vollständiger Abruf";
  }

  const date = new Date(`${value.length === 10 ? `${value}T12:00:00Z` : value}`);

  if (Number.isNaN(date.getTime())) {
    return "Datenstand nicht verfügbar";
  }

  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone: value.length === 10 ? "UTC" : "Europe/Berlin",
  }).format(date);
}

function formatMoney(value: number | null, currency: string) {
  if (value === null || !Number.isFinite(value)) {
    return "—";
  }

  return new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatNumber(value: number | null) {
  if (value === null || !Number.isFinite(value)) {
    return "—";
  }

  return new Intl.NumberFormat("de-DE", {
    maximumFractionDigits: 0,
  }).format(value);
}

function formatPercent(value: number | null) {
  if (value === null || !Number.isFinite(value)) {
    return "—";
  }

  return `${new Intl.NumberFormat("de-DE", {
    maximumFractionDigits: 2,
  }).format(value)} %`;
}

function formatDateTime(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Berlin",
  }).format(date);
}

function formatDurationProgress(startTime: string | null, endTime: string | null) {
  if (!startTime || !endTime) {
    return { elapsedLabel: "—", remainingLabel: "—" };
  }
  const start = new Date(startTime).getTime();
  const end = new Date(endTime).getTime();
  const now = Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { elapsedLabel: "—", remainingLabel: "—" };
  }

  const totalMs = end - start;
  const elapsedMs = Math.min(Math.max(now - start, 0), totalMs);
  const remainingMs = Math.max(end - now, 0);

  const toDaysHours = (ms: number) => {
    const totalHours = Math.floor(ms / (1000 * 60 * 60));
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    if (days <= 0) return `${hours} Std.`;
    if (hours <= 0) return `${days} Tg.`;
    return `${days} Tg. ${hours} Std.`;
  };

  return {
    elapsedLabel: now < start ? "Noch nicht gestartet" : toDaysHours(elapsedMs),
    remainingLabel: now >= end ? "Beendet" : toDaysHours(remainingMs),
  };
}

function formatMinorMoney(value: number | null, currency: string) {
  if (value === null || !Number.isFinite(value)) return "—";
  return formatMoney(value / 100, currency);
}

function evidenceNumber(evidence: Record<string, unknown>, key: string) {
  const value = evidence[key];
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function evidenceRecord(
  evidence: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const value = evidence[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function recommendationEvidence(
  recommendation: CampaignRecommendation,
  fallbackCurrency: string,
) {
  const evidence = recommendation.evidence;
  const currency =
    typeof evidence.currency === "string" ? evidence.currency : fallbackCurrency;

  if (recommendation.ruleKey === "active_without_delivery_3d") {
    return [
      `${formatNumber(evidenceNumber(evidence, "days_without_delivery"))} vollständige Tage ohne Auslieferung`,
      `Mindestalter ${formatNumber(evidenceNumber(evidence, "minimum_campaign_age_days"))} Tage`,
    ];
  }

  if (recommendation.ruleKey === "cost_per_result_up_30pct") {
    return [
      `Aktuell ${formatMoney(evidenceNumber(evidence, "current_cost_per_result"), currency)}`,
      `Zuvor ${formatMoney(evidenceNumber(evidence, "previous_cost_per_result"), currency)}`,
      `Anstieg ${formatPercent(evidenceNumber(evidence, "increase_percent"))}`,
    ];
  }

  if (recommendation.ruleKey === "spend_without_results_14d") {
    return [
      `Ausgaben ${formatMoney(evidenceNumber(evidence, "spend"), currency)}`,
      `${formatNumber(evidenceNumber(evidence, "impressions"))} Impressionen`,
      `${formatNumber(evidenceNumber(evidence, "results"))} Ergebnisse`,
    ];
  }

  if (recommendation.ruleKey === "low_link_ctr_7d") {
    return [
      `Link-CTR ${formatPercent(evidenceNumber(evidence, "link_ctr_percent"))}`,
      `Prüfwert ${formatPercent(evidenceNumber(evidence, "threshold_percent"))}`,
      `${formatNumber(evidenceNumber(evidence, "impressions"))} Impressionen`,
    ];
  }

  if (recommendation.ruleKey === "abo_sibling_success_rank_7d") {
    const winner = evidenceRecord(evidence, "winner");
    const loser = evidenceRecord(evidence, "loser");
    const deltaMinor = evidenceNumber(evidence, "proposed_delta_minor");
    const changeBps = evidenceNumber(evidence, "change_bps");
    const kind =
      typeof evidence.success_kind === "string" ? evidence.success_kind : null;
    const kindLabel =
      kind === "traffic"
        ? "Traffic (Link-Klicks)"
        : kind === "leads"
          ? "Leads"
          : kind === "sales"
            ? "Käufe"
            : "Erfolg";
    return [
      `KPI: ${kindLabel}`,
      `Gewinner: ${formatNumber(evidenceNumber(winner ?? {}, "primary_results"))} Ergebnisse · Budget ${formatMinorMoney(evidenceNumber(winner ?? {}, "daily_budget_minor"), currency)} → ${formatMinorMoney(evidenceNumber(winner ?? {}, "budget_after_minor"), currency)}`,
      `Schwächer: ${formatNumber(evidenceNumber(loser ?? {}, "primary_results"))} Ergebnisse · Budget ${formatMinorMoney(evidenceNumber(loser ?? {}, "daily_budget_minor"), currency)} → ${formatMinorMoney(evidenceNumber(loser ?? {}, "budget_after_minor"), currency)}`,
      `Umschichtung ${formatMinorMoney(deltaMinor, currency)}${changeBps != null ? ` (bis ${formatNumber(changeBps / 100)} % vom Schwächeren)` : ""} · Summe bleibt gleich`,
    ];
  }

  if (recommendation.ruleKey === "ad_sibling_success_pause_7d") {
    const weaker = evidenceRecord(evidence, "weaker_ad") ?? evidenceRecord(evidence, "loser");
    const stronger =
      evidenceRecord(evidence, "stronger_ad") ?? evidenceRecord(evidence, "winner");
    return [
      `Schwächste Anzeige pausieren (relativ)`,
      `Behalten: ${formatNumber(evidenceNumber(stronger ?? {}, "primary_results"))} Ergebnisse`,
      `Pausieren: ${formatNumber(evidenceNumber(weaker ?? {}, "primary_results"))} Ergebnisse`,
      `Mindestens eine Anzeige bleibt aktiv`,
    ];
  }

  return ["Strukturierte Evidenz liegt vor"];
}

function recommendationAutomationBadge(
  ruleKey: string,
  options: {
    killSwitchMode: string | null | undefined;
    allowBudgetChanges: boolean;
    allowStatusChanges: boolean;
  },
): { label: string; className: string } | null {
  if (!SUCCESS_CONTROL_RULE_KEYS.has(ruleKey)) {
    return null;
  }
  const writesReady = options.killSwitchMode === "ALLOW";
  if (ruleKey === "abo_sibling_success_rank_7d") {
    if (writesReady && options.allowBudgetChanges) {
      return {
        label: "Automatik: Umschichtung",
        className: "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200",
      };
    }
    return {
      label: "Empfehlung (Budget-Autonomie aus)",
      className: "bg-slate-100 text-slate-700",
    };
  }
  return null;
}

function formatObjective(value: string | null) {
  if (!value) {
    return "Ziel nicht verfügbar";
  }

  return value
    .replace(/^OUTCOME_/, "")
    .replaceAll("_", " ")
    .toLocaleLowerCase("de-DE")
    .replace(/^./, (character) => character.toLocaleUpperCase("de-DE"));
}

function statusStyle(status: string | null) {
  if (status === "ACTIVE") {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  }

  if (status === "PAUSED") {
    return "bg-amber-50 text-amber-800 ring-amber-200";
  }

  if (
    status === "COMPLETED" ||
    status === "CAMPAIGN_COMPLETED" ||
    status === "ARCHIVED" ||
    status === "DELETED"
  ) {
    return "bg-slate-100 text-slate-700 ring-slate-300";
  }

  return "bg-slate-100 text-slate-600 ring-slate-200";
}

function boostDeliveryStyle(state: OrganicBoostCampaignView["deliveryState"]) {
  if (state === "active") {
    return {
      badge: "bg-emerald-50 text-emerald-800 ring-emerald-200",
      dot: "bg-emerald-500",
    };
  }
  if (state === "waiting_meta" || state === "starting") {
    return {
      badge: "bg-amber-50 text-amber-900 ring-amber-200",
      dot: "bg-amber-400",
    };
  }
  if (state === "queued") {
    return {
      badge: "bg-slate-100 text-slate-700 ring-slate-200",
      dot: "bg-slate-400",
    };
  }
  if (state === "failed") {
    return {
      badge: "bg-red-50 text-red-800 ring-red-200",
      dot: "bg-red-500",
    };
  }
  if (state === "paused") {
    return {
      badge: "bg-slate-100 text-slate-700 ring-slate-200",
      dot: "bg-slate-400",
    };
  }
  if (state === "completed") {
    return {
      badge: "bg-slate-100 text-slate-700 ring-slate-300",
      dot: "bg-slate-500",
    };
  }
  return {
    badge: "bg-slate-100 text-slate-600 ring-slate-200",
    dot: "bg-slate-300",
  };
}

function recommendationStyle(severity: string) {
  if (severity === "warning") {
    return {
      badge: "bg-amber-100 text-amber-900",
      border: "border-amber-200",
      label: "Prüfen",
    };
  }

  return {
    badge: "bg-blue-100 text-blue-800",
    border: "border-blue-200",
    label: "Chance",
  };
}

const countLabels = [
  ["Kampagnen", "campaigns"],
  ["Anzeigengruppen", "adSets"],
  ["Anzeigen", "ads"],
  ["Werbemittel", "creatives"],
  ["Tageswerte", "insights"],
] as const;

export function MetaCampaignOverview({
  campaigns,
  organicBoostCampaigns,
  organicBoostConfigured,
  killSwitchMode = null,
  allowBudgetChanges = false,
  allowStatusChanges = false,
  organicPlannerStatus = null,
  organicPlannerLastError = null,
  pendingBoostCandidateCount = 0,
  counts,
  currency,
  errorCode,
  adAccounts = [],
  insightsSince,
  insightsUntil,
  lastSuccessAt,
  recommendations,
  creativeOptimizationCycles = [],
  status,
}: MetaCampaignOverviewProps) {
  // Spin only while Meta write is actually in flight. Pending candidates alone
  // must not keep LiveRefresh refreshing the whole dashboard for minutes
  // (that re-triggered plan+drain and fought the account lease).
  const awaitingOrganicBoostProgress =
    organicBoostConfigured &&
    organicBoostCampaigns.some(
      (campaign) =>
        campaign.deliveryState === "starting" ||
        campaign.deliveryState === "queued",
    );
  // Sticky plan blocked_reason must not contradict Autonomie when already ALLOW.
  // Also warn when FREEZE left plans queued without Meta wire (Traffic prepare
  // freeze-bake / soft-skip can leave no Sicherheitsschranke text on the row).
  const organicBoostKillSwitchBlocked =
    killSwitchMode !== "ALLOW" &&
    (organicBoostCampaigns.some(
      (campaign) =>
        typeof campaign.failureDetail === "string" &&
        campaign.failureDetail.includes("Sicherheitsmodus"),
    ) ||
      (organicBoostConfigured &&
        organicBoostCampaigns.some(
          (campaign) =>
            campaign.deliveryState === "queued" ||
            campaign.deliveryState === "starting",
        )));
  const statusLabel =
    status === "success"
      ? "Meta Live"
      : status === "error"
        ? "Abruf unvollständig"
        : status === "syncing"
          ? "Abruf läuft"
          : "Noch nicht abgerufen";
  const statusClass =
    status === "success"
      ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
      : status === "error"
        ? "bg-red-50 text-red-700 ring-red-200"
        : "bg-blue-50 text-blue-700 ring-blue-200";

  return (
    <section className="mt-10 scroll-mt-24 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" id="kampagnen">
      <div className="border-b border-slate-200 px-5 py-5 sm:px-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-600">
              Meta Campaign Intelligence
            </p>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              Kampagnen und Leistung
            </h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
              Schreibgeschützte Meta-Hierarchie mit täglichen Insights — und die von Adbot gestarteten Beitrag-Push-Kampagnen mit Budget und Laufzeit.
            </p>
          </div>
          <span className={`inline-flex w-fit items-center gap-2 rounded-full px-3 py-1 text-xs font-bold ring-1 ring-inset ${statusClass}`}>
            <ShieldCheck className="size-3.5" />
            {statusLabel}
          </span>
        </div>
      </div>

      <div className="px-5 py-6 sm:px-6">
        <section className="mb-8" aria-labelledby="organic-boost-campaigns-title">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-600">
                Beitrag-Push
              </p>
              <h3 className="mt-2 text-lg font-extrabold" id="organic-boost-campaigns-title">
                Von Adbot gestartete Push-Kampagnen
              </h3>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
                Ausgaben aus dem Meta-Abruf; Restbudget als geplantes Gesamtbudget
                minus bisherige Ausgaben. Interaktionen erscheinen, sobald Meta sie liefert.
              </p>
            </div>
          </div>

          {organicBoostCampaigns.length ? (
            <div className="mt-5 space-y-3">
              {organicBoostKillSwitchBlocked ? (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
                  Änderungen bei Meta sind über den{" "}
                  <strong>Sicherheitsmodus</strong> angehalten. Öffne{" "}
                  <a
                    className="font-bold underline underline-offset-2"
                    href="#automation-control-center"
                  >
                    Autonomie
                  </a>
                  , wähle dort <strong>Freigeben</strong> und klicke{" "}
                  <strong>Freigabe speichern</strong>. Danach startet der
                  Beitrag-Push automatisch.
                </p>
              ) : null}
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <div className="overflow-x-auto">
                  <table className="min-w-[1080px] divide-y divide-slate-200 text-left text-sm">
                    <caption className="sr-only">
                      Adbot Beitrag-Push-Kampagnen mit Budget, Laufzeit und Leistung
                    </caption>
                    <thead className="bg-slate-50 text-xs font-bold uppercase tracking-[0.06em] text-slate-500">
                      <tr>
                        <th className="px-4 py-3" scope="col">Kampagne</th>
                        <th className="px-4 py-3" scope="col">Status</th>
                        <th className="px-4 py-3 text-right" scope="col">Ausgegeben</th>
                        <th className="px-4 py-3 text-right" scope="col">Restbudget</th>
                        <th className="px-4 py-3 text-right" scope="col">Verstrichen</th>
                        <th className="px-4 py-3 text-right" scope="col">Restlaufzeit</th>
                        <th className="px-4 py-3 text-right" scope="col">Interaktionen</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {organicBoostCampaigns.map((campaign) => {
                        const runtime = formatDurationProgress(
                          campaign.startTime,
                          campaign.endTime,
                        );
                        const remaining = deriveOrganicBoostRemainingMinor({
                          budgetMode: campaign.budgetMode,
                          dailyBudgetMinor: campaign.dailyBudgetMinor,
                          lifetimeBudgetMinor: campaign.lifetimeBudgetMinor,
                          durationDays: campaign.durationDays,
                          startTime: campaign.startTime,
                          endTime: campaign.endTime,
                          spend: campaign.spend,
                          metaBudgetRemainingMinor: campaign.budgetRemainingMinor,
                        });

                        return (
                          <tr key={campaign.planId}>
                            <th className="max-w-xs px-4 py-4 font-semibold text-slate-900" scope="row">
                              <span className="block truncate">{campaign.campaignName}</span>
                              <span className="mt-1 block text-xs font-medium text-slate-500">
                                {campaign.budgetMode === "LIFETIME"
                                  ? `Laufzeitbudget ${formatMinorMoney(campaign.lifetimeBudgetMinor, campaign.currency)}`
                                  : `Tagesbudget ${formatMinorMoney(campaign.dailyBudgetMinor, campaign.currency)}${
                                      campaign.durationDays
                                        ? ` · ${campaign.durationDays} Tage`
                                        : ""
                                    }`}
                              </span>
                              <span className="mt-1 block text-xs font-medium text-slate-400">
                                {formatDateTime(campaign.startTime)} – {formatDateTime(campaign.endTime)}
                              </span>
                            </th>
                            <td className="px-4 py-4">
                              {(() => {
                                const style = boostDeliveryStyle(campaign.deliveryState);
                                return (
                                  <div className="min-w-0">
                                    <span
                                      className={`inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${style.badge}`}
                                    >
                                      <span
                                        aria-hidden
                                        className={`size-2.5 shrink-0 rounded-full ${style.dot}`}
                                      />
                                      {campaign.deliveryLabel}
                                    </span>
                                    {campaign.failureDetail ? (
                                      <span className="mt-1 block max-w-[16rem] text-xs font-medium leading-5 text-slate-500">
                                        {campaign.failureDetail}
                                      </span>
                                    ) : null}
                                  </div>
                                );
                              })()}
                            </td>
                            <td className="px-4 py-4 text-right font-semibold text-slate-900">
                              {formatMoney(campaign.spend, campaign.currency)}
                            </td>
                            <td className="px-4 py-4 text-right text-slate-700">
                              {formatMinorMoney(remaining, campaign.currency)}
                            </td>
                            <td className="px-4 py-4 text-right text-slate-700">
                              {runtime.elapsedLabel}
                            </td>
                            <td className="px-4 py-4 text-right text-slate-700">
                              {runtime.remainingLabel}
                            </td>
                            <td className="px-4 py-4 text-right text-slate-700">
                              {campaign.postEngagements != null && campaign.postEngagements > 0
                                ? formatNumber(campaign.postEngagements)
                                : campaign.impressions != null
                                  ? `${formatNumber(campaign.impressions)} Imp.`
                                  : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
              <OrganicBoostLiveRefresh active={awaitingOrganicBoostProgress} />
              <p className="mt-3 text-xs font-medium leading-5 text-slate-500">
                „Boost aktiv“ heißt: Meta spielt die Anzeige aus. Die Ausgaben holt
                Adbot direkt von Meta (inklusive heute). Liegen die Zahlen von Meta
                noch nicht vor, schätzt Adbot sie aus dem verbleibenden Budget.
              </p>
              {organicBoostConfigured ? (
                <OrganicBoostPlanButton label="Manuell erneut prüfen" />
              ) : null}
            </div>
          ) : (
            <div className="mt-5 flex gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5">
              <Megaphone className="mt-0.5 size-5 shrink-0 text-slate-400" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-900">
                  Noch keine Beitrag-Push-Kampagnen
                </p>
                <p className="mt-1 text-sm leading-6 text-slate-500">
                  {organicBoostConfigured
                    ? pendingBoostCandidateCount > 0
                      ? `${pendingBoostCandidateCount} erkannte Beiträge warten noch darauf, beworben zu werden. Adbot erledigt das automatisch im Hintergrund.`
                      : "Automatischer Beitrag-Push ist eingeschaltet. Neue Kampagnen erscheinen hier, sobald Adbot sie angelegt hat. Meta prüft die Anzeigen eventuell noch."
                    : "Sobald Adbot organische Beiträge bewirbt, erscheinen sie hier mit Ausgaben, Restbudget und Laufzeit."}
                </p>
                {organicBoostConfigured && pendingBoostCandidateCount > 0 ? (
                  <p
                    className={`mt-2 text-xs font-semibold leading-5 ${
                      organicPlannerLastError ||
                      organicPlannerStatus === "MATERIALIZE_FAILED" ||
                      organicPlannerStatus === "ACCOUNT_UNAVAILABLE" ||
                      organicPlannerStatus === "STALE_OR_INVALID_SNAPSHOT" ||
                      organicPlannerStatus === "NO_ACTIVE_POLICY"
                        ? "text-amber-800"
                        : "text-slate-600"
                    }`}
                  >
                    {organicPlannerLastError ||
                    organicPlannerStatus === "MATERIALIZE_FAILED" ||
                    organicPlannerStatus === "ACCOUNT_UNAVAILABLE" ||
                    organicPlannerStatus === "STALE_OR_INVALID_SNAPSHOT" ||
                    organicPlannerStatus === "NO_ACTIVE_POLICY"
                      ? "Gerade hängt etwas. Prüf unter Autonomie, ob die Automatik an ist und „Freigeben“ gespeichert ist."
                      : "Adbot arbeitet daran. Mit „Manuell erneut prüfen“ siehst du, woran es gerade hängt."}
                  </p>
                ) : null}
                <OrganicBoostLiveRefresh active={awaitingOrganicBoostProgress} />
                {organicBoostConfigured ? (
                  <OrganicBoostPlanButton label="Manuell erneut prüfen" />
                ) : null}
              </div>
            </div>
          )}
        </section>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {countLabels.map(([label, key]) => (
            <div className="min-w-0 rounded-xl bg-slate-50 p-4" key={key}>
              <dt className="break-words text-xs font-bold uppercase tracking-[0.08em] text-slate-500">
                {label}
              </dt>
              <dd className="mt-2 text-2xl font-extrabold tabular-nums text-slate-900">
                {new Intl.NumberFormat("de-DE").format(counts[key])}
              </dd>
            </div>
          ))}
        </dl>

        <div className="mt-4 flex flex-wrap gap-2 text-xs font-semibold text-slate-600">
          <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1.5">
            <Clock3 className="size-3.5" />
            Datenstand: {formatDate(lastSuccessAt)}
          </span>
          <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1.5">
            <BarChart3 className="size-3.5" />
            Insight-Fenster: {insightsSince ? formatDate(insightsSince) : "—"} bis {insightsUntil ? formatDate(insightsUntil) : "—"}
          </span>
          <span className="rounded-full bg-slate-100 px-3 py-1.5">
            Kontowährung: {currency}
          </span>
        </div>

        {status === "error" &&
        (errorCode === "ad_account_selection_required" ||
          errorCode === "ad_account_missing") ? (
          <div className="mt-5 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950" role="status">
            <AlertCircle className="mt-0.5 size-5 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">
                {errorCode === "ad_account_missing"
                  ? "Werbekonto für Ads fehlt"
                  : "Werbekonto für Ads wählen"}
              </p>
              <p className="mt-1 text-sm leading-6 break-words text-amber-900">
                {errorCode === "ad_account_missing"
                  ? "Der Beitragsabruf läuft unabhängig. Für Kampagnen und Schaltungen fehlt noch ein verbundenes Werbekonto — über „Assets erweitern“ nachziehen."
                  : "Meta hat mehrere Werbekonten mitgeliefert. Der Beitragsabruf läuft trotzdem. Wähle unten das aktive Werbekonto — erst dann werden Kampagnendaten und Schaltungen dort ausgeführt."}
              </p>
              {errorCode === "ad_account_selection_required" &&
              adAccounts.length > 1 ? (
                <MetaAdAccountPicker accounts={adAccounts} compact />
              ) : null}
            </div>
          </div>
        ) : null}

        {status === "error" &&
        errorCode !== "ad_account_selection_required" &&
        errorCode !== "ad_account_missing" ? (
          <div className="mt-5 flex gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-950" role="alert">
            <AlertCircle className="mt-0.5 size-5 shrink-0 text-red-600" />
            <div className="min-w-0">
              <p className="text-sm font-bold">Der letzte Kampagnenabruf war unvollständig.</p>
              <p className="mt-1 text-sm leading-6 break-words text-red-800">
                Die zuletzt vollständig gespeicherten Live-Daten bleiben unverändert erhalten.
                {errorCode === "marketing_meta_100"
                  ? " Meta hat die Abfrage der Kampagnenzahlen abgelehnt, meist wegen einer fehlenden Berechtigung. Beiträge und Beitrag-Push laufen davon unabhängig weiter."
                  : errorCode === "marketing_invalid_hierarchy"
                    ? " Meta hat unvollständige Kampagnendaten geliefert. Adbot zeigt weiter den letzten vollständigen Stand."
                    : null}{" "}
                Adbot versucht es beim nächsten Abruf automatisch erneut.
              </p>
            </div>
          </div>
        ) : null}

        {status !== "error" &&
        (errorCode === "marketing_operation_locked" ||
          errorCode === "marketing_operation_lease_failed") ? (
          <div className="mt-5 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950" role="status">
            <AlertCircle className="mt-0.5 size-5 shrink-0 text-amber-600" />
            <div>
              <p className="text-sm font-bold">Kampagnenabruf kurz übersprungen</p>
              <p className="mt-1 text-sm leading-6 text-amber-900">
                Gerade lief ein anderer Vorgang (z.&nbsp;B. Beitrag-Push). Du siehst weiter die letzten Kampagnendaten, der nächste Abruf holt den Rest nach. Beitrag-Push läuft unabhängig weiter.
              </p>
            </div>
          </div>
        ) : null}

        <section className="mt-8" aria-labelledby="meta-creative-optimizer-title">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-600">
            Automatische Anzeigen-Optimierung
          </p>
          <h3 className="mt-2 text-lg font-extrabold" id="meta-creative-optimizer-title">
            Anzeigen und Formate im kontrollierten Test
          </h3>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
            Adbot testet eine zusätzliche Anzeige gegen deine bestehende. Nach sieben
            Tagen pausiert Adbot die schwächere, aber nur, wenn beide genug Daten haben:
            jeweils mindestens 1.000 Einblendungen, 50 € Ausgaben und 100 Klicks. Außerdem
            muss die seltener gezeigte Anzeige mindestens halb so viele Einblendungen und
            Ausgaben haben wie die andere. Die bessere Anzeige muss mindestens zehn Prozent
            mehr Klicks pro Einblendung erzielen und an mindestens sechs Tagen vorne
            liegen. Budget und Kampagne bleiben unverändert. Weil Meta die Anzeigen
            selbst verteilt, ist das eine vorsichtige Entscheidung, kein exakter
            wissenschaftlicher Test.
          </p>
          {creativeOptimizationCycles.length ? (
            <div className="mt-5 grid gap-3 lg:grid-cols-2">
              {creativeOptimizationCycles.map((cycle) => {
                const activeCycle = ["PLANNED", "ACTIVE_TEST", "PAUSE_PLANNED"]
                  .includes(cycle.status);
                const statusLabel = cycle.status === "PLANNED"
                  ? "Test wird gestartet"
                  : cycle.status === "ACTIVE_TEST"
                    ? "Messung läuft"
                    : cycle.status === "PAUSE_PLANNED"
                      ? "Gewinner bestimmt – Pause wird ausgeführt"
                    : cycle.status === "COMPLETED"
                      ? "Test abgeschlossen"
                      : cycle.status === "FAILED"
                        ? "Test fehlgeschlagen"
                        : "Test abgebrochen";
                return (
                  <article
                    className="rounded-xl border border-slate-200 bg-slate-50 p-4"
                    key={cycle.id}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${
                        activeCycle
                          ? "bg-blue-50 text-blue-800 ring-blue-200"
                          : cycle.status === "COMPLETED"
                            ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
                            : "bg-slate-100 text-slate-700 ring-slate-200"
                      }`}>
                        {statusLabel}
                      </span>
                      <span className="text-xs font-semibold text-slate-500">
                        {cycle.testKind === "FORMAT" ? "Formattest" : "Anzeigentest"}
                      </span>
                    </div>
                    <p className="mt-3 text-sm font-bold text-slate-900">
                      Anzeigengruppe {cycle.platformAdSetId}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      Gestartet: {formatDateTime(cycle.startedAt ?? cycle.createdAt)}
                      {cycle.measurementStartDate && cycle.measurementEndDate
                        ? ` · Festes Messfenster: ${cycle.measurementStartDate} bis ${cycle.measurementEndDate}`
                        : ""}
                      {cycle.completedAt ? ` · Beendet: ${formatDateTime(cycle.completedAt)}` : ""}
                      {cycle.completionReason
                        && CREATIVE_CYCLE_COMPLETION_LABELS[cycle.completionReason]
                        ? ` · ${CREATIVE_CYCLE_COMPLETION_LABELS[cycle.completionReason]}`
                        : ""}
                    </p>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="mt-5 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5">
              <p className="text-sm font-bold text-slate-900">Noch kein sicherer Testzyklus</p>
              <p className="mt-1 text-sm leading-6 text-slate-500">
                Adbot startet automatisch, sobald eine von Adbot gesteuerte Anzeigengruppe
                genau eine passende Anzeige hat und ein weiteres freigegebenes Bild bereitliegt.
              </p>
            </div>
          )}
        </section>

        <section className="mt-8" aria-labelledby="meta-recommendations-title">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-600">
                Erfolgskontrolle &amp; Prüfhilfen
              </p>
              <h3 className="mt-2 text-lg font-extrabold" id="meta-recommendations-title">
                Ranking, Umschichtung und feste Schwellen
              </h3>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
                Die Regeln hier sind Hinweise für dich. Ist die Automatik an, kann Adbot
                Budget automatisch umschichten. Anzeigen pausiert Adbot nur über den oben
                beschriebenen Anzeigentest.
              </p>
            </div>
          </div>

          {recommendations.length ? (
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              {recommendations.map((recommendation) => {
                const style = recommendationStyle(recommendation.severity);
                const automationBadge = recommendationAutomationBadge(
                  recommendation.ruleKey,
                  {
                    killSwitchMode,
                    allowBudgetChanges,
                    allowStatusChanges,
                  },
                );

                return (
                  <article
                    className={`rounded-2xl border bg-white p-5 ${style.border}`}
                    key={recommendation.id}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${style.badge}`}>
                        {style.label} · Priorität {recommendation.priority}
                      </span>
                      <span className="text-xs font-semibold text-slate-500">
                        {recommendation.campaignName}
                      </span>
                    </div>
                    <div className="mt-3">
                      {automationBadge ? (
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${automationBadge.className}`}
                        >
                          <ShieldCheck className="size-3.5" />
                          {automationBadge.label}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
                          <LockKeyhole className="size-3.5" />
                          Nur Analyse
                        </span>
                      )}
                    </div>
                    <h4 className="mt-4 font-extrabold text-slate-950">
                      {recommendation.title}
                    </h4>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {recommendation.summary}
                    </p>
                    <dl className="mt-4 flex flex-wrap gap-2">
                      {recommendationEvidence(recommendation, currency).map((item) => (
                        <div className="rounded-lg bg-slate-100 px-3 py-2" key={item}>
                          <dt className="sr-only">Evidenz</dt>
                          <dd className="text-xs font-bold text-slate-700">{item}</dd>
                        </div>
                      ))}
                    </dl>
                    <div className="mt-4 flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-4 text-xs text-slate-500">
                      <span>
                        Prüfzeitraum: {formatDate(recommendation.windowStart)} bis {formatDate(recommendation.windowEnd)}
                      </span>
                      <span className="font-mono">
                        {recommendation.ruleKey} · v{recommendation.ruleVersion}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="mt-5 flex gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5">
              <Lightbulb className="mt-0.5 size-5 shrink-0 text-slate-400" />
              <div>
                <p className="text-sm font-bold text-slate-900">Keine aktive Empfehlung</p>
                <p className="mt-1 text-sm leading-6 text-slate-500">
                  Aktuell wurde kein konservativer Schwellenwert ausgelöst oder die verfügbare Datenmenge reicht noch nicht für einen belastbaren Hinweis.
                </p>
              </div>
            </div>
          )}
        </section>

        {campaigns.length ? (
          <div className="mt-6 overflow-hidden rounded-xl border border-slate-200">
            <div className="overflow-x-auto">
              <table className="min-w-[980px] divide-y divide-slate-200 text-left text-sm">
                <caption className="sr-only">
                  Read-only Meta-Kampagnenleistung der letzten 30 vollständigen Insight-Tage
                </caption>
                <thead className="bg-slate-50 text-xs font-bold uppercase tracking-[0.06em] text-slate-500">
                  <tr>
                    <th className="px-4 py-3" scope="col">Kampagne</th>
                    <th className="px-4 py-3" scope="col">Status</th>
                    <th className="px-4 py-3 text-right" scope="col">Ausgaben</th>
                    <th className="px-4 py-3 text-right" scope="col">Impressionen</th>
                    <th className="px-4 py-3 text-right" scope="col">Link-Klicks</th>
                    <th className="px-4 py-3 text-right" scope="col">Link-CTR</th>
                    <th className="px-4 py-3 text-right" scope="col">Link-CPC</th>
                    <th className="px-4 py-3 text-right" scope="col">Ergebnisse</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {campaigns.map((campaign) => (
                    <tr key={campaign.id}>
                      <th className="max-w-xs px-4 py-4 font-semibold text-slate-900" scope="row">
                        <span className="block truncate">{campaign.name}</span>
                        <span className="mt-1 block text-xs font-medium text-slate-500">
                          {formatObjective(campaign.objective)}
                        </span>
                      </th>
                      <td className="px-4 py-4">
                        <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${statusStyle(campaign.effectiveStatus ?? campaign.status)}`}>
                          {campaign.effectiveStatus ?? campaign.status ?? "Unbekannt"}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-right font-semibold text-slate-900">
                        {formatMoney(campaign.spend, campaign.currency)}
                      </td>
                      <td className="px-4 py-4 text-right text-slate-700">
                        {formatNumber(campaign.impressions)}
                      </td>
                      <td className="px-4 py-4 text-right text-slate-700">
                        {formatNumber(campaign.linkClicks)}
                      </td>
                      <td className="px-4 py-4 text-right text-slate-700">
                        {formatPercent(campaign.linkCtr)}
                      </td>
                      <td className="px-4 py-4 text-right text-slate-700">
                        {formatMoney(campaign.linkCpc, campaign.currency)}
                      </td>
                      <td className="px-4 py-4 text-right text-slate-700">
                        {campaign.leads !== null
                          ? `${formatNumber(campaign.leads)} Leads`
                          : campaign.purchases !== null
                            ? `${formatNumber(campaign.purchases)} Käufe`
                            : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="mt-6 grid min-h-52 place-items-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-6 text-center">
            <div>
              <Megaphone className="mx-auto size-7 text-slate-400" />
              <p className="mt-3 font-bold text-slate-900">Noch keine Kampagnendaten verfügbar</p>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-500">
                Starte den Abruf. Danach siehst du hier alle Kampagnen deines Werbekontos. Hat dein Werbekonto noch keine Kampagnen, steht das hier auch so.
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
