import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { clearStoredMetaConnectionForReauthorization } from "@/lib/meta/authorization-reset";
import {
  createMetaLoginUrl,
  debugMetaAccessToken,
  exchangeCodeForAccessToken,
  getGranularTargetIds,
  getMetaAdAccountGranularTargetIds,
  getMetaConnectionAssets,
  getMetaIdentity,
  META_ALLOWED_SCOPES,
  MetaGraphError,
  resolveMetaSelectedPageIds,
  resolvePersistedMetaAccessToken,
  revokeMetaAuthorization,
  shouldUseMetaSystemUserDirectAssetDiscovery,
} from "@/lib/meta/client";
import {
  createOAuthState,
  encryptAccessToken,
  verifyOAuthState,
} from "@/lib/meta/crypto";
import { recordMetaConnectFailure } from "@/lib/meta/connect-failures";
import { getMetaCallbackEnv } from "@/lib/meta/env";
import { refreshMarketingSnapshotForAccount } from "@/lib/meta/launch-marketing-ensure";
import { classifyMetaGrantedScopes } from "@/lib/meta/scope-policy.mjs";
import { createPortalUrl } from "@/lib/site-urls";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const META_CALLBACK_PATH = "/api/connectors/meta/callback";
const DAY_IN_SECONDS = 24 * 60 * 60;
const DEFAULT_TOKEN_LIFETIME_SECONDS = 60 * DAY_IN_SECONDS;
const TOKEN_REFRESH_AFTER_SECONDS = 45 * DAY_IN_SECONDS;

/**
 * Non-secret connect diagnostics (token type, asset counts, Graph error codes)
 * shown in the dashboard error so a failed connect can be diagnosed from a
 * screenshot without access to server logs. Never contains tokens or names.
 */
type MetaCallbackDiagnostics = Record<string, string | number | boolean | null>;

function formatMetaCallbackDiagnostics(diag: MetaCallbackDiagnostics): string {
  return Object.entries(diag)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => {
      const normalized = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
      return `${key}=${normalized.replace(/[^A-Za-z0-9_.:,/-]/g, "_").slice(0, 120)}`;
    })
    .join(";")
    .slice(0, 900);
}

function noStoreRedirect(url: URL) {
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function dashboardRedirect(
  status: "connected" | "extended" | "error",
  reason?: string,
  details?: {
    missingScopes?: string[];
    unexpectedScopes?: string[];
    stage?: string;
    diag?: MetaCallbackDiagnostics;
  },
) {
  const url = createPortalUrl("/dashboard");
  url.searchParams.set("meta", status);

  if (reason) {
    url.searchParams.set("meta_error", reason);
  }

  if (details?.missingScopes?.length) {
    url.searchParams.set("meta_missing_scopes", details.missingScopes.join(","));
  }

  if (details?.unexpectedScopes?.length) {
    url.searchParams.set(
      "meta_unexpected_scopes",
      details.unexpectedScopes.join(","),
    );
  }

  if (details?.stage) {
    url.searchParams.set("meta_callback_stage", details.stage);
  }

  const diag = details?.diag ? formatMetaCallbackDiagnostics(details.diag) : "";
  if (diag) {
    url.searchParams.set("meta_diag", diag);
  }

  return noStoreRedirect(url);
}

function tokenTimes(input: {
  expiresAt: Date | null;
  expiresInSeconds: number | null;
}) {
  const now = new Date();
  const expiresInSeconds =
    input.expiresInSeconds && input.expiresInSeconds > 0
      ? input.expiresInSeconds
      : DEFAULT_TOKEN_LIFETIME_SECONDS;
  const expiresAt =
    input.expiresAt ?? new Date(now.getTime() + expiresInSeconds * 1000);
  const effectiveLifetimeSeconds = Math.max(
    1,
    Math.floor((expiresAt.getTime() - now.getTime()) / 1000),
  );
  const refreshDelaySeconds = Math.max(
    1,
    Math.min(
      TOKEN_REFRESH_AFTER_SECONDS,
      Math.floor(effectiveLifetimeSeconds * 0.75),
    ),
  );

  return {
    expiresAt,
    refreshAt: new Date(now.getTime() + refreshDelaySeconds * 1000),
  };
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const providerError = requestUrl.searchParams.get("error");

  if (providerError) {
    const reason = providerError === "access_denied" ? "cancelled" : "provider";
    return dashboardRedirect("error", reason);
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    const loginUrl = createPortalUrl("/login");
    loginUrl.searchParams.set("next", "/dashboard");
    loginUrl.searchParams.set("error", "Meta-Verbindung benötigt eine aktive Sitzung");
    return noStoreRedirect(loginUrl);
  }

  const code = requestUrl.searchParams.get("code");
  const state = requestUrl.searchParams.get("state");

  if (!code || !state) {
    return dashboardRedirect("error", "missing_response");
  }

  let stage = "environment";
  const diag: MetaCallbackDiagnostics = {};
  const fail = async (
    reason: string,
    details?: { missingScopes?: string[]; unexpectedScopes?: string[]; stage?: string },
  ) => {
    console.warn("[meta-oauth] Connect fehlgeschlagen", { reason, ...diag });
    await recordMetaConnectFailure({
      userId: user.id,
      reason,
      stage: details?.stage ?? stage,
      diagnostics: formatMetaCallbackDiagnostics(diag),
    });
    return dashboardRedirect("error", reason, { ...details, diag });
  };

  try {
    const {
      appId,
      appSecret,
      loginConfigId,
      stateSecret,
      tokenEncryptionKey,
    } = getMetaCallbackEnv();

    stage = "state_validation";
    const oauthState = verifyOAuthState(state, stateSecret, user.id);
    if (!oauthState) {
      return fail("invalid_state");
    }

    stage = "code_exchange";
    const codeAccessToken = await exchangeCodeForAccessToken({
      appId,
      appSecret,
      code,
      redirectUri: createPortalUrl("/api/connectors/meta/callback").toString(),
    });
    stage = "long_lived_token_exchange";
    const longLivedToken = await resolvePersistedMetaAccessToken({
      appId,
      appSecret,
      codeAccessToken,
    });
    stage = "token_debug";
    const tokenDebug = await debugMetaAccessToken({
      appId,
      appSecret,
      accessToken: longLivedToken.accessToken,
    });
    stage = "identity";
    const identity = await getMetaIdentity({
      accessToken: longLivedToken.accessToken,
      appSecret,
    });
    diag.intent = oauthState.intent;
    diag.reset = oauthState.authorizationReset;
    diag.token = tokenDebug.type ?? "unknown";
    diag.valid = tokenDebug.isValid;
    diag.scopes = tokenDebug.granularScopes
      .map((item) => `${item.scope}:${item.targetIds.length}`)
      .join(",");
    stage = "scope_validation";
    const {
      missingScopes,
      compatibleSystemUserScopes,
      unexpectedScopes,
      grantedOptionalScopes,
    } = classifyMetaGrantedScopes(tokenDebug.scopes, META_ALLOWED_SCOPES);

    if (
      !tokenDebug.isValid ||
      tokenDebug.appId !== appId ||
      !tokenDebug.userId ||
      tokenDebug.userId !== identity.id
    ) {
      return fail("token_validation");
    }

    if (missingScopes.length || unexpectedScopes.length) {
      return fail("scope_validation", {
        missingScopes,
        unexpectedScopes,
      });
    }

    if (compatibleSystemUserScopes.length) {
      console.info("[meta-oauth] System-User-Kompatibilitätsscopes erkannt", {
        scopes: compatibleSystemUserScopes.sort(),
      });
    }

    const allowedInstagramAccountIds = new Set(
      getGranularTargetIds(tokenDebug, "instagram_basic"),
    );
    const allowedAdAccountIds = getMetaAdAccountGranularTargetIds(tokenDebug);
    const isExtend = oauthState.intent === "extend";
    const systemUserDirectAssetCandidate =
      shouldUseMetaSystemUserDirectAssetDiscovery(tokenDebug, {
        authorizationReset: true,
      });
    const useSystemUserDirectAssetDiscovery =
      shouldUseMetaSystemUserDirectAssetDiscovery(tokenDebug, {
        authorizationReset: oauthState.authorizationReset,
        additiveExtension: isExtend,
      });

    if (
      systemUserDirectAssetCandidate
      && !useSystemUserDirectAssetDiscovery
    ) {
      stage = "authorization_reset";
      await revokeMetaAuthorization({
        userId: identity.id,
        accessToken: longLivedToken.accessToken,
        appSecret,
      });
      await clearStoredMetaConnectionForReauthorization(user.id);

      const freshState = createOAuthState(
        user.id,
        stateSecret,
        Date.now(),
        true,
        "reconnect",
      );
      const freshLoginUrl = createMetaLoginUrl({
        appId,
        configId: loginConfigId,
        redirectUri: createPortalUrl(META_CALLBACK_PATH).toString(),
        state: freshState,
      });

      console.info("[meta-oauth] Stale System-User-Autorisierung widerrufen");
      return noStoreRedirect(freshLoginUrl);
    }

    diag.mode = useSystemUserDirectAssetDiscovery ? "system_user" : "granular";
    diag.tgt_ig = allowedInstagramAccountIds.size;
    diag.tgt_ads = allowedAdAccountIds.size;
    console.info("[meta-oauth] Granulare Meta-Auswahl (Ziel-IDs)", {
      tokenType: tokenDebug.type,
      authorizationReset: oauthState.authorizationReset,
      intent: oauthState.intent,
      instagramTargets: allowedInstagramAccountIds.size,
      adAccountTargets: allowedAdAccountIds.size,
      selectionMode: useSystemUserDirectAssetDiscovery
        ? "business_integration_system_user"
        : "granular_targets",
      granularScopes: tokenDebug.granularScopes.map((item) => ({
        scope: item.scope,
        targetCount: item.targetIds.length,
      })),
    });

    // When Meta provides target_ids, they remain the sole authority. Business
    // Integration System User tokens can instead return every granular scope
    // with an empty target list; those tokens are already asset-restricted by
    // the customer's dialog selection and are resolved directly below. During
    // extension, the additive database RPC merges these visible assets and
    // intentionally never deletes an existing asset.
    if (
      !useSystemUserDirectAssetDiscovery
      && !isExtend
      && !allowedInstagramAccountIds.size
    ) {
      return fail("missing_instagram_targets");
    }
    if (
      !useSystemUserDirectAssetDiscovery
      && !isExtend
      && !allowedAdAccountIds.size
    ) {
      console.warn(
        "[meta-oauth] Meta lieferte keine ads_* target_ids trotz Dialog-Auswahl",
        {
          adsScopes: tokenDebug.granularScopes
            .filter((item) => item.scope.startsWith("ads_"))
            .map((item) => ({
              scope: item.scope,
              targetCount: item.targetIds.length,
            })),
        },
      );
      return fail("missing_ad_account_targets");
    }

    stage = "asset_discovery";
    const pageSelection = useSystemUserDirectAssetDiscovery
      ? {
          pageIds: undefined,
          source: "system_user_token" as const,
        }
      : await resolveMetaSelectedPageIds({
          accessToken: longLivedToken.accessToken,
          appSecret,
          tokenDebug,
          allowedInstagramAccountIds,
        });
    const allowedPageIds = pageSelection.pageIds;
    diag.tgt_pages = allowedPageIds?.size ?? "n/a";
    diag.page_src = pageSelection.source;

    console.info("[meta-oauth] Seitenauswahl aufgelöst", {
      pageTargets: allowedPageIds?.size ?? null,
      pageSource: pageSelection.source,
    });

    if (!useSystemUserDirectAssetDiscovery && !allowedPageIds?.size) {
      if (!isExtend) {
        return fail("missing_page_targets");
      }
    }

    const assets = await getMetaConnectionAssets({
      accessToken: longLivedToken.accessToken,
      appSecret,
      systemUserId: useSystemUserDirectAssetDiscovery
        ? identity.id
        : undefined,
      allowedPageIds,
      allowedInstagramAccountIds,
      allowedAdAccountIds,
      selectionMode: useSystemUserDirectAssetDiscovery
        ? "business_integration_system_user"
        : "granular_targets",
    });
    const instagramAccounts = assets.instagramAccounts ?? [];
    diag.pages = assets.pages.length;
    diag.ig = instagramAccounts.length;
    diag.ads = assets.adAccounts.length;
    diag.ig_src = assets.instagramDiscovery ?? null;

    if (
      !isExtend
      // Instagram is optional: a Facebook page plus an ad account is a
      // complete, usable connection. Pages without a linked IG profile (or
      // where Meta omits the link for system-user tokens) must not block it.
      && (
        !assets.pages.length ||
        !assets.adAccounts.length
      )
    ) {
      console.warn("[meta-oauth] Ausgewählte Assets nicht lesbar", {
        pages: assets.pages.length,
        instagramAccounts: instagramAccounts.length,
        adAccounts: assets.adAccounts.length,
        pageTargets: allowedPageIds?.size ?? null,
        pageSource: pageSelection.source,
        instagramTargets: allowedInstagramAccountIds.size,
        adAccountTargets: allowedAdAccountIds.size,
        instagramDiscovery: assets.instagramDiscovery,
      });
      return fail("no_assets");
    }

    if (
      isExtend
      && !assets.pages.length
      && !instagramAccounts.length
      && !assets.adAccounts.length
    ) {
      return fail("extend_no_assets");
    }

    console.info("[meta-oauth] Assetauswahl übernommen", {
      pageSource: pageSelection.source,
      pages: assets.pages.map((page) => page.name),
      instagramUsernames: instagramAccounts.map(
        (account) => account.username,
      ),
      adAccounts: assets.adAccounts.map((account) => account.name),
    });

    const pageIds = assets.pages.map((page) => page.id);
    const adAccountIds = assets.adAccounts.map((account) => account.id);
    const instagramAccountIds = instagramAccounts.map(
      (account) => account.id,
    );
    const selectedInstagramAccountIds = new Set(instagramAccountIds);
    const parentPageIdByInstagramId = new Map(
      assets.pages.flatMap((page) =>
        page.instagramAccount &&
        selectedInstagramAccountIds.has(page.instagramAccount.id)
          ? [[page.instagramAccount.id, page.id] as const]
          : [],
      ),
    );
    const assetRows = [
      ...assets.pages.map((page) => ({
        asset_type: "facebook_page",
        meta_asset_id: page.id,
        parent_meta_asset_id: null,
        name: page.name,
        username: null,
      })),
      ...instagramAccounts.map((account) => ({
        asset_type: "instagram_account",
        meta_asset_id: account.id,
        parent_meta_asset_id:
          parentPageIdByInstagramId.get(account.id) ?? null,
        name: account.name,
        username: account.username,
      })),
      ...assets.adAccounts.map((account) => ({
        asset_type: "ad_account",
        meta_asset_id: account.id,
        parent_meta_asset_id: null,
        name: account.name,
        username: null,
      })),
    ];
    stage = "token_encryption";
    const encryptedToken = encryptAccessToken(
      longLivedToken.accessToken,
      tokenEncryptionKey,
    );
    const times = tokenTimes({
      expiresAt: tokenDebug.expiresAt,
      expiresInSeconds: longLivedToken.expiresInSeconds,
    });
    stage = "storage";
    const admin = createAdminClient();
    const connectionPayload = {
      p_user_id: user.id,
      p_meta_user_id: identity.id,
      p_account_name: "Meta-Verbindung",
      p_access_token_encrypted: encryptedToken.ciphertext,
      p_token_iv: encryptedToken.iv,
      p_token_auth_tag: encryptedToken.authTag,
      p_expires_at: times.expiresAt.toISOString(),
      p_refresh_at: times.refreshAt.toISOString(),
      p_data_access_expires_at:
        tokenDebug.dataAccessExpiresAt?.toISOString() ?? null,
      // Granted optional read scopes (e.g. ad comments) are stored so features
      // can check them without another token debug call.
      p_scopes: [...META_ALLOWED_SCOPES, ...grantedOptionalScopes],
      p_page_ids: pageIds,
      p_ad_account_ids: adAccountIds,
      p_instagram_account_ids: instagramAccountIds,
      p_assets: assetRows,
    };
    const { data: platformAccountId, error } = isExtend
      ? await admin.rpc("extend_meta_connection", connectionPayload)
      : await admin.rpc("replace_meta_connection", connectionPayload);

    if (error) {
      console.error("[meta-oauth] Connector konnte nicht gespeichert werden", {
        code: error.code,
        intent: oauthState.intent,
      });
      return dashboardRedirect(
        "error",
        isExtend ? "extend_storage" : "storage",
      );
    }

    // Exactly one Werbekonto → set active and kick off Kampagnenabruf (not Beitragsabruf).
    if (
      typeof platformAccountId === "string" &&
      adAccountIds.length === 1 &&
      adAccountIds[0]
    ) {
      const soleAdAccountId = String(adAccountIds[0]).replace(/^act_/i, "");
      await admin
        .from("platform_accounts")
        .update({
          marketing_meta_ad_account_id: soleAdAccountId,
          marketing_sync_status: "syncing",
          marketing_sync_error_code: null,
          marketing_last_sync_started_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", platformAccountId)
        .eq("user_id", user.id);

      const marketingSync = await refreshMarketingSnapshotForAccount({
        userId: user.id,
        platformAccountId,
        ownerPrefix: "meta-connect",
      });
      if (!marketingSync.ok) {
        console.error("[meta-oauth] initial marketing sync failed", {
          error: marketingSync.error,
        });
        await admin
          .from("platform_accounts")
          .update({
            marketing_sync_status: "error",
            marketing_sync_error_code: marketingSync.error,
            updated_at: new Date().toISOString(),
          })
          .eq("id", platformAccountId)
          .eq("user_id", user.id);
      }
    }

    stage = "revalidation";
    revalidatePath("/dashboard", "page");
    return dashboardRedirect(isExtend ? "extended" : "connected");
  } catch (error) {
    const graphCode = error instanceof MetaGraphError ? error.code : null;
    const graphMessage =
      error instanceof MetaGraphError ? error.graphMessage : null;
    console.error("[meta-oauth] Callback konnte nicht verarbeitet werden", {
      stage,
      kind: error instanceof MetaGraphError ? "meta_graph" : "internal",
      status: error instanceof MetaGraphError ? error.status : null,
      code: graphCode,
      subcode: error instanceof MetaGraphError ? error.subcode : null,
      graphMessage,
      name: error instanceof Error ? error.name : "unknown",
    });

    diag.graph_status = error instanceof MetaGraphError ? error.status : null;
    diag.graph_code = graphCode;
    diag.graph_subcode = error instanceof MetaGraphError ? error.subcode ?? null : null;
    return fail("callback", { stage });
  }
}
