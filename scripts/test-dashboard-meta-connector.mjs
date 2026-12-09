import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDirectory = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = join(scriptsDirectory, "..");

const dashboardSource = await readFile(
  join(projectRoot, "src/app/dashboard/page.tsx"),
  "utf8",
);
const loaderSource = await readFile(
  join(projectRoot, "src/lib/dashboard/load-customer-dashboard.ts"),
  "utf8",
);
const navigationSource = await readFile(
  join(projectRoot, "src/lib/dashboard/navigation.ts"),
  "utf8",
);
const kampagnenSource = await readFile(
  join(projectRoot, "src/app/dashboard/kampagnen/page.tsx"),
  "utf8",
);
const beitraegeSource = await readFile(
  join(projectRoot, "src/app/dashboard/beitraege/page.tsx"),
  "utf8",
);
const shellSource = await readFile(
  join(projectRoot, "src/components/DashboardShell.tsx"),
  "utf8",
);
const dashboardLayoutSource = await readFile(
  join(projectRoot, "src/app/dashboard/layout.tsx"),
  "utf8",
);
const contentSyncPanelSource = await readFile(
  join(projectRoot, "src/components/MetaContentSyncPanel.tsx"),
  "utf8",
);
const contentSyncSnapshotSource = await readFile(
  join(projectRoot, "src/lib/meta/content-sync-snapshot.ts"),
  "utf8",
);
const cardSource = await readFile(
  join(projectRoot, "src/components/PlatformStatusCard.tsx"),
  "utf8",
);
const connectedAssetsSource = await readFile(
  join(projectRoot, "src/lib/platforms/connected-assets.ts"),
  "utf8",
);
const syncButtonSource = await readFile(
  join(projectRoot, "src/components/MetaSyncButton.tsx"),
  "utf8",
);
const candidatePreviewSource = await readFile(
  join(projectRoot, "src/components/ContentCandidatePreview.tsx"),
  "utf8",
);
const campaignOverviewSource = await readFile(
  join(projectRoot, "src/components/MetaCampaignOverview.tsx"),
  "utf8",
);
const marketingMigrationSource = await readFile(
  join(
    projectRoot,
    "supabase/migrations/20260729090000_meta_marketing_readonly_sync.sql",
  ),
  "utf8",
);
const dashboardReadGrantMigrationSource = await readFile(
  join(
    projectRoot,
    "supabase/migrations/20260802060000_dashboard_authenticated_read_grants.sql",
  ),
  "utf8",
);
const dashboardReadGrantSql = dashboardReadGrantMigrationSource.replace(/--.*$/gm, "");
const platformAccountPrivilegeHardeningSource = await readFile(
  join(
    projectRoot,
    "supabase/migrations/20260802061000_platform_accounts_revoke_legacy_privileges.sql",
  ),
  "utf8",
);
const platformAccountPrivilegeHardeningSql =
  platformAccountPrivilegeHardeningSource.replace(/--.*$/gm, "");
const callbackSource = await readFile(
  join(projectRoot, "src/app/api/connectors/meta/callback/route.ts"),
  "utf8",
);
const manualSyncRouteSource = await readFile(
  join(projectRoot, "src/app/api/connectors/meta/sync/route.ts"),
  "utf8",
);

assert.match(loaderSource, /actionHref:[\s\S]*"\/api\/connectors\/meta\/start"/);
assert.match(loaderSource, /actionLabel:[\s\S]*"Meta verbinden"/);
assert.match(loaderSource, /"Vollständig verbunden"/);
assert.match(loaderSource, /"Berechtigung fehlt"/);
assert.doesNotMatch(loaderSource, /fail-closed|Schreibscope|Readiness-Gates|policy-gedeckt/);
assert.match(
  loaderSource,
  /veröffentlicht keine Beiträge und liest keine Nachrichten\./,
);
assert.match(dashboardSource, /export const dynamic = "force-dynamic"/);
assert.match(dashboardSource, /export const revalidate = 0/);
assert.match(loaderSource, /meta === "connected"/);
assert.match(loaderSource, /Meta wurde erfolgreich verbunden\./);
assert.match(
  loaderSource,
  /Die verbundenen Kontodaten werden gerade aktualisiert\./,
);
assert.doesNotMatch(loaderSource, /Meta-Verbindung noch nicht bestätigt\./);
assert.doesNotMatch(loaderSource, /kein aktiver Connector gefunden/);
assert.match(loaderSource, /Meta konnte nicht verbunden werden\./);
assert.match(loaderSource, /invalid_state/);
assert.match(loaderSource, /scope_validation/);
assert.match(loaderSource, /token_validation/);
assert.match(loaderSource, /no_assets/);
assert.match(loaderSource, /missing_page_targets/);
assert.match(loaderSource, /missing_instagram_targets/);
assert.match(loaderSource, /authorization_reset/);
assert.match(
  contentSyncPanelSource,
  /<form action="\/api\/connectors\/meta\/start" method="post">/,
);
assert.doesNotMatch(loaderSource, /InstagramAssetConfirm|instagramConfirmRequired/);
assert.match(
  loaderSource,
  /selectedInstagramIds\.has\(asset\.meta_asset_id\)/,
);
assert.match(loaderSource, /storage/);
assert.match(loaderSource, /meta_scopes\.includes\("ads_management"\)/);
assert.doesNotMatch(loaderSource, /business_management/);
assert.match(
  loaderSource,
  /die Facebook-Seite, das Werbekonto und das Instagram-Profil aus/,
);
assert.doesNotMatch(
  loaderSource,
  /access_token_encrypted|token_iv|token_auth_tag|sync_backoff_until/,
);
assert.doesNotMatch(
  loaderSource,
  /provider_sync_status|provider_sync_error_code|provider_last_success_at|provider_campaign_count|provider_ad_group_count|provider_ad_count|provider_insight_count/,
  "The shared dashboard query must remain compatible before provider-specific migrations run",
);

assert.match(contentSyncPanelSource, /Meta Content Sync/);
assert.match(contentSyncPanelSource, /Letzter Abruf/);
assert.match(contentSyncPanelSource, /Nächster Abruf/);
assert.match(contentSyncPanelSource, /Sicherer Ausgangsbestand/);
assert.match(contentSyncPanelSource, /Wieder verbunden/);
assert.match(contentSyncPanelSource, /Der gespeicherte Ausgangsbestand bleibt erhalten/);
assert.match(loaderSource, /loadContentSyncSnapshot/);
assert.match(contentSyncPanelSource, /Verbindung erneuern/);
assert.match(contentSyncPanelSource, /Meta neu verbinden/);
assert.match(contentSyncPanelSource, /Beitragskandidaten/);
assert.match(contentSyncPanelSource, /Neu seit dem Ausgangsbestand/);
assert.match(contentSyncPanelSource, /Erkennungsrückschau/);
assert.match(contentSyncPanelSource, /erkannte-beitraege/);
assert.match(contentSyncPanelSource, /Gespeichert/);
assert.match(contentSyncSnapshotSource, /select\("id", \{ count: "exact", head: true \}\)/);
assert.match(contentSyncSnapshotSource, /storedCandidateCount: storedCandidateCount \?\? 0/);
assert.match(contentSyncSnapshotSource, /detectionHistory/);
assert.match(contentSyncSnapshotSource, /assetSyncHints/);
assert.match(contentSyncPanelSource, /Originalbeitrag ansehen/);
assert.match(contentSyncSnapshotSource, /preview_url/);
assert.match(contentSyncPanelSource, /<ContentCandidatePreview/);
assert.match(contentSyncPanelSource, /previewUrl=\{candidate\.previewUrl\}/);
assert.match(contentSyncSnapshotSource, /\.eq\("is_new", true\)/);
assert.match(contentSyncSnapshotSource, /CANDIDATE_DISPLAY_LIMIT = 8/);
assert.match(contentSyncSnapshotSource, /shouldListAsContentCandidate/);
assert.match(contentSyncPanelSource, /<MetaSyncButton/);
assert.match(contentSyncPanelSource, /shouldListAsContentCandidate/);
assert.match(loaderSource, /meta_account_performance_daily/);
assert.match(loaderSource, /meta_campaign_performance_30d/);
assert.match(loaderSource, /campaign_recommendations/);
assert.match(loaderSource, /\.eq\("status", "active"\)/);
assert.match(loaderSource, /\.gt\("expires_at", new Date\(\)\.toISOString\(\)\)/);
assert.match(kampagnenSource, /recommendations=\{recommendationRows\}/);
assert.match(dashboardSource, /Als Nächstes/);
assert.match(beitraegeSource, /writeScopeGranted/);
assert.match(contentSyncPanelSource, /Eine Meta-Berechtigung fehlt\. Bitte Meta erneut verbinden\./);
assert.match(loaderSource, /error: connectedAccountsError/);
assert.match(loaderSource, /platformAccountReadFailed/);
assert.match(dashboardSource, /Verbindungsdaten konnten nicht geladen werden\./);
assert.match(dashboardSource, /Bestehende Verbindung bleibt unverändert/);
assert.match(
  loaderSource,
  /platform\.configured && !account && !platformAccountReadFailed/,
);
assert.doesNotMatch(
  loaderSource,
  /connectedAccountsError[\s\S]{0,500}Noch keine Werbekonten verbunden/,
);

for (const table of [
  "platform_accounts",
  "meta_assets",
  "meta_content_candidates",
  "campaigns",
  "campaign_recommendations",
  "automation_policies",
  "kill_switch_state",
  "mutation_audit_events",
  "allowed_domains",
  "objective_blueprints",
  "brand_assets",
  "mutation_plans",
]) {
  assert.match(
    dashboardReadGrantSql,
    new RegExp(`on\\s+table\\s+public\\.${table}\\s+to\\s+authenticated`, "i"),
  );
}
assert.doesNotMatch(
  dashboardReadGrantSql,
  /grant\s+(?:all|insert|update|delete|truncate|references|trigger)/i,
);
assert.doesNotMatch(
  dashboardReadGrantSql,
  /grant\s+select\s+on\s+table\s+public\.platform_accounts/i,
);
assert.doesNotMatch(
  dashboardReadGrantSql,
  /access_token|refresh_token|access_token_encrypted|token_iv|token_auth_tag/i,
);
assert.match(
  platformAccountPrivilegeHardeningSql,
  /revoke\s+truncate\s*,\s*references\s*,\s*trigger\s+on\s+table\s+public\.platform_accounts\s+from\s+anon\s*,\s*authenticated\s*;/i,
);
assert.doesNotMatch(platformAccountPrivilegeHardeningSql, /grant\s+/i);

assert.match(cardSource, /const isMetaConnect = actionHref === "\/api\/connectors\/meta\/start"/);
assert.match(cardSource, /<form action=\{actionHref\} method="post">/);
assert.match(cardSource, /href=\{actionHref!\}/);
assert.match(cardSource, /prefetch=\{false\}/);
assert.match(cardSource, /Aktiv verbunden/);
assert.match(cardSource, /In Vorbereitung/);
assert.match(cardSource, /focus-visible:outline-blue-600/);

assert.match(candidatePreviewSource, /loading="lazy"/);
assert.match(candidatePreviewSource, /decoding="async"/);
assert.match(candidatePreviewSource, /referrerPolicy="no-referrer"/);
assert.match(candidatePreviewSource, /onError=\{\(\) => setFailedUrl\(previewUrl\)\}/);
assert.match(candidatePreviewSource, /Keine Vorschau verfügbar/);
assert.match(candidatePreviewSource, /aspect-\[16\/9\]/);
assert.doesNotMatch(candidatePreviewSource, /dangerouslySetInnerHTML/);

assert.match(kampagnenSource, /MetaAdAccountPicker/);
assert.match(kampagnenSource, /MetaAdAccountPicker|adAccountPickerOptions/);
assert.match(campaignOverviewSource, /MetaAdAccountPicker/);
assert.match(campaignOverviewSource, /adAccounts/);
assert.match(campaignOverviewSource, /Erfolgskontrolle/);
assert.match(campaignOverviewSource, /Ranking, Umschichtung und feste Schwellen/);
assert.match(campaignOverviewSource, /Nur Analyse/);
assert.match(campaignOverviewSource, /ad_account_selection_required/);
assert.match(campaignOverviewSource, /ruleKey === "active_without_delivery_3d"/);
assert.match(campaignOverviewSource, /ruleKey === "cost_per_result_up_30pct"/);
assert.match(campaignOverviewSource, /ruleKey === "spend_without_results_14d"/);
assert.match(campaignOverviewSource, /ruleKey === "low_link_ctr_7d"/);
assert.doesNotMatch(
  campaignOverviewSource,
  /<button|<form|onClick=|fetch\(|method:\s*["'](?:POST|PATCH|PUT|DELETE)/,
);

for (const rule of [
  "active_without_delivery_3d",
  "cost_per_result_up_30pct",
  "spend_without_results_14d",
  "low_link_ctr_7d",
]) {
  assert.match(marketingMigrationSource, new RegExp(`'${rule}'`));
}
assert.match(
  marketingMigrationSource,
  /revoke all on function public\.rebuild_meta_campaign_recommendations\([\s\S]*from public, anon, authenticated/,
);
assert.match(
  marketingMigrationSource,
  /grant execute on function public\.rebuild_meta_campaign_recommendations\([\s\S]*to service_role/,
);
assert.doesNotMatch(marketingMigrationSource, /ads_management|POST\s+https?:\/\//);

assert.match(contentSyncPanelSource, /needsContentAssetSetup/);
assert.match(contentSyncPanelSource, /Facebook-Seite und ein verknüpftes/);
assert.doesNotMatch(contentSyncPanelSource, /genau ein Werbekonto/);
assert.match(loaderSource, /marketing_meta_ad_account_id/);
assert.match(beitraegeSource, /needsContentAssetSetup/);
assert.match(loaderSource, /selectableForAds/);

const selectAdAccountRouteSource = await readFile(
  join(projectRoot, "src/app/api/connectors/meta/assets/select-ad-account/route.ts"),
  "utf8",
);
assert.match(selectAdAccountRouteSource, /select_meta_ad_account/);
assert.match(selectAdAccountRouteSource, /marketing_meta_ad_account_id/);
assert.match(selectAdAccountRouteSource, /refreshMarketingSnapshotForAccount/);
assert.match(selectAdAccountRouteSource, /marketing_sync_status: "syncing"/);
assert.match(callbackSource, /refreshMarketingSnapshotForAccount/);
assert.match(syncButtonSource, /"use client"/);
assert.match(syncButtonSource, /method: "POST"/);
assert.match(syncButtonSource, /\/api\/connectors\/meta\/sync/);
assert.match(syncButtonSource, /MANUAL_COOLDOWN_SECONDS = 60/);
assert.match(syncButtonSource, /Beiträge werden abgerufen/);
assert.match(syncButtonSource, /Erneut in \$\{remainingSeconds\} s/);
assert.match(syncButtonSource, /router\.refresh\(\)/);
assert.doesNotMatch(
  syncButtonSource,
  /access_token|pageAccessToken|appSecret|service_role/,
);

assert.match(manualSyncRouteSource, /supabase\.auth\.getUser\(\)/);
assert.match(manualSyncRouteSource, /\.eq\("user_id", user\.id\)/);
assert.match(manualSyncRouteSource, /mode: "manual"/);
assert.match(manualSyncRouteSource, /"Retry-After"/);
assert.match(manualSyncRouteSource, /private, no-store/);
assert.doesNotMatch(
  manualSyncRouteSource,
  /access_token_encrypted|token_iv|token_auth_tag|sync_usage/,
);

assert.match(callbackSource, /revalidatePath\("\/dashboard", "page"\)/);
assert.match(
  callbackSource,
  /dashboardRedirect\(isExtend \? "extended" : "connected"\)/,
);
assert.doesNotMatch(callbackSource, /instagram-onboarding/);
assert.match(
  callbackSource,
  /getGranularTargetIds\(tokenDebug, "instagram_basic"\)/,
);
assert.match(callbackSource, /allowedInstagramAccountIds/);
assert.match(callbackSource, /resolveMetaSelectedPageIds/);
assert.match(callbackSource, /getMetaAdAccountGranularTargetIds/);
assert.match(callbackSource, /shouldUseMetaSystemUserDirectAssetDiscovery/);
assert.match(callbackSource, /business_integration_system_user/);
assert.doesNotMatch(callbackSource, /resolveMetaSelectedAdAccountIds|promote_pages/);
assert.match(callbackSource, /missing_page_targets/);
assert.doesNotMatch(callbackSource, /assigned_assets_invalid_parameter/);
assert.match(callbackSource, /missing_ad_account_targets/);
assert.match(callbackSource, /missing_instagram_targets/);
assert.doesNotMatch(
  callbackSource,
  /instagramConfirm|needsInstagramConfirm|InstagramAssetConfirm|candidateInstagramAccountIds/,
);
assert.doesNotMatch(
  callbackSource,
  /clientBusinessId|client_business_id|business_management/,
);
assert.match(callbackSource, /systemUserId:\s*useSystemUserDirectAssetDiscovery/);
assert.match(callbackSource, /authorizationReset:\s*oauthState\.authorizationReset/);
// First-time connect (no stored grant) must count as a fresh grant, otherwise
// the callback's stale System-User revoke reopens the Meta dialog after
// "Fertigstellen" on brand-new Adbot accounts.
const metaStartSource = await readFile(
  new URL("../src/app/api/connectors/meta/start/route.ts", import.meta.url),
  "utf8",
);
assert.match(
  metaStartSource,
  /authorizationReset\s*=\s*reset\.authorizationReset \|\| !reset\.hadStoredAuthorization/,
);
assert.match(
  callbackSource,
  /systemUserDirectAssetCandidate[\s\S]{0,200}&& !useSystemUserDirectAssetDiscovery/,
);
assert.match(callbackSource, /revokeMetaAuthorization/);
assert.match(
  callbackSource,
  /const freshState = createOAuthState\([\s\S]{0,120}true,[\s\S]{0,30}\);/,
);
assert.match(callbackSource, /!useSystemUserDirectAssetDiscovery/);
assert.match(callbackSource, /assets\.instagramAccounts/);
assert.doesNotMatch(
  callbackSource,
  /const instagramAccounts = assets\.pages\.flatMap/,
);
assert.match(callbackSource, /resolvePersistedMetaAccessToken/);
assert.match(callbackSource, /meta_callback_stage/);
assert.match(
  callbackSource,
  /dashboardRedirect\(\s*"error",\s*isExtend \? "extend_storage" : "storage",?\s*\)/,
);
assert.match(callbackSource, /fail\("invalid_state"\)/);
assert.match(callbackSource, /fail\("scope_validation",/);
assert.match(callbackSource, /fail\("token_validation"\)/);
assert.match(callbackSource, /fail\("no_assets"\)/);
// Failed connects carry non-secret diagnostics into the dashboard error.
assert.match(callbackSource, /url\.searchParams\.set\("meta_diag", diag\)/);
assert.match(callbackSource, /diag\.token = tokenDebug\.type/);
assert.match(callbackSource, /diag\.pages = assets\.pages\.length/);
assert.doesNotMatch(callbackSource, /diag\.\w+ = [^;]*accessToken/);
assert.match(callbackSource, /classifyMetaGrantedScopes\(/);
assert.match(callbackSource, /compatibleSystemUserScopes/);

assert.match(loaderSource, /const pageAssets = \(metaAssets \?\? \[\]\)\.filter/);
assert.match(loaderSource, /const adAccountAssets = \(metaAssets \?\? \[\]\)\.filter/);
assert.match(loaderSource, /pageAssets\.map\(\(asset\) =>/);
assert.match(loaderSource, /adAccountAssets\.map\(\(asset\) =>/);
assert.match(loaderSource, /instagramAssets\.map\(\(asset\) =>/);
assert.doesNotMatch(
  dashboardSource,
  /const pageAsset = metaAssets\?\.find/,
);
assert.doesNotMatch(
  dashboardSource,
  /Instagram \(Meta-Auswahl\)/,
);

assert.match(navigationSource, /href: "\/dashboard\/kampagnen"/);
assert.match(navigationSource, /href: "\/dashboard\/beitraege"/);
assert.match(navigationSource, /href: "\/dashboard\/autonomie"/);
assert.match(navigationSource, /href: "\/dashboard\/traffic-launch"/);
assert.match(navigationSource, /href: "\/dashboard\/assistent"/);
assert.doesNotMatch(navigationSource, /href: "#kampagnen"/);
assert.match(shellSource, /DashboardShell/);
assert.match(dashboardLayoutSource, /DashboardShell/);
assert.match(dashboardSource, /id="plattformen"/);
assert.match(dashboardSource, /PlatformStatusCard/);
assert.match(dashboardSource, /connectedAssets/);
assert.match(cardSource, /Verbundene Assets/);
assert.match(cardSource, /connectedAssets/);
assert.match(loaderSource, /connectedAssetGroupsFromMetaViews/);
assert.match(loaderSource, /summarizeConnectedAssetGroups/);
assert.match(loaderSource, /platformsWithAssets/);
assert.match(loaderSource, /Instagram-Profil/);
assert.match(loaderSource, /Facebook-Seite/);
assert.match(loaderSource, /Werbekonto/);
assert.match(connectedAssetsSource, /export function summarizeConnectedAssetGroups/);
assert.match(connectedAssetsSource, /pluralLabel/);
assert.match(loaderSource, /planAndDrainOrganicBoostForAccount/);
assert.match(dashboardSource, /organicBoostEnsure:\s*true/);
assert.match(beitraegeSource, /MetaContentSyncPanel/);
assert.match(beitraegeSource, /organicBoostEnsure:\s*false/);
assert.match(beitraegeSource, /organicBoostEnsure:\s*true/);
assert.match(beitraegeSource, /from "next\/server"/);
assert.match(kampagnenSource, /MetaCampaignOverview/);

const overviewSource = await readFile(
  join(projectRoot, "src/app/dashboard/page.tsx"),
  "utf8",
);
assert.match(overviewSource, /sideEffects:\s*false/);
assert.match(overviewSource, /after\(/);

console.log("Dashboard Meta connector checks passed");
