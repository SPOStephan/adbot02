import "server-only";

import {
  CircleDollarSign,
  Megaphone,
  MessageSquareText,
  MousePointerClick,
  Pin,
  Play,
  Search,
  Users,
  WalletCards,
} from "lucide-react";
import type { User } from "@supabase/supabase-js";

import type {
  AutomationAuditView,
  AutomationPolicyView,
  BrandProfileView,
  KillSwitchView,
} from "@/components/AutomationControlCenter";
import type { CampaignBriefView } from "@/components/CampaignAssistantBrief";
import type {
  AllowedDomainView,
  AutomationOnboardingData,
  ConfirmedPixelView,
  ObjectiveBlueprintView,
  ReadyBrandAssetView,
  RecentLaunchPlanView,
  SyncedCreativeView,
} from "@/components/AutomationOnboardingControls";
import type { BudgetCanaryPlanView } from "@/components/AutomationBudgetCanaryManager";
import type { AutomationScopeCampaignView } from "@/components/AutomationScopeManager";
import type {
  BoostEligibleAssetView,
  BoostSettingsView,
} from "@/components/AutomationBoostSettings";
import type {
  ContentBoostOverrideView,
  HeldOrganicBoostPlanView,
} from "@/components/ContentCandidateBoostControls";
import {
  deriveOrganicBoostDelivery,
  formatOrganicBoostFailureDetail,
  type OrganicBoostCampaignView,
} from "@/components/MetaCampaignOverview";
import type { MetaConnectedAssetView } from "@/components/MetaConnectedAssets";
import { isSiteAdmin } from "@/lib/auth/site-admin";
import { getCreditBalanceForUser } from "@/lib/billing/credits";
import { loadContentSyncSnapshot } from "@/lib/meta/content-sync-snapshot";
import {
  drainHardCapStatusExecutionsForAccount,
  forceReactivatePausedOrganicBoostCampaigns,
} from "@/lib/meta/hard-cap-status-execute";
import { planAndDrainOrganicBoostForAccount } from "@/lib/meta/organic-boost-ensure";
import { refreshMarketingSnapshotForAccount } from "@/lib/meta/launch-marketing-ensure";
import { getPlatformCatalog } from "@/lib/platforms/catalog";
import {
  summarizeConnectedAssetGroups,
  type PlatformConnectedAssetGroup,
} from "@/lib/platforms/connected-assets";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type MetaNotice = {
  tone: "success" | "error";
  title: string;
  message: string;
};

const META_ERROR_MESSAGES: Record<string, string> = {
  cancelled: "Die Meta-Verbindung wurde abgebrochen. Es wurden keine Änderungen gespeichert.",
  provider: "Meta konnte die Autorisierung nicht abschließen. Bitte versuche es erneut.",
  configuration: "Der Meta-Connector ist noch nicht vollständig konfiguriert.",
  missing_response: "Meta hat keine vollständige Antwort zurückgegeben. Bitte starte die Verbindung erneut.",
  invalid_state: "Die Sicherheitsprüfung ist abgelaufen oder ungültig. Bitte starte die Verbindung erneut.",
  scope_validation: "Die von Meta gewährten Berechtigungen entsprechen nicht dem minimalen sicheren Zugriff. Bitte bestätige den Reconnect vollständig.",
  token_validation: "Die Meta-Verbindung konnte nicht sicher bestätigt werden. Bitte verbinde Meta erneut.",
  authorization_reset: "Die bisherige Meta-Autorisierung konnte nicht vollständig entfernt werden. Es wurden keine alten Assets übernommen. Bitte starte den Reconnect erneut.",
  no_assets: "Meta hat die Verbindung bestätigt, aber keine Facebook-Seite oder kein Werbekonto geliefert. Prüfe im Meta Business-Portfolio, dass beide dem Portfolio gehören und im Dialog ausgewählt sind, und verbinde dann erneut. Anleitung: Hilfe → Meta verbinden.",
  missing_page_targets: "Meta hat keine Facebook-Seiten-IDs aus der Dialog-Auswahl geliefert. Bitte trenne Meta vollständig und verbinde erneut mit ausdrücklicher Seitenauswahl.",
  missing_ad_account_targets: "Meta hat keine Werbekonto-IDs aus der Dialog-Auswahl geliefert. Bitte trenne Meta vollständig und verbinde erneut mit ausdrücklicher Werbekonto-Auswahl.",
  missing_instagram_targets: "Meta hat keine Instagram-IDs aus der Dialog-Auswahl geliefert. Bitte trenne Meta vollständig und verbinde erneut mit ausdrücklicher Instagram-Auswahl.",
  storage: "Die Verbindung konnte nicht sicher gespeichert werden. Es wurde keine Verbindung aktiviert.",
  extend_storage: "Die zusätzlichen Assets konnten nicht gespeichert werden. Bestehende Verbindungen bleiben unverändert.",
  extend_no_assets: "Meta hat keine neuen Assets aus der Dialog-Auswahl geliefert. Bestehende Verbindungen bleiben unverändert — bitte im Dialog die zusätzlichen Seiten/Konten auswählen.",
  extend_stale_system_user: "Meta lieferte ein Token ohne neue Ziel-IDs. Für additive Erweiterung bitte im Dialog die neuen Assets explizit wählen; bei Bedarf Meta einmal sicher neu verbinden.",
  extend_start: "Der Erweiterungs-Dialog konnte nicht gestartet werden. Bestehende Verbindungen bleiben unverändert.",
  callback: "Die Meta-Antwort konnte nicht verarbeitet werden. Bitte starte die Verbindung erneut.",
};

function firstQueryValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

const META_CALLBACK_STAGE_MESSAGES: Record<string, string> = {
  environment: "Umgebungskonfiguration",
  state_validation: "Sicherheitsstatus",
  code_exchange: "Code-Austausch",
  long_lived_token_exchange: "Token-Verlängerung",
  token_debug: "Token-Prüfung",
  identity: "Identitätsprüfung",
  scope_validation: "Berechtigungsprüfung",
  asset_discovery: "Asset-Ermittlung",
  token_encryption: "Token-Verschlüsselung",
  storage: "Speichern",
  revalidation: "Aktualisierung",
};

function getMetaNotice(
  meta: string | undefined,
  errorReason: string | undefined,
  metaConnected: boolean,
  writeScopeGranted: boolean,
  missingScopes?: string,
  unexpectedScopes?: string,
  callbackStage?: string,
  diagnostics?: string,
  instagramMissing = false,
): MetaNotice | null {
  if (meta === "connected" && metaConnected && instagramMissing) {
    return {
      tone: "success",
      title: "Meta wurde verbunden – ohne Instagram-Profil.",
      message:
        "Facebook-Seite und Werbekonto sind verbunden, Meta hat aber kein Instagram-Profil mitgeliefert. Damit Instagram genutzt werden kann, muss das Instagram-Profil in der Meta Business Suite mit der Facebook-Seite verknüpft sein (Einstellungen → Konten → Instagram-Konten). Danach über „Assets erweitern“ das Profil auswählen. Anleitung: Hilfe → Meta verbinden.",
    };
  }

  if (meta === "connected") {
    return {
      tone: "success",
      title: "Meta wurde erfolgreich verbunden.",
      message: metaConnected
        ? writeScopeGranted
          ? "Der minimale Meta-Schreibscope wurde bestätigt. Ausführung bleibt bis zu Kunden-Policy, EUR-Caps, Readiness-Gates und ausdrücklichem ALLOW fail-closed."
          : "Der Connector ist verbunden, aber der minimale Schreibscope fehlt. Bitte führe den sicheren Reconnect aus."
        : "Die Meta-Berechtigungen wurden bestätigt. Die verbundenen Kontodaten werden gerade aktualisiert.",
    };
  }

  if (meta === "extended") {
    return {
      tone: "success",
      title: "Meta-Assets wurden erweitert.",
      message:
        "Neue Seiten oder Konten wurden additiv hinzugefügt. Bereits verbundene Assets und der Kampagnenstand bleiben erhalten. Bitte einmal Abruf starten.",
    };
  }

  if (meta === "error" || errorReason) {
    let message =
      META_ERROR_MESSAGES[errorReason ?? ""] ??
      "Die Verbindung wurde nicht abgeschlossen. Bitte starte den Vorgang erneut.";

    if (errorReason === "scope_validation") {
      const parts: string[] = [];
      if (missingScopes) {
        parts.push(`Es fehlen: ${missingScopes}`);
      }
      if (unexpectedScopes) {
        parts.push(`Unerlaubt/zusätzlich: ${unexpectedScopes}`);
      }
      if (parts.length) {
        message = `${message} ${parts.join(". ")}. Erlaubt sind nur: ads_read, ads_management, instagram_basic, pages_read_engagement, pages_show_list.`;
      }
    }

    if (errorReason === "callback" && callbackStage) {
      const stageLabel =
        META_CALLBACK_STAGE_MESSAGES[callbackStage] ?? callbackStage;
      message = `${message} Schritt: ${stageLabel}.`;
    }

    const safeDiagnostics = diagnostics
      ?.replace(/[^A-Za-z0-9_.:,;=/-]/g, "")
      .slice(0, 900);
    if (safeDiagnostics) {
      message = `${message} Diagnose für den Support: ${safeDiagnostics}`;
    }

    return {
      tone: "error",
      title: "Meta konnte nicht verbunden werden.",
      message,
    };
  }

  return null;
}

function toFiniteNumber(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatMoney(value: number | null, currency: string) {
  if (value === null) {
    return "—";
  }

  return new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatInteger(value: number | null) {
  if (value === null) {
    return "—";
  }

  return new Intl.NumberFormat("de-DE", {
    maximumFractionDigits: 0,
  }).format(value);
}

function stripAssetLabelPrefix(label: string): string {
  return label.replace(/^(Facebook|Instagram|Werbekonto):\s*/u, "").trim();
}

function connectedAssetGroupsFromMetaViews(
  views: readonly MetaConnectedAssetView[],
): PlatformConnectedAssetGroup[] {
  const groups: Array<{
    assetType: MetaConnectedAssetView["assetType"];
    label: string;
    pluralLabel: string;
  }> = [
    { assetType: "ad_account", label: "Werbekonto", pluralLabel: "Werbekonten" },
    { assetType: "facebook_page", label: "Facebook-Seite", pluralLabel: "Facebook-Seiten" },
    {
      assetType: "instagram_account",
      label: "Instagram-Profil",
      pluralLabel: "Instagram-Profile",
    },
  ];
  return groups
    .map((group) => ({
      label: group.label,
      pluralLabel: group.pluralLabel,
      items: views
        .filter((view) => view.assetType === group.assetType)
        .map((view) => ({
          id: view.id,
          name: stripAssetLabelPrefix(view.label) || view.label,
          badge: view.selectedForAds ? "Ads" : undefined,
        })),
    }))
    .filter((group) => group.items.length > 0);
}

function formatPercent(value: number | null) {
  if (value === null) {
    return "—";
  }

  return `${new Intl.NumberFormat("de-DE", {
    maximumFractionDigits: 2,
  }).format(value)} %`;
}

function normalizeKillSwitchMode(
  value: unknown,
): NonNullable<KillSwitchView>["mode"] {
  return value === "ALLOW" ||
    value === "FREEZE_WRITES" ||
    value === "PAUSE_MANAGED"
    ? value
    : "FREEZE_WRITES";
}

function sumAvailableMetric(
  rows: readonly Record<string, unknown>[],
  key: string,
) {
  let hasValue = false;
  let total = 0;

  for (const row of rows) {
    const value = toFiniteNumber(row[key]);

    if (value !== null) {
      hasValue = true;
      total += value;
    }
  }

  return hasValue ? total : null;
}

const platformVisuals = {
  meta: {
    accentClass: "bg-blue-50 text-blue-600",
    icon: Megaphone,
  },
  openai_ads: {
    accentClass: "bg-emerald-50 text-emerald-700",
    icon: MessageSquareText,
  },
  google: {
    accentClass: "bg-emerald-50 text-emerald-600",
    icon: Search,
  },
  tiktok: {
    accentClass: "bg-slate-100 text-slate-800",
    icon: Play,
  },
  pinterest: {
    accentClass: "bg-red-50 text-red-600",
    icon: Pin,
  },
};

export type CustomerDashboardSearchParams = {
  meta?: string | string[];
  meta_error?: string | string[];
  meta_missing_scopes?: string | string[];
  meta_unexpected_scopes?: string | string[];
  meta_callback_stage?: string | string[];
  meta_diag?: string | string[];
  assetId?: string | string[];
};

export type LoadCustomerDashboardOptions = {
  /**
   * Run Meta bootstrap / Beitrag-Push ensure / hard-cap drain on load.
   * Prefer false for UI paint; schedule true via next/server `after()` so
   * Suspense never hangs on Meta Graph work.
   */
  sideEffects?: boolean;
  /**
   * Run Beitrag-Push plan+drain (+ Freigabe-Heal). Prefer scheduling via
   * `after()` on Beiträge/Übersicht so the page body stays responsive.
   */
  organicBoostEnsure?: boolean;
};

async function loadCustomerDashboardImpl(
  user: User,
  searchParams: CustomerDashboardSearchParams = {},
  options: LoadCustomerDashboardOptions = {},
) {
  const runSideEffects = options.sideEffects !== false;
  const runOrganicBoostEnsure =
    options.organicBoostEnsure ?? runSideEffects;
  const renderedAt = new Date();
  const supabase = await createClient();
  const isAdmin = await isSiteAdmin(user.id);

  let creditBalance: Awaited<ReturnType<typeof getCreditBalanceForUser>> = null;
  try {
    creditBalance = await getCreditBalanceForUser(user.id);
  } catch (error) {
    console.error("dashboard_credit_balance_failed", {
      message: error instanceof Error ? error.message : "unknown",
    });
  }

  const { data: connectedAccounts, error: connectedAccountsError } = await supabase
    .from("platform_accounts")
    .select(
      "id, platform, account_name, connected_at, revoked_at, meta_scopes, sync_status, sync_error_code, last_sync_started_at, last_synced_at, next_sync_at, baseline_completed_at, last_sync_seen_count, last_sync_new_count, marketing_currency, marketing_meta_ad_account_id, marketing_sync_status, marketing_sync_error_code, marketing_sync_id, marketing_last_success_at, marketing_campaign_count, marketing_ad_set_count, marketing_ad_count, marketing_creative_count, marketing_insight_count, marketing_recommendation_count, marketing_insights_since, marketing_insights_until, marketing_spend_total, marketing_spend_today, marketing_insight_spend_rows, instagram_account_ids",
    )
    .eq("user_id", user.id)
    .is("revoked_at", null);
  const platformAccountReadFailed = Boolean(connectedAccountsError);

  const platforms = getPlatformCatalog().map((platform) => {
    const platformAccounts =
      connectedAccounts?.filter(
        (item) => item.platform === platform.id && !item.revoked_at,
      ) ?? [];
    const account = connectedAccounts?.find(
      (item) => item.platform === platform.id && !item.revoked_at,
    );

    const isMeta = platform.id === "meta";
    const isOpenAIAds = platform.id === "openai_ads";
    const metaWriteScopeGranted =
      isMeta &&
      Array.isArray(account?.meta_scopes) &&
      account.meta_scopes.includes("ads_management");

    return {
      id: platform.id,
      name: platform.name,
      description: platform.description,
      status: platformAccountReadFailed && (isMeta || isOpenAIAds)
        ? "Verbindungsstatus vorübergehend nicht verfügbar"
        : account
          ? isOpenAIAds
            ? `${platformAccounts.length} Werbekonto${platformAccounts.length === 1 ? "" : "en"} verbunden`
            : isMeta
            ? "Verbunden"
            : account.account_name
              ? `Verbunden: ${account.account_name}`
              : "Verbunden"
          : platform.configured
            ? "Bereit zur Verbindung"
            : "API-Zugang noch nicht hinterlegt",
      connected: Boolean(account),
      badge:
        isMeta && platform.configured
          ? platformAccountReadFailed
            ? "Lesestatus prüfen"
            : metaWriteScopeGranted
              ? "Minimaler Schreibscope bestätigt"
              : "Reconnect für Autonomie"
          : isOpenAIAds && platform.configured
            ? "Advertiser API live"
          : undefined,
      helperText: isOpenAIAds
        ? "In zwei Schritten verbinden: Key im OpenAI Ads Manager erstellen, in Adbot einfügen und das erkannte Werbekonto direkt bestätigen lassen."
        : isMeta
        ? platformAccountReadFailed
          ? "Die vorhandene Verbindung konnte nicht gelesen werden und bleibt unverändert. Bitte keinen Reconnect starten."
          : metaWriteScopeGranted
            ? "Liest Werbedaten und erlaubt ausschließlich policy-gedeckte Budget-, Status- und Active-Launch-Schritte. Keine Messaging- oder Beitrags-Publishing-Rechte."
            : "Liest Kampagnen, Insights sowie Seiten- und Instagram-Beiträge. Wähle im Meta-Dialog das Business-Portfolio, die Facebook-Seite, das Werbekonto und das Instagram-Konto jeweils ausdrücklich aus. Schreibvorgänge bleiben bis zum expliziten Scope-Reconnect blockiert."
        : undefined,
      actionHref:
        isMeta && platform.configured && !account && !platformAccountReadFailed
          ? "/api/connectors/meta/start"
          : isOpenAIAds && platform.configured && !account && !platformAccountReadFailed
            ? "/dashboard/chatgpt-ads"
          : undefined,
      actionLabel:
        isMeta && platform.configured && !account && !platformAccountReadFailed
          ? "Meta verbinden"
          : isOpenAIAds && platform.configured && !account && !platformAccountReadFailed
            ? "ChatGPT Ads verbinden"
          : undefined,
      manageHref:
        isOpenAIAds && account && !platformAccountReadFailed
          ? "/dashboard/chatgpt-ads"
          : undefined,
      manageLabel: isOpenAIAds ? "Konten verwalten" : undefined,
      showMetaConnectionActions:
        isMeta && platform.configured && Boolean(account) && !platformAccountReadFailed,
      ...platformVisuals[platform.id],
    };
  });

  const hasConnectedPlatform = platforms.some((platform) => platform.connected);
  const metaAccount = connectedAccounts?.find(
    (account) => account.platform === "meta" && !account.revoked_at,
  );
  const metaConnected = Boolean(metaAccount?.connected_at);
  const writeScopeGranted =
    Array.isArray(metaAccount?.meta_scopes) &&
    metaAccount.meta_scopes.includes("ads_management");
  // Dashboard load: plan+drain once, then cooldown so LiveRefresh polls do not
  // re-enter Meta WRITE every 15s (lease fights + endless "Aktualisiert…").
  // Subpages pass sideEffects: false so nav is not blocked by Meta ensure work.
  // Beiträge passes organicBoostEnsure: true so Vollautomatik trotzdem läuft.
  if (metaConnected && metaAccount && writeScopeGranted) {
    if (runOrganicBoostEnsure) {
      try {
        const ensured = await planAndDrainOrganicBoostForAccount({
          userId: user.id,
          platformAccountId: metaAccount.id,
          ownerPrefix: "organic-boost-dashboard",
          maxRuns: 4,
          skipIfRecentMs: 60_000,
        });
        const drain = ensured.drain;
        if (
          !ensured.skippedRecent &&
          (ensured.planner?.lastError ||
        (ensured.planner?.plansCreated ?? 0) > 0 ||
            drain?.lastError ||
            (drain?.runs ?? 0) > 0 ||
            (drain?.duePlans ?? 0) > 0 ||
            ensured.allowHealed ||
            (ensured.pausedRecovered ?? 0) > 0)
      ) {
          console.error("organic_boost_dashboard_ensure", {
            platformAccountId: metaAccount.id,
            plannerStatus: ensured.planner?.status ?? null,
            plansCreated: ensured.planner?.plansCreated ?? 0,
            plansExisting: ensured.planner?.plansExisting ?? 0,
            plannerError: ensured.planner?.lastError ?? null,
            duePlans: drain?.duePlans ?? 0,
            runs: drain?.runs ?? 0,
            succeeded: drain?.succeeded ?? 0,
            failed: drain?.failed ?? 0,
            lastOutcome: drain?.lastOutcome ?? null,
            lastError: drain?.lastError ?? null,
            prepareDetail: drain?.prepareDetail ?? null,
            preflightOkCount: drain?.preflightOkCount ?? null,
            killSwitchMode: drain?.killSwitchMode ?? null,
            divertedToOtherAccount: drain?.divertedToOtherAccount ?? false,
            allowHealed: ensured.allowHealed ?? false,
            pausedRecovered: ensured.pausedRecovered ?? 0,
          });
        }
      } catch (error) {
        console.error("organic_boost_dashboard_ensure_exception", {
          platformAccountId: metaAccount.id,
          message: error instanceof Error ? error.message : "unknown",
        });
      }
    }

    if (runSideEffects) {
      // Clear sticky lease banners from a prior parallel Abruf/Drain.
      const stickyLease =
        metaAccount.marketing_sync_error_code === "marketing_operation_locked" ||
        metaAccount.marketing_sync_error_code ===
          "marketing_operation_lease_failed";
      if (stickyLease && metaAccount.marketing_sync_status === "success") {
        try {
          await createAdminClient()
            .from("platform_accounts")
            .update({
              marketing_sync_error_code: null,
              updated_at: new Date().toISOString(),
            })
            .eq("id", metaAccount.id)
            .eq("user_id", user.id);
          metaAccount.marketing_sync_error_code = null;
        } catch {
          // Non-fatal display cleanup.
        }
      }

      // After Werbekonto-Auswahl (or sole-account connect): Kampagnenabruf is
      // independent of Beitragsabruf. Bootstrap once when selection exists but
      // no successful marketing snapshot yet.
      const selectedAdForBootstrap =
        typeof metaAccount.marketing_meta_ad_account_id === "string"
          ? metaAccount.marketing_meta_ad_account_id.trim()
          : "";
      const marketingBootstrapNeeded =
        selectedAdForBootstrap.length > 0 &&
        !metaAccount.marketing_last_success_at &&
        metaAccount.marketing_sync_status !== "syncing" &&
        (metaAccount.marketing_sync_status === "idle" ||
          metaAccount.marketing_sync_error_code ===
            "ad_account_selection_required" ||
          (metaAccount.marketing_sync_status === "error" &&
            !metaAccount.marketing_sync_error_code));
      if (marketingBootstrapNeeded) {
        try {
          await createAdminClient()
            .from("platform_accounts")
            .update({
              marketing_sync_status: "syncing",
              marketing_sync_error_code: null,
              marketing_last_sync_started_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq("id", metaAccount.id)
            .eq("user_id", user.id);
          const marketingSync = await refreshMarketingSnapshotForAccount({
            userId: user.id,
            platformAccountId: metaAccount.id,
            ownerPrefix: "dashboard-marketing-bootstrap",
          });
          if (marketingSync.ok) {
            metaAccount.marketing_sync_status = "success";
            metaAccount.marketing_sync_error_code = null;
            metaAccount.marketing_sync_id = marketingSync.syncId;
            metaAccount.marketing_last_success_at = new Date().toISOString();
          } else {
            metaAccount.marketing_sync_status = "error";
            metaAccount.marketing_sync_error_code = marketingSync.error;
            await createAdminClient()
              .from("platform_accounts")
              .update({
                marketing_sync_status: "error",
                marketing_sync_error_code: marketingSync.error,
                updated_at: new Date().toISOString(),
              })
              .eq("id", metaAccount.id)
              .eq("user_id", user.id);
          }
        } catch (error) {
          console.error("dashboard_marketing_bootstrap_failed", {
            platformAccountId: metaAccount.id,
            name: error instanceof Error ? error.name : "unknown",
          });
        }
      }

      try {
        const marketingSyncId =
          typeof metaAccount.marketing_sync_id === "string"
            ? metaAccount.marketing_sync_id
            : null;
        if (marketingSyncId) {
          const forceResume = await forceReactivatePausedOrganicBoostCampaigns({
            userId: user.id,
            platformAccountId: metaAccount.id,
            marketingSyncId,
          });
          if (
            forceResume.error ||
            forceResume.created > 0 ||
            forceResume.existing > 0 ||
            forceResume.candidates > 0
          ) {
            console.error("organic_boost_dashboard_force_reactivate", {
              platformAccountId: metaAccount.id,
              ...forceResume,
            });
          }
        }

        const hardCapDrain = await drainHardCapStatusExecutionsForAccount({
          userId: user.id,
          platformAccountId: metaAccount.id,
          maxRuns: 20,
        });
        if (
          hardCapDrain.lastError ||
          hardCapDrain.runs > 0 ||
          hardCapDrain.duePlans > 0
        ) {
          console.error("hard_cap_status_dashboard_drain", {
            platformAccountId: metaAccount.id,
            duePlans: hardCapDrain.duePlans,
            runs: hardCapDrain.runs,
            succeeded: hardCapDrain.succeeded,
            failed: hardCapDrain.failed,
            lastOutcome: hardCapDrain.lastOutcome,
            lastError: hardCapDrain.lastError,
            divertedToOtherAccount: hardCapDrain.divertedToOtherAccount,
          });
        }
      } catch (error) {
        console.error("hard_cap_status_dashboard_drain_exception", {
          platformAccountId: metaAccount.id,
          message: error instanceof Error ? error.message : "unknown",
        });
      }
    }
  }
  const [{ data: metaAssets }, contentSyncSnapshot] =
    metaConnected && metaAccount
      ? await Promise.all([
          supabase
            .from("meta_assets")
            .select("id, asset_type, meta_asset_id, name, username, last_synced_at")
            .eq("platform_account_id", metaAccount.id)
            .eq("user_id", user.id)
            .order("asset_type", { ascending: true }),
          loadContentSyncSnapshot({
            supabase,
            userId: user.id,
            platformAccountId: metaAccount.id,
            connector: {
              sync_status: metaAccount.sync_status,
              sync_error_code: metaAccount.sync_error_code,
              last_sync_started_at: metaAccount.last_sync_started_at,
              last_synced_at: metaAccount.last_synced_at,
              next_sync_at: metaAccount.next_sync_at,
              last_sync_seen_count: metaAccount.last_sync_seen_count,
              last_sync_new_count: metaAccount.last_sync_new_count,
              baseline_completed_at: metaAccount.baseline_completed_at,
            },
            now: renderedAt,
          }),
        ])
      : [
          { data: [] as never[] },
          null,
        ];
  const contentCandidates = contentSyncSnapshot?.candidates ?? [];
  const syncStatus = metaAccount?.sync_status ?? "idle";
  const syncErrorCode =
    typeof metaAccount?.sync_error_code === "string"
      ? metaAccount.sync_error_code
      : null;
  // assets_missing was historically stored as reconnect_required — never treat
  // that setup gap as "Meta neu verbinden" when scopes are already granted.
  const authReconnectRequired =
    syncStatus === "reconnect_required" &&
    syncErrorCode !== "assets_missing";
  const reconnectRequired = authReconnectRequired || !writeScopeGranted;

  const pageAssets = (metaAssets ?? []).filter(
    (asset) => asset.asset_type === "facebook_page",
  );
  const selectedInstagramIds = new Set(
    Array.isArray(metaAccount?.instagram_account_ids)
      ? metaAccount.instagram_account_ids.filter(
          (id): id is string => typeof id === "string" && /^\d{1,64}$/.test(id),
        )
      : [],
  );
  const instagramAssets = (metaAssets ?? []).filter(
    (asset) =>
      asset.asset_type === "instagram_account" &&
      selectedInstagramIds.has(asset.meta_asset_id),
  );
  const adAccountAssets = (metaAssets ?? []).filter(
    (asset) => asset.asset_type === "ad_account",
  );
  const contentAssetsReady =
    pageAssets.length > 0 && instagramAssets.length > 0;

  // Heal sticky false reconnect / assets_missing after OAuth when Page+IG exist.
  // Multiple ad accounts must never block content sync or force reconnect.
  if (
    metaConnected &&
    metaAccount &&
    writeScopeGranted &&
    syncErrorCode === "assets_missing" &&
    (syncStatus === "reconnect_required" || syncStatus === "error")
  ) {
    try {
      const healedStatus = contentAssetsReady
        ? metaAccount.baseline_completed_at
          ? "success"
          : "idle"
        : "error";
      const healedErrorCode = contentAssetsReady ? null : "assets_missing";
      await createAdminClient()
        .from("platform_accounts")
        .update({
          sync_status: healedStatus,
          sync_error_code: healedErrorCode,
          updated_at: new Date().toISOString(),
        })
        .eq("id", metaAccount.id)
        .eq("user_id", user.id);
      metaAccount.sync_status = healedStatus;
      metaAccount.sync_error_code = healedErrorCode;
    } catch {
      // Non-fatal display cleanup.
    }
  }

  const selectedMarketingAdAccountId = (() => {
    const raw =
      typeof metaAccount?.marketing_meta_ad_account_id === "string"
        ? metaAccount.marketing_meta_ad_account_id.trim()
        : "";
    if (!raw) return null;
    return raw.replace(/^act_/i, "");
  })();
  const connectedAssetViews: MetaConnectedAssetView[] = [
    ...pageAssets.map((asset) => ({
      id: asset.id,
      assetType: "facebook_page" as const,
      label: `Facebook: ${asset.name?.trim() || asset.meta_asset_id}`,
      removable: pageAssets.length > 1,
    })),
    ...instagramAssets.map((asset) => ({
      id: asset.id,
      assetType: "instagram_account" as const,
      label: `Instagram: ${
        asset.username
          ? `@${asset.username}`
          : asset.name?.trim() || asset.meta_asset_id
      }`,
      removable: instagramAssets.length > 1,
    })),
    ...adAccountAssets.map((asset) => {
      const assetNorm = String(asset.meta_asset_id ?? "").replace(/^act_/i, "");
      const selectedForAds =
        adAccountAssets.length === 1 ||
        (selectedMarketingAdAccountId !== null &&
          assetNorm === selectedMarketingAdAccountId);
      return {
        id: asset.id,
        assetType: "ad_account" as const,
        label: `Werbekonto: ${asset.name?.trim() || asset.meta_asset_id}`,
        removable: adAccountAssets.length > 1,
        selectedForAds,
        selectableForAds: adAccountAssets.length > 1,
      };
    }),
  ];
  const showExtraAssetHint =
    pageAssets.length > 1
    || instagramAssets.length > 1
    || adAccountAssets.length > 1;
  const needsContentAssetSetup = !contentAssetsReady;
  const adAccountPickerOptions = connectedAssetViews
    .filter((asset) => asset.assetType === "ad_account")
    .map((asset) => ({
      id: asset.id,
      label: asset.label,
      selectedForAds: Boolean(asset.selectedForAds),
    }));
  const metaNotice = getMetaNotice(
    firstQueryValue(searchParams.meta),
    firstQueryValue(searchParams.meta_error),
    metaConnected,
    writeScopeGranted,
    firstQueryValue(searchParams.meta_missing_scopes),
    firstQueryValue(searchParams.meta_unexpected_scopes),
    firstQueryValue(searchParams.meta_callback_stage),
    firstQueryValue(searchParams.meta_diag),
    Array.isArray(metaAccount?.instagram_account_ids)
      && metaAccount.instagram_account_ids.length === 0,
  );
  const [
    { data: liveCampaigns },
    { data: campaignPerformance },
    { data: dailyPerformance },
    { data: campaignRecommendations },
  ] = metaConnected && metaAccount
      ? await Promise.all([
          supabase
            .from("campaigns")
            .select(
              "id, name, objective, status, effective_status, platform_updated_time, daily_budget_minor, lifetime_budget_minor, budget_remaining_minor, start_time, stop_time",
            )
            .eq("platform_account_id", metaAccount.id)
            .eq("user_id", user.id)
            .eq("is_current", true)
            .order("platform_updated_time", { ascending: false, nullsFirst: false })
            .limit(50),
          supabase
            .from("meta_campaign_performance_30d")
            .select(
              "campaign_id, currency, spend, impressions, inline_link_clicks, leads, purchases, link_ctr, link_cpc, window_start, window_end",
            )
            .eq("platform_account_id", metaAccount.id)
            .eq("user_id", user.id),
          supabase
            .from("meta_account_performance_daily")
            .select(
              "date, currency, spend, impressions, inline_link_clicks, leads, purchases",
            )
            .eq("platform_account_id", metaAccount.id)
            .eq("user_id", user.id)
            .order("date", { ascending: false })
            .limit(30),
          supabase
            .from("campaign_recommendations")
            .select(
              "id, campaign_id, rule_key, rule_version, severity, priority, title, summary, evidence, window_start, window_end",
            )
            .eq("platform_account_id", metaAccount.id)
            .eq("user_id", user.id)
            .eq("status", "active")
            .gt("expires_at", new Date().toISOString())
            .order("priority", { ascending: false })
            .order("generated_at", { ascending: false })
            .limit(50),
        ])
      : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }];
  const [
    { data: currentPolicy },
    { data: activeBrandProfile },
    { data: latestKillSwitch },
    { data: controlAuditEvents },
    { data: customerDomains },
    { data: customerBlueprints },
    { data: readyBrandAssets },
    { data: syncedCreatives },
    { data: recentLaunchPlans },
    { data: organicBoostPlans },
    { data: recentExposureSnapshots },
    { data: automationTargets },
    { data: budgetCanaryPlans },
    { data: boostSettingsRow },
    { data: boostOverrideRows },
    { data: organicBoostLinks },
    { data: boostAssetSettingRows },
    { data: organicBoostCampaignRows },
    { data: organicBoostPlannerRow },
  ] = metaConnected && metaAccount
    ? await Promise.all([
        supabase
          .from("automation_policies")
          .select(
            "id,version,status,account_daily_hard_cap_minor,default_campaign_daily_hard_cap_minor,budget_change_limit_bps,cooldown_seconds,allow_budget_changes,allow_status_changes,allow_new_launches,customer_confirmed_at",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("is_current", true)
          .maybeSingle(),
        supabase
          .from("brand_profiles")
          .select(
            "id,version,display_name,brand_name,facebook_page_id,instagram_actor_id,guidelines,forbidden_content,generation_defaults,generated_asset_approval_mode,activated_at",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("status", "ACTIVE")
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from("kill_switch_state")
          .select("mode,reason,actor_type,created_at")
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("scope_type", "ACCOUNT")
          .order("sequence", { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from("mutation_audit_events")
          .select("event_sequence,event_type,actor_type,error_class,occurred_at")
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .order("event_sequence", { ascending: false })
          .limit(20),
        supabase
          .from("allowed_domains")
          .select(
            "id,hostname,registrable_domain,status,customer_confirmed_at",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .in("status", ["PENDING", "VERIFIED"])
          .is("revoked_at", null)
          .order("created_at", { ascending: false })
          .limit(20),
        supabase
          .from("objective_blueprints")
          .select("id,objective,name,version,status,activated_at")
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .in("status", ["DRAFT", "ACTIVE"])
          .order("version", { ascending: false })
          .limit(20),
        // `metadata` is intentionally not granted to the authenticated browser role.
        // This loader is server-only and already scopes by user + platform account,
        // so use the service client or the whole library query fails after a reload.
        createAdminClient()
          .from("brand_assets")
          .select(
            "id,original_filename,source_meta_asset_id,width,height,meta_image_hash,metadata",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("library_scope", "CUSTOMER")
          .eq("status", "READY")
          .eq("moderation_status", "APPROVED")
          .order("created_at", { ascending: false })
          .limit(50),
        supabase.rpc("list_current_meta_creatives_for_import", {
          p_platform_account_id: metaAccount.id,
        }),
        supabase
          .from("mutation_plans")
          .select(
            "id,status,created_at,payload_hash,planned_payload,source_rule_key,not_before,intended_after",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("action_type", "LAUNCH_CHAIN")
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("mutation_plans")
          .select(
            "id,status,created_at,payload_hash,planned_payload,source_rule_key,not_before",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("source_rule_key", "organic-boost")
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("daily_budget_exposure_snapshots")
          .select(
            "policy_id,source_marketing_sync_id,status,currency,completed_at",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("status", "COMPLETE")
          .order("completed_at", { ascending: false })
          .limit(20),
        supabase
          .from("automation_targets")
          .select("id,target_type,campaign_id,platform_object_id,status")
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .not("budget_owner_key", "is", null)
          .in("status", ["MANAGED", "SUSPENDED"])
          .order("created_at", { ascending: true })
          .limit(1000),
        supabase.rpc("list_meta_budget_canary_plans", {
          p_platform_account_id: metaAccount.id,
        }),
        supabase
          .from("meta_boost_settings")
          .select(
            "id,version,boost_mode,enabled,auto_boost_new_candidates,require_manual_approval,budget_mode,daily_budget_minor,lifetime_budget_minor,duration_days,budget_owner_type,objective,source_filter,default_countries,default_cta_type,default_destination_url,asset_scope,customer_confirmed_at",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("is_current", true)
          .maybeSingle(),
        supabase
          .from("meta_content_boost_overrides")
          .select(
            "content_candidate_id,mode,budget_mode,daily_budget_minor,lifetime_budget_minor,duration_days,cta_type,destination_url,clear_cta",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .limit(50),
        supabase
          .from("meta_organic_boost_links")
          .select("content_candidate_id,plan_id,object_story_id,created_at")
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("meta_boost_asset_settings")
          .select("meta_asset_id,included,daily_budget_minor,duration_days")
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .limit(100),
        supabase.rpc("list_meta_organic_boost_campaigns", {
          p_platform_account_id: metaAccount.id,
        }),
        supabase
          .from("platform_accounts")
          .select(
            "sync_usage,organic_boost_planner_status,organic_boost_planner_detail,organic_boost_planner_last_run_at",
          )
          .eq("id", metaAccount.id)
          .eq("user_id", user.id)
          .maybeSingle(),
      ])
    : [
        { data: null },
        { data: null },
        { data: null },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: null },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: [] },
        { data: null },
      ];
  const { data: campaignBriefRows } =
    metaConnected && metaAccount
      ? await supabase
          .from("campaign_briefs")
          .select(
            "id,status,objective,landing_url,landing_hostname,notes,created_at,updated_at",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .in("status", ["DRAFT", "READY"])
          .order("updated_at", { ascending: false })
          .limit(20)
      : { data: [] };
  // Additive Lead prerequisite — independent of Traffic onboarding queries.
  const { data: confirmedPixelRows } =
    metaConnected && metaAccount
      ? await supabase
          .from("meta_confirmed_pixels")
          .select(
            "id,pixel_id,label,custom_event_type,status,customer_confirmed_at,capi_via_connection,capi_probe_status,capi_probe_at,capi_probe_detail",
          )
          .eq("user_id", user.id)
          .eq("platform_account_id", metaAccount.id)
          .eq("status", "CONFIRMED")
          .is("revoked_at", null)
          .order("created_at", { ascending: false })
          .limit(20)
      : { data: [] };
  const campaignBriefViews: CampaignBriefView[] = (
    campaignBriefRows ?? []
  ).flatMap((row) => {
    const status = String(row.status ?? "");
    if (
      status !== "DRAFT" &&
      status !== "READY" &&
      status !== "CONSUMED" &&
      status !== "ARCHIVED"
    ) {
      return [];
    }
    return [
      {
        id: String(row.id),
        status,
        objective: String(row.objective ?? ""),
        landingUrl: String(row.landing_url ?? ""),
        landingHostname: String(row.landing_hostname ?? ""),
        notes: row.notes == null ? null : String(row.notes),
        createdAt: String(row.created_at ?? ""),
        updatedAt: String(row.updated_at ?? ""),
      } satisfies CampaignBriefView,
    ];
  });
  const policyView: AutomationPolicyView | null = currentPolicy
    ? {
        id: String(currentPolicy.id),
        version: toFiniteNumber(currentPolicy.version) ?? 1,
        status: String(currentPolicy.status),
        accountDailyHardCapMinor: toFiniteNumber(
          currentPolicy.account_daily_hard_cap_minor,
        ),
        campaignDailyHardCapMinor: toFiniteNumber(
          currentPolicy.default_campaign_daily_hard_cap_minor,
        ),
        budgetChangeLimitBps:
          toFiniteNumber(currentPolicy.budget_change_limit_bps) ?? 2000,
        cooldownSeconds: toFiniteNumber(currentPolicy.cooldown_seconds) ?? 43200,
        allowBudgetChanges: Boolean(currentPolicy.allow_budget_changes),
        allowStatusChanges: Boolean(currentPolicy.allow_status_changes),
        allowNewLaunches: Boolean(currentPolicy.allow_new_launches),
        customerConfirmedAt: currentPolicy.customer_confirmed_at
          ? String(currentPolicy.customer_confirmed_at)
          : null,
      }
    : null;
  const brandProfileView: BrandProfileView | null = activeBrandProfile
    ? {
        id: String(activeBrandProfile.id),
        version: toFiniteNumber(activeBrandProfile.version) ?? 1,
        displayName: String(activeBrandProfile.display_name),
        brandName: String(activeBrandProfile.brand_name),
        facebookPageId:
          typeof activeBrandProfile.facebook_page_id === "string" &&
          /^\d{1,64}$/.test(activeBrandProfile.facebook_page_id)
            ? activeBrandProfile.facebook_page_id
            : null,
        instagramActorId:
          typeof activeBrandProfile.instagram_actor_id === "string" &&
          /^\d{1,64}$/.test(activeBrandProfile.instagram_actor_id)
            ? activeBrandProfile.instagram_actor_id
            : null,
        guidelines:
          activeBrandProfile.guidelines &&
          typeof activeBrandProfile.guidelines === "object" &&
          !Array.isArray(activeBrandProfile.guidelines)
            ? (activeBrandProfile.guidelines as Record<string, unknown>)
            : {},
        forbiddenContent: Array.isArray(activeBrandProfile.forbidden_content)
          ? activeBrandProfile.forbidden_content
          : [],
        generationDefaults:
          activeBrandProfile.generation_defaults &&
          typeof activeBrandProfile.generation_defaults === "object" &&
          !Array.isArray(activeBrandProfile.generation_defaults)
            ? (activeBrandProfile.generation_defaults as Record<string, unknown>)
            : {},
        generatedAssetApprovalMode: String(
          activeBrandProfile.generated_asset_approval_mode,
        ),
        activatedAt: activeBrandProfile.activated_at
          ? String(activeBrandProfile.activated_at)
          : null,
      }
    : null;
  const launchFacebookPages = pageAssets.map((asset) => ({
    id: String(asset.meta_asset_id),
    label: asset.name?.trim() || String(asset.meta_asset_id),
  }));
  const launchInstagramAccounts = instagramAssets.map((asset) => ({
    id: String(asset.meta_asset_id),
    label: asset.username
      ? `@${asset.username}`
      : asset.name?.trim() || String(asset.meta_asset_id),
  }));
  const killSwitchView: KillSwitchView = latestKillSwitch
    ? {
        mode: normalizeKillSwitchMode(latestKillSwitch.mode),
        reason: String(latestKillSwitch.reason),
        actorType: String(latestKillSwitch.actor_type),
        createdAt: String(latestKillSwitch.created_at),
      }
    : null;
  const boostEligibleAssets: BoostEligibleAssetView[] = [
    ...pageAssets.map((asset) => ({
      id: String(asset.id),
      assetType: "facebook_page" as const,
      label: `Facebook: ${asset.name?.trim() || asset.meta_asset_id}`,
    })),
    ...instagramAssets.map((asset) => ({
      id: String(asset.id),
      assetType: "instagram_account" as const,
      label: `Instagram: ${
        asset.username
          ? `@${asset.username}`
          : asset.name?.trim() || asset.meta_asset_id
      }`,
    })),
  ];
  const syncUsage =
    organicBoostPlannerRow?.sync_usage &&
    typeof organicBoostPlannerRow.sync_usage === "object"
      ? (organicBoostPlannerRow.sync_usage as Record<string, unknown>)
      : null;
  const organicFromUsage =
    syncUsage?.organic_boost && typeof syncUsage.organic_boost === "object"
      ? (syncUsage.organic_boost as Record<string, unknown>)
      : null;
  const organicFromColumns =
    organicBoostPlannerRow?.organic_boost_planner_detail &&
    typeof organicBoostPlannerRow.organic_boost_planner_detail === "object"
      ? (organicBoostPlannerRow.organic_boost_planner_detail as Record<
          string,
          unknown
        >)
      : null;
  const organicPlannerStatus =
    typeof organicBoostPlannerRow?.organic_boost_planner_status === "string"
      ? organicBoostPlannerRow.organic_boost_planner_status
      : typeof organicFromUsage?.status === "string"
        ? organicFromUsage.status
        : typeof organicFromColumns?.status === "string"
          ? organicFromColumns.status
          : null;
  const organicPlannerLastErrorRaw =
    organicFromColumns?.last_error ?? organicFromUsage?.last_error ?? null;
  const organicPlannerLastError =
    typeof organicPlannerLastErrorRaw === "string"
      ? organicPlannerLastErrorRaw
      : organicPlannerLastErrorRaw == null
        ? null
        : String(organicPlannerLastErrorRaw);
  const boostSettingsView: BoostSettingsView | null = boostSettingsRow
    ? {
        id: String(boostSettingsRow.id),
        version: toFiniteNumber(boostSettingsRow.version) ?? 1,
        boostMode:
          boostSettingsRow.boost_mode === "AUTO"
            ? "AUTO"
            : boostSettingsRow.boost_mode === "REVIEW"
              ? "REVIEW"
              : boostSettingsRow.enabled
                ? Boolean(boostSettingsRow.require_manual_approval)
                  ? "REVIEW"
                  : "AUTO"
                : "OFF",
        enabled: Boolean(boostSettingsRow.enabled),
        autoBoostNewCandidates: Boolean(boostSettingsRow.auto_boost_new_candidates),
        requireManualApproval: Boolean(boostSettingsRow.require_manual_approval),
        budgetMode:
          boostSettingsRow.budget_mode === "LIFETIME" ? "LIFETIME" : "DAILY",
        dailyBudgetMinor: toFiniteNumber(boostSettingsRow.daily_budget_minor),
        lifetimeBudgetMinor: toFiniteNumber(boostSettingsRow.lifetime_budget_minor),
        durationDays: toFiniteNumber(boostSettingsRow.duration_days) ?? 3,
        budgetOwnerType:
          boostSettingsRow.budget_owner_type === "CAMPAIGN" ? "CAMPAIGN" : "AD_SET",
        objective: String(boostSettingsRow.objective ?? "OUTCOME_ENGAGEMENT"),
        sourceFilter:
          boostSettingsRow.source_filter === "instagram"
            ? "instagram"
            : boostSettingsRow.source_filter === "both"
              ? "both"
              : "facebook",
        defaultCountries: Array.isArray(boostSettingsRow.default_countries)
          ? boostSettingsRow.default_countries.map(String)
          : ["DE"],
        defaultCtaType: boostSettingsRow.default_cta_type
          ? String(boostSettingsRow.default_cta_type)
          : null,
        defaultDestinationUrl: boostSettingsRow.default_destination_url
          ? String(boostSettingsRow.default_destination_url)
          : null,
        assetScope:
          boostSettingsRow.asset_scope === "SELECTED" ? "SELECTED" : "ALL",
        assetSettings: (boostAssetSettingRows ?? []).map((row) => ({
          metaAssetId: String(row.meta_asset_id),
          included: Boolean(row.included),
          dailyBudgetMinor: toFiniteNumber(row.daily_budget_minor),
          durationDays: toFiniteNumber(row.duration_days),
        })),
        customerConfirmedAt: boostSettingsRow.customer_confirmed_at
          ? String(boostSettingsRow.customer_confirmed_at)
          : null,
      }
    : null;
  const organicBoostCampaignViewsFromRpc: OrganicBoostCampaignView[] = (
    (organicBoostCampaignRows ?? []) as Record<string, unknown>[]
  ).flatMap((row) => {
    const planId = String(row.plan_id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(planId)) return [];
    const planStatus = String(row.plan_status ?? "UNKNOWN");
    const status = row.status ? String(row.status) : null;
    const effectiveStatus = row.effective_status
      ? String(row.effective_status)
      : null;
    const hasRemoteCampaignBinding = row.has_remote_campaign_binding === true;
    const anyStepRemoteApplied = row.any_step_remote_applied === true;
    const anyStepDispatchStarted = row.any_step_dispatch_started === true;
    const startTime = row.start_time ? String(row.start_time) : null;
    const endTime = row.end_time ? String(row.end_time) : null;
    const delivery = deriveOrganicBoostDelivery({
      planStatus,
      status,
      effectiveStatus,
      endTime,
      hasRemoteCampaignBinding,
      anyStepRemoteApplied,
      anyStepDispatchStarted,
    });
    const failureDetail = formatOrganicBoostFailureDetail({
      planErrorClass: row.plan_error_class
        ? String(row.plan_error_class)
        : null,
      planBlockedReason: row.plan_blocked_reason
        ? String(row.plan_blocked_reason)
        : null,
      failedStepKey: row.failed_step_key
        ? String(row.failed_step_key)
        : null,
      failedStepErrorCode: row.failed_step_error_code
        ? String(row.failed_step_error_code)
        : null,
      failedStepErrorDetail: row.failed_step_error_detail
        ? String(row.failed_step_error_detail)
        : null,
      writesAllowed: killSwitchView?.mode === "ALLOW",
    });
    return [
      {
        planId,
        planStatus,
        campaignId: row.campaign_id ? String(row.campaign_id) : null,
        campaignName: String(row.campaign_name ?? "Beitrag-Push"),
        status,
        effectiveStatus,
        deliveryState: delivery.deliveryState,
        deliveryLabel: delivery.deliveryLabel,
        failureDetail:
          delivery.deliveryState === "failed" ||
          delivery.deliveryState === "starting" ||
          delivery.deliveryState === "queued" ||
          delivery.deliveryState === "waiting_meta"
            ? failureDetail
            : null,
        budgetMode: row.budget_mode === "LIFETIME" ? "LIFETIME" : "DAILY",
        dailyBudgetMinor: toFiniteNumber(row.daily_budget_minor),
        lifetimeBudgetMinor: toFiniteNumber(row.lifetime_budget_minor),
        budgetRemainingMinor: toFiniteNumber(row.budget_remaining_minor),
        durationDays: toFiniteNumber(row.duration_days),
        startTime,
        endTime,
        spend: toFiniteNumber(row.spend),
        impressions: toFiniteNumber(row.impressions),
        postEngagements: toFiniteNumber(row.post_engagements),
        currency: String(
          row.currency ?? metaAccount?.marketing_currency ?? "EUR",
        ),
        createdAt: String(row.created_at ?? new Date().toISOString()),
      } satisfies OrganicBoostCampaignView,
    ];
  });
  const organicBoostPlanRows = [
    ...((organicBoostPlans ?? []) as Record<string, unknown>[]),
    ...((recentLaunchPlans ?? []) as Record<string, unknown>[]).filter(
      (plan) => {
        const payload =
          plan.planned_payload && typeof plan.planned_payload === "object"
            ? (plan.planned_payload as Record<string, unknown>)
            : {};
        return (
          plan.source_rule_key === "organic-boost" ||
          payload.launch_kind === "ORGANIC_BOOST"
        );
      },
    ),
  ];
  const organicBoostPlanById = new Map<string, Record<string, unknown>>();
  for (const plan of organicBoostPlanRows) {
    const id = String(plan.id ?? "");
    if (id && !organicBoostPlanById.has(id)) {
      organicBoostPlanById.set(id, plan);
    }
  }
  const organicBoostCampaignViewsFallback: OrganicBoostCampaignView[] = (
    organicBoostLinks ?? []
  ).flatMap((link) => {
    const plan = organicBoostPlanById.get(String(link.plan_id));
    if (!plan) return [];
    const payload =
      plan.planned_payload && typeof plan.planned_payload === "object"
        ? (plan.planned_payload as Record<string, unknown>)
        : {};
    if (
      payload.launch_kind !== "ORGANIC_BOOST" &&
      plan.source_rule_key !== "organic-boost"
    ) {
      return [];
    }
    const planStatus = String(plan.status ?? "UNKNOWN");
    const endTime =
      typeof payload.end_time === "string" ? payload.end_time : null;
    const delivery = deriveOrganicBoostDelivery({
      planStatus,
      status: null,
      effectiveStatus: null,
      endTime,
      hasRemoteCampaignBinding: false,
      anyStepRemoteApplied: false,
      anyStepDispatchStarted: false,
    });
    const failureDetail = formatOrganicBoostFailureDetail({
      planErrorClass: plan.error_class ? String(plan.error_class) : null,
      planBlockedReason: plan.blocked_reason
        ? String(plan.blocked_reason)
        : null,
      writesAllowed: killSwitchView?.mode === "ALLOW",
    });
    const campaignName =
      typeof payload.campaign === "object" &&
      payload.campaign !== null &&
      typeof (payload.campaign as Record<string, unknown>).name === "string"
        ? String((payload.campaign as Record<string, unknown>).name)
        : "Beitrag-Push";
    return [
      {
        planId: String(plan.id),
        planStatus,
        campaignId: null,
        campaignName,
        status: null,
        effectiveStatus: null,
        deliveryState: delivery.deliveryState,
        deliveryLabel: delivery.deliveryLabel,
        failureDetail:
          delivery.deliveryState === "failed" ||
          delivery.deliveryState === "starting" ||
          delivery.deliveryState === "queued" ||
          delivery.deliveryState === "waiting_meta"
            ? failureDetail
            : null,
        budgetMode: payload.budget_mode === "LIFETIME" ? "LIFETIME" : "DAILY",
        dailyBudgetMinor: toFiniteNumber(payload.daily_budget_minor),
        lifetimeBudgetMinor: toFiniteNumber(payload.lifetime_budget_minor),
        budgetRemainingMinor: null,
        durationDays: toFiniteNumber(payload.duration_days),
        startTime: payload.start_time ? String(payload.start_time) : null,
        endTime: payload.end_time ? String(payload.end_time) : null,
        spend: null,
        impressions: null,
        postEngagements: null,
        currency: metaAccount?.marketing_currency ?? "EUR",
        createdAt: String(
          link.created_at ?? plan.created_at ?? new Date().toISOString(),
        ),
      } satisfies OrganicBoostCampaignView,
    ];
  });
  const organicBoostCampaignViews: OrganicBoostCampaignView[] =
    organicBoostCampaignViewsFromRpc.length > 0
      ? organicBoostCampaignViewsFromRpc
      : organicBoostCampaignViewsFallback;
  const boostOverrideByCandidate = new Map<string, ContentBoostOverrideView>(
    (boostOverrideRows ?? []).map((row) => [
      String(row.content_candidate_id),
      {
        mode:
          row.mode === "SKIP" || row.mode === "BOOST" ? row.mode : "INHERIT",
        budgetMode:
          row.budget_mode === "DAILY" || row.budget_mode === "LIFETIME"
            ? row.budget_mode
            : null,
        dailyBudgetMinor: toFiniteNumber(row.daily_budget_minor),
        lifetimeBudgetMinor: toFiniteNumber(row.lifetime_budget_minor),
        durationDays: toFiniteNumber(row.duration_days),
        ctaType: row.cta_type ? String(row.cta_type) : null,
        destinationUrl: row.destination_url ? String(row.destination_url) : null,
        clearCta: Boolean(row.clear_cta),
      },
    ]),
  );
  const organicBoostPlanByCandidate = new Map<string, HeldOrganicBoostPlanView>();
  for (const link of organicBoostLinks ?? []) {
    const plan = organicBoostPlanById.get(String(link.plan_id));
    if (!plan) continue;
    const payload =
      plan.planned_payload && typeof plan.planned_payload === "object"
        ? (plan.planned_payload as Record<string, unknown>)
        : {};
    if (
      payload.launch_kind !== "ORGANIC_BOOST" &&
      plan.source_rule_key !== "organic-boost"
    ) {
      continue;
    }
    organicBoostPlanByCandidate.set(String(link.content_candidate_id), {
      planId: String(plan.id),
      payloadHash: String(plan.payload_hash ?? ""),
      objectStoryId: String(link.object_story_id),
      budgetMode: payload.budget_mode === "LIFETIME" ? "LIFETIME" : "DAILY",
      dailyBudgetMinor:
        payload.daily_budget_minor === null || payload.daily_budget_minor === undefined
          ? null
          : String(payload.daily_budget_minor),
      lifetimeBudgetMinor:
        payload.lifetime_budget_minor === null
        || payload.lifetime_budget_minor === undefined
          ? null
          : String(payload.lifetime_budget_minor),
      durationDays: toFiniteNumber(payload.duration_days) ?? 1,
      destinationUrl:
        payload.destination_url === null || payload.destination_url === undefined
          ? null
          : String(payload.destination_url),
      status: String(plan.status ?? "PENDING"),
      notBefore:
        typeof plan.not_before === "string" ? plan.not_before : null,
    });
  }
  const eligiblePendingBoostCandidates = contentCandidates.filter(
    (candidate) => {
      if (organicBoostPlanByCandidate.has(candidate.id)) {
        return false;
      }
      const override = boostOverrideByCandidate.get(candidate.id);
      if (override?.mode === "SKIP") {
        return false;
      }
      if (!boostSettingsView) {
        return true;
      }
      const source = candidate.source;
      if (
        boostSettingsView.sourceFilter !== "both" &&
        source !== boostSettingsView.sourceFilter
      ) {
        return false;
      }
      if (boostSettingsView.assetScope === "SELECTED") {
        const assetId = candidate.metaAssetId ?? "";
        const included = boostSettingsView.assetSettings.some(
          (asset) => asset.metaAssetId === assetId && asset.included,
        );
        if (!included) {
          return false;
        }
      }
      return true;
    },
  );
  const shouldAutoPlanOrganicBoost = Boolean(
    writeScopeGranted &&
      boostSettingsView?.boostMode === "AUTO" &&
      boostSettingsView.autoBoostNewCandidates &&
      killSwitchView?.mode === "ALLOW" &&
      policyView?.status === "ACTIVE" &&
      policyView.allowNewLaunches &&
      policyView.allowStatusChanges &&
      eligiblePendingBoostCandidates.length > 0,
  );
  const pendingBoostCandidateCount = eligiblePendingBoostCandidates.length;
  const automationAuditViews: AutomationAuditView[] = (
    controlAuditEvents ?? []
  ).map((event) => ({
    sequence: toFiniteNumber(event.event_sequence) ?? 0,
    eventType: String(event.event_type),
    actorType: String(event.actor_type),
    errorClass: event.error_class ? String(event.error_class) : null,
    occurredAt: String(event.occurred_at),
  }));
  const domainViews: AllowedDomainView[] = (customerDomains ?? []).flatMap(
    (domain) => {
      const status = String(domain.status);
      if (status !== "PENDING" && status !== "VERIFIED") return [];
      return [
        {
          id: String(domain.id),
          hostname: String(domain.hostname),
          registrableDomain: String(domain.registrable_domain),
          status,
          customerConfirmedAt: domain.customer_confirmed_at
            ? String(domain.customer_confirmed_at)
            : null,
        },
      ];
    },
  );
  const pixelViews: ConfirmedPixelView[] = (confirmedPixelRows ?? []).flatMap(
    (pixel) => {
      if (String(pixel.status) !== "CONFIRMED") return [];
      const pixelId = String(pixel.pixel_id ?? "");
      if (!/^\d{5,25}$/.test(pixelId)) return [];
      const probeStatus = String(pixel.capi_probe_status ?? "untested");
      return [
        {
          id: String(pixel.id),
          pixelId,
          label: String(pixel.label ?? ""),
          customEventType: String(pixel.custom_event_type ?? "LEAD"),
          status: "CONFIRMED" as const,
          customerConfirmedAt: pixel.customer_confirmed_at
            ? String(pixel.customer_confirmed_at)
            : null,
          capiViaConnection: pixel.capi_via_connection === true,
          capiProbeStatus:
            probeStatus === "ok" ||
            probeStatus === "denied" ||
            probeStatus === "error"
              ? probeStatus
              : "untested",
          capiProbeAt: pixel.capi_probe_at ? String(pixel.capi_probe_at) : null,
          capiProbeDetail: pixel.capi_probe_detail
            ? String(pixel.capi_probe_detail)
            : null,
        },
      ];
    },
  );
  const blueprintViews: ObjectiveBlueprintView[] = (
    customerBlueprints ?? []
  ).flatMap((blueprint) => {
    const status = String(blueprint.status);
    if (status !== "DRAFT" && status !== "ACTIVE" && status !== "RETIRED") {
      return [];
    }
    return [
      {
        id: String(blueprint.id),
        objective: String(blueprint.objective),
        name: String(blueprint.name),
        version: toFiniteNumber(blueprint.version) ?? 1,
        status,
        activatedAt: blueprint.activated_at
          ? String(blueprint.activated_at)
          : null,
      },
    ];
  });
  const brandAssetViews: ReadyBrandAssetView[] = (readyBrandAssets ?? []).map(
    (asset) => {
      const metadata =
        asset.metadata &&
        typeof asset.metadata === "object" &&
        !Array.isArray(asset.metadata)
          ? (asset.metadata as Record<string, unknown>)
          : {};
      const parentRaw = metadata.parent_asset_id;
      const formatRaw =
        typeof metadata.meta_format_key === "string"
          ? metadata.meta_format_key
          : typeof metadata.role === "string"
            ? metadata.role
            : null;
      return {
        id: String(asset.id),
        originalFilename: String(asset.original_filename),
        sourceMetaAssetId: asset.source_meta_asset_id
          ? String(asset.source_meta_asset_id)
          : null,
        width: toFiniteNumber(asset.width),
        height: toFiniteNumber(asset.height),
        metaImageHashPresent:
          typeof asset.meta_image_hash === "string" &&
          asset.meta_image_hash.length > 0,
        parentAssetId:
          typeof parentRaw === "string" && parentRaw.trim()
            ? parentRaw.trim()
            : null,
        metaFormatKey:
          typeof formatRaw === "string" && formatRaw.trim()
            ? formatRaw.trim()
            : null,
      };
    },
  );
  const syncedCreativeViews: SyncedCreativeView[] = (syncedCreatives ?? []).map(
    (creative: {
      creative_id: unknown;
      creative_name: unknown;
      has_importable_image: unknown;
    }) => ({
      id: String(creative.creative_id),
      name:
        typeof creative.creative_name === "string" && creative.creative_name.trim()
          ? creative.creative_name
          : "Meta-Creative",
      hasImportableImage: creative.has_importable_image === true,
    }),
  );
  const recentLaunchPlanViews: RecentLaunchPlanView[] = (
    recentLaunchPlans ?? []
  ).map((plan) => {
    const payload =
      plan.planned_payload &&
      typeof plan.planned_payload === "object" &&
      !Array.isArray(plan.planned_payload)
        ? (plan.planned_payload as Record<string, unknown>)
        : {};
    const nestedName = (key: string): string | null => {
      const value = payload[key];
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const name = (value as Record<string, unknown>).name;
      return typeof name === "string" && name.trim() ? name : null;
    };
    const timestamp = (key: string): string | null => {
      const value = payload[key];
      return typeof value === "string" && Number.isFinite(Date.parse(value))
        ? new Date(value).toISOString()
        : null;
    };
    const hasDailyBudget =
      typeof payload.daily_budget_minor === "number" ||
      typeof payload.daily_budget_minor === "string";
    const budgetType =
      payload.budget_type === "LIFETIME"
        ? "LIFETIME"
        : payload.budget_type === "DAILY" ||
            (payload.budget_type === undefined && hasDailyBudget)
          ? "DAILY"
          : null;
    const brandAssetIds = Array.isArray(payload.brand_asset_ids)
      ? payload.brand_asset_ids.filter(
          (assetId): assetId is string =>
            typeof assetId === "string" && /^[0-9a-f-]{36}$/i.test(assetId),
        )
      : [];
    const creative =
      payload.creative &&
      typeof payload.creative === "object" &&
      !Array.isArray(payload.creative)
        ? (payload.creative as Record<string, unknown>)
        : null;
    const objectStory =
      creative?.object_story_spec &&
      typeof creative.object_story_spec === "object" &&
      !Array.isArray(creative.object_story_spec)
        ? (creative.object_story_spec as Record<string, unknown>)
        : null;
    const linkData =
      objectStory?.link_data &&
      typeof objectStory.link_data === "object" &&
      !Array.isArray(objectStory.link_data)
        ? (objectStory.link_data as Record<string, unknown>)
        : null;
    const copyField = (key: string): string | null => {
      const value = linkData?.[key];
      return typeof value === "string" && value.trim() ? value : null;
    };
    const assetFeedSpec =
      creative?.asset_feed_spec &&
      typeof creative.asset_feed_spec === "object" &&
      !Array.isArray(creative.asset_feed_spec)
        ? (creative.asset_feed_spec as Record<string, unknown>)
        : null;
    const copyVariants = (key: string): string[] => {
      const values = assetFeedSpec?.[key];
      if (!Array.isArray(values)) return [];
      const unique = new Set<string>();
      for (const value of values) {
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const text = (value as Record<string, unknown>).text;
        if (typeof text === "string" && text.trim()) unique.add(text.trim());
      }
      return [...unique];
    };
    const primaryText = copyField("message");
    const headline = copyField("name");
    const description = copyField("description");
    const primaryTexts = copyVariants("bodies");
    const headlines = copyVariants("titles");
    const descriptions = copyVariants("descriptions");

    return {
      id: String(plan.id),
      status: String(plan.status),
      createdAt: String(plan.created_at),
      notBefore:
        typeof plan.not_before === "string" ? plan.not_before : null,
      payloadHash:
        typeof plan.payload_hash === "string" &&
        /^[0-9a-f]{64}$/.test(plan.payload_hash)
          ? plan.payload_hash
          : null,
      objective:
        typeof payload.objective === "string" ? payload.objective : null,
      customEventType: (() => {
        const adSet = payload.ad_set;
        if (!adSet || typeof adSet !== "object" || Array.isArray(adSet)) return null;
        const promoted = (adSet as Record<string, unknown>).promoted_object;
        if (!promoted || typeof promoted !== "object" || Array.isArray(promoted)) return null;
        const event = (promoted as Record<string, unknown>).custom_event_type;
        return typeof event === "string" && event.trim() ? event.trim() : null;
      })(),
      destinationUrl:
        typeof payload.destination_url === "string"
          ? payload.destination_url
          : null,
      targetStatus:
        payload.target_status === "ACTIVE" ||
        (plan.intended_after &&
          typeof plan.intended_after === "object" &&
          !Array.isArray(plan.intended_after) &&
          (plan.intended_after as Record<string, unknown>).status === "ACTIVE")
          ? "ACTIVE"
          : null,
      budgetType,
      budgetOwnerType:
        payload.budget_owner_type === "CAMPAIGN" ||
        payload.budget_owner_type === "AD_SET"
          ? payload.budget_owner_type
          : null,
      dailyBudgetMinor: hasDailyBudget
        ? String(payload.daily_budget_minor)
        : null,
      lifetimeBudgetMinor:
        typeof payload.lifetime_budget_minor === "number" ||
        typeof payload.lifetime_budget_minor === "string"
          ? String(payload.lifetime_budget_minor)
          : null,
      startTime: timestamp("start_time"),
      endTime: timestamp("end_time"),
      campaignName: nestedName("campaign"),
      adSetName: nestedName("ad_set"),
      creativeName: nestedName("creative"),
      adName: nestedName("ad"),
      brandAssetIds,
      primaryText,
      headline,
      description,
      primaryTexts: primaryTexts.length > 0 ? primaryTexts : primaryText ? [primaryText] : [],
      headlines: headlines.length > 0 ? headlines : headline ? [headline] : [],
      descriptions:
        descriptions.length > 0
          ? descriptions
          : description
            ? [description]
            : [],
    };
  });
  const currentMarketingSyncAt = Date.parse(
    String(metaAccount?.marketing_last_success_at ?? ""),
  );
  const snapshotReady = (recentExposureSnapshots ?? []).some((snapshot) => {
    const completedAt = Date.parse(String(snapshot.completed_at ?? ""));
    return (
      String(snapshot.policy_id) === String(currentPolicy?.id ?? "") &&
      String(snapshot.source_marketing_sync_id) ===
        String(metaAccount?.marketing_sync_id ?? "") &&
      snapshot.status === "COMPLETE" &&
      snapshot.currency === "EUR" &&
      Number.isFinite(completedAt) &&
      Number.isFinite(currentMarketingSyncAt) &&
      completedAt >= currentMarketingSyncAt
    );
  });
  const onboardingData: AutomationOnboardingData = {
    domains: domainViews,
    pixels: pixelViews,
    blueprints: blueprintViews,
    brandAssets: brandAssetViews,
    syncedCreatives: syncedCreativeViews,
    recentLaunchPlans: recentLaunchPlanViews,
    snapshotReady,
  };
  const marketingCurrency = metaAccount?.marketing_currency ?? "EUR";
  const performanceRows = (campaignPerformance ?? []) as Record<string, unknown>[];
  const dailyRows = ((dailyPerformance ?? []) as Record<string, unknown>[]).reverse();
  const campaignPerformanceById = new Map(
    performanceRows.map((row) => [String(row.campaign_id), row]),
  );
  const campaignRows = (liveCampaigns ?? [])
    .map((campaign) => {
      const performance = campaignPerformanceById.get(campaign.id);

      return {
        id: campaign.id,
        name: campaign.name,
        objective: campaign.objective,
        status: campaign.status,
        effectiveStatus: campaign.effective_status,
        dailyBudgetMinor: toFiniteNumber(campaign.daily_budget_minor),
        lifetimeBudgetMinor: toFiniteNumber(campaign.lifetime_budget_minor),
        budgetRemainingMinor: toFiniteNumber(campaign.budget_remaining_minor),
        startTime: campaign.start_time ? String(campaign.start_time) : null,
        stopTime: campaign.stop_time ? String(campaign.stop_time) : null,
        spend: toFiniteNumber(performance?.spend),
        impressions: toFiniteNumber(performance?.impressions),
        linkClicks: toFiniteNumber(performance?.inline_link_clicks),
        linkCtr: toFiniteNumber(performance?.link_ctr),
        linkCpc: toFiniteNumber(performance?.link_cpc),
        leads: toFiniteNumber(performance?.leads),
        purchases: toFiniteNumber(performance?.purchases),
        currency: String(performance?.currency ?? marketingCurrency),
      };
    })
    .sort((left, right) => (right.spend ?? -1) - (left.spend ?? -1));
  const organicBoostCampaignViewsFromLive = campaignRows
    .filter(
      (campaign) =>
        typeof campaign.name === "string" &&
        campaign.name.startsWith("Organic Boost"),
    )
    .map((campaign) => {
      // Live marketing rows are campaign-only Meta sync — never treat raw
      // campaign ACTIVE as delivery. Prefer RPC/list rows that carry the
      // delivery overlay; this fallback stays honest.
      const rawEffective = campaign.effectiveStatus
        ? String(campaign.effectiveStatus)
        : campaign.status
          ? String(campaign.status)
          : null;
      const effectiveStatus =
        (rawEffective ?? "").toUpperCase() === "ACTIVE"
          ? "DELIVERY_UNVERIFIED"
          : rawEffective;
      const delivery = deriveOrganicBoostDelivery({
        planStatus: "SUCCEEDED",
        status: campaign.status ? String(campaign.status) : null,
        effectiveStatus,
        endTime: campaign.stopTime,
        hasRemoteCampaignBinding: true,
        anyStepRemoteApplied: true,
        anyStepDispatchStarted: true,
      });
      return {
        planId: String(campaign.id),
        planStatus: "SYNCED",
        campaignId: String(campaign.id),
        campaignName: String(campaign.name),
        status: campaign.status ? String(campaign.status) : null,
        effectiveStatus,
        deliveryState: delivery.deliveryState,
        deliveryLabel: delivery.deliveryLabel,
        failureDetail: null,
        budgetMode: campaign.lifetimeBudgetMinor != null ? "LIFETIME" : "DAILY",
        dailyBudgetMinor: campaign.dailyBudgetMinor,
        lifetimeBudgetMinor: campaign.lifetimeBudgetMinor,
        budgetRemainingMinor: campaign.budgetRemainingMinor,
        durationDays: null,
        startTime: campaign.startTime,
        endTime: campaign.stopTime,
        spend: campaign.spend,
        impressions: campaign.impressions,
        postEngagements: null,
        currency: campaign.currency,
        createdAt: new Date().toISOString(),
      } satisfies OrganicBoostCampaignView;
    });
  const organicBoostCampaignViewsResolved: OrganicBoostCampaignView[] = (
    organicBoostCampaignViews.length > 0
      ? organicBoostCampaignViews
      : organicBoostCampaignViewsFromLive
  ).map((campaign) => {
    // Prefer Ampel RPC metrics; if still empty, fill from the same Abruf
    // rollup used by the campaign table / dashboard totals.
    if (
      (campaign.spend != null && campaign.spend > 0) ||
      (campaign.impressions != null && campaign.impressions > 0)
    ) {
      return campaign;
    }

    const live =
      (campaign.campaignId
        ? campaignRows.find((row) => row.id === campaign.campaignId)
        : undefined) ??
      campaignRows.find((row) => row.name === campaign.campaignName);

    if (!live) {
      return campaign;
    }

    return {
      ...campaign,
      spend: live.spend ?? campaign.spend,
      impressions: live.impressions ?? campaign.impressions,
      currency: live.currency || campaign.currency,
    };
  });
  const budgetOwnersByCampaign = new Map<
    string,
    AutomationScopeCampaignView["budgetOwners"]
  >();
  for (const row of (automationTargets ?? []) as Record<string, unknown>[]) {
    const campaignId = String(row.campaign_id ?? "");
    const targetType = row.target_type === "AD_SET" ? "AD_SET" : "CAMPAIGN";
    const status = row.status === "MANAGED" ? "MANAGED" : "SUSPENDED";
    const remoteObjectId = String(row.platform_object_id ?? "");
    const remoteSuffix = remoteObjectId ? remoteObjectId.slice(-6) : "unbekannt";
    const owners = budgetOwnersByCampaign.get(campaignId) ?? [];
    owners.push({
      id: String(row.id),
      label:
        targetType === "CAMPAIGN"
          ? "Kampagnenbudget"
          : `Anzeigengruppenbudget · …${remoteSuffix}`,
      targetType,
      status,
    });
    budgetOwnersByCampaign.set(campaignId, owners);
  }
  const automationScopeView: AutomationScopeCampaignView[] = campaignRows.map(
    (campaign) => ({
      id: String(campaign.id),
      name: String(campaign.name),
      objective: campaign.objective ? String(campaign.objective) : null,
      effectiveStatus: String(campaign.effectiveStatus ?? campaign.status ?? "UNKNOWN"),
      budgetOwners: budgetOwnersByCampaign.get(String(campaign.id)) ?? [],
    }),
  );
  const budgetCanaryViews: BudgetCanaryPlanView[] = (
    (budgetCanaryPlans ?? []) as Record<string, unknown>[]
  ).flatMap((row) => {
    const planId = String(row.plan_id ?? "");
    const targetType = row.target_type;
    const currentBudgetMinor = String(row.current_budget_minor ?? "");
    const intendedBudgetMinor = String(row.intended_budget_minor ?? "");
    const direction = row.direction;
    const changeBps = toFiniteNumber(row.change_bps);
    const payloadHash = String(row.payload_hash ?? "").toLowerCase();
    const status = String(row.status ?? "");

    if (
      !/^[0-9a-f-]{36}$/i.test(planId) ||
      (targetType !== "CAMPAIGN" && targetType !== "AD_SET") ||
      !/^[1-9][0-9]*$/.test(currentBudgetMinor) ||
      !/^[1-9][0-9]*$/.test(intendedBudgetMinor) ||
      (direction !== "INCREASE" &&
        direction !== "DECREASE" &&
        direction !== "UNCHANGED") ||
      changeBps === null ||
      !Number.isSafeInteger(changeBps) ||
      changeBps < 0 ||
      !/^[0-9a-f]{64}$/.test(payloadHash) ||
      status !== "PENDING"
    ) {
      return [];
    }

    return [
      {
        planId,
        campaignName: String(row.campaign_name ?? "Meta-Kampagne"),
        budgetOwnerLabel: String(row.budget_owner_label ?? "Budgetowner"),
        targetType,
        currentBudgetMinor,
        intendedBudgetMinor,
        direction,
        changeBps,
        payloadHash,
        reason: row.source_rule_key ? String(row.source_rule_key) : null,
        createdAt: String(row.created_at ?? ""),
        expiresAt: row.expires_at ? String(row.expires_at) : null,
        expired: row.is_expired === true,
        freshSync: row.fresh_sync === true,
        approvedAt: row.approved_at ? String(row.approved_at) : null,
        status,
      },
    ];
  });
  const managedBudgetOwnerCount = automationScopeView.reduce(
    (sum, campaign) =>
      sum + campaign.budgetOwners.filter((owner) => owner.status === "MANAGED").length,
    0,
  );
  const canPrepareBudgetCanary = Boolean(
    writeScopeGranted &&
      marketingCurrency === "EUR" &&
      metaAccount?.marketing_sync_status === "success" &&
      Boolean(metaAccount?.marketing_sync_id) &&
      managedBudgetOwnerCount === 1 &&
      policyView?.status === "ACTIVE" &&
      policyView.allowBudgetChanges &&
      !policyView.allowStatusChanges &&
      !policyView.allowNewLaunches &&
      killSwitchView?.mode === "FREEZE_WRITES" &&
      budgetCanaryViews.length === 0,
  );
  const canConfirmBudgetCanary = Boolean(
    writeScopeGranted &&
      marketingCurrency === "EUR" &&
      managedBudgetOwnerCount === 1 &&
      policyView?.status === "ACTIVE" &&
      policyView.allowBudgetChanges &&
      !policyView.allowStatusChanges &&
      !policyView.allowNewLaunches &&
      killSwitchView?.mode === "ALLOW" &&
      budgetCanaryViews.some(
        (plan) => !plan.approvedAt && !plan.expired && plan.freshSync,
      ),
  );
  const campaignNameById = new Map(
    campaignRows.map((campaign) => [campaign.id, campaign.name]),
  );
  const recommendationRows = ((campaignRecommendations ?? []) as Record<string, unknown>[])
    .map((row) => {
      const rawEvidence = row.evidence;
      const evidence =
        rawEvidence && typeof rawEvidence === "object" && !Array.isArray(rawEvidence)
          ? (rawEvidence as Record<string, unknown>)
          : {};
      const campaignId = String(row.campaign_id ?? "");
      const evidenceCampaignName =
        typeof evidence.campaign_name === "string" ? evidence.campaign_name : null;

      return {
        id: String(row.id),
        campaignName:
          campaignNameById.get(campaignId) ?? evidenceCampaignName ?? "Meta-Kampagne",
        ruleKey: String(row.rule_key),
        ruleVersion: toFiniteNumber(row.rule_version) ?? 1,
        severity: String(row.severity),
        priority: toFiniteNumber(row.priority) ?? 1,
        title: String(row.title),
        summary: String(row.summary),
        evidence,
        windowStart: String(row.window_start),
        windowEnd: String(row.window_end),
      };
    });
  const dailySpendTotal = sumAvailableMetric(dailyRows, "spend");
  const accountSpendTotal = toFiniteNumber(metaAccount?.marketing_spend_total);
  // Account-level Meta rollup wins when daily ad-grain rows under-report (common
  // right after Beitrag-Push goes live).
  const totalSpend =
    accountSpendTotal != null &&
    accountSpendTotal > 0 &&
    (dailySpendTotal == null || accountSpendTotal > dailySpendTotal)
      ? accountSpendTotal
      : dailySpendTotal;
  const totalImpressions = sumAvailableMetric(dailyRows, "impressions");
  const totalLinkClicks = sumAvailableMetric(dailyRows, "inline_link_clicks");
  const totalLeads = sumAvailableMetric(dailyRows, "leads");
  const totalPurchases = sumAvailableMetric(dailyRows, "purchases");
  const totalResults = totalLeads ?? totalPurchases;
  const resultLabel = totalLeads !== null ? "Generierte Leads" : "Erkannte Käufe";
  const costPerResult =
    totalSpend !== null && totalResults !== null && totalResults > 0
      ? totalSpend / totalResults
      : null;
  const linkCtr =
    totalLinkClicks !== null && totalImpressions !== null && totalImpressions > 0
      ? (totalLinkClicks * 100) / totalImpressions
      : null;
  const marketingMetrics = [
    {
      label: "Werbeausgaben",
      value: formatMoney(totalSpend, marketingCurrency),
      icon: WalletCards,
      color: "bg-blue-50 text-blue-600",
    },
    {
      label: resultLabel,
      value: formatInteger(totalResults),
      icon: Users,
      color: "bg-violet-50 text-violet-600",
    },
    {
      label: "Kosten pro Ergebnis",
      value: formatMoney(costPerResult, marketingCurrency),
      icon: CircleDollarSign,
      color: "bg-emerald-50 text-emerald-600",
    },
    {
      label: "Link-Klickrate",
      value: formatPercent(linkCtr),
      icon: MousePointerClick,
      color: "bg-amber-50 text-amber-600",
    },
  ];
  const chartPoints = dailyRows.map((row) => ({
    date: String(row.date),
    spend: toFiniteNumber(row.spend) ?? 0,
  }));

  const openaiConnectedAccounts =
    connectedAccounts?.filter(
      (account) => account.platform === "openai_ads" && !account.revoked_at,
    ) ?? [];
  const openaiAssetGroups: PlatformConnectedAssetGroup[] =
    openaiConnectedAccounts.length > 0
      ? [
          {
            label: "Werbekonto",
            pluralLabel: "Werbekonten",
            items: openaiConnectedAccounts.map((account) => ({
              id: account.id,
              name: account.account_name?.trim() || "ChatGPT Ads",
            })),
          },
        ]
      : [];
  const metaAssetGroups = connectedAssetGroupsFromMetaViews(connectedAssetViews);
  const platformsWithAssets = platforms.map((platform) => {
    const connectedAssets =
      platform.id === "meta"
        ? metaAssetGroups
        : platform.id === "openai_ads"
          ? openaiAssetGroups
          : [];
    const assetSummary = summarizeConnectedAssetGroups(connectedAssets);
    return {
      ...platform,
      connectedAssets,
      status:
        platform.id === "meta" && platform.connected && assetSummary
          ? `Verbunden · ${assetSummary}`
          : platform.status,
    };
  });

  return {
    isAdmin,
    creditBalance,
    platforms: platformsWithAssets,
    hasConnectedPlatform,
    platformAccountReadFailed,
    metaAccount: metaAccount ?? null,
    metaConnected,
    writeScopeGranted,
    reconnectRequired,
    connectedAssetViews,
    showExtraAssetHint,
    needsContentAssetSetup,
    adAccountPickerOptions,
    metaNotice,
    contentSyncSnapshot,
    campaignBriefViews,
    policyView,
    brandProfileView,
    launchFacebookPages,
    launchInstagramAccounts,
    killSwitchView,
    boostEligibleAssets,
    organicPlannerStatus,
    organicPlannerLastError,
    boostSettingsView,
    boostOverrideByCandidate,
    organicBoostPlanByCandidate,
    eligiblePendingBoostCandidates,
    shouldAutoPlanOrganicBoost,
    pendingBoostCandidateCount,
    automationAuditViews,
    domainViews,
    blueprintViews,
    brandAssetViews,
    onboardingData,
    marketingCurrency,
    campaignRows,
    organicBoostCampaignViewsResolved,
    automationScopeView,
    budgetCanaryViews,
    canPrepareBudgetCanary,
    canConfirmBudgetCanary,
    recommendationRows,
    marketingMetrics,
    chartPoints,
  };
}

export type CustomerDashboardData = Awaited<
  ReturnType<typeof loadCustomerDashboardImpl>
>;

export async function loadCustomerDashboard(
  user: User,
  searchParams: CustomerDashboardSearchParams = {},
  options: LoadCustomerDashboardOptions = {},
): Promise<CustomerDashboardData> {
  return loadCustomerDashboardImpl(user, searchParams, options);
}
