import "server-only";

import {
  activityWindowUnix,
  addUtcDays,
  buildActivityProbeWindows,
  buildWeeklyTimeline,
  parseDailySpend,
  subtractUtcMonths,
  TIMELINE_DEFAULT_MONTHS,
  type DailySpend,
  type ProbeActivity,
  type TimelineWeek,
  buildInsightsProbeRange,
  normalizeProbeAdAccountId,
  parseInsightsMonth,
  parseProbeActivity,
  summarizeActivityWindows,
  summarizeInsightsMonths,
  type ActivityReach,
  type ActivityWindowResult,
  type InsightsMonth,
  type InsightsReach,
} from "@/lib/meta/account-history-probe-core";
import { MetaGraphError, metaGraphReadOnlyGet } from "@/lib/meta/client";
import { decryptAccessToken } from "@/lib/meta/crypto";
import { getMetaSyncEnv } from "@/lib/meta/env";
import { createAdminClient } from "@/lib/supabase/admin";

// Read-only probe: only GET requests to Meta, nothing is stored or written.

export class AccountHistoryProbeError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AccountHistoryProbeError";
  }
}

export type ProbeConnection = {
  platformAccountId: string;
  accountName: string | null;
  ownerEmail: string | null;
  marketingAdAccountId: string | null;
  /** Only the owner can reconnect Meta for this connection. */
  ownedByViewer: boolean;
};

/** Who is looking: customers only see their own connections, admins all. */
export type ProbeViewer = { userId: string; isAdmin: boolean };

export type ProbeAdAccount = {
  id: string;
  name: string | null;
  accountStatus: number | null;
  currency: string | null;
};

const ACTIVITY_FIELDS =
  "event_time,event_type,translated_event_type,actor_name,application_name,object_type,object_name,extra_data";
const ACTIVITY_SAMPLE_LIMIT = 25;
// DELETED is rejected by Graph on /campaigns ("keine Anfragen nach gelöschten
// Objekten", code 100), so "all" means everything except deleted.
const CAMPAIGN_STATUSES_ALL = [
  "ACTIVE",
  "PAUSED",
  "ARCHIVED",
  "IN_PROCESS",
  "WITH_ISSUES",
  "CAMPAIGN_PAUSED",
];

function graphErrorText(error: unknown): string {
  if (error instanceof MetaGraphError) {
    return [
      error.code !== null ? `Meta-Fehler ${error.code}` : `HTTP ${error.status}`,
      error.errorUserMessage ?? error.graphMessage,
    ]
      .filter(Boolean)
      .join(": ");
  }
  return error instanceof Error ? error.message : "Unbekannter Fehler";
}

/** Meta 190 = access token expired or revoked: only a fresh login helps. */
function isTokenExpired(error: unknown): boolean {
  return error instanceof MetaGraphError && error.code === 190;
}

const RECONNECT_MESSAGE =
  "Der Meta-Zugang dieser Verbindung ist abgelaufen. Bitte Meta neu verbinden.";

function todayUtc(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export async function listProbeConnections(
  viewer: ProbeViewer,
): Promise<ProbeConnection[]> {
  const admin = createAdminClient();
  let query = admin
    .from("platform_accounts")
    .select("id,user_id,account_name,marketing_meta_ad_account_id")
    .eq("platform", "meta")
    .is("revoked_at", null);
  if (!viewer.isAdmin) query = query.eq("user_id", viewer.userId);
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) {
    throw new AccountHistoryProbeError(
      "connections_unavailable",
      500,
      "Meta-Verbindungen konnten nicht geladen werden.",
    );
  }
  const rows = data ?? [];
  const userIds = [...new Set(rows.map((row) => row.user_id).filter(Boolean))];
  const emails = new Map<string, string | null>();
  if (userIds.length > 0) {
    const { data: users } = await admin
      .from("users")
      .select("id,email")
      .in("id", userIds);
    for (const user of users ?? []) emails.set(user.id, user.email ?? null);
  }
  return rows.map((row) => ({
    platformAccountId: row.id,
    accountName: row.account_name ?? null,
    ownerEmail: emails.get(row.user_id) ?? null,
    marketingAdAccountId: row.marketing_meta_ad_account_id ?? null,
    ownedByViewer: row.user_id === viewer.userId,
  }));
}

async function loadToken(platformAccountId: string, viewer: ProbeViewer) {
  if (!/^[0-9a-f-]{36}$/i.test(platformAccountId)) {
    throw new AccountHistoryProbeError(
      "invalid_connection",
      400,
      "Ungültige Meta-Verbindung.",
    );
  }
  const env = getMetaSyncEnv();
  const admin = createAdminClient();
  let query = admin
    .from("platform_accounts")
    .select(
      "id,access_token_encrypted,token_iv,token_auth_tag,expires_at,data_access_expires_at",
    )
    .eq("id", platformAccountId)
    .eq("platform", "meta")
    .is("revoked_at", null);
  // Customers may only use their own Meta connection.
  if (!viewer.isAdmin) query = query.eq("user_id", viewer.userId);
  const { data: account } = await query.maybeSingle();
  if (
    !account?.access_token_encrypted ||
    !account.token_iv ||
    !account.token_auth_tag
  ) {
    throw new AccountHistoryProbeError(
      "meta_token_missing",
      409,
      "Für diese Verbindung ist kein Meta-Zugang gespeichert.",
    );
  }
  const expired = [account.expires_at, account.data_access_expires_at].some(
    (value) => typeof value === "string" && Date.parse(value) <= Date.now(),
  );
  if (expired) {
    throw new AccountHistoryProbeError(
      "meta_reconnect_required",
      409,
      RECONNECT_MESSAGE,
    );
  }
  return {
    appSecret: env.appSecret,
    accessToken: decryptAccessToken(
      {
        ciphertext: account.access_token_encrypted,
        iv: account.token_iv,
        authTag: account.token_auth_tag,
      },
      env.tokenEncryptionKey,
    ),
  };
}

function dataArray(body: unknown): unknown[] {
  if (body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data)) {
    return (body as { data: unknown[] }).data;
  }
  return [];
}

function hasNextPage(body: unknown): boolean {
  const paging = (body as { paging?: { next?: unknown } } | null)?.paging;
  return typeof paging?.next === "string";
}

export async function listProbeAdAccounts(
  platformAccountId: string,
  viewer: ProbeViewer,
): Promise<ProbeAdAccount[]> {
  const token = await loadToken(platformAccountId, viewer);
  try {
    const { body } = await metaGraphReadOnlyGet({
      path: "me/adaccounts",
      params: { fields: "id,name,account_status,currency", limit: "200" },
      ...token,
    });
    return dataArray(body).flatMap((value) => {
      const row = (value ?? {}) as Record<string, unknown>;
      const id = normalizeProbeAdAccountId(row.id);
      if (!id) return [];
      return [
        {
          id,
          name: typeof row.name === "string" ? row.name : null,
          accountStatus:
            typeof row.account_status === "number" ? row.account_status : null,
          currency: typeof row.currency === "string" ? row.currency : null,
        },
      ];
    });
  } catch (error) {
    if (isTokenExpired(error)) {
      throw new AccountHistoryProbeError(
        "meta_reconnect_required",
        409,
        RECONNECT_MESSAGE,
      );
    }
    throw new AccountHistoryProbeError(
      "ad_accounts_unavailable",
      502,
      `Werbekonten konnten nicht geladen werden (${graphErrorText(error)}).`,
    );
  }
}

export type AccountHistoryProbeResult = {
  adAccountId: string;
  probedAt: string;
  activities: {
    windows: ActivityWindowResult[];
    reach: ActivityReach;
  };
  insights: {
    since: string;
    until: string;
    ok: boolean;
    error: string | null;
    months: InsightsMonth[];
    reach: InsightsReach;
  };
  campaigns: {
    defaultCount: number | null;
    allStatusesCount: number | null;
    error: string | null;
  };
};

async function countCampaigns(
  adAccountId: string,
  token: { accessToken: string; appSecret: string },
  statuses: string[] | null,
): Promise<number | null> {
  const params: Record<string, string> = {
    fields: "id",
    limit: "1",
    summary: "total_count",
  };
  if (statuses) params.effective_status = JSON.stringify(statuses);
  const { body } = await metaGraphReadOnlyGet({
    path: `${adAccountId}/campaigns`,
    params,
    ...token,
  });
  const total = (body as { summary?: { total_count?: unknown } } | null)?.summary
    ?.total_count;
  return typeof total === "number" ? total : null;
}

export async function runAccountHistoryProbe(input: {
  platformAccountId: string;
  adAccountId: string;
  viewer: ProbeViewer;
  now?: Date;
}): Promise<AccountHistoryProbeResult> {
  const adAccountId = normalizeProbeAdAccountId(input.adAccountId);
  if (!adAccountId) {
    throw new AccountHistoryProbeError(
      "invalid_ad_account",
      400,
      "Ungültige Werbekonto-ID.",
    );
  }
  const token = await loadToken(input.platformAccountId, input.viewer);
  const now = input.now ?? new Date();
  const today = todayUtc(now);

  const windows: ActivityWindowResult[] = [];
  for (const window of buildActivityProbeWindows(today)) {
    const unix = activityWindowUnix(window);
    try {
      const { body } = await metaGraphReadOnlyGet({
        path: `${adAccountId}/activities`,
        params: {
          fields: ACTIVITY_FIELDS,
          since: String(unix.since),
          until: String(unix.until),
          limit: String(ACTIVITY_SAMPLE_LIMIT),
        },
        ...token,
      });
      const samples = dataArray(body).flatMap((value) => {
        const parsed = parseProbeActivity(value);
        return parsed ? [parsed] : [];
      });
      windows.push({
        ...window,
        ok: true,
        count: samples.length,
        hasMore: hasNextPage(body),
        error: null,
        samples,
      });
    } catch (error) {
      windows.push({
        ...window,
        ok: false,
        count: 0,
        hasMore: false,
        error: graphErrorText(error),
        samples: [],
      });
    }
  }

  const range = buildInsightsProbeRange(today);
  let months: InsightsMonth[] = [];
  let insightsError: string | null = null;
  try {
    const { body } = await metaGraphReadOnlyGet({
      path: `${adAccountId}/insights`,
      params: {
        level: "account",
        time_increment: "monthly",
        time_range: JSON.stringify(range),
        fields: "spend,impressions,clicks",
        limit: "100",
      },
      ...token,
    });
    months = dataArray(body).flatMap((value) => {
      const parsed = parseInsightsMonth(value);
      return parsed ? [parsed] : [];
    });
  } catch (error) {
    insightsError = graphErrorText(error);
  }

  let defaultCount: number | null = null;
  let allStatusesCount: number | null = null;
  let campaignsError: string | null = null;
  try {
    defaultCount = await countCampaigns(adAccountId, token, null);
    allStatusesCount = await countCampaigns(
      adAccountId,
      token,
      CAMPAIGN_STATUSES_ALL,
    );
  } catch (error) {
    campaignsError = graphErrorText(error);
  }

  return {
    adAccountId,
    probedAt: now.toISOString(),
    activities: { windows, reach: summarizeActivityWindows(windows) },
    insights: {
      ...range,
      ok: insightsError === null,
      error: insightsError,
      months,
      reach: summarizeInsightsMonths(months),
    },
    campaigns: { defaultCount, allStatusesCount, error: campaignsError },
  };
}

// ---------------------------------------------------------------------------
// Full change timeline: every activity of the last months, all pages.

const TIMELINE_PAGE_SIZE = 500;
const TIMELINE_MAX_PAGES = 40;

/** Query params of Meta's paging.next, without credentials. */
function nextPageParams(body: unknown): Record<string, string> | null {
  const next = (body as { paging?: { next?: unknown } } | null)?.paging?.next;
  if (typeof next !== "string") return null;
  try {
    const url = new URL(next);
    const params: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      if (key !== "access_token" && key !== "appsecret_proof") params[key] = value;
    });
    return params;
  } catch {
    return null;
  }
}

export type AccountChangeTimelineResult = {
  adAccountId: string;
  since: string;
  until: string;
  totalActivities: number;
  truncated: boolean;
  activitiesError: string | null;
  spendError: string | null;
  weeks: TimelineWeek[];
};

export async function runAccountChangeTimeline(input: {
  platformAccountId: string;
  adAccountId: string;
  viewer: ProbeViewer;
  months?: number;
  now?: Date;
}): Promise<AccountChangeTimelineResult> {
  const adAccountId = normalizeProbeAdAccountId(input.adAccountId);
  if (!adAccountId) {
    throw new AccountHistoryProbeError(
      "invalid_ad_account",
      400,
      "Ungültige Werbekonto-ID.",
    );
  }
  const token = await loadToken(input.platformAccountId, input.viewer);
  const now = input.now ?? new Date();
  const until = todayUtc(now);
  const months = Math.min(Math.max(input.months ?? TIMELINE_DEFAULT_MONTHS, 1), 12);
  const since = subtractUtcMonths(until, months);

  const activities: ProbeActivity[] = [];
  let truncated = false;
  let activitiesError: string | null = null;
  let params: Record<string, string> | null = {
    fields: ACTIVITY_FIELDS,
    since: String(Date.parse(`${since}T00:00:00.000Z`) / 1000),
    until: String(Date.parse(`${addUtcDays(until, 1)}T00:00:00.000Z`) / 1000 - 1),
    limit: String(TIMELINE_PAGE_SIZE),
  };
  try {
    for (let page = 0; params; page += 1) {
      if (page >= TIMELINE_MAX_PAGES) {
        truncated = true;
        break;
      }
      const { body } = await metaGraphReadOnlyGet({
        path: `${adAccountId}/activities`,
        params,
        ...token,
      });
      const rows = dataArray(body);
      for (const value of rows) {
        const parsed = parseProbeActivity(value);
        if (parsed) activities.push(parsed);
      }
      params = rows.length > 0 ? nextPageParams(body) : null;
    }
  } catch (error) {
    if (isTokenExpired(error)) {
      throw new AccountHistoryProbeError(
        "meta_reconnect_required",
        409,
        RECONNECT_MESSAGE,
      );
    }
    activitiesError = graphErrorText(error);
  }

  let dailySpend: DailySpend[] = [];
  let spendError: string | null = null;
  try {
    const { body } = await metaGraphReadOnlyGet({
      path: `${adAccountId}/insights`,
      params: {
        level: "account",
        time_increment: "1",
        time_range: JSON.stringify({ since, until }),
        fields: "spend",
        limit: "500",
      },
      ...token,
    });
    dailySpend = dataArray(body).flatMap((value) => {
      const parsed = parseDailySpend(value);
      return parsed ? [parsed] : [];
    });
  } catch (error) {
    spendError = graphErrorText(error);
  }

  // Dedupe: Meta's time-based paging can repeat boundary entries.
  const seen = new Set<string>();
  const unique = activities.filter((activity) => {
    const key = [
      activity.eventTime,
      activity.eventType,
      activity.objectName,
      activity.actorName,
      activity.extraData,
    ].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    adAccountId,
    since,
    until,
    totalActivities: unique.length,
    truncated,
    activitiesError,
    spendError,
    weeks: buildWeeklyTimeline({ since, until, activities: unique, dailySpend }),
  };
}
