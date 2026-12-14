// Pure helpers for the read-only "Konto-Analyse" probe: how far back can Meta
// deliver change history (/activities) and performance data (/insights) for an
// ad account? No I/O here so the logic is testable with plain node.

/** Months before today at which a 7-day activity-log window is sampled. */
export const ACTIVITY_PROBE_MONTHS = [0, 1, 3, 6, 12, 24, 36] as const;
export const ACTIVITY_PROBE_WINDOW_DAYS = 7;
/** Meta keeps total insights for up to 37 months. */
export const INSIGHTS_PROBE_MONTHS = 37;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const AD_ACCOUNT_ID = /^(act_)?([1-9][0-9]{0,39})$/;

export function normalizeProbeAdAccountId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = AD_ACCOUNT_ID.exec(value.trim());
  return match ? `act_${match[2]}` : null;
}

function assertIsoDate(value: string): Date {
  if (!ISO_DATE.test(value)) throw new TypeError("Invalid ISO date");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new TypeError("Invalid ISO date");
  return date;
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addUtcDays(date: string, days: number): string {
  const value = assertIsoDate(date);
  value.setUTCDate(value.getUTCDate() + days);
  return toIsoDate(value);
}

/** Calendar month arithmetic, clamped to the last day of the target month. */
export function subtractUtcMonths(date: string, months: number): string {
  const value = assertIsoDate(date);
  const day = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() - months);
  const lastDay = new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0),
  ).getUTCDate();
  value.setUTCDate(Math.min(day, lastDay));
  return toIsoDate(value);
}

export type ActivityProbeWindow = {
  monthsAgo: number;
  since: string;
  until: string;
};

/** Windows of 7 days that end `monthsAgo` months before `today`. */
export function buildActivityProbeWindows(today: string): ActivityProbeWindow[] {
  return ACTIVITY_PROBE_MONTHS.map((monthsAgo) => {
    const until = subtractUtcMonths(today, monthsAgo);
    return {
      monthsAgo,
      since: addUtcDays(until, -(ACTIVITY_PROBE_WINDOW_DAYS - 1)),
      until,
    };
  });
}

export function buildInsightsProbeRange(today: string): {
  since: string;
  until: string;
} {
  return {
    since: subtractUtcMonths(today, INSIGHTS_PROBE_MONTHS),
    until: addUtcDays(today, -1),
  };
}

/** Graph `since`/`until` for /activities are unix seconds (inclusive day range). */
export function activityWindowUnix(window: ActivityProbeWindow): {
  since: number;
  until: number;
} {
  const since = assertIsoDate(window.since).getTime() / 1000;
  const until = assertIsoDate(addUtcDays(window.until, 1)).getTime() / 1000 - 1;
  return { since, until };
}

export type ProbeActivity = {
  eventTime: string | null;
  eventType: string | null;
  translatedEventType: string | null;
  actorName: string | null;
  applicationName: string | null;
  objectType: string | null;
  objectName: string | null;
  extraData: string | null;
};

function text(value: unknown, max = 500): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function parseProbeActivity(value: unknown): ProbeActivity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return {
    eventTime: text(row.event_time, 40),
    eventType: text(row.event_type, 120),
    translatedEventType: text(row.translated_event_type, 200),
    actorName: text(row.actor_name, 200),
    applicationName: text(row.application_name, 200),
    objectType: text(row.object_type, 60),
    objectName: text(row.object_name, 300),
    extraData: text(row.extra_data, 600),
  };
}

export type ActivityWindowResult = ActivityProbeWindow & {
  ok: boolean;
  count: number;
  hasMore: boolean;
  error: string | null;
  samples: ProbeActivity[];
};

export type ActivityReach = {
  /** Deepest probed window that returned at least one entry. */
  deepestMonthsWithData: number | null;
  /** Oldest event time seen in any probed window. */
  oldestEventTime: string | null;
  eventTypes: Array<{ eventType: string; label: string | null; count: number }>;
};

export function summarizeActivityWindows(
  windows: ReadonlyArray<ActivityWindowResult>,
): ActivityReach {
  let deepest: number | null = null;
  let oldest: string | null = null;
  const types = new Map<string, { label: string | null; count: number }>();

  for (const window of windows) {
    if (window.count > 0 && (deepest === null || window.monthsAgo > deepest)) {
      deepest = window.monthsAgo;
    }
    for (const activity of window.samples) {
      if (activity.eventTime && (!oldest || activity.eventTime < oldest)) {
        oldest = activity.eventTime;
      }
      if (activity.eventType) {
        const entry = types.get(activity.eventType) ?? {
          label: activity.translatedEventType,
          count: 0,
        };
        entry.count += 1;
        types.set(activity.eventType, entry);
      }
    }
  }

  return {
    deepestMonthsWithData: deepest,
    oldestEventTime: oldest,
    eventTypes: [...types.entries()]
      .map(([eventType, entry]) => ({ eventType, ...entry }))
      .sort((a, b) => b.count - a.count || a.eventType.localeCompare(b.eventType)),
  };
}

export type InsightsMonth = {
  month: string;
  spend: number;
  impressions: number;
  clicks: number;
};

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseInsightsMonth(value: unknown): InsightsMonth | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const start = text(row.date_start, 10);
  if (!start || !ISO_DATE.test(start)) return null;
  return {
    month: start.slice(0, 7),
    spend: num(row.spend),
    impressions: num(row.impressions),
    clicks: num(row.clicks),
  };
}

export type InsightsReach = {
  firstMonthWithDelivery: string | null;
  lastMonthWithDelivery: string | null;
  monthsWithDelivery: number;
  totalSpend: number;
};

export function summarizeInsightsMonths(
  months: ReadonlyArray<InsightsMonth>,
): InsightsReach {
  const delivered = months
    .filter((month) => month.spend > 0 || month.impressions > 0)
    .map((month) => month.month)
    .sort();
  return {
    firstMonthWithDelivery: delivered[0] ?? null,
    lastMonthWithDelivery: delivered.at(-1) ?? null,
    monthsWithDelivery: new Set(delivered).size,
    totalSpend:
      Math.round(months.reduce((sum, month) => sum + month.spend, 0) * 100) / 100,
  };
}

/** Meta sometimes returns localized actor names ("von X" / "by X"). */
function stripActorPrefix(value: string | null): string | null {
  if (!value) return null;
  const stripped = value.replace(/^(von|by)\s+/i, "").trim();
  return stripped || null;
}

const META_SYSTEM_ACTORS = new Set(["meta", "facebook"]);

/**
 * Human-readable "who / via which app" for one activity, e.g.
 * "Nicolas Eismann über Adbot", "Meta (automatisch)".
 */
export function describeActivityActor(
  activity: Pick<ProbeActivity, "actorName" | "applicationName">,
): string {
  const who = stripActorPrefix(activity.actorName);
  const app = stripActorPrefix(activity.applicationName);
  if (who && META_SYSTEM_ACTORS.has(who.toLowerCase())) {
    return "Meta (automatisch)";
  }
  if (who && app && app.toLowerCase() !== who.toLowerCase()) {
    return `${who} über ${app}`;
  }
  if (who) return who;
  if (app) return `über ${app}`;
  return "unbekannt";
}

/**
 * Meta's activity log still uses the legacy object names:
 * CAMPAIGN_GROUP = Kampagne, CAMPAIGN = Anzeigengruppe, ADGROUP = Anzeige.
 */
const ACTIVITY_OBJECT_LABELS: Record<string, string> = {
  ACCOUNT: "Werbekonto",
  CAMPAIGN_GROUP: "Kampagne",
  CAMPAIGN: "Anzeigengruppe",
  ADGROUP: "Anzeige",
  AD: "Anzeige",
  CUSTOM_AUDIENCE: "Zielgruppe",
};

export function activityObjectLabel(objectType: string | null): string {
  if (!objectType) return "Objekt";
  return ACTIVITY_OBJECT_LABELS[objectType.toUpperCase()] ?? objectType;
}

// ---------------------------------------------------------------------------
// Full change timeline (all activities of the last N months, per week)

export const TIMELINE_DEFAULT_MONTHS = 6;

export type ActorKind = "meta" | "person" | "unknown";

export function activityActorKind(
  activity: Pick<ProbeActivity, "actorName" | "applicationName">,
): ActorKind {
  const who = stripActorPrefix(activity.actorName);
  if (who && META_SYSTEM_ACTORS.has(who.toLowerCase())) return "meta";
  if (who) return "person";
  return "unknown";
}

/** Payments / billing are bookkeeping, not campaign changes. */
export function isBillingActivity(
  activity: Pick<ProbeActivity, "eventType" | "extraData">,
): boolean {
  if (activity.eventType && /bill|charge|payment|funding|invoice/i.test(activity.eventType)) {
    return true;
  }
  return Boolean(activity.extraData && /"type"\s*:\s*"payment_amount"/.test(activity.extraData));
}

/** Monday (UTC) of the week containing the given ISO date or date-time. */
export function weekStartUtc(value: string): string | null {
  const date = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.getTime())) return null;
  const day = date.getUTCDay();
  const diff = (day + 6) % 7;
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - diff),
  );
  return toIsoDate(monday);
}

export type DailySpend = { date: string; spend: number };

export function parseDailySpend(value: unknown): DailySpend | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const date = text(row.date_start, 10);
  if (!date || !ISO_DATE.test(date)) return null;
  return { date, spend: num(row.spend) };
}

export type TimelineWeek = {
  weekStart: string;
  changes: number;
  byPerson: number;
  byMeta: number;
  billing: number;
  spend: number;
  people: Array<{ name: string; count: number }>;
  topTypes: Array<{ label: string; count: number }>;
  activities: ProbeActivity[];
};

export function buildWeeklyTimeline(input: {
  since: string;
  until: string;
  activities: ReadonlyArray<ProbeActivity>;
  dailySpend: ReadonlyArray<DailySpend>;
}): TimelineWeek[] {
  const weeks = new Map<string, TimelineWeek>();
  const first = weekStartUtc(input.since);
  const last = weekStartUtc(input.until);
  if (!first || !last) return [];
  for (let week = first; week <= last; week = addUtcDays(week, 7)) {
    weeks.set(week, {
      weekStart: week,
      changes: 0,
      byPerson: 0,
      byMeta: 0,
      billing: 0,
      spend: 0,
      people: [],
      topTypes: [],
      activities: [],
    });
  }

  const people = new Map<string, Map<string, number>>();
  const types = new Map<string, Map<string, number>>();
  const bump = (map: Map<string, Map<string, number>>, week: string, key: string) => {
    const inner = map.get(week) ?? new Map<string, number>();
    inner.set(key, (inner.get(key) ?? 0) + 1);
    map.set(week, inner);
  };

  for (const activity of input.activities) {
    const week = activity.eventTime ? weekStartUtc(activity.eventTime) : null;
    const entry = week ? weeks.get(week) : undefined;
    if (!week || !entry) continue;
    entry.activities.push(activity);
    if (isBillingActivity(activity)) {
      entry.billing += 1;
      continue;
    }
    entry.changes += 1;
    const kind = activityActorKind(activity);
    if (kind === "meta") entry.byMeta += 1;
    if (kind === "person") {
      entry.byPerson += 1;
      bump(people, week, stripActorPrefix(activity.actorName) ?? "unbekannt");
    }
    bump(types, week, activity.translatedEventType ?? activity.eventType ?? "Sonstiges");
  }

  for (const day of input.dailySpend) {
    const week = weekStartUtc(day.date);
    const entry = week ? weeks.get(week) : undefined;
    if (entry) entry.spend = Math.round((entry.spend + day.spend) * 100) / 100;
  }

  const ranked = (map: Map<string, number> | undefined) =>
    [...(map ?? new Map<string, number>()).entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

  return [...weeks.values()]
    .map((week) => ({
      ...week,
      people: ranked(people.get(week.weekStart)).map(({ key, count }) => ({ name: key, count })),
      topTypes: ranked(types.get(week.weekStart))
        .slice(0, 3)
        .map(({ key, count }) => ({ label: key, count })),
      activities: [...week.activities].sort((a, b) =>
        (b.eventTime ?? "").localeCompare(a.eventTime ?? ""),
      ),
    }))
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart));
}

/** Only changes a human made (no Meta automation, no billing). */
export function isHumanChange(
  activity: Pick<ProbeActivity, "actorName" | "applicationName" | "eventType" | "extraData">,
): boolean {
  return activityActorKind(activity) === "person" && !isBillingActivity(activity);
}

/** Week view restricted to human changes; spend stays unchanged. */
export function humanOnlyWeek(week: TimelineWeek): TimelineWeek {
  const activities = week.activities.filter(isHumanChange);
  const types = new Map<string, number>();
  for (const activity of activities) {
    const label = activity.translatedEventType ?? activity.eventType ?? "Sonstiges";
    types.set(label, (types.get(label) ?? 0) + 1);
  }
  return {
    ...week,
    changes: activities.length,
    byMeta: 0,
    billing: 0,
    byPerson: activities.length,
    topTypes: [...types.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 3),
    activities,
  };
}
