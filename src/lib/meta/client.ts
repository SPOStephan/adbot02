import "server-only";

import { createAppSecretProof } from "./crypto";

export const META_GRAPH_VERSION = "v25.0";
export const META_ALLOWED_SCOPES = [
  "ads_read",
  "ads_management",
  "instagram_basic",
  "pages_read_engagement",
  "pages_show_list",
] as const;

const META_DIALOG_ORIGIN = "https://www.facebook.com";
const META_GRAPH_ORIGIN = "https://graph.facebook.com";
const META_COLLECTION_PAGE_SIZE = 25;
const META_MAX_COLLECTION_PAGES = 2;
const META_ABSOLUTE_MAX_COLLECTION_PAGES = 100;
const META_REQUEST_TIMEOUT_MS = 15_000;
const META_REQUEST_TIMEOUT_RETRY_LIMIT = 1;
const META_CAPTION_MAX_LENGTH = 500;

export type MetaUsageSnapshot = {
  appPercent: number | null;
  pagePercent: number | null;
  businessPercent: number | null;
  adAccountPercent?: number | null;
  insightsPercent?: number | null;
  retryAfterSeconds: number | null;
};

export type MetaAccessToken = {
  accessToken: string;
  expiresInSeconds: number | null;
  tokenType: string | null;
  usage: MetaUsageSnapshot;
};

export type MetaIdentity = {
  id: string;
};

export type MetaTokenDebug = {
  appId: string;
  userId: string;
  isValid: boolean;
  type: string | null;
  scopes: string[];
  granularScopes: Array<{
    scope: string;
    targetIds: string[];
  }>;
  expiresAt: Date | null;
  dataAccessExpiresAt: Date | null;
  usage: MetaUsageSnapshot;
};

export type MetaPageAsset = {
  id: string;
  name: string;
  accessToken: string;
  /**
   * False when /me/accounts omitted `access_token` and we substituted the
   * system-user/user token. `published_posts` needs a real Page token — resolve
   * via {@link getMetaPageAccessToken} before reading page content.
   * Undefined means "treat accessToken as a Page token" (legacy callers/tests).
   */
  hasPageAccessToken?: boolean;
  instagramAccount: {
    id: string;
    name: string | null;
    username: string | null;
  } | null;
};

export type MetaInstagramAccountAsset = {
  id: string;
  name: string;
  username: string | null;
};

export type MetaAdAccountAsset = {
  id: string;
  name: string;
};

export type MetaInstagramDiscoverySource =
  | "granular_targets"
  | "system_user_token"
  | "none";

export type MetaAssetSelectionMode =
  | "granular_targets"
  | "business_integration_system_user";

export type MetaConnectionAssets = {
  pages: MetaPageAsset[];
  adAccounts: MetaAdAccountAsset[];
  usage: MetaUsageSnapshot;
  instagramAccounts?: MetaInstagramAccountAsset[];
  instagramDiscovery?: MetaInstagramDiscoverySource;
};

export type MetaContentItem = {
  source: "facebook" | "instagram";
  id: string;
  contentType: "post" | "image" | "video" | "carousel" | "reel" | "unknown";
  captionExcerpt: string | null;
  permalinkUrl: string | null;
  previewUrl: string | null;
  publishedAt: string | null;
};

export type MetaContentResult = {
  items: MetaContentItem[];
  usage: MetaUsageSnapshot;
};

type MetaErrorBody = {
  error?: {
    code?: number;
    type?: string;
    error_subcode?: number;
    message?: string;
    error_user_title?: string;
    error_user_msg?: string;
  };
};

type MetaJsonResponse = {
  body: unknown;
  usage: MetaUsageSnapshot;
};

const EMPTY_USAGE: MetaUsageSnapshot = {
  appPercent: null,
  pagePercent: null,
  businessPercent: null,
  adAccountPercent: null,
  insightsPercent: null,
  retryAfterSeconds: null,
};

export class MetaGraphError extends Error {
  readonly status: number;
  readonly code: number | null;
  readonly subcode: number | null;
  readonly graphMessage: string | null;
  /** Meta's customer-facing title (error_user_title) — often more specific than message. */
  readonly errorUserTitle: string | null;
  /** Meta's customer-facing detail (error_user_msg) — the actionable reject reason. */
  readonly errorUserMessage: string | null;
  readonly usage: MetaUsageSnapshot;

  constructor(
    status: number,
    body: MetaErrorBody,
    usage: MetaUsageSnapshot = EMPTY_USAGE,
  ) {
    const graphMessage = asNonEmptyString(body.error?.message);
    const errorUserTitle = asNonEmptyString(body.error?.error_user_title);
    const errorUserMessage = asNonEmptyString(body.error?.error_user_msg);
    super("Meta Graph API request failed");
    this.name = "MetaGraphError";
    this.status = status;
    this.code = body.error?.code ?? null;
    this.subcode = body.error?.error_subcode ?? null;
    this.graphMessage = graphMessage;
    this.errorUserTitle = errorUserTitle;
    this.errorUserMessage = errorUserMessage;
    this.usage = usage;
  }

  /** Safe, allowlisted diagnostic text for persistence/UI (no tokens/raw bodies). */
  get diagnosticDetail(): string | null {
    return sanitizeMetaGraphDiagnosticDetail({
      errorUserTitle: this.errorUserTitle,
      errorUserMessage: this.errorUserMessage,
      graphMessage: this.graphMessage,
      code: this.code,
      subcode: this.subcode,
    });
  }

  get rateLimited() {
    return this.status === 429
      || this.code === 4
      || this.code === 17
      || this.code === 32
      || this.code === 613
      || this.code === 80001
      || this.code === 80004;
  }

  get reconnectRequired() {
    return this.code === 190;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const META_TOKEN_LIKE = /\bEAA[A-Za-z0-9]+|\bEAAB[A-Za-z0-9]+|\baccess_token=[^&\s]+/gi;

/**
 * Build a short, secret-safe Meta Graph diagnostic string for DB/UI.
 * Prefer error_user_msg over the generic "Invalid parameter" message.
 */
export function sanitizeMetaGraphDiagnosticDetail(input: {
  errorUserTitle?: string | null;
  errorUserMessage?: string | null;
  graphMessage?: string | null;
  code?: number | null;
  subcode?: number | null;
}): string | null {
  const title = input.errorUserTitle?.trim() || null;
  const userMsg = input.errorUserMessage?.trim() || null;
  const graphMessage = input.graphMessage?.trim() || null;
  const parts: string[] = [];
  if (title) parts.push(title);
  if (userMsg) parts.push(userMsg);
  else if (graphMessage && graphMessage.toLowerCase() !== "invalid parameter") {
    parts.push(graphMessage);
  } else if (graphMessage && !title) {
    parts.push(graphMessage);
  }
  if (parts.length === 0) {
    if (input.code == null && input.subcode == null) return null;
    const codeBits = [
      input.code != null ? `#${input.code}` : null,
      input.subcode != null ? `sub ${input.subcode}` : null,
    ].filter(Boolean);
    return codeBits.length > 0 ? `Meta Graph ${codeBits.join(" ")}` : null;
  }
  return parts
    .join(" — ")
    .replace(META_TOKEN_LIKE, "[redacted]")
    .slice(0, 400);
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asDateFromUnixSeconds(value: unknown): Date | null {
  const seconds = asFiniteNumber(value);

  if (!seconds || seconds <= 0) {
    return null;
  }

  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date;
}

function clampPercent(value: number | null): number | null {
  return value === null ? null : Math.max(0, Math.min(100, value));
}

function maximum(values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? Math.max(...present) : null;
}

function usagePercentFromRecord(value: unknown): number | null {
  if (!isRecord(value)) {
    return null;
  }

  return clampPercent(
    maximum([
      asFiniteNumber(value.call_count),
      asFiniteNumber(value.total_cputime),
      asFiniteNumber(value.total_time),
    ]),
  );
}

function usagePercentFromKeys(value: unknown, keys: string[]): number | null {
  if (!isRecord(value)) {
    return null;
  }

  return clampPercent(maximum(keys.map((key) => asFiniteNumber(value[key]))));
}

function parseUsageHeader(value: string | null): unknown {
  if (!value) {
    return null;
  }

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const numeric = Number(value);

  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }

  const date = new Date(value);
  const seconds = Math.ceil((date.getTime() - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function parseBusinessUsage(value: unknown): {
  percent: number | null;
  retryAfterSeconds: number | null;
} {
  if (!isRecord(value)) {
    return { percent: null, retryAfterSeconds: null };
  }

  const percentages: number[] = [];
  const regainSeconds: number[] = [];

  for (const entries of Object.values(value)) {
    if (!Array.isArray(entries)) {
      continue;
    }

    for (const entry of entries) {
      if (!isRecord(entry)) {
        continue;
      }

      const percent = usagePercentFromRecord(entry);
      const regainMinutes = asFiniteNumber(entry.estimated_time_to_regain_access);

      if (percent !== null) {
        percentages.push(percent);
      }

      if (regainMinutes !== null && regainMinutes > 0) {
        regainSeconds.push(Math.ceil(regainMinutes * 60));
      }
    }
  }

  return {
    percent: percentages.length ? Math.max(...percentages) : null,
    retryAfterSeconds: regainSeconds.length ? Math.max(...regainSeconds) : null,
  };
}

export function metaUsageFromHeaders(headers: Headers): MetaUsageSnapshot {
  const business = parseBusinessUsage(
    parseUsageHeader(headers.get("x-business-use-case-usage")),
  );
  const adAccount = parseUsageHeader(headers.get("x-ad-account-usage"));
  const insights = parseUsageHeader(headers.get("x-fb-ads-insights-throttle"));

  return {
    appPercent: usagePercentFromRecord(
      parseUsageHeader(headers.get("x-app-usage")),
    ),
    pagePercent: usagePercentFromRecord(
      parseUsageHeader(headers.get("x-page-usage")),
    ),
    businessPercent: business.percent,
    adAccountPercent: maximum([
      usagePercentFromRecord(adAccount),
      usagePercentFromKeys(adAccount, ["acc_id_util_pct"]),
    ]),
    insightsPercent: usagePercentFromKeys(insights, [
      "app_id_util_pct",
      "acc_id_util_pct",
    ]),
    retryAfterSeconds: maximum([
      parseRetryAfter(headers.get("retry-after")),
      business.retryAfterSeconds,
    ]),
  };
}

export function mergeMetaUsage(
  left: MetaUsageSnapshot,
  right: MetaUsageSnapshot,
): MetaUsageSnapshot {
  return {
    appPercent: maximum([left.appPercent, right.appPercent]),
    pagePercent: maximum([left.pagePercent, right.pagePercent]),
    businessPercent: maximum([left.businessPercent, right.businessPercent]),
    adAccountPercent: maximum([
      left.adAccountPercent ?? null,
      right.adAccountPercent ?? null,
    ]),
    insightsPercent: maximum([
      left.insightsPercent ?? null,
      right.insightsPercent ?? null,
    ]),
    retryAfterSeconds: maximum([
      left.retryAfterSeconds,
      right.retryAfterSeconds,
    ]),
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Meta documents target_ids as int[], but Instagram/Page IDs often exceed
 * Number.MAX_SAFE_INTEGER. Quote only unquoted long digit runs inside
 * target_ids arrays before JSON.parse so IDs stay exact strings.
 */
export function protectMetaDebugTokenTargetIds(rawJson: string): string {
  return rawJson.replace(
    /"target_ids"\s*:\s*\[([\s\S]*?)\]/g,
    (_match, body: string) => {
      const quoted = body.replace(
        /(^|[\[,\s])(\d{10,})(?=[\],\s]|$)/g,
        '$1"$2"',
      );
      return `"target_ids":[${quoted}]`;
    },
  );
}

export function asMetaAssetId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return /^\d{1,64}$/.test(trimmed) ? trimmed : null;
  }

  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (!Number.isSafeInteger(value)) {
      return null;
    }

    return String(value);
  }

  return null;
}

/** Page/IG IDs are digits; ad-account target_ids may be digits or act_<digits>. */
export function asMetaGranularTargetId(value: unknown): string | null {
  const direct = asMetaAssetId(value);
  if (direct) {
    return direct;
  }

  if (typeof value === "string") {
    const match = value.trim().match(/^act_(\d{1,64})$/i);
    return match?.[1] ?? null;
  }

  return null;
}

async function fetchMetaResponse(
  url: URL,
  headers: Record<string, string>,
  method: "GET" | "DELETE" = "GET",
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetch(url, {
        method,
        cache: "no-store",
        signal: AbortSignal.timeout(META_REQUEST_TIMEOUT_MS),
        headers: {
          Accept: "application/json",
          ...headers,
        },
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.name !== "TimeoutError" ||
        attempt >= META_REQUEST_TIMEOUT_RETRY_LIMIT
      ) {
        throw error;
      }
    }
  }
}

async function fetchMetaJson(
  url: URL,
  headers: Record<string, string> = {},
): Promise<MetaJsonResponse> {
  const response = await fetchMetaResponse(url, headers);
  const body = await readJson(response);
  const usage = metaUsageFromHeaders(response.headers);

  if (!response.ok) {
    throw new MetaGraphError(
      response.status,
      isRecord(body) ? (body as MetaErrorBody) : {},
      usage,
    );
  }

  return { body, usage };
}

function addTokenProtection(
  url: URL,
  accessToken: string,
  appSecret: string,
  options?: { includeAppSecretProof?: boolean },
): Record<string, string> {
  // Business System User assigned_* edges are documented as parameterless.
  // Adding appsecret_proof (or fields/limit) yields Graph code 100.
  if (options?.includeAppSecretProof !== false) {
    url.searchParams.set(
      "appsecret_proof",
      createAppSecretProof(accessToken, appSecret),
    );
  }

  return {
    Authorization: `Bearer ${accessToken}`,
  };
}

/**
 * Read-only GET for admin diagnostics (e.g. Konto-Analyse). Only GET, only
 * graph.facebook.com, token in the Authorization header plus appsecret_proof.
 */
export async function metaGraphReadOnlyGet(input: {
  path: string;
  params?: Record<string, string>;
  accessToken: string;
  appSecret: string;
}): Promise<{ body: unknown; usage: MetaUsageSnapshot }> {
  if (!/^[A-Za-z0-9_/]+$/.test(input.path)) {
    throw new TypeError("Invalid Meta Graph path");
  }
  const url = new URL(
    `/${META_GRAPH_VERSION}/${input.path.replace(/^\/+/, "")}`,
    META_GRAPH_ORIGIN,
  );
  for (const [key, value] of Object.entries(input.params ?? {})) {
    url.searchParams.set(key, value);
  }
  return fetchMetaJson(
    url,
    addTokenProtection(url, input.accessToken, input.appSecret),
  );
}

function safeHttpsUrl(value: unknown): string | null {
  const raw = asNonEmptyString(value);

  if (!raw) {
    return null;
  }

  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Truncate by Unicode code points (Postgres char_length) and drop unpaired
 * surrogates. A plain String#slice can cut an emoji in half; the lone
 * surrogate serialises as "\\ud83d" and Postgres jsonb rejects the whole RPC
 * payload ("Unicode low surrogate must follow a high surrogate"). One such
 * caption made every Abruf of that page/IG profile fail permanently.
 */
export function truncateTextSafely(text: string, maxLength: number): string {
  const wellFormed = text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "",
  );
  const codePoints = Array.from(wellFormed);
  return codePoints.length > maxLength
    ? codePoints.slice(0, maxLength).join("")
    : wellFormed;
}

function captionExcerpt(value: unknown): string | null {
  const text = asNonEmptyString(value)?.replace(/\s+/g, " ");
  return text ? truncateTextSafely(text, META_CAPTION_MAX_LENGTH) : null;
}

const META_CONTENT_URL_MAX_LENGTH = 2048;

/** meta_content_candidates caps URLs at 2048; an overlong one must not fail the asset. */
function contentUrl(value: unknown): string | null {
  const url = safeHttpsUrl(value);
  return url && url.length <= META_CONTENT_URL_MAX_LENGTH ? url : null;
}

function validPublishedAt(value: unknown): string | null {
  const raw = asNonEmptyString(value);

  if (!raw) {
    return null;
  }

  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function validateNextPageUrl(value: unknown): URL | null {
  const raw = asNonEmptyString(value);

  if (!raw) {
    return null;
  }

  try {
    const url = new URL(raw);

    if (
      url.origin !== META_GRAPH_ORIGIN ||
      !url.pathname.startsWith(`/${META_GRAPH_VERSION}/`)
    ) {
      return null;
    }

    url.searchParams.delete("access_token");
    url.searchParams.delete("appsecret_proof");
    return url;
  } catch {
    return null;
  }
}

export class MetaCollectionLimitError extends Error {
  readonly reason: "items" | "pages" | "pagination";
  readonly usage: MetaUsageSnapshot;

  constructor(
    reason: "items" | "pages" | "pagination",
    usage: MetaUsageSnapshot,
  ) {
    super(`Meta collection could not be completed: ${reason}`);
    this.name = "MetaCollectionLimitError";
    this.reason = reason;
    this.usage = usage;
  }
}

async function fetchMetaCollection<T>(input: {
  initialUrl: URL;
  accessToken: string;
  appSecret: string;
  parseItem: (value: unknown) => T | null;
  maxPages?: number;
  maxItems?: number;
  requireComplete?: boolean;
  /** When false, do not append appsecret_proof (required for parameterless edges). */
  includeAppSecretProof?: boolean;
}): Promise<{ items: T[]; usage: MetaUsageSnapshot }> {
  const items: T[] = [];
  const seenPageUrls = new Set<string>();
  let usage = EMPTY_USAGE;
  let nextUrl: URL | null = input.initialUrl;
  const includeAppSecretProof = input.includeAppSecretProof !== false;
  const maxPages = Math.max(
    1,
    Math.min(
      META_ABSOLUTE_MAX_COLLECTION_PAGES,
      input.maxPages ?? META_MAX_COLLECTION_PAGES,
    ),
  );
  const maxItems = Math.max(1, Math.min(100_000, input.maxItems ?? 5_000));

  for (let page = 0; page < maxPages && nextUrl; page += 1) {
    const pageKey = nextUrl.toString();

    if (seenPageUrls.has(pageKey)) {
      throw new MetaCollectionLimitError("pagination", usage);
    }

    seenPageUrls.add(pageKey);
    const headers = addTokenProtection(
      nextUrl,
      input.accessToken,
      input.appSecret,
      { includeAppSecretProof },
    );
    const response = await fetchMetaJson(nextUrl, headers);
    usage = mergeMetaUsage(usage, response.usage);

    if (!isRecord(response.body) || !Array.isArray(response.body.data)) {
      throw new MetaGraphError(502, {}, usage);
    }

    for (const item of response.body.data) {
      const parsed = input.parseItem(item);

      if (parsed) {
        items.push(parsed);
      }

      if (items.length > maxItems) {
        throw new MetaCollectionLimitError("items", usage);
      }
    }

    const paging = isRecord(response.body.paging) ? response.body.paging : null;
    const rawNext = paging?.next;
    const parsedNext = paging ? validateNextPageUrl(rawNext) : null;

    if (input.requireComplete && rawNext && !parsedNext) {
      throw new MetaCollectionLimitError("pagination", usage);
    }

    nextUrl = parsedNext;
  }

  if (input.requireComplete && nextUrl) {
    throw new MetaCollectionLimitError("pages", usage);
  }

  return { items, usage };
}

export function createMetaLoginUrl(input: {
  appId: string;
  configId: string;
  redirectUri: string;
  state: string;
}): URL {
  const url = new URL(`/${META_GRAPH_VERSION}/dialog/oauth`, META_DIALOG_ORIGIN);
  url.searchParams.set("client_id", input.appId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("config_id", input.configId);
  url.searchParams.set("auth_type", "rerequest");

  return url;
}

export async function exchangeCodeForAccessToken(input: {
  appId: string;
  appSecret: string;
  code: string;
  redirectUri: string;
}): Promise<MetaAccessToken> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/oauth/access_token`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set("client_id", input.appId);
  url.searchParams.set("client_secret", input.appSecret);
  url.searchParams.set("code", input.code);
  url.searchParams.set("redirect_uri", input.redirectUri);

  const { body, usage } = await fetchMetaJson(url);

  if (!isRecord(body) || typeof body.access_token !== "string") {
    throw new MetaGraphError(502, {}, usage);
  }

  return {
    accessToken: body.access_token,
    expiresInSeconds:
      typeof body.expires_in === "number" ? body.expires_in : null,
    tokenType: typeof body.token_type === "string" ? body.token_type : null,
    usage,
  };
}

export async function exchangeForLongLivedAccessToken(input: {
  appId: string;
  appSecret: string;
  shortLivedAccessToken: string;
  setTokenExpiresIn60Days?: boolean;
}): Promise<MetaAccessToken> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/oauth/access_token`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set("grant_type", "fb_exchange_token");
  url.searchParams.set("client_id", input.appId);
  url.searchParams.set("client_secret", input.appSecret);
  url.searchParams.set("fb_exchange_token", input.shortLivedAccessToken);
  if (input.setTokenExpiresIn60Days) {
    url.searchParams.set("set_token_expires_in_60_days", "true");
  }

  const { body, usage } = await fetchMetaJson(url);

  if (!isRecord(body) || typeof body.access_token !== "string") {
    throw new MetaGraphError(502, {}, usage);
  }

  return {
    accessToken: body.access_token,
    expiresInSeconds:
      typeof body.expires_in === "number" ? body.expires_in : null,
    tokenType: typeof body.token_type === "string" ? body.token_type : null,
    usage,
  };
}

function isSystemUserTokenType(type: string | null | undefined) {
  if (!type) {
    return false;
  }

  const normalized = type.trim().toUpperCase();
  return (
    normalized === "SYSTEM_USER"
    || normalized === "SYSTEM-USER"
    || normalized.includes("SYSTEM_USER")
  );
}

/**
 * User short-lived tokens must be exchanged. Business Integration System User
 * tokens from Facebook Login for Business are often already usable and reject
 * the classic user exchange; fall back to the code token in that case.
 */
export async function resolvePersistedMetaAccessToken(input: {
  appId: string;
  appSecret: string;
  codeAccessToken: MetaAccessToken;
}): Promise<MetaAccessToken> {
  const codeTokenDebug = await debugMetaAccessToken({
    appId: input.appId,
    appSecret: input.appSecret,
    accessToken: input.codeAccessToken.accessToken,
  });

  if (!codeTokenDebug.isValid) {
    throw new MetaGraphError(401, {
      error: { code: 190, type: "OAuthException" },
    });
  }

  const preferSystemUserExchange = isSystemUserTokenType(codeTokenDebug.type);

  try {
    return await exchangeForLongLivedAccessToken({
      appId: input.appId,
      appSecret: input.appSecret,
      shortLivedAccessToken: input.codeAccessToken.accessToken,
      setTokenExpiresIn60Days: preferSystemUserExchange,
    });
  } catch (error) {
    if (!(error instanceof MetaGraphError)) {
      throw error;
    }

    if (preferSystemUserExchange) {
      return input.codeAccessToken;
    }

    try {
      return await exchangeForLongLivedAccessToken({
        appId: input.appId,
        appSecret: input.appSecret,
        shortLivedAccessToken: input.codeAccessToken.accessToken,
        setTokenExpiresIn60Days: true,
      });
    } catch (systemUserExchangeError) {
      if (systemUserExchangeError instanceof MetaGraphError) {
        return input.codeAccessToken;
      }
      throw systemUserExchangeError;
    }
  }
}

export async function debugMetaAccessToken(input: {
  appId: string;
  appSecret: string;
  accessToken: string;
}): Promise<MetaTokenDebug> {
  const url = new URL(`/${META_GRAPH_VERSION}/debug_token`, META_GRAPH_ORIGIN);
  url.searchParams.set("input_token", input.accessToken);
  url.searchParams.set("access_token", `${input.appId}|${input.appSecret}`);

  const response = await fetchMetaResponse(url, {});
  const usage = metaUsageFromHeaders(response.headers);
  const rawText = await response.text();

  if (!response.ok) {
    let errorBody: unknown = null;
    try {
      errorBody = JSON.parse(rawText) as unknown;
    } catch {
      errorBody = null;
    }
    throw new MetaGraphError(
      response.status,
      isRecord(errorBody) ? (errorBody as MetaErrorBody) : {},
      usage,
    );
  }

  let body: unknown = null;
  try {
    body = JSON.parse(protectMetaDebugTokenTargetIds(rawText)) as unknown;
  } catch {
    body = null;
  }
  const data = isRecord(body) && isRecord(body.data) ? body.data : null;

  if (!data) {
    throw new MetaGraphError(502, {}, usage);
  }

  const scopes = Array.isArray(data.scopes)
    ? data.scopes.filter((value): value is string => typeof value === "string")
    : [];
  const granularScopes = Array.isArray(data.granular_scopes)
    ? data.granular_scopes.flatMap((value) => {
        if (!isRecord(value) || typeof value.scope !== "string") {
          return [];
        }

        return [
          {
            scope: value.scope,
            targetIds: Array.isArray(value.target_ids)
              ? value.target_ids.flatMap((target) => {
                  const id = asMetaGranularTargetId(target);
                  return id ? [id] : [];
                })
              : [],
          },
        ];
      })
    : [];

  return {
    appId: asNonEmptyString(data.app_id) ?? "",
    userId: asNonEmptyString(data.user_id) ?? "",
    isValid: data.is_valid === true,
    type: asNonEmptyString(data.type),
    scopes,
    granularScopes,
    expiresAt: asDateFromUnixSeconds(data.expires_at),
    dataAccessExpiresAt: asDateFromUnixSeconds(data.data_access_expires_at),
    usage,
  };
}

export function getGranularTargetIds(
  tokenDebug: MetaTokenDebug,
  scope: string,
): Set<string> {
  return new Set(
    tokenDebug.granularScopes
      .filter((item) => item.scope === scope)
      .flatMap((item) => item.targetIds),
  );
}

/**
 * Login for Business system-user tokens are already restricted to the assets
 * designated by the customer in Meta's dialog. Meta can return every
 * granular_scopes entry without target_ids for this token type. Only that
 * explicit all-empty system-user shape may use the token-visible asset lists;
 * any token with at least one granular target remains strictly ID-filtered.
 * This is safe after a full authorization reset or for the strictly additive
 * extension path, which never deletes previously connected assets.
 */
export function shouldUseMetaSystemUserDirectAssetDiscovery(
  tokenDebug: MetaTokenDebug,
  options: { authorizationReset: boolean; additiveExtension?: boolean },
): boolean {
  return (
    (options.authorizationReset || options.additiveExtension === true)
    && isSystemUserTokenType(tokenDebug.type)
    && tokenDebug.granularScopes.length > 0
    && tokenDebug.granularScopes.every((item) => item.targetIds.length === 0)
  );
}

/** Page scopes that may carry Login-for-Business target_ids. */
export const META_PAGE_TARGET_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_ads",
  "pages_manage_metadata",
] as const;

export type MetaPageSelectionSource =
  | "granular_targets"
  | "instagram_linked_pages"
  | "none";

export function getMetaPageGranularTargetIds(
  tokenDebug: MetaTokenDebug,
): Set<string> {
  return new Set(
    META_PAGE_TARGET_SCOPES.flatMap((scope) => [
      ...getGranularTargetIds(tokenDebug, scope),
    ]),
  );
}

/**
 * Resolve which Facebook Pages the customer selected.
 *
 * Prefer granular page target_ids. When Meta omits them because the page
 * permission "applies to all" (common for System User tokens), derive pages
 * only from /me/accounts entries whose linked Instagram ID is in the
 * selected instagram_basic target_ids — never keep the full page list.
 */
export async function resolveMetaSelectedPageIds(input: {
  accessToken: string;
  appSecret: string;
  tokenDebug: MetaTokenDebug;
  allowedInstagramAccountIds: Set<string>;
}): Promise<{
  pageIds: Set<string>;
  source: MetaPageSelectionSource;
  usage: MetaUsageSnapshot;
}> {
  const fromGranular = getMetaPageGranularTargetIds(input.tokenDebug);
  if (fromGranular.size > 0) {
    return {
      pageIds: fromGranular,
      source: "granular_targets",
      usage: EMPTY_USAGE,
    };
  }

  if (!input.allowedInstagramAccountIds.size) {
    return { pageIds: new Set(), source: "none", usage: EMPTY_USAGE };
  }

  const pagesResult = await getMetaPageAssets({
    accessToken: input.accessToken,
    appSecret: input.appSecret,
  });
  const pageIds = new Set(
    pagesResult.pages
      .filter(
        (page) =>
          page.instagramAccount &&
          input.allowedInstagramAccountIds.has(page.instagramAccount.id),
      )
      .map((page) => page.id),
  );

  return {
    pageIds,
    source: pageIds.size > 0 ? "instagram_linked_pages" : "none",
    usage: pagesResult.usage,
  };
}

/** Ad-account IDs from the Login-for-Business dialog only (ads_* target_ids). */
export function getMetaAdAccountGranularTargetIds(
  tokenDebug: MetaTokenDebug,
): Set<string> {
  return new Set(
    [
      ...getGranularTargetIds(tokenDebug, "ads_read"),
      ...getGranularTargetIds(tokenDebug, "ads_management"),
    ].map(normalizeAdAccountId),
  );
}

export async function getMetaIdentity(input: {
  accessToken: string;
  appSecret: string;
}): Promise<MetaIdentity> {
  const url = new URL(`/${META_GRAPH_VERSION}/me`, META_GRAPH_ORIGIN);
  url.searchParams.set("fields", "id");
  const { body, usage } = await fetchMetaJson(
    url,
    addTokenProtection(url, input.accessToken, input.appSecret),
  );

  if (!isRecord(body) || typeof body.id !== "string") {
    throw new MetaGraphError(502, {}, usage);
  }

  return { id: body.id };
}

/** Fully de-authorize this Meta app so the next login is a genuine first grant. */
export async function revokeMetaAuthorization(input: {
  userId: string;
  accessToken: string;
  appSecret: string;
}): Promise<void> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(input.userId)}/permissions`,
    META_GRAPH_ORIGIN,
  );
  const response = await fetchMetaResponse(
    url,
    addTokenProtection(url, input.accessToken, input.appSecret),
    "DELETE",
  );
  const body = await readJson(response);
  const usage = metaUsageFromHeaders(response.headers);

  if (!response.ok) {
    throw new MetaGraphError(
      response.status,
      isRecord(body) ? (body as MetaErrorBody) : {},
      usage,
    );
  }

  if (body !== true && (!isRecord(body) || body.success !== true)) {
    throw new MetaGraphError(502, {}, usage);
  }
}

function parsePageAsset(value: unknown): MetaPageAsset | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asMetaAssetId(value.id) ?? asNonEmptyString(value.id);
  const name = asNonEmptyString(value.name);
  const accessToken = asNonEmptyString(value.access_token);

  if (!id || !name || !accessToken) {
    return null;
  }

  const instagram = isRecord(value.instagram_business_account)
    ? value.instagram_business_account
    : isRecord(value.connected_instagram_account)
      ? value.connected_instagram_account
      : null;
  const instagramId = instagram ? asMetaAssetId(instagram.id) : null;

  return {
    id,
    name: name.slice(0, 255),
    accessToken,
    hasPageAccessToken: true,
    instagramAccount: instagramId
      ? {
          id: instagramId,
          name: asNonEmptyString(instagram?.name)?.slice(0, 255) ?? null,
          username:
            asNonEmptyString(instagram?.username)?.slice(0, 255) ?? null,
        }
      : null,
  };
}

function parseInstagramAccountAsset(
  value: unknown,
): MetaInstagramAccountAsset | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asMetaAssetId(value.id);
  const username = asNonEmptyString(value.username)?.slice(0, 255) ?? null;
  const name = asNonEmptyString(value.name)?.slice(0, 255) ?? username;

  if (!id) {
    return null;
  }

  return {
    id,
    name: name ?? "Instagram-Profil",
    username,
  };
}

function parseAdAccount(value: unknown): MetaAdAccountAsset | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asNonEmptyString(value.id);
  const name = asNonEmptyString(value.name);

  return id && name ? { id, name: name.slice(0, 255) } : null;
}

function parseAssignedPageAsset(
  value: unknown,
  systemUserAccessToken: string,
): MetaPageAsset | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asMetaAssetId(value.id);

  if (!id) {
    return null;
  }

  const instagram = isRecord(value.instagram_business_account)
    ? value.instagram_business_account
    : isRecord(value.connected_instagram_account)
      ? value.connected_instagram_account
      : null;
  const instagramId = instagram ? asMetaAssetId(instagram.id) : null;

  const pageAccessToken = asNonEmptyString(value.access_token);

  return {
    id,
    name:
      asNonEmptyString(value.name)?.slice(0, 255)
      ?? `Facebook-Seite ${id}`,
    // Not persisted. Later syncs resolve a real Page token when this is false.
    accessToken: pageAccessToken ?? systemUserAccessToken,
    hasPageAccessToken: Boolean(pageAccessToken),
    instagramAccount: instagramId
      ? {
          id: instagramId,
          name: asNonEmptyString(instagram?.name)?.slice(0, 255) ?? null,
          username:
            asNonEmptyString(instagram?.username)?.slice(0, 255) ?? null,
        }
      : null,
  };
}

function parseAssignedAdAccount(value: unknown): MetaAdAccountAsset | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asNonEmptyString(value.id);

  if (!id || !/^(?:act_)?\d{1,64}$/i.test(id)) {
    return null;
  }

  return {
    id,
    name:
      asNonEmptyString(value.name)?.slice(0, 255)
      ?? `Werbekonto ${id}`,
  };
}

function normalizeAdAccountId(value: string): string {
  return value.startsWith("act_") ? value.slice(4) : value;
}

export async function getMetaPageAssets(input: {
  accessToken: string;
  appSecret: string;
  allowedPageIds?: Set<string>;
}): Promise<{ pages: MetaPageAsset[]; usage: MetaUsageSnapshot }> {
  const pageUrl = new URL(`/${META_GRAPH_VERSION}/me/accounts`, META_GRAPH_ORIGIN);
  pageUrl.searchParams.set(
    "fields",
    "id,name,access_token,instagram_business_account{id,name,username},connected_instagram_account{id,name,username}",
  );
  pageUrl.searchParams.set("limit", String(META_COLLECTION_PAGE_SIZE));

  const result = await fetchMetaCollection({
    initialUrl: pageUrl,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: (value) => {
      const withToken = parsePageAsset(value);
      if (withToken) {
        return withToken;
      }
      // System-user /me/accounts often omits page access_token. Without this
      // fallback, Abruf skips every Facebook page while Instagram still syncs
      // (IG uses the user/system token directly).
      return parseAssignedPageAsset(value, input.accessToken);
    },
  });

  // Empty allow-list means "no selected pages", not "allow every page visible
  // to the token". Only omit allowedPageIds for intentional unfiltered listing.
  return {
    pages: result.items.filter((page) =>
      input.allowedPageIds
        ? input.allowedPageIds.has(page.id)
        : true,
    ),
    usage: result.usage,
  };
}

export async function getMetaInstagramAccountAssets(input: {
  accessToken: string;
  appSecret: string;
  allowedInstagramAccountIds: Set<string>;
}): Promise<{ instagramAccounts: MetaInstagramAccountAsset[]; usage: MetaUsageSnapshot }> {
  const ids = [...input.allowedInstagramAccountIds]
    .map((id) => asMetaAssetId(id))
    .filter((id): id is string => Boolean(id));
  const expectedIds = new Set(ids);

  if (!ids.length) {
    return { instagramAccounts: [], usage: EMPTY_USAGE };
  }

  let usage = EMPTY_USAGE;
  const instagramAccounts: MetaInstagramAccountAsset[] = [];

  for (const id of ids) {
    const url = new URL(
      `/${META_GRAPH_VERSION}/${encodeURIComponent(id)}`,
      META_GRAPH_ORIGIN,
    );
    url.searchParams.set("fields", "id,name,username");

    try {
      const result = await fetchMetaJson(
        url,
        addTokenProtection(url, input.accessToken, input.appSecret),
      );
      usage = mergeMetaUsage(usage, result.usage);
      const account = parseInstagramAccountAsset(result.body);

      if (account && expectedIds.has(account.id)) {
        instagramAccounts.push(account);
      }
    } catch (error) {
      if (
        error instanceof MetaGraphError
        && error.status >= 400
        && error.status < 500
        && [10, 100, 200].includes(error.code ?? -1)
      ) {
        usage = mergeMetaUsage(usage, error.usage);
        continue;
      }

      throw error;
    }
  }

  return { instagramAccounts, usage };
}

/**
 * Business Login for Business system-user tokens with empty granular
 * target_ids. Production (2026-08-05/06) showed that the three documented
 * `/{system-user-id}/assigned_*` edges return Graph code 100 even when called
 * fully parameterless (no fields/limit/appsecret_proof). After a proven
 * `DELETE /permissions` reset, Meta re-binds only the dialog-selected assets
 * to this token — so `/me/accounts` and `/me/adaccounts` are the live
 * selection. Instagram comes from the linked business account on those pages
 * (safe after authorizationReset and for strictly additive extension).
 */
async function getMetaPageLinkedInstagramAccount(input: {
  pageId: string;
  accessToken: string;
  appSecret: string;
}): Promise<{
  instagramAccount: MetaPageAsset["instagramAccount"];
  usage: MetaUsageSnapshot;
}> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(input.pageId)}`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set(
    "fields",
    "instagram_business_account{id,name,username},connected_instagram_account{id,name,username}",
  );
  const { body, usage } = await fetchMetaJson(
    url,
    addTokenProtection(url, input.accessToken, input.appSecret),
  );
  const instagram = isRecord(body)
    ? isRecord(body.instagram_business_account)
      ? body.instagram_business_account
      : isRecord(body.connected_instagram_account)
        ? body.connected_instagram_account
        : null
    : null;
  const instagramId = instagram ? asMetaAssetId(instagram.id) : null;

  return {
    instagramAccount: instagramId
      ? {
          id: instagramId,
          name: asNonEmptyString(instagram?.name)?.slice(0, 255) ?? null,
          username: asNonEmptyString(instagram?.username)?.slice(0, 255) ?? null,
        }
      : null,
    usage,
  };
}

async function getMetaSystemUserAssignedAssets(input: {
  systemUserId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaConnectionAssets> {
  const systemUserId = asMetaAssetId(input.systemUserId);

  if (!systemUserId) {
    throw new MetaGraphError(400, {});
  }

  const pageUrl = new URL(
    `/${META_GRAPH_VERSION}/me/accounts`,
    META_GRAPH_ORIGIN,
  );
  pageUrl.searchParams.set(
    "fields",
    "id,name,access_token,instagram_business_account{id,name,username},connected_instagram_account{id,name,username}",
  );
  pageUrl.searchParams.set("limit", String(META_COLLECTION_PAGE_SIZE));

  const adAccountUrl = new URL(
    `/${META_GRAPH_VERSION}/me/adaccounts`,
    META_GRAPH_ORIGIN,
  );
  adAccountUrl.searchParams.set("fields", "id,name");
  adAccountUrl.searchParams.set("limit", String(META_COLLECTION_PAGE_SIZE));

  const [pagesResult, adAccountsResult] = await Promise.all([
    fetchMetaCollection({
      initialUrl: pageUrl,
      accessToken: input.accessToken,
      appSecret: input.appSecret,
      parseItem: (value) => {
        const withToken = parsePageAsset(value);
        if (withToken) {
          return withToken;
        }
        // System-user /me/accounts sometimes omit page access_token; Abruf
        // must later resolve a real Page token via getMetaPageAccessToken.
        return parseAssignedPageAsset(value, input.accessToken);
      },
      maxPages: META_ABSOLUTE_MAX_COLLECTION_PAGES,
      requireComplete: true,
    }),
    fetchMetaCollection({
      initialUrl: adAccountUrl,
      accessToken: input.accessToken,
      appSecret: input.appSecret,
      parseItem: (value) =>
        parseAdAccount(value) ?? parseAssignedAdAccount(value),
      maxPages: META_ABSOLUTE_MAX_COLLECTION_PAGES,
      requireComplete: true,
    }),
  ]);

  // Business Integration System User tokens sometimes omit the linked
  // Instagram fields on /me/accounts. Ask each page node directly (best
  // effort; a page without a linked IG profile simply stays without one).
  let lookupUsage: MetaUsageSnapshot | null = null;
  const pages = await Promise.all(
    pagesResult.items.map(async (page) => {
      if (page.instagramAccount) {
        return page;
      }
      try {
        const lookup = await getMetaPageLinkedInstagramAccount({
          pageId: page.id,
          accessToken: page.accessToken,
          appSecret: input.appSecret,
        });
        lookupUsage = lookupUsage
          ? mergeMetaUsage(lookupUsage, lookup.usage)
          : lookup.usage;
        return lookup.instagramAccount
          ? { ...page, instagramAccount: lookup.instagramAccount }
          : page;
      } catch (error) {
        console.warn("[meta-oauth] Instagram-Verknüpfung der Seite nicht lesbar", {
          status: error instanceof MetaGraphError ? error.status : null,
          code: error instanceof MetaGraphError ? error.code : null,
        });
        return page;
      }
    }),
  );

  const instagramById = new Map<string, MetaInstagramAccountAsset>();
  for (const page of pages) {
    const linked = page.instagramAccount;
    if (!linked) {
      continue;
    }
    instagramById.set(linked.id, {
      id: linked.id,
      name: linked.name ?? linked.username ?? "Instagram-Profil",
      username: linked.username,
    });
  }
  const instagramAccounts = [...instagramById.values()];

  console.info("[meta-oauth] System-User-Assets über /me nach Widerruf", {
    systemUserId,
    pages: pagesResult.items.length,
    adAccounts: adAccountsResult.items.length,
    instagramAccounts: instagramAccounts.length,
  });

  const baseUsage = mergeMetaUsage(pagesResult.usage, adAccountsResult.usage);
  return {
    pages,
    instagramAccounts,
    instagramDiscovery: instagramAccounts.length
      ? "system_user_token"
      : "none",
    adAccounts: adAccountsResult.items,
    usage: lookupUsage ? mergeMetaUsage(baseUsage, lookupUsage) : baseUsage,
  };
}

export async function getMetaConnectionAssets(input: {
  accessToken: string;
  appSecret: string;
  systemUserId?: string;
  allowedPageIds?: Set<string>;
  allowedInstagramAccountIds: Set<string>;
  allowedAdAccountIds?: Set<string>;
  selectionMode?: MetaAssetSelectionMode;
}): Promise<MetaConnectionAssets> {
  if (input.selectionMode === "business_integration_system_user") {
    return getMetaSystemUserAssignedAssets({
      systemUserId: input.systemUserId ?? "",
      accessToken: input.accessToken,
      appSecret: input.appSecret,
    });
  }

  const pagesResult = await getMetaPageAssets({
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    allowedPageIds: input.allowedPageIds,
  });
  const instagramResult = await getMetaInstagramAccountAssets({
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    allowedInstagramAccountIds: input.allowedInstagramAccountIds,
  });
  const instagramDiscovery: MetaInstagramDiscoverySource =
    instagramResult.instagramAccounts.length > 0
      ? "granular_targets"
      : "none";

  const adAccountUrl = new URL(
    `/${META_GRAPH_VERSION}/me/adaccounts`,
    META_GRAPH_ORIGIN,
  );
  adAccountUrl.searchParams.set("fields", "id,name");
  adAccountUrl.searchParams.set("limit", String(META_COLLECTION_PAGE_SIZE));

  const adAccountsResult = await fetchMetaCollection({
    initialUrl: adAccountUrl,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAdAccount,
  });
  const allowedAdAccountIds = new Set(
    [...(input.allowedAdAccountIds ?? [])].map(normalizeAdAccountId),
  );
  // Empty allow-list means no selected ad accounts — never fall open.
  const adAccounts = input.allowedAdAccountIds
    ? adAccountsResult.items.filter((account) =>
        allowedAdAccountIds.has(normalizeAdAccountId(account.id)),
      )
    : adAccountsResult.items;

  return {
    pages: pagesResult.pages,
    instagramAccounts: instagramResult.instagramAccounts,
    instagramDiscovery,
    adAccounts,
    usage: mergeMetaUsage(
      mergeMetaUsage(pagesResult.usage, instagramResult.usage),
      adAccountsResult.usage,
    ),
  };
}

function parseFacebookPost(value: unknown): MetaContentItem | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asNonEmptyString(value.id);

  if (!id) {
    return null;
  }

  return {
    source: "facebook",
    id,
    contentType: safeHttpsUrl(value.full_picture) ? "image" : "post",
    captionExcerpt: captionExcerpt(value.message),
    permalinkUrl: contentUrl(value.permalink_url),
    previewUrl: contentUrl(value.full_picture),
    publishedAt: validPublishedAt(value.created_time),
  };
}

function instagramContentType(value: Record<string, unknown>): MetaContentItem["contentType"] {
  const productType = asNonEmptyString(value.media_product_type)?.toUpperCase();
  const mediaType = asNonEmptyString(value.media_type)?.toUpperCase();

  if (productType === "REELS") {
    return "reel";
  }

  if (mediaType === "CAROUSEL_ALBUM") {
    return "carousel";
  }

  if (mediaType === "VIDEO") {
    return "video";
  }

  if (mediaType === "IMAGE") {
    return "image";
  }

  return "unknown";
}

function parseInstagramMedia(value: unknown): MetaContentItem | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asNonEmptyString(value.id);

  if (!id) {
    return null;
  }

  return {
    source: "instagram",
    id,
    contentType: instagramContentType(value),
    captionExcerpt: captionExcerpt(value.caption),
    permalinkUrl: contentUrl(value.permalink),
    previewUrl: contentUrl(value.thumbnail_url) ?? contentUrl(value.media_url),
    publishedAt: validPublishedAt(value.timestamp),
  };
}

/**
 * Resolve a Page access token for content edges (`published_posts`).
 * System-user / user tokens from Login for Business often omit page
 * `access_token` on `/me/accounts`; Meta still returns one via the page node
 * when the token has a role on that page.
 */
export async function getMetaPageAccessToken(input: {
  pageId: string;
  accessToken: string;
  appSecret: string;
}): Promise<{ accessToken: string; usage: MetaUsageSnapshot }> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(input.pageId)}`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set("fields", "access_token");

  const { body, usage } = await fetchMetaJson(
    url,
    addTokenProtection(url, input.accessToken, input.appSecret),
  );

  const accessToken = isRecord(body)
    ? asNonEmptyString(body.access_token)
    : null;

  if (!accessToken) {
    throw new MetaGraphError(502, {}, usage);
  }

  return { accessToken, usage };
}

export async function getFacebookPublishedPosts(input: {
  pageId: string;
  pageAccessToken: string;
  appSecret: string;
}): Promise<MetaContentResult> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(input.pageId)}/published_posts`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set(
    "fields",
    "id,message,permalink_url,created_time,full_picture",
  );
  url.searchParams.set("limit", String(META_COLLECTION_PAGE_SIZE));

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.pageAccessToken,
    appSecret: input.appSecret,
    parseItem: parseFacebookPost,
  });
}

export async function getInstagramMedia(input: {
  instagramAccountId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaContentResult> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(input.instagramAccountId)}/media`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set(
    "fields",
    "id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url",
  );
  url.searchParams.set("limit", String(META_COLLECTION_PAGE_SIZE));

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseInstagramMedia,
  });
}


/** One comment under a post/media behind an ad (read-only, stage 1). */
export type MetaObjectComment = {
  id: string;
  parentId: string | null;
  authorName: string | null;
  message: string;
  createdAt: string | null;
  likeCount: number;
  isHidden: boolean;
  permalinkUrl: string | null;
};

function cappedText(value: unknown, max: number): string | null {
  const text = asNonEmptyString(value);
  return text ? text.replace(/\s+/g, " ").slice(0, max) : null;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function parseFacebookComment(value: unknown): MetaObjectComment | null {
  if (!isRecord(value)) return null;
  const id = asNonEmptyString(value.id);
  if (!id || id.length > 128) return null;
  const from = isRecord(value.from) ? value.from : null;
  const parent = isRecord(value.parent) ? value.parent : null;
  return {
    id,
    parentId: cappedText(parent?.id, 128),
    authorName: cappedText(from?.name, 200),
    message: cappedText(value.message, 2000) ?? "",
    createdAt: validPublishedAt(value.created_time),
    likeCount: nonNegativeInt(value.like_count),
    isHidden: value.is_hidden === true,
    permalinkUrl: contentUrl(value.permalink_url),
  };
}

function parseInstagramComment(value: unknown): MetaObjectComment | null {
  if (!isRecord(value)) return null;
  const id = asNonEmptyString(value.id);
  if (!id || id.length > 128) return null;
  return {
    id,
    parentId: null,
    authorName: cappedText(value.username, 200),
    message: cappedText(value.text, 2000) ?? "",
    createdAt: validPublishedAt(value.timestamp),
    likeCount: nonNegativeInt(value.like_count),
    isHidden: value.hidden === true,
    permalinkUrl: null,
  };
}

/**
 * Newest comments of a Facebook post (Page token) or Instagram media (user
 * token). Read-only GET; at most two pages of 50. Author names need
 * pages_read_user_content (Facebook) / instagram_manage_comments (Instagram);
 * without them Meta omits names or answers with a permission error.
 */
export async function getMetaObjectComments(input: {
  surface: "facebook" | "instagram";
  objectId: string;
  accessToken: string;
  appSecret: string;
}): Promise<{ items: MetaObjectComment[]; usage: MetaUsageSnapshot }> {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(input.objectId)}/comments`,
    META_GRAPH_ORIGIN,
  );
  if (input.surface === "facebook") {
    url.searchParams.set(
      "fields",
      "id,message,created_time,from{name},like_count,is_hidden,permalink_url,parent{id}",
    );
    url.searchParams.set("filter", "stream");
    url.searchParams.set("order", "reverse_chronological");
  } else {
    url.searchParams.set("fields", "id,text,timestamp,username,like_count,hidden");
  }
  url.searchParams.set("limit", "50");

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: input.surface === "facebook" ? parseFacebookComment : parseInstagramComment,
    maxPages: 2,
    maxItems: 200,
  });
}

const META_MARKETING_PAGE_SIZE = 100;
const META_CAMPAIGN_PAGE_SIZE = 50;
const META_MARKETING_MAX_PAGES = 50;
const META_CAMPAIGN_MAX_PAGES = 100;
const META_MARKETING_MAX_OBJECTS = 10_000;
const META_OBJECT_BATCH_SIZE = 50;
const META_INSIGHTS_MAX_ROWS = 50_000;
const META_CAMPAIGN_FIELDS = "id,account_id,name,objective,status,effective_status,daily_budget,lifetime_budget,budget_remaining,spend_cap,bid_strategy,special_ad_categories,start_time,stop_time,created_time,updated_time";
const META_AD_SET_FIELDS = "id,account_id,campaign_id,name,status,effective_status,optimization_goal,billing_event,destination_type,daily_budget,lifetime_budget,budget_remaining,bid_amount,bid_strategy,start_time,end_time,created_time,updated_time";
const META_AD_FIELDS = "id,account_id,campaign_id,adset_id,creative{id},name,status,effective_status,created_time,updated_time";
// is_adset_budget_sharing_enabled omitted: Graph #100 on some ad accounts when
// requested on /campaigns collection (node-by-id refresh still works without it).
const META_CREATIVE_FIELDS = "id,account_id,name,title,body,call_to_action_type,image_hash,image_url,thumbnail_url,effective_object_story_id,effective_instagram_media_id,instagram_permalink_url,object_type,status";
const META_MARKETING_NAME_MAX_LENGTH = 500;
const META_CREATIVE_TEXT_MAX_LENGTH = 5_000;

export type MetaAdAccountSummary = {
  id: string;
  name: string;
  currency: string;
  timezoneName: string;
  timezoneOffsetHoursUtc: number | null;
  accountStatus: number | null;
};

export type MetaCampaign = {
  id: string;
  accountId: string | null;
  name: string;
  objective: string | null;
  status: string | null;
  effectiveStatus: string | null;
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
  budgetRemainingMinor: string | null;
  spendCapMinor: string | null;
  bidStrategy: string | null;
  isAdSetBudgetSharingEnabled: boolean | null;
  specialAdCategories: string[];
  startTime: string | null;
  stopTime: string | null;
  createdTime: string | null;
  updatedTime: string | null;
};

export type MetaAdSet = {
  id: string;
  accountId: string | null;
  campaignId: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  optimizationGoal: string | null;
  billingEvent: string | null;
  destinationType: string | null;
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
  budgetRemainingMinor: string | null;
  bidAmountMinor: string | null;
  bidStrategy: string | null;
  startTime: string | null;
  endTime: string | null;
  createdTime: string | null;
  updatedTime: string | null;
};

export type MetaAd = {
  id: string;
  accountId: string | null;
  campaignId: string;
  adSetId: string;
  creativeId: string | null;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  createdTime: string | null;
  updatedTime: string | null;
};

export type MetaAdCreative = {
  id: string;
  accountId: string | null;
  name: string | null;
  title: string | null;
  body: string | null;
  callToActionType: string | null;
  imageHash: string | null;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  effectiveObjectStoryId: string | null;
  effectiveInstagramMediaId: string | null;
  instagramPermalinkUrl: string | null;
  objectType: string | null;
  status: string | null;
};

export type MetaActionMetric = {
  actionType: string;
  value: string;
};

export type MetaCampaignInsight = {
  accountId: string | null;
  campaignId: string;
  campaignName: string | null;
  dateStart: string;
  dateStop: string;
  impressions: string | null;
  spend: string | null;
};

export type MetaAccountInsight = {
  accountId: string | null;
  dateStart: string;
  dateStop: string;
  impressions: string | null;
  spend: string | null;
};

export type MetaAdInsight = {
  accountId: string | null;
  campaignId: string;
  campaignName: string | null;
  adSetId: string;
  adSetName: string | null;
  adId: string;
  adName: string | null;
  dateStart: string;
  dateStop: string;
  impressions: string | null;
  reach: string | null;
  frequency: string | null;
  clicks: string | null;
  inlineLinkClicks: string | null;
  spend: string | null;
  cpm: string | null;
  cpc: string | null;
  ctr: string | null;
  actions: MetaActionMetric[];
  actionValues: MetaActionMetric[];
  costPerActionType: MetaActionMetric[];
  attributionSetting: string | null;
};

export type MetaCreativeOptimizationInsight = MetaAdInsight & {
  actionsObserved: boolean;
  actionValuesObserved: boolean;
  attributionContract: "link_ctr:daily:v1";
};

export type MetaMarketingCollection<T> = {
  items: T[];
  usage: MetaUsageSnapshot;
};

function boundedText(value: unknown, maxLength: number): string | null {
  const text = asNonEmptyString(value)?.replace(/\s+/g, " ");
  return text ? truncateTextSafely(text, maxLength) : null;
}

function metaObjectId(value: unknown): string | null {
  const candidate = asNonEmptyString(value);
  return candidate && /^\d{1,32}$/.test(candidate) ? candidate : null;
}

function metaAccountId(value: unknown): string | null {
  const candidate = asNonEmptyString(value);

  if (!candidate) {
    return null;
  }

  const normalized = candidate.startsWith("act_") ? candidate.slice(4) : candidate;
  return /^\d{1,32}$/.test(normalized) ? normalized : null;
}

export function normalizeMetaAdAccountId(value: string): string {
  const id = metaAccountId(value);

  if (!id) {
    throw new TypeError("Invalid Meta ad account ID");
  }

  return `act_${id}`;
}

function enumString(value: unknown): string | null {
  const candidate = asNonEmptyString(value);
  return candidate && /^[A-Z0-9_]{1,100}$/i.test(candidate) ? candidate : null;
}

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function nonNegativeNumericString(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return String(value);
  }

  const candidate = asNonEmptyString(value);

  if (!candidate || !/^\d{1,30}(?:\.\d{1,12})?$/.test(candidate)) {
    return null;
  }

  return candidate;
}

function isoDate(value: unknown): string | null {
  const candidate = asNonEmptyString(value);

  if (!candidate || !/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
    return null;
  }

  const date = new Date(`${candidate}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== candidate
    ? null
    : candidate;
}

function platformTimestamp(value: unknown): string | null {
  return validPublishedAt(value);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value.flatMap((entry) => {
    const parsed = enumString(entry);
    return parsed ? [parsed] : [];
  }))].slice(0, 20);
}

function actionMetrics(value: unknown): MetaActionMetric[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const byType = new Map<string, string>();

  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }

    const actionType = boundedText(entry.action_type, 200);
    const metricValue = nonNegativeNumericString(entry.value);

    if (actionType && metricValue) {
      byType.set(actionType, metricValue);
    }
  }

  return [...byType.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([actionType, value]) => ({ actionType, value }));
}

function parseAdAccountSummary(value: unknown): MetaAdAccountSummary | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = metaAccountId(value.id);
  const name = boundedText(value.name, META_MARKETING_NAME_MAX_LENGTH);
  const currency = asNonEmptyString(value.currency)?.toUpperCase();
  const timezoneName = asNonEmptyString(value.timezone_name);

  if (!id || !name || !currency || !/^[A-Z]{3}$/.test(currency) || !timezoneName) {
    return null;
  }

  return {
    id,
    name,
    currency,
    timezoneName: timezoneName.slice(0, 100),
    timezoneOffsetHoursUtc: asFiniteNumber(value.timezone_offset_hours_utc),
    accountStatus: asFiniteNumber(value.account_status),
  };
}

function parseCampaign(value: unknown): MetaCampaign | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = metaObjectId(value.id);
  const name = boundedText(value.name, META_MARKETING_NAME_MAX_LENGTH);

  if (!id || !name) {
    return null;
  }

  return {
    id,
    accountId: metaAccountId(value.account_id),
    name,
    objective: enumString(value.objective),
    status: enumString(value.status),
    effectiveStatus: enumString(value.effective_status),
    dailyBudgetMinor: nonNegativeNumericString(value.daily_budget),
    lifetimeBudgetMinor: nonNegativeNumericString(value.lifetime_budget),
    budgetRemainingMinor: nonNegativeNumericString(value.budget_remaining),
    spendCapMinor: nonNegativeNumericString(value.spend_cap),
    bidStrategy: enumString(value.bid_strategy),
    isAdSetBudgetSharingEnabled: optionalBoolean(
      value.is_adset_budget_sharing_enabled,
    ),
    specialAdCategories: stringArray(value.special_ad_categories),
    startTime: platformTimestamp(value.start_time),
    stopTime: platformTimestamp(value.stop_time),
    createdTime: platformTimestamp(value.created_time),
    updatedTime: platformTimestamp(value.updated_time),
  };
}

function parseAdSet(value: unknown): MetaAdSet | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = metaObjectId(value.id);
  const campaignId = metaObjectId(value.campaign_id);
  const name = boundedText(value.name, META_MARKETING_NAME_MAX_LENGTH);

  if (!id || !campaignId || !name) {
    return null;
  }

  return {
    id,
    accountId: metaAccountId(value.account_id),
    campaignId,
    name,
    status: enumString(value.status),
    effectiveStatus: enumString(value.effective_status),
    optimizationGoal: enumString(value.optimization_goal),
    billingEvent: enumString(value.billing_event),
    destinationType: enumString(value.destination_type),
    dailyBudgetMinor: nonNegativeNumericString(value.daily_budget),
    lifetimeBudgetMinor: nonNegativeNumericString(value.lifetime_budget),
    budgetRemainingMinor: nonNegativeNumericString(value.budget_remaining),
    bidAmountMinor: nonNegativeNumericString(value.bid_amount),
    bidStrategy: enumString(value.bid_strategy),
    startTime: platformTimestamp(value.start_time),
    endTime: platformTimestamp(value.end_time),
    createdTime: platformTimestamp(value.created_time),
    updatedTime: platformTimestamp(value.updated_time),
  };
}

function parseAd(value: unknown): MetaAd | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = metaObjectId(value.id);
  const campaignId = metaObjectId(value.campaign_id);
  const adSetId = metaObjectId(value.adset_id);
  const name = boundedText(value.name, META_MARKETING_NAME_MAX_LENGTH);
  const creative = isRecord(value.creative) ? value.creative : null;

  if (!id || !campaignId || !adSetId || !name) {
    return null;
  }

  return {
    id,
    accountId: metaAccountId(value.account_id),
    campaignId,
    adSetId,
    creativeId: creative ? metaObjectId(creative.id) : null,
    name,
    status: enumString(value.status),
    effectiveStatus: enumString(value.effective_status),
    createdTime: platformTimestamp(value.created_time),
    updatedTime: platformTimestamp(value.updated_time),
  };
}

function parseAdCreative(value: unknown): MetaAdCreative | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = metaObjectId(value.id);

  if (!id) {
    return null;
  }

  return {
    id,
    accountId: metaAccountId(value.account_id),
    name: boundedText(value.name, META_MARKETING_NAME_MAX_LENGTH),
    title: boundedText(value.title, META_CREATIVE_TEXT_MAX_LENGTH),
    body: boundedText(value.body, META_CREATIVE_TEXT_MAX_LENGTH),
    callToActionType: enumString(value.call_to_action_type),
    imageHash:
      typeof value.image_hash === "string" &&
      /^[A-Fa-f0-9]{16,128}$/.test(value.image_hash)
        ? value.image_hash.toLowerCase()
        : null,
    imageUrl: safeHttpsUrl(value.image_url),
    thumbnailUrl: safeHttpsUrl(value.thumbnail_url),
    effectiveObjectStoryId: boundedText(value.effective_object_story_id, 100),
    effectiveInstagramMediaId: metaObjectId(value.effective_instagram_media_id),
    instagramPermalinkUrl: safeHttpsUrl(value.instagram_permalink_url),
    objectType: enumString(value.object_type),
    status: enumString(value.status),
  };
}

function parseAdInsight(value: unknown): MetaAdInsight | null {
  if (!isRecord(value)) {
    return null;
  }

  const campaignId = metaObjectId(value.campaign_id);
  const adSetId = metaObjectId(value.adset_id);
  const adId = metaObjectId(value.ad_id);
  const dateStart = isoDate(value.date_start);
  const dateStop = isoDate(value.date_stop);

  if (!campaignId || !adSetId || !adId || !dateStart || !dateStop) {
    return null;
  }

  return {
    accountId: metaAccountId(value.account_id),
    campaignId,
    campaignName: boundedText(value.campaign_name, META_MARKETING_NAME_MAX_LENGTH),
    adSetId,
    adSetName: boundedText(value.adset_name, META_MARKETING_NAME_MAX_LENGTH),
    adId,
    adName: boundedText(value.ad_name, META_MARKETING_NAME_MAX_LENGTH),
    dateStart,
    dateStop,
    impressions: nonNegativeNumericString(value.impressions),
    reach: nonNegativeNumericString(value.reach),
    frequency: nonNegativeNumericString(value.frequency),
    clicks: nonNegativeNumericString(value.clicks),
    inlineLinkClicks: nonNegativeNumericString(value.inline_link_clicks),
    spend: nonNegativeNumericString(value.spend),
    cpm: nonNegativeNumericString(value.cpm),
    cpc: nonNegativeNumericString(value.cpc),
    ctr: nonNegativeNumericString(value.ctr),
    actions: actionMetrics(value.actions),
    actionValues: actionMetrics(value.action_values),
    costPerActionType: actionMetrics(value.cost_per_action_type),
    attributionSetting: enumString(value.attribution_setting),
  };
}

function parseCreativeOptimizationInsight(
  value: unknown,
): MetaCreativeOptimizationInsight | null {
  const parsed = parseAdInsight(value);
  if (!parsed || !isRecord(value)) {
    return null;
  }

  return {
    ...parsed,
    actionsObserved: Array.isArray(value.actions),
    actionValuesObserved: Array.isArray(value.action_values),
    attributionContract: "link_ctr:daily:v1",
  };
}

function parseCampaignInsight(value: unknown): MetaCampaignInsight | null {
  if (!isRecord(value)) {
    return null;
  }

  const campaignId = metaObjectId(value.campaign_id);
  const dateStart = isoDate(value.date_start);
  const dateStop = isoDate(value.date_stop);

  if (!campaignId || !dateStart || !dateStop) {
    return null;
  }

  return {
    accountId: metaAccountId(value.account_id),
    campaignId,
    campaignName: boundedText(value.campaign_name, META_MARKETING_NAME_MAX_LENGTH),
    dateStart,
    dateStop,
    impressions: nonNegativeNumericString(value.impressions),
    spend: nonNegativeNumericString(value.spend),
  };
}

function parseAccountInsight(value: unknown): MetaAccountInsight | null {
  if (!isRecord(value)) {
    return null;
  }

  const dateStart = isoDate(value.date_start);
  const dateStop = isoDate(value.date_stop);

  if (!dateStart || !dateStop) {
    return null;
  }

  return {
    accountId: metaAccountId(value.account_id),
    dateStart,
    dateStop,
    impressions: nonNegativeNumericString(value.impressions),
    spend: nonNegativeNumericString(value.spend),
  };
}

function applyInsightsTimeRange(url: URL, since: string, until: string) {
  // Meta's documented top-level form. Do not also set time_range[since]
  // (duplicate params can make Graph ignore the window).
  url.searchParams.set("time_range", JSON.stringify({ since, until }));
}

export async function getMetaAdAccountSummary(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
}): Promise<{ account: MetaAdAccountSummary; usage: MetaUsageSnapshot }> {
  const adAccountId = normalizeMetaAdAccountId(input.adAccountId);
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(adAccountId)}`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set(
    "fields",
    "id,name,currency,timezone_name,timezone_offset_hours_utc,account_status",
  );
  const { body, usage } = await fetchMetaJson(
    url,
    addTokenProtection(url, input.accessToken, input.appSecret),
  );
  const account = parseAdAccountSummary(body);

  if (!account) {
    throw new MetaGraphError(502, {}, usage);
  }

  return { account, usage };
}

function marketingCollectionUrl(
  adAccountId: string,
  edge: string,
  fields: string,
  pageSize = META_MARKETING_PAGE_SIZE,
): URL {
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(normalizeMetaAdAccountId(adAccountId))}/${edge}`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set("fields", fields);
  url.searchParams.set("limit", String(pageSize));
  return url;
}

export function getMetaCampaigns(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaCampaign>> {
  return fetchMetaCollection({
    initialUrl: marketingCollectionUrl(
      input.adAccountId,
      "campaigns",
      META_CAMPAIGN_FIELDS,
      META_CAMPAIGN_PAGE_SIZE,
    ),
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseCampaign,
    maxPages: META_CAMPAIGN_MAX_PAGES,
    maxItems: META_MARKETING_MAX_OBJECTS,
    requireComplete: true,
  });
}

export function getMetaAdSets(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAdSet>> {
  return fetchMetaCollection({
    initialUrl: marketingCollectionUrl(
      input.adAccountId,
      "adsets",
      META_AD_SET_FIELDS,
    ),
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAdSet,
    maxPages: META_MARKETING_MAX_PAGES,
    maxItems: META_MARKETING_MAX_OBJECTS,
    requireComplete: true,
  });
}

export function getMetaAds(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAd>> {
  return fetchMetaCollection({
    initialUrl: marketingCollectionUrl(
      input.adAccountId,
      "ads",
      META_AD_FIELDS,
    ),
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAd,
    maxPages: META_MARKETING_MAX_PAGES,
    maxItems: META_MARKETING_MAX_OBJECTS,
    requireComplete: true,
  });
}

async function getMetaObjectsByIds<T extends { id: string }>(input: {
  ids: string[];
  fields: string;
  accessToken: string;
  appSecret: string;
  parseItem: (value: unknown) => T | null;
  searchParams?: Record<string, string>;
}): Promise<MetaMarketingCollection<T>> {
  const objectIds = [...new Set(input.ids.flatMap((value) => {
    const id = metaObjectId(value);
    return id ? [id] : [];
  }))].sort();

  if (objectIds.length > META_MARKETING_MAX_OBJECTS) {
    throw new MetaCollectionLimitError("items", EMPTY_USAGE);
  }

  const items: T[] = [];
  let usage = EMPTY_USAGE;

  for (let index = 0; index < objectIds.length; index += META_OBJECT_BATCH_SIZE) {
    const ids = objectIds.slice(index, index + META_OBJECT_BATCH_SIZE);
    const url = new URL(`/${META_GRAPH_VERSION}/`, META_GRAPH_ORIGIN);
    url.searchParams.set("ids", ids.join(","));
    url.searchParams.set("fields", input.fields);

    for (const [key, value] of Object.entries(input.searchParams ?? {})) {
      url.searchParams.set(key, value);
    }

    const response = await fetchMetaJson(
      url,
      addTokenProtection(url, input.accessToken, input.appSecret),
    );
    usage = mergeMetaUsage(usage, response.usage);

    if (!isRecord(response.body)) {
      throw new MetaGraphError(502, {}, usage);
    }

    for (const id of ids) {
      const item = input.parseItem(response.body[id]);

      if (item && item.id !== id) {
        throw new MetaGraphError(502, {}, usage);
      }

      if (item) {
        items.push(item);
      }
    }
  }

  return { items, usage };
}

export function getMetaCampaignsByIds(input: {
  campaignIds: string[];
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaCampaign>> {
  return getMetaObjectsByIds({
    ids: input.campaignIds,
    fields: META_CAMPAIGN_FIELDS,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseCampaign,
  });
}

export function getMetaAdSetsByIds(input: {
  adSetIds: string[];
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAdSet>> {
  return getMetaObjectsByIds({
    ids: input.adSetIds,
    fields: META_AD_SET_FIELDS,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAdSet,
  });
}

export function getMetaAdsByIds(input: {
  adIds: string[];
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAd>> {
  return getMetaObjectsByIds({
    ids: input.adIds,
    fields: META_AD_FIELDS,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAd,
  });
}

function campaignChildCollectionUrl(
  campaignId: string,
  edge: "adsets" | "ads",
  fields: string,
): URL {
  const id = metaObjectId(campaignId);
  if (!id) {
    throw new TypeError("campaign id is required");
  }
  const url = new URL(
    `/${META_GRAPH_VERSION}/${encodeURIComponent(id)}/${edge}`,
    META_GRAPH_ORIGIN,
  );
  url.searchParams.set("fields", fields);
  url.searchParams.set("limit", String(META_MARKETING_PAGE_SIZE));
  return url;
}

/** Ads under a campaign — works even when remote_object_bindings are missing. */
export function getMetaAdsByCampaignId(input: {
  campaignId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAd>> {
  return fetchMetaCollection({
    initialUrl: campaignChildCollectionUrl(
      input.campaignId,
      "ads",
      META_AD_FIELDS,
    ),
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAd,
    maxPages: 5,
    maxItems: 500,
    requireComplete: true,
  });
}

/** Ad sets under a campaign — works even when remote_object_bindings are missing. */
export function getMetaAdSetsByCampaignId(input: {
  campaignId: string;
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAdSet>> {
  return fetchMetaCollection({
    initialUrl: campaignChildCollectionUrl(
      input.campaignId,
      "adsets",
      META_AD_SET_FIELDS,
    ),
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAdSet,
    maxPages: 5,
    maxItems: 500,
    requireComplete: true,
  });
}

export function getMetaAdCreatives(input: {
  creativeIds: string[];
  accessToken: string;
  appSecret: string;
}): Promise<MetaMarketingCollection<MetaAdCreative>> {
  return getMetaObjectsByIds({
    ids: input.creativeIds,
    fields: META_CREATIVE_FIELDS,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAdCreative,
    searchParams: {
      thumbnail_width: "640",
      thumbnail_height: "360",
    },
  });
}

function assertInsightsDateRange(sinceInput: string, untilInput: string) {
  const since = isoDate(sinceInput);
  const until = isoDate(untilInput);

  if (!since || !until) {
    throw new TypeError("Invalid Meta insights date range");
  }

  const sinceDate = new Date(`${since}T00:00:00.000Z`);
  const untilDate = new Date(`${until}T00:00:00.000Z`);
  const durationDays =
    Math.floor((untilDate.getTime() - sinceDate.getTime()) / 86_400_000) + 1;

  if (untilDate < sinceDate || durationDays > 93) {
    throw new RangeError("Meta insights date range must contain 1 to 93 days");
  }

  return { since, until };
}

export function getMetaAdInsights(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
  since: string;
  until: string;
}): Promise<MetaMarketingCollection<MetaAdInsight>> {
  const { since, until } = assertInsightsDateRange(input.since, input.until);

  // Keep fields conservative: attribution_setting + use_account_attribution_setting
  // have produced Meta Graph error 100 (Invalid parameter) on some accounts.
  const url = marketingCollectionUrl(
    input.adAccountId,
    "insights",
    "account_id,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,date_stop,impressions,reach,frequency,clicks,inline_link_clicks,spend,cpm,cpc,ctr,actions,action_values,cost_per_action_type",
  );
  url.searchParams.set("level", "ad");
  url.searchParams.set("time_increment", "1");
  applyInsightsTimeRange(url, since, until);

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAdInsight,
    maxPages: META_MARKETING_MAX_PAGES,
    maxItems: META_INSIGHTS_MAX_ROWS,
    requireComplete: true,
  });
}

export function getMetaCreativeOptimizationInsights(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
  since: string;
  until: string;
}): Promise<MetaMarketingCollection<MetaCreativeOptimizationInsight>> {
  const { since, until } = assertInsightsDateRange(input.since, input.until);
  const url = marketingCollectionUrl(
    input.adAccountId,
    "insights",
    "account_id,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,date_stop,impressions,inline_link_clicks,spend",
  );
  url.searchParams.set("level", "ad");
  url.searchParams.set("time_increment", "1");
  applyInsightsTimeRange(url, since, until);

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem(value) {
      const parsed = parseCreativeOptimizationInsight(value);
      if (!parsed) {
        throw new TypeError("Invalid Meta creative optimization insight row");
      }
      return parsed;
    },
    maxPages: META_MARKETING_MAX_PAGES,
    maxItems: META_INSIGHTS_MAX_ROWS,
    requireComplete: true,
  });
}

export function getMetaCampaignInsights(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
  since: string;
  until: string;
}): Promise<MetaMarketingCollection<MetaCampaignInsight>> {
  const { since, until } = assertInsightsDateRange(input.since, input.until);

  const url = marketingCollectionUrl(
    input.adAccountId,
    "insights",
    "account_id,campaign_id,campaign_name,date_start,date_stop,impressions,spend",
  );
  url.searchParams.set("level", "campaign");
  url.searchParams.set("time_increment", "1");
  applyInsightsTimeRange(url, since, until);

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseCampaignInsight,
    maxPages: META_MARKETING_MAX_PAGES,
    maxItems: META_INSIGHTS_MAX_ROWS,
    requireComplete: true,
  });
}

export function getMetaAccountInsights(input: {
  adAccountId: string;
  accessToken: string;
  appSecret: string;
  since: string;
  until: string;
}): Promise<MetaMarketingCollection<MetaAccountInsight>> {
  const { since, until } = assertInsightsDateRange(input.since, input.until);

  const url = marketingCollectionUrl(
    input.adAccountId,
    "insights",
    "account_id,date_start,date_stop,impressions,spend",
  );
  url.searchParams.set("level", "account");
  url.searchParams.set("time_increment", "1");
  applyInsightsTimeRange(url, since, until);

  return fetchMetaCollection({
    initialUrl: url,
    accessToken: input.accessToken,
    appSecret: input.appSecret,
    parseItem: parseAccountInsight,
    maxPages: META_MARKETING_MAX_PAGES,
    maxItems: META_INSIGHTS_MAX_ROWS,
    requireComplete: true,
  });
}
