import "server-only";

import { createHash, randomUUID } from "node:crypto";
import {
  MetaCreativeImportError,
  importMetaCreativeImage,
} from "@/lib/creative-assets/meta-import";
import {
  assertValidatedImportedAsset,
  type AssetImportCommand,
  type AutomationScopeCommand,
  type BlueprintCommand,
  type BoostOverrideCommand,
  type BoostSettingsCommand,
  type BudgetCanaryApprovalCommand,
  type BudgetCanaryMaterializationCommand,
  type BrandCommand,
  type CampaignBriefArchiveCommand,
  type CampaignBriefCommand,
  type DomainCommand,
  type KillSwitchCommand,
  type LaunchApprovalCommand,
  type LaunchCommand,
  type PixelCommand,
  type PixelSignalCommand,
  type OrganicBoostApprovalCommand,
  type OrganicBoostPrepareCommand,
  type PolicyCommand,
} from "@/lib/meta/customer-control-input";
import {
  classifyLaunchBudgetCapFailure,
  isNonDeliveringMetaStatus,
  LAUNCH_BUDGET_CAP_MESSAGE,
} from "@/lib/meta/launch-policy-budget";
import { drainOrganicBoostExecutionsForAccount } from "@/lib/meta/organic-boost-execute";
import {
  describeLaunchChainDrainFailure,
  drainApprovedLaunchChainForAccount,
} from "@/lib/meta/launch-chain-execute";
import { planAndDrainOrganicBoostForAccount } from "@/lib/meta/organic-boost-ensure";
import { runOrganicBoostPlannerForAccount } from "@/lib/meta/organic-boost-runner";
import {
  claimMetaReadOperation,
  releaseMetaAccountOperation,
  type MetaOrganicBoostPlannerResult,
} from "@/lib/meta/planner";
import {
  describeCustomerLaunchParseGaps,
  enrichCustomerLaunchRpcData,
} from "@/lib/meta/launch-prepare-result";
import {
  resolveDynamicCreativeAssetIds,
  type LaunchLibraryAsset,
} from "@/lib/meta/creative-image-variants";
import { ensureLaunchMarketingReady } from "@/lib/meta/launch-marketing-ensure";
import { pushSoftMetaPixelToFunnel } from "@/lib/funnel-meta-sync";
import { pushSoftMetaPixelToFreebie } from "@/lib/freebie-meta-sync";
import {
  findMetaConversionEvent,
  metaLaunchConversionEventIssue,
  pixelEventSignal,
} from "@/lib/meta/conversion-events";
import {
  isConnectionCapiLoadError,
  listConnectionAdAccountPixels,
  listPixelsEmptyMessage,
  loadConnectionCapiCredentials,
  probeConnectionCapi,
  readConnectionPixelEventStats,
} from "@/lib/meta/connection-capi";
import type { ConnectionPixel } from "@/lib/meta/conversions-api";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type MetaCustomer = {
  userId: string;
  platformAccountId: string;
  accountName: string | null;
  currency: string | null;
  marketingSyncId: string | null;
  writeScopeGranted: boolean;
};

export class CustomerControlServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "CustomerControlServiceError";
    this.code = code;
    this.status = status;
  }
}

function serviceError(code: string, status: number, message: string): never {
  throw new CustomerControlServiceError(code, status, message);
}

export async function authenticateMetaCustomer(): Promise<MetaCustomer> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    serviceError("unauthorized", 401, "Bitte melde dich erneut an.");
  }

  const { data: account, error } = await supabase
    .from("platform_accounts")
    .select(
      "id,account_name,marketing_currency,meta_scopes,marketing_sync_id,marketing_sync_status,marketing_last_success_at",
    )
    .eq("user_id", user.id)
    .eq("platform", "meta")
    .is("revoked_at", null)
    .limit(1)
    .maybeSingle();

  if (error) {
    serviceError(
      "account_lookup_failed",
      500,
      "Das verbundene Meta-Konto konnte nicht sicher geprüft werden.",
    );
  }

  if (!account) {
    serviceError("meta_not_connected", 404, "Bitte verbinde zuerst ein Meta-Werbekonto.");
  }

  const lastSuccessAt =
    typeof account.marketing_last_success_at === "string"
      ? Date.parse(account.marketing_last_success_at)
      : Number.NaN;
  const now = Date.now();
  const marketingSyncId =
    account.marketing_sync_status === "success" &&
    typeof account.marketing_sync_id === "string" &&
    /^[0-9a-f-]{36}$/i.test(account.marketing_sync_id) &&
    Number.isFinite(lastSuccessAt) &&
    lastSuccessAt >= now - 2 * 60 * 60 * 1_000 &&
    lastSuccessAt <= now + 60 * 1_000
      ? account.marketing_sync_id
      : null;

  return {
    userId: user.id,
    platformAccountId: account.id,
    accountName: account.account_name,
    currency: account.marketing_currency,
    marketingSyncId,
    writeScopeGranted:
      Array.isArray(account.meta_scopes) && account.meta_scopes.includes("ads_management"),
  };
}

function rpcFailure(operation: string, detail?: string | null): never {
  const trimmed = detail?.trim();
  const message = `${operation} konnte nicht gespeichert werden. Bei Meta wurde nichts geändert. Bitte versuch es in ein paar Minuten noch einmal.`;
  serviceError(
    "control_command_failed",
    500,
    trimmed ? `${message} Support-Details: ${trimmed}` : message,
  );
}

function firstRpcRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) {
    const row = data[0];
    return row && typeof row === "object" && !Array.isArray(row)
      ? (row as Record<string, unknown>)
      : null;
  }

  if (data && typeof data === "object" && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }

  return null;
}

function rpcNonNegativeInt(
  value: unknown,
): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

async function tryRunOrganicBoostPlanner(input: {
  customer: MetaCustomer;
  ownerPrefix: string;
}): Promise<MetaOrganicBoostPlannerResult | null> {
  try {
    return await runOrganicBoostPlannerForAccount({
      platformAccountId: input.customer.platformAccountId,
      userId: input.customer.userId,
      ownerPrefix: input.ownerPrefix,
    });
  } catch (error) {
    return {
      status: "PLANNER_RPC_FAILED",
      plansCreated: 0,
      plansExisting: 0,
      candidatesSkipped: 0,
      candidatesFailed: 0,
      candidatesConsidered: 0,
      lastError:
        error instanceof Error
          ? error.message
          : "organic_boost_planner_exception",
    };
  }
}

async function countPendingOrganicBoostPlans(input: {
  userId: string;
  platformAccountId: string;
}): Promise<number> {
  const admin = createAdminClient();
  const { count, error } = await admin
    .from("mutation_plans")
    .select("id", { count: "exact", head: true })
    .eq("user_id", input.userId)
    .eq("platform_account_id", input.platformAccountId)
    .eq("source_rule_key", "organic-boost")
    .eq("action_type", "LAUNCH_CHAIN")
    .in("status", ["PENDING", "RETRYABLE", "CLAIMED", "EXECUTING", "RECONCILING"]);
  if (error || typeof count !== "number") {
    return 0;
  }
  return count;
}

/** Revive soft-blocked/superseded plans, then push Meta writes immediately. */
async function reviveAndDrainOrganicBoost(input: {
  customer: MetaCustomer;
  organicBoost: MetaOrganicBoostPlannerResult | null;
}): Promise<MetaOrganicBoostPlannerResult | null> {
  const admin = createAdminClient();
  try {
    await admin.rpc("rebind_meta_organic_boost_plans_to_current_policy", {
      p_user_id: input.customer.userId,
      p_platform_account_id: input.customer.platformAccountId,
    });
  } catch {
    // Function may be absent before migration; prepare/drain still helps.
  }

  try {
    await admin.rpc("revive_meta_organic_boost_superseded_plans", {
      p_user_id: input.customer.userId,
      p_platform_account_id: input.customer.platformAccountId,
    });
  } catch {
    // Function may be absent before migration; drain still helps claimable plans.
  }

  const pendingPlans = await countPendingOrganicBoostPlans({
    userId: input.customer.userId,
    platformAccountId: input.customer.platformAccountId,
  });

  let executorRuns = 0;
  let executorSucceeded = 0;
  let executorFailed = 0;
  let executorLastOutcome: string | null = null;
  let executorLastError: string | null = null;
  if (pendingPlans > 0) {
    try {
      const drain = await drainOrganicBoostExecutionsForAccount({
        userId: input.customer.userId,
        platformAccountId: input.customer.platformAccountId,
        maxRuns: Math.min(8, Math.max(1, pendingPlans)),
      });
      executorRuns = drain.runs;
      executorSucceeded = drain.succeeded;
      executorFailed = drain.failed;
      executorLastOutcome = drain.lastOutcome;
      // prepareDetail with due=0 is diagnostic, not a Meta write failure.
      executorLastError = drain.lastError;
    } catch (error) {
      executorLastError =
        error instanceof Error
          ? error.message
          : "organic_boost_drain_exception";
    }
  }

  const base = input.organicBoost ?? {
    status: pendingPlans > 0 ? "PLANNED" : "NO_ELIGIBLE_CANDIDATES",
    plansCreated: 0,
    plansExisting: pendingPlans,
    candidatesSkipped: 0,
    candidatesFailed: 0,
    candidatesConsidered: 0,
    lastError: null,
  };

  // Planner reports NO_ELIGIBLE when candidates are already linked — surface queues.
  const status =
    base.status === "NO_ELIGIBLE_CANDIDATES" && pendingPlans > 0
      ? "PLANNED"
      : base.status;

  return {
    ...base,
    status,
    plansExisting: Math.max(base.plansExisting, pendingPlans),
    pendingPlans,
    executorRuns,
    executorSucceeded,
    executorFailed,
    executorLastOutcome,
    executorLastError,
  };
}

export async function saveCustomerPolicy(
  customer: MetaCustomer,
  command: PolicyCommand,
  options: { triggerOrganicBoost?: boolean } = {},
): Promise<{
  policyId: string;
  managedBudgetOwnerCount: number;
  organicBoost: MetaOrganicBoostPlannerResult | null;
}> {
  if (command.enableAutomation && !customer.writeScopeGranted) {
    serviceError(
      "write_scope_required",
      409,
      "Bitte verbinde Meta erneut und bestätige den minimalen Schreibzugriff, bevor du die Autonomie aktivierst.",
    );
  }

  if (customer.currency !== "EUR") {
    serviceError(
      "eur_account_required",
      409,
      "Autonome Änderungen sind derzeit ausschließlich für Werbekonten in EUR freigegeben.",
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("put_meta_customer_budget_autonomy_policy", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_account_daily_hard_cap_minor: command.accountDailyHardCapMinor,
    p_default_campaign_daily_hard_cap_minor: command.campaignDailyHardCapMinor,
    p_allow_budget_changes: command.allowBudgetChanges,
    p_allow_status_changes: command.allowStatusChanges,
    p_allow_new_launches: command.allowNewLaunches,
    p_enable_automation: command.enableAutomation,
  });

  const result = firstRpcRow(data);
  const managedBudgetOwnerCount = rpcNonNegativeInt(
    result?.managed_budget_owner_count,
  );
  if (
    error ||
    !result ||
    typeof result.policy_id !== "string" ||
    managedBudgetOwnerCount === null
  ) {
    rpcFailure(
      "Deine Autonomie-Einstellung",
      error?.message ??
        (result
          ? "Unerwartete Antwort vom Policy-RPC."
          : "Leere Antwort vom Policy-RPC."),
    );
  }

  // Autonomie + Launches = Writes freigeben + Beitrag-Push anstoßen.
  // Kein zweiter Klick auf Sicherheitsschranke nötig.
  let organicBoost: MetaOrganicBoostPlannerResult | null = null;
  if (
    options.triggerOrganicBoost !== false &&
    command.enableAutomation &&
    command.allowNewLaunches &&
    command.allowStatusChanges
  ) {
    organicBoost = await tryRunOrganicBoostPlanner({
      customer,
      ownerPrefix: "organic-boost-policy",
    });
    organicBoost = await reviveAndDrainOrganicBoost({
      customer,
      organicBoost,
    });
  }

  return {
    policyId: result.policy_id as string,
    managedBudgetOwnerCount,
    organicBoost,
  };
}

export async function saveCustomerBrandProfile(
  customer: MetaCustomer,
  command: BrandCommand,
): Promise<{ brandProfileId: string }> {
  const admin = createAdminClient();
  const [
    { data: assets, error: assetError },
    { data: account, error: accountError },
  ] = await Promise.all([
    admin
      .from("meta_assets")
      .select("asset_type,meta_asset_id")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .in("asset_type", ["facebook_page", "instagram_account"])
      .order("created_at", { ascending: false }),
    admin
      .from("platform_accounts")
      .select("instagram_account_ids")
      .eq("id", customer.platformAccountId)
      .eq("user_id", customer.userId)
      .eq("platform", "meta")
      .is("revoked_at", null)
      .maybeSingle(),
  ]);

  if (assetError || accountError || !account) {
    serviceError(
      "brand_actor_lookup_failed",
      500,
      "Die verbundenen Brand-Assets konnten nicht sicher geprüft werden.",
    );
  }

  const selectedInstagramIds = new Set(
    Array.isArray(account.instagram_account_ids)
      ? account.instagram_account_ids.filter(
          (id): id is string =>
            typeof id === "string" && /^[0-9]{1,64}$/.test(id),
        )
      : [],
  );
  const facebookPageId = assets?.find(
    (asset) => asset.asset_type === "facebook_page",
  )?.meta_asset_id;
  const instagramActorId = assets?.find(
    (asset) =>
      asset.asset_type === "instagram_account" &&
      selectedInstagramIds.has(asset.meta_asset_id),
  )?.meta_asset_id;

  if (!facebookPageId || !/^\d{1,64}$/.test(facebookPageId)) {
    serviceError(
      "facebook_page_required",
      409,
      "Für aktive Ads muss eine gültige Facebook-Seite verbunden sein.",
    );
  }

  if (!instagramActorId || !/^\d{1,64}$/.test(instagramActorId)) {
    serviceError(
      "invalid_instagram_actor",
      409,
      "Bitte wähle zuerst ein gültiges Instagram-Profil für Adbot aus.",
    );
  }

  const { data, error } = await admin.rpc("put_brand_profile_version", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_display_name: command.displayName,
    p_brand_name: command.brandName,
    p_facebook_page_id: facebookPageId,
    p_instagram_actor_id: instagramActorId ?? null,
    p_guidelines: command.guidelines,
    p_forbidden_content: command.forbiddenContent,
    p_generation_defaults: command.generationDefaults,
    p_activate: true,
    p_generated_asset_approval_mode: command.generatedAssetApprovalMode,
  });

  if (error || typeof data !== "string") {
    rpcFailure("Das Brand-Profil");
  }

  return { brandProfileId: data };
}

export async function setCustomerKillSwitch(
  customer: MetaCustomer,
  command: KillSwitchCommand,
): Promise<{
  eventId: string;
  organicBoost: MetaOrganicBoostPlannerResult | null;
}> {
  if (command.mode === "ALLOW" && !customer.writeScopeGranted) {
    serviceError(
      "write_scope_required",
      409,
      "Bitte verbinde Meta erneut und bestätige den minimalen Schreibzugriff, bevor du Writes freigibst.",
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_meta_customer_kill_switch", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_mode: command.mode,
    p_reason: command.reason,
  });

  if (error || typeof data !== "string") {
    rpcFailure("Der Sicherheitsmodus");
  }

  let organicBoost: MetaOrganicBoostPlannerResult | null = null;
  if (command.mode === "ALLOW") {
    organicBoost = await tryRunOrganicBoostPlanner({
      customer,
      ownerPrefix: "organic-boost-kill-switch",
    });
    organicBoost = await reviveAndDrainOrganicBoost({
      customer,
      organicBoost,
    });
  }

  return { eventId: data, organicBoost };
}

function requireWriteReadyCustomer(customer: MetaCustomer, operation: string): void {
  if (!customer.writeScopeGranted) {
    serviceError(
      "write_scope_required",
      409,
      `Bitte verbinde Meta erneut und bestätige den minimalen Schreibzugriff, bevor du ${operation}.`,
    );
  }
  if (customer.currency !== "EUR") {
    serviceError(
      "eur_account_required",
      409,
      "Autonome Änderungen sind derzeit ausschließlich für Werbekonten in EUR freigegeben.",
    );
  }
}

export async function setCustomerAutomationScope(
  customer: MetaCustomer,
  command: AutomationScopeCommand,
): Promise<{
  selectionId: string;
  affectedTargetCount: number;
  managedBudgetOwnerCount: number;
}> {
  if (command.status === "MANAGED") {
    requireWriteReadyCustomer(customer, "einen Automationsbereich freigibst");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_meta_customer_automation_scope", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_selection_type: command.selectionType,
    p_selection_id: command.selectionId,
    p_status: command.status,
    p_reason: command.reason,
  });
  const row = Array.isArray(data) ? data[0] : null;
  const affectedTargetCount = Number(row?.affected_target_count);
  const managedBudgetOwnerCount = Number(row?.managed_budget_owner_count);

  if (
    error ||
    typeof row?.selection_id !== "string" ||
    !Number.isSafeInteger(affectedTargetCount) ||
    affectedTargetCount < 0 ||
    !Number.isSafeInteger(managedBudgetOwnerCount) ||
    managedBudgetOwnerCount < 0
  ) {
    rpcFailure("Der Automationsbereich");
  }

  return {
    selectionId: row.selection_id,
    affectedTargetCount,
    managedBudgetOwnerCount,
  };
}

type CustomerBudgetCanaryMaterializationResult = {
  outcome: "CREATED" | "EXISTING";
  planId: string;
  status: string;
};

function parseCustomerBudgetCanaryMaterializationResult(
  value: unknown,
): CustomerBudgetCanaryMaterializationResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    rpcFailure("Die Budget-Teständerung");
  }
  const record = value as Record<string, unknown>;
  if (
    (record.outcome !== "CREATED" && record.outcome !== "EXISTING") ||
    typeof record.plan_id !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(record.plan_id) ||
    typeof record.status !== "string"
  ) {
    rpcFailure("Die Budget-Teständerung");
  }
  return {
    outcome: record.outcome,
    planId: record.plan_id,
    status: record.status,
  };
}

export async function materializeCustomerBudgetCanary(
  customer: MetaCustomer,
  command: BudgetCanaryMaterializationCommand,
): Promise<CustomerBudgetCanaryMaterializationResult> {
  requireWriteReadyCustomer(customer, "einen Budget-Canary vorbereitest");
  if (!customer.marketingSyncId) {
    serviceError(
      "fresh_sync_required",
      409,
      "Dafür braucht Adbot aktuelle Daten von Meta. Bitte ruf unter Kampagnen die Daten neu ab und versuch es dann noch einmal.",
    );
  }

  const leaseToken = await claimMetaReadOperation({
    platformAccountId: customer.platformAccountId,
    userId: customer.userId,
    ownerId: `customer-budget-canary:${randomUUID()}`,
  });
  if (!leaseToken) {
    serviceError(
      "read_snapshot_busy",
      409,
      "Adbot holt gerade Daten von Meta. Bitte versuch es in ein paar Minuten noch einmal.",
    );
  }

  let result: CustomerBudgetCanaryMaterializationResult | null = null;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc(
      "materialize_meta_customer_budget_canary_plan",
      {
        p_user_id: customer.userId,
        p_platform_account_id: customer.platformAccountId,
        p_read_lease_token: leaseToken,
        p_reason: command.reason,
        p_planned_at: new Date().toISOString(),
      },
    );
    if (error) {
      serviceError(
        "canary_materialization_not_ready",
        409,
        "Die Teständerung konnte nicht vorbereitet werden. Dafür muss Adbot genau ein Budget steuern, die Automatik darf nur Budgets ändern, der Sicherheitsmodus muss auf „Änderungen anhalten“ stehen, die Daten von Meta müssen aktuell sein und deine Limits müssen passen.",
      );
    }
    result = parseCustomerBudgetCanaryMaterializationResult(data);
  } finally {
    try {
      await releaseMetaAccountOperation({
        platformAccountId: customer.platformAccountId,
        userId: customer.userId,
        leaseToken,
      });
    } catch {
      if (!result) {
        serviceError(
          "read_lease_release_failed",
          500,
          "Adbot holt gerade Daten von Meta. Bitte versuch es in ein paar Minuten noch einmal.",
        );
      }
    }
  }

  if (!result) {
    rpcFailure("Die Budget-Teständerung");
  }
  return result;
}

export async function approveCustomerBudgetCanary(
  customer: MetaCustomer,
  command: BudgetCanaryApprovalCommand,
): Promise<{
  approvalId: string;
  planId: string;
  planStatus: "PENDING";
  executableAt: string;
  approvedAt: string;
}> {
  requireWriteReadyCustomer(customer, "einen Budget-Canary bestätigst");

  if (!customer.marketingSyncId) {
    serviceError(
      "fresh_sync_required",
      409,
      "Dafür braucht Adbot aktuelle Daten von Meta. Bitte ruf unter Kampagnen die Daten neu ab und versuch es dann noch einmal.",
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("approve_meta_budget_canary_plan", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_plan_id: command.planId,
    p_expected_payload_hash: command.payloadHash,
    p_expected_before_minor: command.currentBudgetMinor,
    p_intended_after_minor: command.intendedBudgetMinor,
    p_reason: command.reason,
  });
  const row = Array.isArray(data) ? data[0] : null;

  if (error) {
    serviceError(
      "canary_not_ready",
      409,
      "Diese Budgetänderung passt nicht mehr zum aktuellen Stand. Bitte prüf Sicherheitsmodus, Automatik und Auswahl und lade die Seite neu.",
    );
  }

  if (
    typeof row?.approval_id !== "string" ||
    row?.plan_id !== command.planId ||
    row?.plan_status !== "PENDING" ||
    typeof row?.executable_at !== "string" ||
    typeof row?.approved_at !== "string"
  ) {
    rpcFailure("Die Freigabe der Budgetänderung");
  }

  return {
    approvalId: row.approval_id,
    planId: row.plan_id,
    planStatus: "PENDING",
    executableAt: row.executable_at,
    approvedAt: row.approved_at,
  };
}

export async function applyCustomerDomainCommand(
  customer: MetaCustomer,
  command: DomainCommand,
): Promise<{ domainId: string; status: "PENDING" | "VERIFIED" }> {
  const admin = createAdminClient();
  if (command.action === "register") {
    const { data, error } = await admin.rpc("register_meta_allowed_domain", {
      p_user_id: customer.userId,
      p_platform_account_id: customer.platformAccountId,
      p_hostname: command.hostname,
      p_registrable_domain: command.registrableDomain,
      p_verification_method: command.verificationMethod,
      p_verification_evidence: command.verificationEvidence,
    });
    if (error || typeof data !== "string") {
      rpcFailure("Die Domain-Registrierung");
    }
    return { domainId: data, status: "PENDING" };
  }

  requireWriteReadyCustomer(customer, "eine Domain aktiv bestätigst");
  const { data, error } = await admin.rpc("confirm_meta_allowed_domain", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_domain_id: command.domainId,
  });
  if (error || typeof data !== "string") {
    rpcFailure("Die Domain-Bestätigung");
  }
  return { domainId: data, status: "VERIFIED" };
}

export type PixelCommandResult =
  | {
      action: "list";
      adAccountId: string;
      pixels: ConnectionPixel[];
      message?: string;
    }
  | {
      action: "probe";
      pixelId: string;
      capiViaConnection: boolean;
      capiProbeStatus: "ok" | "denied" | "error";
      message: string;
      eventsReceived?: number;
    }
  | {
      action: "confirm";
      pixelRowId: string;
      status: "CONFIRMED";
      pixelId: string;
      customEventType: string;
      capiViaConnection: boolean;
      capiProbeStatus: "ok";
      message: string;
    }
  | {
      action: "revoke";
      pixelRowId: string;
      status: "REVOKED";
    };

async function requireConnectionCapiCredentials(customer: MetaCustomer) {
  const credentials = await loadConnectionCapiCredentials({
    userId: customer.userId,
    platformAccountId: customer.platformAccountId,
  });
  if (isConnectionCapiLoadError(credentials)) {
    serviceError(credentials.error, 409, credentials.message);
  }
  return credentials;
}

export type PixelSignalResult = {
  pixelId: string;
  customEventType: string;
  pixelEventName: string;
  days: number;
  status: "received" | "missing" | "unknown";
  count: number | null;
  message: string;
};

/**
 * Read-only Signal-Check für Launch-Warnungen: Ist das gewählte Ereignis in
 * den letzten 7 Tagen am bestätigten Pixel angekommen? Kein Freeze, keine
 * Meta-Writes, keine DB-Writes. Fehler werden als „unknown“ gemeldet, damit
 * der Launch nie daran scheitert.
 */
export async function checkCustomerPixelEventSignal(
  customer: MetaCustomer,
  command: PixelSignalCommand,
): Promise<PixelSignalResult> {
  const days = 7;
  const event = findMetaConversionEvent(command.customEventType);
  const pixelEventName = event?.pixelEventName ?? command.customEventType;
  const unknown = (message: string): PixelSignalResult => ({
    pixelId: command.pixelId,
    customEventType: command.customEventType,
    pixelEventName,
    days,
    status: "unknown",
    count: null,
    message,
  });

  const admin = createAdminClient();
  const { data: pixel, error } = await admin
    .from("meta_confirmed_pixels")
    .select("pixel_id")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("pixel_id", command.pixelId)
    .eq("status", "CONFIRMED")
    .is("revoked_at", null)
    .limit(1)
    .maybeSingle();
  if (error || !pixel) {
    serviceError("pixel_not_confirmed", 404, "Dieses Pixel ist nicht bestätigt.");
  }

  const credentials = await loadConnectionCapiCredentials({
    userId: customer.userId,
    platformAccountId: customer.platformAccountId,
  });
  if (isConnectionCapiLoadError(credentials)) {
    return unknown("Signal konnte nicht geprüft werden: " + credentials.message);
  }
  const read = await readConnectionPixelEventStats({
    credentials,
    pixelId: command.pixelId,
    days,
  });
  if (!read.ok) {
    return unknown(
      read.status === "denied"
        ? "Meta erlaubt Adbot nicht, die Pixel-Statistik zu lesen. Prüfe das Ereignis im Events Manager."
        : "Die Pixel-Statistik ist gerade nicht erreichbar. Prüfe das Ereignis im Events Manager.",
    );
  }
  const signal = pixelEventSignal(read.stats, command.customEventType);
  const count = signal?.count ?? 0;
  return {
    pixelId: command.pixelId,
    customEventType: command.customEventType,
    pixelEventName,
    days,
    status: count > 0 ? "received" : "missing",
    count,
    message:
      count > 0
        ? `„${pixelEventName}“ kam in den letzten ${days} Tagen ${count}× am Pixel an.`
        : `„${pixelEventName}“ ist in den letzten ${days} Tagen nicht am Pixel angekommen. Meta braucht dieses Signal zum Optimieren – prüfe, ob deine Website das Ereignis sendet.`,
  };
}

export async function applyCustomerPixelCommand(
  customer: MetaCustomer,
  command: PixelCommand,
): Promise<PixelCommandResult> {
  const admin = createAdminClient();

  if (command.action === "list") {
    const credentials = await requireConnectionCapiCredentials(customer);
    const listed = await listConnectionAdAccountPixels(credentials);
    if (!listed.ok) {
      serviceError(
        listed.status === "denied" ? "capi_pixels_denied" : "capi_pixels_error",
        409,
        listed.message,
      );
    }
    return {
      action: "list",
      adAccountId: listed.adAccountId,
      pixels: listed.pixels,
      message:
        listed.pixels.length === 0 ? listPixelsEmptyMessage() : undefined,
    };
  }

  if (command.action === "probe") {
    const credentials = await requireConnectionCapiCredentials(customer);
    const probed = await probeConnectionCapi({
      credentials,
      pixelId: command.pixelId,
      testEventCode: command.testEventCode || undefined,
    });
    const probedAt = new Date().toISOString();
    const { data: updatedPixel, error: capiUpdateError } = await admin
      .from("meta_confirmed_pixels")
      .update({
        capi_via_connection: probed.status === "ok",
        capi_probe_status: probed.status,
        capi_probe_at: probedAt,
        capi_probe_code: probed.code == null ? null : String(probed.code),
        capi_probe_detail: probed.status === "ok" ? null : probed.message.slice(0, 1_000),
        updated_at: probedAt,
      })
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("pixel_id", probed.pixelId)
      .eq("status", "CONFIRMED")
      .is("revoked_at", null)
      .select("custom_event_type")
      .limit(1)
      .maybeSingle();
    if (capiUpdateError) {
      serviceError(
        "capi_probe_persist_failed",
        500,
        "CAPI wurde geprüft, aber das Ergebnis konnte nicht gespeichert werden. Bitte erneut versuchen.",
      );
    }
    if (probed.status === "ok" && updatedPixel) {
      await Promise.allSettled([
        pushSoftMetaPixelToFunnel({
          userId: customer.userId,
          pixelId: probed.pixelId,
          customEventType: updatedPixel.custom_event_type,
        }),
        pushSoftMetaPixelToFreebie({
          userId: customer.userId,
          pixelId: probed.pixelId,
          customEventType: updatedPixel.custom_event_type,
        }),
      ]);
    }
    return {
      action: "probe",
      pixelId: probed.pixelId,
      capiViaConnection: probed.status === "ok",
      capiProbeStatus: probed.status,
      message: probed.message,
      eventsReceived: probed.eventsReceived,
    };
  }

  if (command.action === "confirm") {
    const credentials = await requireConnectionCapiCredentials(customer);
    const probed = await probeConnectionCapi({
      credentials,
      pixelId: command.pixelId,
      testEventCode: command.testEventCode || undefined,
    });
    if (probed.status !== "ok") {
      serviceError(
        probed.status === "denied" ? "capi_via_connection_denied" : "capi_via_connection_error",
        409,
        probed.message,
      );
    }

    const { data, error } = await admin.rpc("confirm_meta_pixel", {
      p_user_id: customer.userId,
      p_platform_account_id: customer.platformAccountId,
      p_pixel_id: command.pixelId,
      p_label: command.label,
      p_custom_event_type: command.customEventType,
    });
    if (error || typeof data !== "string") {
      rpcFailure("Die Pixel-Bestätigung");
    }

    const { error: capiUpdateError } = await admin
      .from("meta_confirmed_pixels")
      .update({
        capi_via_connection: true,
        capi_probe_status: "ok",
        capi_probe_at: new Date().toISOString(),
        capi_probe_code: null,
        capi_probe_detail: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data)
      .eq("user_id", customer.userId);
    if (capiUpdateError) {
      console.warn("[pixel-capi] Konnte CAPI-Status nicht speichern", capiUpdateError);
    }

    // Soft-apply into Funnel/Freebie workspaces (never fail the Adbot confirm).
    await Promise.allSettled([
      pushSoftMetaPixelToFunnel({
        userId: customer.userId,
        pixelId: command.pixelId,
        customEventType: command.customEventType,
      }),
      pushSoftMetaPixelToFreebie({
        userId: customer.userId,
        pixelId: command.pixelId,
        customEventType: command.customEventType,
      }),
    ]);

    return {
      action: "confirm",
      pixelRowId: data,
      status: "CONFIRMED",
      pixelId: command.pixelId,
      customEventType: command.customEventType,
      capiViaConnection: true,
      capiProbeStatus: "ok",
      message: probed.message,
    };
  }

  const { data, error } = await admin.rpc("revoke_meta_confirmed_pixel", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_pixel_row_id: command.pixelRowId,
  });
  if (error || typeof data !== "string") {
    rpcFailure("Das Zurückziehen der Pixel-Bindung");
  }
  return { action: "revoke", pixelRowId: data, status: "REVOKED" };
}

/**
 * Re-push all CONFIRMED pixels for a user into Funnel/Freebie (e.g. on SSO open).
 * Soft-apply: empty → set; same → enable; different → skip.
 */
export async function syncConfirmedPixelsToWorkspaces(userId: string): Promise<void> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("meta_confirmed_pixels")
    .select("pixel_id, custom_event_type, customer_confirmed_at")
    .eq("user_id", userId)
    .eq("status", "CONFIRMED")
    .is("revoked_at", null)
    .order("customer_confirmed_at", { ascending: false });

  if (error) {
    console.warn("[pixel-workspace-sync] Konnte bestätigte Pixel nicht lesen", error);
    return;
  }

  const rows = (data ?? []) as Array<{
    pixel_id: string;
    custom_event_type: string | null;
  }>;

  // Newest first so empty workspaces receive the latest confirmed pixel.
  for (const row of rows) {
    const pixelId = String(row.pixel_id ?? "").trim();
    if (!/^\d{5,25}$/.test(pixelId)) continue;
    await Promise.allSettled([
      pushSoftMetaPixelToFunnel({
        userId,
        pixelId,
        customEventType: row.custom_event_type,
      }),
      pushSoftMetaPixelToFreebie({
        userId,
        pixelId,
        customEventType: row.custom_event_type,
      }),
    ]);
  }
}

export async function applyCustomerBlueprintCommand(
  customer: MetaCustomer,
  command: BlueprintCommand,
): Promise<{ blueprintId: string; status: "DRAFT" | "ACTIVE" }> {
  const admin = createAdminClient();
  if (command.action === "save") {
    const { data, error } = await admin.rpc("put_meta_objective_blueprint", {
      p_user_id: customer.userId,
      p_platform_account_id: customer.platformAccountId,
      p_objective: command.objective,
      p_name: command.name,
      p_payload_template: command.payloadTemplate,
      p_required_inputs: command.requiredInputs,
    });
    if (error || typeof data !== "string") {
      rpcFailure("Die Kampagnenvorlage");
    }
    return { blueprintId: data, status: "DRAFT" };
  }

  requireWriteReadyCustomer(customer, "einen Objective-Blueprint aktivierst");
  const { data, error } = await admin.rpc("activate_meta_objective_blueprint", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_blueprint_id: command.blueprintId,
  });
  if (error || typeof data !== "string") {
    rpcFailure("Die Aktivierung der Kampagnenvorlage");
  }
  return { blueprintId: data, status: "ACTIVE" };
}

type SyncedCreativeContent = {
  image_hash?: unknown;
  image_url?: unknown;
  thumbnail_url?: unknown;
};

function syncedCreativeImageSource(content: unknown): {
  imageUrl: string;
  metaImageHash: string | null;
  sourceKind: "IMAGE_URL" | "THUMBNAIL_URL";
} {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    serviceError(
      "creative_image_unavailable",
      409,
      "Diese Anzeige enthält kein Bild, das Adbot übernehmen kann.",
    );
  }
  const record = content as SyncedCreativeContent;
  const imageUrl = typeof record.image_url === "string" ? record.image_url : null;
  const thumbnailUrl =
    typeof record.thumbnail_url === "string" ? record.thumbnail_url : null;
  const metaImageHash =
    typeof record.image_hash === "string" &&
    /^[A-Fa-f0-9]{16,128}$/.test(record.image_hash)
      ? record.image_hash.toLowerCase()
      : null;
  if (imageUrl) {
    return { imageUrl, metaImageHash, sourceKind: "IMAGE_URL" };
  }
  if (thumbnailUrl) {
    return { imageUrl: thumbnailUrl, metaImageHash, sourceKind: "THUMBNAIL_URL" };
  }
  serviceError(
    "creative_image_unavailable",
    409,
    "Diese Anzeige enthält kein Bild, das Adbot übernehmen kann.",
  );
}

export async function importCustomerBrandAsset(
  customer: MetaCustomer,
  command: AssetImportCommand,
): Promise<{ brandAssetId: string }> {
  requireWriteReadyCustomer(customer, "ein bestehendes Meta-Creative importierst");
  if (!customer.marketingSyncId) {
    serviceError(
      "fresh_marketing_sync_required",
      409,
      "Bitte ruf zuerst unter Kampagnen die aktuellen Daten von Meta ab.",
    );
  }
  const admin = createAdminClient();
  const { data: creative, error: creativeError } = await admin
    .from("creatives")
    .select("platform_creative_id,content")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("platform_creative_id", command.sourceCreativeId)
    .eq("source", "meta")
    .eq("is_current", true)
    .eq("last_seen_sync_id", customer.marketingSyncId)
    .maybeSingle();

  if (creativeError) {
    serviceError(
      "creative_lookup_failed",
      500,
      "Diese Anzeige konnte nicht geprüft werden. Bitte versuch es noch einmal.",
    );
  }
  if (!creative) {
    serviceError(
      "creative_not_found",
      404,
      "Diese Anzeige gehört nicht zu deinem verbundenen Werbekonto.",
    );
  }

  const source = syncedCreativeImageSource(creative.content);
  let imported;
  try {
    imported = await importMetaCreativeImage({
      userId: customer.userId,
      platformAccountId: customer.platformAccountId,
      creativeId: creative.platform_creative_id,
      imageUrl: source.imageUrl,
    });
  } catch (error) {
    if (error instanceof MetaCreativeImportError) {
      serviceError(error.code, 409, error.message);
    }
    serviceError(
      "creative_import_failed",
      500,
      "Das Werbemittel konnte nicht übernommen werden. Bitte versuch es noch einmal.",
    );
  }

  const validated = assertValidatedImportedAsset({
    sha256: imported.sha256,
    mimeType: imported.mimeType,
    byteSize: imported.byteSize,
    width: imported.width,
    height: imported.height,
    metaImageHash: source.metaImageHash,
  });
  const { data, error } = await admin.rpc(
    "import_meta_brand_asset_from_creative",
    {
      p_user_id: customer.userId,
      p_platform_account_id: customer.platformAccountId,
      p_brand_profile_id: command.brandProfileId,
      p_source_meta_asset_id: command.sourceCreativeId,
      p_source_marketing_sync_id: customer.marketingSyncId,
      p_storage_bucket: imported.storageBucket,
      p_storage_path: imported.storagePath,
      p_original_filename: imported.originalFilename,
      p_sha256: validated.sha256,
      p_mime_type: validated.mimeType,
      p_byte_size: validated.byteSize,
      p_width: validated.width,
      p_height: validated.height,
      p_meta_image_hash: validated.metaImageHash,
      p_metadata: {
        contract_version: 1,
        source_kind: source.sourceKind,
        source_meta_creative_id: command.sourceCreativeId,
        imported_by: "customer-control-service",
      },
    },
  );
  if (error || typeof data !== "string") {
    rpcFailure("Der Import des Meta-Creatives");
  }
  return { brandAssetId: data };
}

type CustomerLaunchCommonResult = {
  outcome: "CREATED" | "EXISTING";
  planId: string;
  status: "HELD";
  payloadHash: string;
  objective: string;
  destinationUrl: string;
  targetStatus: "ACTIVE";
  campaignName: string;
  adSetName: string;
  creativeName: string;
  adName: string;
  brandAssetIds: string[];
  preparedAt: string;
};

export type CustomerLaunchResult = CustomerLaunchCommonResult &
  (
    | {
        budgetType: "DAILY";
        budgetOwnerType: "CAMPAIGN" | "AD_SET";
        dailyBudgetMinor: string;
      }
    | {
        budgetType: "LIFETIME";
        budgetOwnerType: "CAMPAIGN";
        lifetimeBudgetMinor: string;
        startTime: string;
        endTime: string;
      }
  );

function parseCustomerLaunchResult(value: unknown): CustomerLaunchResult {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    rpcFailure("Die Aktiv-Launch-Vorbereitung", "leere oder ungültige RPC-Antwort");
  }
  const record = raw as Record<string, unknown>;
  const gaps = describeCustomerLaunchParseGaps(record);
  if (gaps.length > 0) {
    rpcFailure(
      "Die Aktiv-Launch-Vorbereitung",
      `unvollständige Plan-Antwort (${gaps.join(", ")})`,
    );
  }
  const budgetType = record.budget_type === "LIFETIME" ? "LIFETIME" : "DAILY";
  const brandAssetIds = Array.isArray(record.brand_asset_ids)
    ? record.brand_asset_ids.filter(
        (assetId): assetId is string =>
          typeof assetId === "string" && /^[0-9a-f-]{36}$/i.test(assetId),
      )
    : [];
  const common: CustomerLaunchCommonResult = {
    outcome: record.outcome as "CREATED" | "EXISTING",
    planId: String(record.plan_id),
    status: "HELD",
    payloadHash: String(record.payload_hash),
    objective: String(record.objective),
    destinationUrl: String(record.destination_url),
    targetStatus: "ACTIVE",
    campaignName: String(record.campaign_name),
    adSetName: String(record.ad_set_name),
    creativeName: String(record.creative_name),
    adName: String(record.ad_name),
    brandAssetIds,
    preparedAt: String(record.prepared_at),
  };

  if (budgetType === "DAILY") {
    const dailyBudgetMinor = String(record.daily_budget_minor ?? "");
    return {
      ...common,
      budgetType,
      budgetOwnerType: record.budget_owner_type as "CAMPAIGN" | "AD_SET",
      dailyBudgetMinor,
    };
  }

  return {
    ...common,
    budgetType,
    budgetOwnerType: "CAMPAIGN",
    lifetimeBudgetMinor: String(record.lifetime_budget_minor ?? ""),
    startTime: new Date(String(record.start_time)).toISOString(),
    endTime: new Date(String(record.end_time)).toISOString(),
  };
}

/**
 * Launch prepare always ensures a fresh EUR marketing snapshot (incl. timezone).
 * Runs a dedicated Meta Abruf automatically — no separate customer chore.
 */
async function refreshCustomerMarketingForLaunch(
  customer: MetaCustomer,
): Promise<MetaCustomer> {
  const ensured = await ensureLaunchMarketingReady(customer);
  if (!ensured.ok) {
    serviceError("fresh_sync_required", 409, ensured.message);
  }
  return {
    ...customer,
    marketingSyncId: ensured.marketingSyncId,
  };
}

function launchRpcFailureRaw(error: unknown): string {
  const record =
    error && typeof error === "object"
      ? (error as { message?: unknown; details?: unknown; hint?: unknown })
      : null;
  return [record?.message, record?.details, record?.hint]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(" | ");
}

function launchPreparationFailureMessage(error: unknown): string {
  const raw = launchRpcFailureRaw(error);

  const rules: Array<[RegExp, string]> = [
    [
      /FREEZE_WRITES|must remain frozen/i,
      "Die kurze Schreibpause für die Vorbereitung fehlt noch. Bitte erneut „Kampagne vorbereiten“ tippen.",
    ],
    [
      /ads_management scope/i,
      "Für den Kampagnenstart fehlt die Meta-Berechtigung „Anzeigen verwalten“. Bitte Meta erneut verbinden.",
    ],
    [
      /EUR marketing currency/i,
      "Das Meta-Werbekonto muss auf EUR laufen.",
    ],
    [
      /Fresh write-ready EUR Meta account|fresh Meta marketing sync within 2 hours/i,
      "Die Meta-Kontodaten sind nicht frisch genug oder der Abruf hat sich geändert. Bitte „Kampagne vorbereiten“ erneut tippen — der Abruf läuft automatisch mit.",
    ],
    [
      /current successful Meta marketing sync/i,
      "Die Meta-Kontodaten sind noch nicht startbereit. Bitte „Kampagne vorbereiten“ erneut tippen — der Abruf läuft automatisch mit.",
    ],
    [
      /exposure snapshot/i,
      "Die Budgetdaten für heute fehlen noch. Bitte noch einmal auf „Kampagne vorbereiten“ tippen.",
    ],
    [
      /EUR Meta snapshot|current successful EUR/i,
      "Die Meta-Kontodaten sind noch nicht startbereit. Bitte „Kampagne vorbereiten“ erneut tippen — der Abruf läuft automatisch mit.",
    ],
    [
      /brand profile/i,
      "Für Anzeigen fehlt eine gültige Facebook-Seite. Bitte Meta erneut verbinden.",
    ],
    [
      /brand asset|READY approved|Approved launch asset/i,
      "Dieses Bild kann gerade nicht verwendet werden. Bitte wähle ein anderes oder lade es neu hoch.",
    ],
    [
      /destination must exactly match|exact launch host|verified domain|conversion_domain|Confirmed launch destination/i,
      "Die Landingpage-Domain stimmt nicht mit der bestätigten Domain überein.",
    ],
    [
      /hard cap|budget exceeds/i,
      LAUNCH_BUDGET_CAP_MESSAGE,
    ],
    [
      /launch- and status-enabled|Active launch|Current launch- and status-enabled/i,
      "Unter Autonomie ist „Neue Anzeigen selbst starten“ ausgeschaltet. Schalte es ein, um neue Kampagnen zu starten.",
    ],
    [
      /blueprint/i,
      "Das Kampagnen-Rezept ist ungültig. Bitte erneut versuchen.",
    ],
    [
      /READ_SYNC lease/i,
      "Ein Meta-Abruf läuft gerade. Bitte kurz warten und erneut versuchen.",
    ],
    [
      /exclusive idle account/i,
      "Der Kampagnenstart konnte wegen einer veralteten Warteschlangen-Sperre nicht angenommen werden.",
    ],
    [
      /fingerprint mismatch|Launch canary plan is invalid|Invalid launch canary/i,
      "Die vorbereitete Kampagne passt nicht mehr zum aktuellen Stand. Bitte erneut „Kampagne vorbereiten“.",
    ],
    [
      /Launch step graph/i,
      "Der Startplan ist ungültig oder wurde schon an Meta geschickt. Bitte erneut „Kampagne vorbereiten“.",
    ],
  ];

  for (const [pattern, message] of rules) {
    if (pattern.test(raw)) {
      return message;
    }
  }

  return "Die Kampagne konnte nicht vorbereitet werden. Bitte erneut versuchen.";
}

type DuplicateLaunch = {
  kind: "open" | "succeeded";
  planId: string;
};

function duplicateLaunchFromApprovalError(error: unknown): DuplicateLaunch | null {
  const match = /duplicate_customer_launch_(open|succeeded):([0-9a-f-]{36})/i.exec(
    launchRpcFailureRaw(error),
  );
  if (!match) return null;
  return {
    kind: match[1].toLowerCase() === "open" ? "open" : "succeeded",
    planId: match[2].toLowerCase(),
  };
}

/**
 * An identical accepted launch already exists. Never create a second campaign:
 * continue the existing one (open) or leave it alone (recently succeeded), and
 * undo the approval freeze so the existing launch and Beitrag-Push can write.
 */
async function handleDuplicateLaunchApproval(
  customer: MetaCustomer,
  duplicate: DuplicateLaunch,
): Promise<void> {
  const admin = createAdminClient();
  try {
    await restoreKillSwitchAfterLaunchPrepare(
      customer,
      duplicate.kind === "open" ? "ALLOW" : null,
    );
    if (duplicate.kind === "open") {
      await admin.rpc("recover_interrupted_meta_customer_launches", {
        p_user_id: customer.userId,
      });
      await admin.rpc("resume_failed_meta_customer_launch", {
        p_plan_id: duplicate.planId,
      });
    }
  } catch (error) {
    console.error("[meta] duplicate launch follow-up failed", error);
  }
}

function launchApprovalFailureMessage(error: unknown): string {
  const raw = launchRpcFailureRaw(error);
  const rules: Array<[RegExp, string]> = [
    [
      /duplicate_customer_launch_open/i,
      "Diese Kampagne wurde bereits gestartet und wird gerade zu Ende geführt. Adbot setzt den bestehenden Start automatisch fort; es wird keine zweite Kampagne angelegt.",
    ],
    [
      /duplicate_customer_launch_succeeded/i,
      "Eine identische Kampagne wurde in den letzten 24 Stunden bereits gestartet. Für eine zweite Kampagne bitte den Kampagnennamen ändern.",
    ],
    [
      /must remain frozen|FREEZE_WRITES/i,
      "Die kurze Schreibpause vor dem Start fehlt. Bitte „Kampagne starten“ erneut tippen.",
    ],
    [
      /exclusive idle account/i,
      "Der Kampagnenstart konnte wegen einer veralteten Warteschlangen-Sperre nicht angenommen werden.",
    ],
    [
      /Fresh write-ready EUR Meta account|fresh Meta marketing sync|current successful Meta marketing sync/i,
      "Die Meta-Kontodaten sind nicht mehr aktuell genug für diese Vorschau. Bitte erneut „Kampagne vorbereiten“, dann starten.",
    ],
    [
      /fingerprint mismatch|Launch canary plan is invalid|Invalid launch canary/i,
      "Die vorbereitete Kampagne passt nicht mehr zum aktuellen Stand. Bitte erneut „Kampagne vorbereiten“.",
    ],
    [
      /Launch step graph/i,
      "Der Startplan ist ungültig oder wurde schon an Meta geschickt. Bitte erneut „Kampagne vorbereiten“.",
    ],
    [
      /Approved launch asset|brand asset|READY approved/i,
      "Dieses Bild kann nicht mehr verwendet werden. Bitte wähle ein anderes und bereite die Kampagne erneut vor.",
    ],
    [
      /Confirmed launch destination|verified domain|conversion_domain/i,
      "Die Landingpage-Domain stimmt nicht mehr. Bitte erneut „Kampagne vorbereiten“.",
    ],
    [
      /blueprint|brand profile|exposure snapshot|launch- and status-enabled|hard cap/i,
      "Voraussetzungen für den Start haben sich geändert. Bitte erneut „Kampagne vorbereiten“.",
    ],
  ];
  for (const [pattern, message] of rules) {
    if (pattern.test(raw)) {
      return message;
    }
  }
  return "Die Kampagne konnte nicht gestartet werden. Bitte erneut versuchen.";
}

/** Raw SQL/RPC details stay in server logs and must never leak into customer UI. */
function withLaunchFailureDetail(message: string, _error: unknown): string {
  return message;
}

type AccountKillSwitchMode = "ALLOW" | "FREEZE_WRITES" | "PAUSE_MANAGED";

async function readAccountKillSwitchMode(
  customer: MetaCustomer,
): Promise<AccountKillSwitchMode | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("kill_switch_state")
    .select("mode")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("scope_type", "ACCOUNT")
    .order("sequence", { ascending: false })
    .limit(1)
    .maybeSingle();

  const mode = data?.mode;
  if (mode === "ALLOW" || mode === "FREEZE_WRITES" || mode === "PAUSE_MANAGED") {
    return mode;
  }
  return null;
}

async function organicBoostAutoEnabled(customer: MetaCustomer): Promise<boolean> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("meta_boost_settings")
    .select("enabled,boost_mode,auto_boost_new_candidates,require_manual_approval")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("is_current", true)
    .maybeSingle();

  return (
    data?.enabled === true &&
    data?.boost_mode === "AUTO" &&
    data?.auto_boost_new_candidates === true &&
    data?.require_manual_approval === false
  );
}

async function ensureFreezeWritesForLaunch(customer: MetaCustomer): Promise<void> {
  await setCustomerKillSwitch(customer, {
    mode: "FREEZE_WRITES",
    reason: "Automatische Freeze-Phase für Kampagnen-Vorbereitung",
  });
}

/**
 * Launch materialize SQL needs FREEZE only for the prepare RPC.
 * Leaving ACCOUNT frozen permanently breaks Beitrag-Push AUTO.
 * Restore prior Freigeben (or AUTO settings) after prepare returns.
 */
async function restoreKillSwitchAfterLaunchPrepare(
  customer: MetaCustomer,
  previousMode: AccountKillSwitchMode | null,
): Promise<void> {
  const restoreAllow =
    previousMode === "ALLOW" || (await organicBoostAutoEnabled(customer));
  if (restoreAllow) {
    await setCustomerKillSwitch(customer, {
      mode: "ALLOW",
      reason:
        "Schreibfreigabe nach Launch-Prepare wiederhergestellt — Beitrag-Push bleibt aktiv",
    });
    return;
  }
  if (previousMode === "PAUSE_MANAGED") {
    await setCustomerKillSwitch(customer, {
      mode: "PAUSE_MANAGED",
      reason: "Vorheriger Sicherheitsmodus nach Launch-Prepare wiederhergestellt",
    });
  }
}

/**
 * ACTIVE brand profile supplies Meta page_id / Instagram actor for creatives.
 * Prefer the customer's explicit page/IG choice from the launch form.
 */
function metadataString(
  metadata: unknown,
  key: string,
): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function resolveCustomerLaunchBrandAssetIds(
  customer: MetaCustomer,
  command: LaunchCommand,
): Promise<string[]> {
  const extras = command.launchInputs.dynamic_creative_asset_ids ?? [];
  const optedIn = command.launchInputs.use_dynamic_creative_images === true;
  if (!optedIn) {
    return [command.brandAssetId];
  }

  const includeSiblings = command.launchInputs.include_format_siblings !== false;
  let library: LaunchLibraryAsset[] = [];
  if (includeSiblings || extras.length > 0) {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("brand_assets")
      .select("id,width,height,metadata")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("library_scope", "CUSTOMER")
      .eq("status", "READY")
      .eq("moderation_status", "APPROVED")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) {
      serviceError(
        "launch_assets_lookup_failed",
        500,
        "Die Library-Motive konnten nicht sicher geprüft werden.",
      );
    }
    library = (data ?? []).flatMap((row) => {
      const id = typeof row.id === "string" ? row.id : "";
      if (!id) return [];
      const formatKey =
        metadataString(row.metadata, "meta_format_key") ??
        metadataString(row.metadata, "role");
      return [
        {
          id,
          parentAssetId: metadataString(row.metadata, "parent_asset_id"),
          metaFormatKey: formatKey,
          width: typeof row.width === "number" ? row.width : null,
          height: typeof row.height === "number" ? row.height : null,
        },
      ];
    });
  }

  const resolved = resolveDynamicCreativeAssetIds({
    primaryId: command.brandAssetId,
    extraIds: extras,
    library,
    includeFormatSiblings: includeSiblings,
  });
  if (resolved.assetIds.length < 1) {
    return [command.brandAssetId];
  }
  return resolved.assetIds;
}

async function ensureActiveBrandProfileForLaunch(
  customer: MetaCustomer,
  preferredId: string | null,
  brandAssetId: string,
  actors: {
    facebookPageId: string | null;
    instagramActorId: string | null;
  },
): Promise<string> {
  const admin = createAdminClient();

  const [
    { data: assets, error: assetError },
    { data: account, error: accountError },
    { data: assetRow, error: assetRowError },
  ] = await Promise.all([
    admin
      .from("meta_assets")
      .select("asset_type,meta_asset_id")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .in("asset_type", ["facebook_page", "instagram_account"])
      .order("created_at", { ascending: false }),
    admin
      .from("platform_accounts")
      .select("account_name")
      .eq("id", customer.platformAccountId)
      .eq("user_id", customer.userId)
      .eq("platform", "meta")
      .is("revoked_at", null)
      .maybeSingle(),
    admin
      .from("brand_assets")
      .select("brand_profile_id")
      .eq("id", brandAssetId)
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .maybeSingle(),
  ]);

  if (assetError || accountError || !account || assetRowError) {
    serviceError(
      "brand_actor_lookup_failed",
      500,
      "Die verbundenen Meta-Seiten konnten nicht sicher geprüft werden.",
    );
  }

  const pageIds = new Set(
    (assets ?? [])
      .filter((asset) => asset.asset_type === "facebook_page")
      .map((asset) => asset.meta_asset_id)
      .filter((id): id is string => typeof id === "string" && /^\d{1,64}$/.test(id)),
  );
  const igIds = new Set(
    (assets ?? [])
      .filter((asset) => asset.asset_type === "instagram_account")
      .map((asset) => asset.meta_asset_id)
      .filter((id): id is string => typeof id === "string" && /^\d{1,64}$/.test(id)),
  );

  let facebookPageId = actors.facebookPageId;
  if (facebookPageId && !pageIds.has(facebookPageId)) {
    serviceError(
      "facebook_page_required",
      409,
      "Die gewählte Facebook-Seite gehört nicht zu diesem Meta-Konto.",
    );
  }
  if (!facebookPageId) {
    facebookPageId = pageIds.values().next().value ?? null;
  }
  if (!facebookPageId) {
    serviceError(
      "facebook_page_required",
      409,
      "Für Anzeigen muss eine Facebook-Seite mit dem Meta-Konto verbunden sein. Bitte Meta erneut verbinden.",
    );
  }

  const instagramActorId = actors.instagramActorId;
  if (instagramActorId && !igIds.has(instagramActorId)) {
    serviceError(
      "invalid_instagram_actor",
      409,
      "Das gewählte Instagram-Konto gehört nicht zu diesem Meta-Konto.",
    );
  }
  // Do not auto-pick Instagram: empty means "no IG placement" when the customer
  // left the optional select blank. Facebook Page remains required above.

  const assetProfileId =
    typeof assetRow?.brand_profile_id === "string"
      ? assetRow.brand_profile_id
      : null;

  for (const candidateId of [preferredId, assetProfileId]) {
    if (!candidateId) continue;
    const { data: candidate, error: candidateError } = await admin
      .from("brand_profiles")
      .select("id,facebook_page_id,instagram_actor_id")
      .eq("id", candidateId)
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("status", "ACTIVE")
      .maybeSingle();
    if (candidateError) {
      serviceError(
        "brand_profile_lookup_failed",
        500,
        "Das Brand-Profil konnte nicht sicher geprüft werden.",
      );
    }
    if (
      candidate?.id &&
      candidate.facebook_page_id === facebookPageId &&
      (candidate.instagram_actor_id ?? null) === (instagramActorId ?? null)
    ) {
      return candidate.id;
    }
  }

  const { data: matching, error: matchingError } = await admin
    .from("brand_profiles")
    .select("id,instagram_actor_id")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("status", "ACTIVE")
    .eq("facebook_page_id", facebookPageId)
    .order("version", { ascending: false })
    .limit(5);
  if (matchingError) {
    serviceError(
      "brand_profile_lookup_failed",
      500,
      "Das Brand-Profil konnte nicht sicher geprüft werden.",
    );
  }
  const exactActors = matching?.find(
    (row) => (row.instagram_actor_id ?? null) === (instagramActorId ?? null),
  );
  if (exactActors?.id) {
    return exactActors.id;
  }

  const brandName = (
    customer.accountName ||
    account.account_name ||
    "Mein Unternehmen"
  )
    .toString()
    .trim()
    .slice(0, 120) || "Mein Unternehmen";

  const { data, error } = await admin.rpc("put_brand_profile_version", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_display_name: brandName,
    p_brand_name: brandName,
    p_facebook_page_id: facebookPageId,
    p_instagram_actor_id: instagramActorId,
    p_guidelines: {},
    p_forbidden_content: [],
    p_generation_defaults: {},
    p_activate: true,
    p_generated_asset_approval_mode: "AUTONOMOUS_POLICY",
  });

  if (error || typeof data !== "string") {
    rpcFailure("Das Brand-Profil");
  }
  return data;
}

/**
 * Hard-cap reservation needs a COMPLETE exposure snapshot for today's sync.
 * Uses a launch-specific ensure that bootstraps with DB now() (no clock skew).
 */
async function ensureLaunchExposureSnapshot(
  customer: MetaCustomer,
  leaseToken: string,
): Promise<void> {
  if (!customer.marketingSyncId) {
    serviceError(
      "fresh_sync_required",
      409,
      "Für den Kampagnenstart fehlen aktuelle Meta-Kontodaten.",
    );
  }

  const admin = createAdminClient();
  const { data: policy, error: policyError } = await admin
    .from("automation_policies")
    .select("id")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("is_current", true)
    .eq("status", "ACTIVE")
    .eq("currency", "EUR")
    .maybeSingle();

  if (policyError || !policy?.id) {
    serviceError(
      "launch_policy_required",
      409,
      "Bitte schalte unter Autonomie zuerst die Automatik ein und erlaube „Neue Anzeigen selbst starten“.",
    );
  }

  const { data, error } = await admin.rpc(
    "ensure_meta_customer_launch_exposure_snapshot",
    {
      p_platform_account_id: customer.platformAccountId,
      p_user_id: customer.userId,
      p_policy_id: policy.id,
      p_source_marketing_sync_id: customer.marketingSyncId,
      p_read_lease_token: leaseToken,
    },
  );

  if (!error && typeof data === "string" && data.length > 0) {
    return;
  }

  console.error("launch_exposure_snapshot_failed", {
    message: error?.message,
    details: error?.details,
    hint: error?.hint,
    data,
  });

  // Fallback for environments that have not applied the launch-specific migration yet.
  // The organic-boost ensure requires p_planned_at (no default) — pass a value, but
  // prefer the dedicated launch ensure above once migrated.
  const fallback = await admin.rpc(
    "ensure_meta_organic_boost_exposure_snapshot",
    {
      p_platform_account_id: customer.platformAccountId,
      p_user_id: customer.userId,
      p_policy_id: policy.id,
      p_source_marketing_sync_id: customer.marketingSyncId,
      p_read_lease_token: leaseToken,
      p_planned_at: new Date().toISOString(),
    },
  );
  if (fallback.error || !fallback.data) {
    const cause = error ?? fallback.error;
    serviceError(
      "launch_exposure_snapshot_required",
      409,
      withLaunchFailureDetail(launchPreparationFailureMessage(cause), cause),
    );
  }
}

const SUPERSEDED_CUSTOMER_LAUNCH_REASON =
  "superseded_by_newer_customer_launch_for_same_draft";

type UnstartedLaunchCleanupInput = {
  campaignDraftId: string;
  destinationUrl: string;
};

/**
 * The former preview flow materialized HELD plans and therefore reserved daily
 * budget before the customer approved a launch. A new explicit start of the
 * same saved draft replaces only an older plan that was never claimed and has
 * no execution or remote binding. Other queued customer launches are retained.
 */
export async function releaseUnstartedCustomerLaunchReservations(
  customer: MetaCustomer,
  input: UnstartedLaunchCleanupInput,
): Promise<void> {
  const admin = createAdminClient();
  const { data: candidates, error: candidatesError } = await admin
    .from("mutation_plans")
    .select(
      "id,policy_id,status,blocked_reason,planned_payload,attempt_count,lease_token",
    )
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("source_rule_key", "active-launch-chain")
    .eq("action_type", "LAUNCH_CHAIN")
    .in("status", ["PENDING", "CANCELLED"])
    .limit(100);
  if (candidatesError) {
    serviceError(
      "launch_reservation_cleanup_failed",
      500,
      "Frühere unbestätigte Budgetreservierungen konnten nicht sicher geprüft werden.",
    );
  }

  const matching = (candidates ?? []).filter((row) => {
    const payload =
      row.planned_payload &&
      typeof row.planned_payload === "object" &&
      !Array.isArray(row.planned_payload)
        ? (row.planned_payload as Record<string, unknown>)
        : {};
    const previousDraftId =
      typeof payload.campaign_draft_id === "string"
        ? payload.campaign_draft_id
        : null;
    const destinationUrl =
      typeof payload.destination_url === "string" ? payload.destination_url : null;
    const sameDestination = destinationUrl === input.destinationUrl;
    const sameDraft = previousDraftId === input.campaignDraftId;
    const legacySameDestination = previousDraftId === null && sameDestination;
    const isRetryableCleanup =
      row.status === "CANCELLED" &&
      row.blocked_reason === SUPERSEDED_CUSTOMER_LAUNCH_REASON;
    const isUntouchedPending =
      row.status === "PENDING" &&
      Number(row.attempt_count) === 0 &&
      row.lease_token === null;
    return (
      (isRetryableCleanup || isUntouchedPending) &&
      (sameDraft || legacySameDestination)
    );
  });
  if (matching.length === 0) return;

  const matchingIds = matching.map((row) => String(row.id));
  const [executions, bindings] = await Promise.all([
    admin.from("mutation_executions").select("plan_id").in("plan_id", matchingIds),
    admin.from("remote_object_bindings").select("plan_id").in("plan_id", matchingIds),
  ]);
  if (executions.error || bindings.error) {
    serviceError(
      "launch_reservation_cleanup_failed",
      500,
      "Frühere unbestätigte Budgetreservierungen konnten nicht sicher geprüft werden.",
    );
  }

  const protectedIds = new Set(
    [executions.data, bindings.data]
      .flat()
      .map((row) => row?.plan_id)
      .filter((value): value is string => typeof value === "string"),
  );
  const cleanupRows = matching.filter((row) => !protectedIds.has(String(row.id)));
  if (cleanupRows.length === 0) return;

  const pendingIds = cleanupRows
    .filter((row) => row.status === "PENDING")
    .map((row) => String(row.id));
  const cancelledAt = new Date().toISOString();
  let newlyCancelled: Array<{ id: string; policy_id: string | null }> = [];
  if (pendingIds.length > 0) {
    const cancelled = await admin
      .from("mutation_plans")
      .update({
        status: "CANCELLED",
        blocked_reason: SUPERSEDED_CUSTOMER_LAUNCH_REASON,
        terminal_at: cancelledAt,
        updated_at: cancelledAt,
      })
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("status", "PENDING")
      .eq("attempt_count", 0)
      .is("lease_token", null)
      .in("id", pendingIds)
      .select("id,policy_id");
    if (cancelled.error) {
      serviceError(
        "launch_reservation_cleanup_failed",
        500,
        "Frühere unbestätigte Budgetreservierungen konnten nicht sicher freigegeben werden.",
      );
    }
    newlyCancelled = (cancelled.data ?? []).map((row) => ({
      id: String(row.id),
      policy_id: typeof row.policy_id === "string" ? row.policy_id : null,
    }));
  }

  const releasableIds = [
    ...cleanupRows
      .filter(
        (row) =>
          row.status === "CANCELLED" &&
          row.blocked_reason === SUPERSEDED_CUSTOMER_LAUNCH_REASON,
      )
      .map((row) => String(row.id)),
    ...newlyCancelled.map((row) => row.id),
  ];
  if (releasableIds.length === 0) return;

  const released = await admin
    .from("daily_budget_exposures")
    .delete()
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("source", "PLAN")
    .in("plan_id", releasableIds);
  if (released.error) {
    serviceError(
      "launch_reservation_cleanup_failed",
      500,
      "Frühere unbestätigte Budgetreservierungen konnten nicht sicher freigegeben werden.",
    );
  }

  await Promise.allSettled(
    newlyCancelled.map((plan) =>
      admin.rpc("append_meta_mutation_audit_event", {
        p_user_id: customer.userId,
        p_platform_account_id: customer.platformAccountId,
        p_policy_id: plan.policy_id,
        p_plan_id: plan.id,
        p_step_id: null,
        p_execution_id: null,
        p_actor_type: "CUSTOMER",
        p_actor_id: customer.userId,
        p_event_type: "CUSTOMER_LAUNCH_PLAN_SUPERSEDED",
        p_before_state: { plan_status: "PENDING" },
        p_request_payload: { campaign_draft_id: input.campaignDraftId },
        p_response_payload: { released_budget_reservation: true },
        p_after_state: { plan_status: "CANCELLED" },
        p_metadata: { source: "releaseUnstartedCustomerLaunchReservations" },
      }),
    ),
  );
}

async function releaseNonDeliveringSnapshotExposures(
  customer: MetaCustomer,
): Promise<void> {
  const admin = createAdminClient();
  const [campaigns, adGroups, retiredTargets] = await Promise.all([
    admin
      .from("campaigns")
      .select("id,status,effective_status")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("is_current", true)
      .limit(1000),
    admin
      .from("ad_groups")
      .select("id,status,effective_status")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("is_current", true)
      .limit(2000),
    admin
      .from("automation_targets")
      .select("id")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("status", "RETIRED")
      .not("budget_owner_key", "is", null)
      .limit(2000),
  ]);
  if (campaigns.error || adGroups.error || retiredTargets.error) {
    serviceError(
      "launch_exposure_cleanup_failed",
      500,
      "Nicht ausliefernde Budgetpositionen konnten nicht sicher geprüft werden.",
    );
  }

  const inactiveCampaignIds = (campaigns.data ?? [])
    .filter((row) =>
      isNonDeliveringMetaStatus(row.status, row.effective_status),
    )
    .map((row) => String(row.id));
  const inactiveAdGroupIds = (adGroups.data ?? [])
    .filter((row) =>
      isNonDeliveringMetaStatus(row.status, row.effective_status),
    )
    .map((row) => String(row.id));
  const targetIds = new Set(
    (retiredTargets.data ?? []).map((row) => String(row.id)),
  );

  const targetLookups = await Promise.all([
    inactiveCampaignIds.length > 0
      ? admin
          .from("automation_targets")
          .select("id")
          .eq("user_id", customer.userId)
          .eq("platform_account_id", customer.platformAccountId)
          .eq("target_type", "CAMPAIGN")
          .in("campaign_id", inactiveCampaignIds)
      : Promise.resolve({ data: [], error: null }),
    inactiveAdGroupIds.length > 0
      ? admin
          .from("automation_targets")
          .select("id")
          .eq("user_id", customer.userId)
          .eq("platform_account_id", customer.platformAccountId)
          .eq("target_type", "AD_SET")
          .in("ad_group_id", inactiveAdGroupIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (targetLookups.some((lookup) => lookup.error)) {
    serviceError(
      "launch_exposure_cleanup_failed",
      500,
      "Nicht ausliefernde Budgetpositionen konnten nicht sicher geprüft werden.",
    );
  }
  for (const lookup of targetLookups) {
    for (const row of lookup.data ?? []) targetIds.add(String(row.id));
  }
  if (targetIds.size === 0) return;

  const released = await admin
    .from("daily_budget_exposures")
    .delete()
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .in("source", ["SNAPSHOT", "RECONCILIATION"])
    .in("automation_target_id", [...targetIds]);
  if (released.error) {
    serviceError(
      "launch_exposure_cleanup_failed",
      500,
      "Nicht ausliefernde Budgetpositionen konnten nicht sicher freigegeben werden.",
    );
  }
}

function formatExposureMinor(value: bigint): string {
  return new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency: "EUR",
  }).format(Number(value) / 100);
}

async function currentBudgetExposureBreakdown(
  customer: MetaCustomer,
): Promise<string> {
  const admin = createAdminClient();
  const activePlanStatuses = [
    "PENDING",
    "CLAIMED",
    "EXECUTING",
    "RECONCILING",
    "RETRYABLE",
    "COMPENSATION_REQUIRED",
  ];
  const [exposures, campaignBindings, activePlans] = await Promise.all([
    admin
      .from("daily_budget_exposures")
      .select(
        "account_day,campaign_scope_key,plan_id,source,reserved_exposure_minor",
      )
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .order("account_day", { ascending: false })
      .limit(2000),
    admin
      .from("remote_object_bindings")
      .select("remote_object_id")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("object_type", "CAMPAIGN")
      .limit(2000),
    admin
      .from("mutation_plans")
      .select("id")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .in("status", activePlanStatuses)
      .limit(2000),
  ]);
  if (
    exposures.error ||
    campaignBindings.error ||
    activePlans.error ||
    !exposures.data?.length
  ) {
    return "";
  }

  const adbotCampaignScopes = new Set(
    (campaignBindings.data ?? []).map(
      (binding) => `campaign:${String(binding.remote_object_id)}`,
    ),
  );
  const activePlanIds = new Set(
    (activePlans.data ?? []).map((plan) => String(plan.id)),
  );

  const currentDay = exposures.data[0]?.account_day;
  if (typeof currentDay !== "string") return "";
  let prepared = BigInt(0);
  let delivering = BigInt(0);
  for (const row of exposures.data) {
    if (row.account_day !== currentDay) continue;
    const raw = String(row.reserved_exposure_minor ?? "0");
    if (!/^\d+$/.test(raw)) continue;
    const value = BigInt(raw);
    if (row.source === "PLAN" && activePlanIds.has(String(row.plan_id))) {
      prepared += value;
    }
    else if (adbotCampaignScopes.has(String(row.campaign_scope_key))) {
      delivering += value;
    }
  }
  return ` Vor diesem neuen Start entfallen ${formatExposureMinor(delivering)} auf aktive, von Adbot gestartete Kampagnen und ${formatExposureMinor(prepared)} auf noch nicht gestartete Adbot-Vorbereitungen.`;
}

async function assertLaunchConversionEventFitsBlueprint(
  customer: MetaCustomer,
  command: LaunchCommand,
): Promise<void> {
  const eventType = command.launchInputs.promoted_object?.custom_event_type;
  if (!eventType || eventType === "LEAD") return;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("objective_blueprints")
    .select("objective, payload_template")
    .eq("id", command.blueprintId)
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .maybeSingle();
  if (error || !data) {
    serviceError(
      "launch_preparation_not_ready",
      409,
      "Für dieses Kampagnenziel gibt es noch keine Vorlage. Bitte wähle ein anderes Ziel oder versuch es später erneut.",
    );
  }
  const template =
    data.payload_template && typeof data.payload_template === "object"
      ? (data.payload_template as Record<string, unknown>)
      : {};
  const adSet =
    template.ad_set && typeof template.ad_set === "object"
      ? (template.ad_set as Record<string, unknown>)
      : {};
  const issue = metaLaunchConversionEventIssue({
    objective: typeof data.objective === "string" ? data.objective : null,
    optimizationGoal:
      typeof adSet.optimization_goal === "string" ? adSet.optimization_goal : null,
    customEventType: eventType,
  });
  if (issue) serviceError(issue.code, 422, issue.message);
}

export async function materializeCustomerLaunch(
  customer: MetaCustomer,
  command: LaunchCommand,
): Promise<CustomerLaunchResult> {
  requireWriteReadyCustomer(customer, "einen Aktiv-Launch vorbereitest");
  const readyCustomer = await refreshCustomerMarketingForLaunch(customer);
  // Before any freeze: a non-LEAD conversion event must fit the blueprint's
  // objective and optimization goal. LEAD launches skip this read entirely,
  // so existing Lead launches behave exactly as before.
  await assertLaunchConversionEventFitsBlueprint(readyCustomer, command);
  // Materialize SQL requires FREEZE_WRITES only for the prepare RPC window.
  // Capture prior mode and always restore Freigeben afterwards when Beitrag-Push
  // AUTO is on — otherwise Traffic/Lead prepare strands organic Meta writes.
  const previousKillMode = await readAccountKillSwitchMode(readyCustomer);
  await ensureFreezeWritesForLaunch(readyCustomer);

  const leaseToken = await claimMetaReadOperation({
    platformAccountId: readyCustomer.platformAccountId,
    userId: readyCustomer.userId,
    ownerId: `customer-launch-prepare:${randomUUID()}`,
  });
  if (!leaseToken) {
    try {
      await restoreKillSwitchAfterLaunchPrepare(readyCustomer, previousKillMode);
    } catch {
      // Freigeben UI remains the fallback.
    }
    serviceError(
      "read_snapshot_busy",
      409,
      "Ein Meta-Sync oder Planer-Lauf ist aktiv. Bitte versuche die Aktiv-Launch-Vorbereitung in wenigen Minuten erneut.",
    );
  }

  let result: CustomerLaunchResult | null = null;
  try {
    const admin = createAdminClient();
    const brandAssetIds = await resolveCustomerLaunchBrandAssetIds(
      readyCustomer,
      command,
    );
    const extraBrandAssetIds = brandAssetIds.slice(1);
    const brandProfileId = await ensureActiveBrandProfileForLaunch(
      readyCustomer,
      command.brandProfileId,
      command.brandAssetId,
      {
        facebookPageId: command.facebookPageId,
        instagramActorId: command.instagramActorId,
      },
    );
    await ensureLaunchExposureSnapshot(readyCustomer, leaseToken);

    // Library uploads may arrive before onboarding creates a brand profile.
    // Bind unbound CUSTOMER assets to the launch profile at prepare-time.
    for (const brandAssetId of brandAssetIds) {
      const { error: bindError } = await admin.rpc(
        "bind_unbound_customer_brand_asset_for_launch",
        {
          p_user_id: readyCustomer.userId,
          p_platform_account_id: readyCustomer.platformAccountId,
          p_brand_profile_id: brandProfileId,
          p_brand_asset_id: brandAssetId,
        },
      );
      if (bindError) {
        console.error("launch_bind_failed", {
          message: bindError.message,
          details: bindError.details,
          hint: bindError.hint,
        });
        serviceError(
          "launch_preparation_not_ready",
          409,
          withLaunchFailureDetail(
            launchPreparationFailureMessage(bindError),
            bindError,
          ),
        );
      }
    }
    if (command.launchInputs.campaign_draft_id) {
      await releaseUnstartedCustomerLaunchReservations(readyCustomer, {
        campaignDraftId: command.launchInputs.campaign_draft_id,
        destinationUrl: command.launchInputs.destination_url,
      });
    }
    await releaseNonDeliveringSnapshotExposures(readyCustomer);
    // Omit p_planned_at so Postgres uses now() — Vercel clock skew against
    // marketing_last_success_at (DB now) was failing the 2h freshness gate.
    const commonRpcArguments = {
      p_user_id: readyCustomer.userId,
      p_platform_account_id: readyCustomer.platformAccountId,
      p_read_lease_token: leaseToken,
      p_blueprint_id: command.blueprintId,
      p_brand_profile_id: brandProfileId,
      p_brand_asset_id: command.brandAssetId,
      p_allowed_domain_id: command.allowedDomainId,
      p_budget_owner_type: command.budgetOwnerType,
      p_launch_inputs: {
        ...command.launchInputs,
        preparation_reason: command.reason,
        ...(extraBrandAssetIds.length > 0
          ? {
              use_dynamic_creative_images: true,
              dynamic_creative_asset_ids: extraBrandAssetIds,
            }
          : {}),
      },
    };
    const { data, error } =
      command.budgetType === "DAILY"
        ? await admin.rpc("materialize_meta_customer_launch_plan", {
            ...commonRpcArguments,
            p_daily_budget_minor: command.dailyBudgetMinor,
          })
        : await admin.rpc("materialize_meta_customer_lifetime_launch_plan_v3", {
            ...commonRpcArguments,
            p_lifetime_budget_minor: command.lifetimeBudgetMinor,
            p_start_time: command.startTime,
            p_end_time: command.endTime,
          });
    if (error) {
      console.error("launch_materialize_failed", {
        message: error.message,
        details: error.details,
        hint: error.hint,
        code: (error as { code?: string }).code,
      });
      const budgetFailure = classifyLaunchBudgetCapFailure(
        launchRpcFailureRaw(error),
      );
      if (budgetFailure) {
        const breakdown = await currentBudgetExposureBreakdown(readyCustomer);
        serviceError(
          budgetFailure.code,
          409,
          `${budgetFailure.message}${breakdown}`,
        );
      }
      serviceError(
        "launch_preparation_not_ready",
        409,
        withLaunchFailureDetail(launchPreparationFailureMessage(error), error),
      );
    }
    // Chain RPC omits brand_asset_ids + prepared_at; fill from the prepare command.
    result = parseCustomerLaunchResult(
      enrichCustomerLaunchRpcData(data, {
        brandAssetId: command.brandAssetId,
        brandAssetIds,
        budgetType: command.budgetType,
      }),
    );
  } finally {
    try {
      await releaseMetaAccountOperation({
        platformAccountId: readyCustomer.platformAccountId,
        userId: readyCustomer.userId,
        leaseToken,
      });
    } catch {
      if (!result) {
        try {
          await restoreKillSwitchAfterLaunchPrepare(
            readyCustomer,
            previousKillMode,
          );
        } catch {
          // ignore nested restore failure
        }
        serviceError(
          "read_lease_release_failed",
          500,
          "Adbot holt gerade Daten von Meta. Bitte versuch es in ein paar Minuten noch einmal.",
        );
      }
    }
    try {
      await restoreKillSwitchAfterLaunchPrepare(readyCustomer, previousKillMode);
    } catch {
      // Launch result still stands; Freigeben UI remains the fallback.
    }
  }

  if (!result) {
    rpcFailure("Die Aktiv-Launch-Vorbereitung");
  }
  return result;
}

export async function approveCustomerLaunch(
  customer: MetaCustomer,
  command: LaunchApprovalCommand,
): Promise<{
  approvalId: string;
  planId: string;
  planStatus: "PENDING";
  executableAt: string;
  approvedAt: string;
  executorRuns: number;
  executorSucceeded: number;
  executorLastOutcome: string | null;
  executionPlanStatus: string | null;
  executionState: "ACTIVE" | "QUEUED";
}> {
  requireWriteReadyCustomer(customer, "einen Aktiv-Launch freigibst");
  if (!customer.marketingSyncId) {
    serviceError(
      "fresh_sync_required",
      409,
      "Vor der Aktiv-Launch-Freigabe ist ein aktueller erfolgreicher Meta-Abruf erforderlich.",
    );
  }

  const admin = createAdminClient();
  const commonRpcArguments = {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_plan_id: command.planId,
    p_expected_payload_hash: command.payloadHash,
    p_expected_objective: command.objective,
    p_expected_destination_url: command.destinationUrl,
    p_expected_target_status: command.targetStatus,
    p_expected_budget_owner_type: command.budgetOwnerType,
    p_expected_campaign_name: command.campaignName,
    p_expected_ad_set_name: command.adSetName,
    p_expected_creative_name: command.creativeName,
    p_expected_ad_name: command.adName,
    p_reason: command.reason,
  };
  // Ensure FREEZE from the server side — UI props can be stale after prepare
  // restored ALLOW for Beitrag-Push.
  await ensureFreezeWritesForLaunch(customer);

  const { data, error } =
    command.budgetType === "DAILY"
      ? await admin.rpc("approve_meta_launch_canary_plan", {
          ...commonRpcArguments,
          p_expected_daily_budget_minor: command.dailyBudgetMinor,
        })
      : await admin.rpc("approve_meta_lifetime_launch_canary_plan_v3", {
          ...commonRpcArguments,
          p_expected_lifetime_budget_minor: command.lifetimeBudgetMinor,
          p_expected_start_time: command.startTime,
          p_expected_end_time: command.endTime,
        });
  const row = Array.isArray(data) ? data[0] : null;

  if (error) {
    const duplicate = duplicateLaunchFromApprovalError(error);
    if (duplicate) {
      await handleDuplicateLaunchApproval(customer, duplicate);
    }
    serviceError(
      "launch_approval_not_ready",
      409,
      withLaunchFailureDetail(launchApprovalFailureMessage(error), error),
    );
  }
  if (
    typeof row?.approval_id !== "string" ||
    row?.plan_id !== command.planId ||
    row?.plan_status !== "PENDING" ||
    typeof row?.executable_at !== "string" ||
    typeof row?.approved_at !== "string"
  ) {
    rpcFailure("Die Aktiv-Launch-Freigabe");
  }

  // Execute exactly this approved plan through campaign→ad→ACTIVE in the same
  // request. Never let a customer click drain an unrelated global queue item.
  let executorRuns = 0;
  let executorSucceeded = 0;
  let executorLastOutcome: string | null = null;
  let executionPlanStatus: string | null = null;
  let executionState: "ACTIVE" | "QUEUED" = "QUEUED";
  let terminalExecutionFailure: string | null = null;
  try {
    const drain = await drainApprovedLaunchChainForAccount({
      planId: command.planId,
      userId: customer.userId,
      platformAccountId: customer.platformAccountId,
      maxRuns: 8,
    });
    executorRuns = drain.runs;
    executorSucceeded = drain.succeeded ? 1 : 0;
    executorLastOutcome = drain.lastOutcome;
    executionPlanStatus = drain.planStatus;
    executionState = drain.succeeded ? "ACTIVE" : "QUEUED";
    if (drain.failed) {
      terminalExecutionFailure = describeLaunchChainDrainFailure(drain);
    }
  } catch (error) {
    console.error("customer_launch_targeted_execution_failed", {
      planId: command.planId,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
  if (terminalExecutionFailure) {
    serviceError(
      "launch_execution_failed",
      409,
      terminalExecutionFailure,
    );
  }

  return {
    approvalId: row.approval_id,
    planId: row.plan_id,
    planStatus: "PENDING",
    executableAt: row.executable_at,
    approvedAt: row.approved_at,
    executorRuns,
    executorSucceeded,
    executorLastOutcome,
    executionPlanStatus,
    executionState,
  };
}

export async function saveCustomerBoostSettings(
  customer: MetaCustomer,
  command: BoostSettingsCommand,
): Promise<{
  settingsId: string;
  organicBoost: MetaOrganicBoostPlannerResult | null;
}> {
  if (customer.currency !== "EUR") {
    serviceError(
      "eur_account_required",
      409,
      "Beitrag-Push-Einstellungen sind derzeit ausschließlich für Werbekonten in EUR freigegeben.",
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("put_meta_boost_settings_version", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_boost_mode: command.boostMode,
    p_budget_mode: command.budgetMode,
    p_daily_budget_minor: command.dailyBudgetMinor,
    p_lifetime_budget_minor: command.lifetimeBudgetMinor,
    p_duration_days: command.durationDays,
    p_budget_owner_type: command.budgetOwnerType,
    p_objective: command.objective,
    p_source_filter: command.sourceFilter,
    p_default_countries: command.defaultCountries,
    p_default_cta_type: command.defaultCtaType,
    p_default_destination_url: command.defaultDestinationUrl,
    p_asset_scope: command.assetScope,
    p_asset_settings: command.assetSettings.map((asset) => ({
      meta_asset_id: asset.metaAssetId,
      included: asset.included,
      daily_budget_minor: asset.dailyBudgetMinor,
      duration_days: asset.durationDays,
    })),
  });

  if (error || typeof data !== "string") {
    rpcFailure("Die Beitrag-Push-Einstellungen");
  }

  let organicBoost: MetaOrganicBoostPlannerResult | null = null;
  if (command.boostMode === "AUTO") {
    const { data: killRow } = await admin
      .from("kill_switch_state")
      .select("mode")
      .eq("user_id", customer.userId)
      .eq("platform_account_id", customer.platformAccountId)
      .eq("scope_type", "ACCOUNT")
      .order("sequence", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (killRow?.mode === "ALLOW") {
      organicBoost = await tryRunOrganicBoostPlanner({
        customer,
        ownerPrefix: "organic-boost-settings",
      });
      organicBoost = await reviveAndDrainOrganicBoost({
        customer,
        organicBoost,
      });
    }
  }

  return { settingsId: data, organicBoost };
}

export type OrganicBoostCandidateDiagnosis = {
  isNewCount: number;
  /** is_new candidates that already have a boost link (not all-account links). */
  alreadyLinkedCount: number;
  sourceFilteredOut: number;
  assetFilteredOut: number;
  skipOverrideCount: number;
  /** Matches planner eligibility before materialize (unlinked + filters). */
  eligibleCount: number;
  sourceFilter: string | null;
  assetScope: string | null;
  boostEnabled: boolean | null;
  autoBoostNewCandidates: boolean | null;
  boostMode: string | null;
};

export type PlanCustomerOrganicBoostResult = MetaOrganicBoostPlannerResult & {
  executorRuns: number;
  executorSucceeded: number;
  executorFailed: number;
  executorLastOutcome: string | null;
  executorLastError: string | null;
  prepareDetail: string | null;
  duePlans: number;
  candidateDiagnosis: OrganicBoostCandidateDiagnosis | null;
};

async function diagnoseOrganicBoostCandidates(input: {
  userId: string;
  platformAccountId: string;
}): Promise<OrganicBoostCandidateDiagnosis> {
  const admin = createAdminClient();
  const [{ data: settings }, { data: candidates }] = await Promise.all([
    admin
      .from("meta_boost_settings")
      .select(
        "enabled,auto_boost_new_candidates,boost_mode,require_manual_approval,source_filter,asset_scope",
      )
      .eq("user_id", input.userId)
      .eq("platform_account_id", input.platformAccountId)
      .eq("is_current", true)
      .maybeSingle(),
    admin
      .from("meta_content_candidates")
      .select("id,source,meta_asset_id")
      .eq("user_id", input.userId)
      .eq("platform_account_id", input.platformAccountId)
      .eq("is_new", true)
      .limit(100),
  ]);

  const rows = Array.isArray(candidates) ? candidates : [];
  const candidateIds = rows
    .map((row) => (typeof row.id === "string" ? row.id : null))
    .filter((id): id is string => Boolean(id));

  const linkedIds = new Set<string>();
  const skipOverrideIds = new Set<string>();
  const includedAssetIds = new Set<string>();

  if (candidateIds.length > 0) {
    const [{ data: links }, { data: overrides }] = await Promise.all([
      admin
        .from("meta_organic_boost_links")
        .select("content_candidate_id")
        .eq("user_id", input.userId)
        .eq("platform_account_id", input.platformAccountId)
        .in("content_candidate_id", candidateIds),
      admin
        .from("meta_content_boost_overrides")
        .select("content_candidate_id,mode")
        .eq("platform_account_id", input.platformAccountId)
        .in("content_candidate_id", candidateIds),
    ]);

    for (const link of links ?? []) {
      if (typeof link.content_candidate_id === "string") {
        linkedIds.add(link.content_candidate_id);
      }
    }
    for (const override of overrides ?? []) {
      if (
        override.mode === "SKIP" &&
        typeof override.content_candidate_id === "string"
      ) {
        skipOverrideIds.add(override.content_candidate_id);
      }
    }
  }

  const assetScope =
    typeof settings?.asset_scope === "string" ? settings.asset_scope : null;
  const sourceFilter =
    typeof settings?.source_filter === "string"
      ? settings.source_filter
      : null;

  if (assetScope === "SELECTED") {
    const assetIds = [
      ...new Set(
        rows
          .map((row) =>
            typeof row.meta_asset_id === "string" ? row.meta_asset_id : null,
          )
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (assetIds.length > 0) {
      const { data: assetSettings } = await admin
        .from("meta_boost_asset_settings")
        .select("meta_asset_id,included")
        .eq("user_id", input.userId)
        .eq("platform_account_id", input.platformAccountId)
        .in("meta_asset_id", assetIds);
      for (const row of assetSettings ?? []) {
        if (row.included === true && typeof row.meta_asset_id === "string") {
          includedAssetIds.add(row.meta_asset_id);
        }
      }
    }
  }

  let alreadyLinkedCount = 0;
  let sourceFilteredOut = 0;
  let assetFilteredOut = 0;
  let skipOverrideCount = 0;
  let eligibleCount = 0;

  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : null;
    if (!id) continue;
    if (linkedIds.has(id)) {
      alreadyLinkedCount += 1;
      continue;
    }
    if (skipOverrideIds.has(id)) {
      skipOverrideCount += 1;
      continue;
    }
    const source = typeof row.source === "string" ? row.source : null;
    if (
      sourceFilter &&
      sourceFilter !== "both" &&
      source &&
      source !== sourceFilter
    ) {
      sourceFilteredOut += 1;
      continue;
    }
    if (assetScope === "SELECTED") {
      const assetId =
        typeof row.meta_asset_id === "string" ? row.meta_asset_id : null;
      if (!assetId || !includedAssetIds.has(assetId)) {
        assetFilteredOut += 1;
        continue;
      }
    }
    eligibleCount += 1;
  }

  const boostMode =
    settings?.boost_mode === "AUTO" ||
    settings?.boost_mode === "REVIEW" ||
    settings?.boost_mode === "OFF"
      ? String(settings.boost_mode)
      : settings
        ? Boolean(settings.require_manual_approval)
          ? "REVIEW"
          : Boolean(settings.enabled)
            ? "AUTO"
            : "OFF"
        : null;

  return {
    isNewCount: rows.length,
    alreadyLinkedCount,
    sourceFilteredOut,
    assetFilteredOut,
    skipOverrideCount,
    eligibleCount,
    sourceFilter,
    assetScope,
    boostEnabled:
      typeof settings?.enabled === "boolean" ? settings.enabled : null,
    autoBoostNewCandidates:
      typeof settings?.auto_boost_new_candidates === "boolean"
        ? settings.auto_boost_new_candidates
        : null,
    boostMode,
  };
}

export async function planCustomerOrganicBoost(
  customer: MetaCustomer,
): Promise<PlanCustomerOrganicBoostResult> {
  // Instagram orphan repair runs inside planAndDrainOrganicBoostForAccount.
  const ensured = await planAndDrainOrganicBoostForAccount({
    platformAccountId: customer.platformAccountId,
    userId: customer.userId,
    ownerPrefix: "organic-boost-plan",
    maxRuns: 8,
  });

  const candidateDiagnosis = await diagnoseOrganicBoostCandidates({
    userId: customer.userId,
    platformAccountId: customer.platformAccountId,
  }).catch(() => null);

  if (ensured.skippedRecent) {
    return {
      status: "PLANNED",
      plansCreated: 0,
      plansExisting: 0,
      candidatesSkipped: 0,
      candidatesFailed: 0,
      candidatesConsidered: 0,
      lastError: null,
      pendingPlans: 0,
      executorRuns: 0,
      executorSucceeded: 0,
      executorFailed: 0,
      executorLastOutcome: null,
      executorLastError: null,
      prepareDetail: null,
      duePlans: 0,
      candidateDiagnosis,
    };
  }

  const planned = ensured.planner ?? {
    status: "PLANNER_RPC_FAILED",
    plansCreated: 0,
    plansExisting: 0,
    candidatesSkipped: 0,
    candidatesFailed: 0,
    candidatesConsidered: 0,
    lastError: "organic_boost_ensure_empty",
  };
  const drain = ensured.drain;

  return {
    ...planned,
    pendingPlans: drain?.duePlans ?? 0,
    executorRuns: drain?.runs ?? 0,
    executorSucceeded: drain?.succeeded ?? 0,
    executorFailed: drain?.failed ?? 0,
    executorLastOutcome: drain?.lastOutcome ?? null,
    executorLastError: drain?.lastError ?? null,
    prepareDetail: drain?.prepareDetail ?? null,
    duePlans: drain?.duePlans ?? 0,
    candidateDiagnosis,
  };
}

export async function saveCustomerBoostOverride(
  customer: MetaCustomer,
  command: BoostOverrideCommand,
): Promise<{ overrideId: string }> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("upsert_meta_content_boost_override", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_content_candidate_id: command.contentCandidateId,
    p_mode: command.mode,
    p_budget_mode: command.budgetMode,
    p_daily_budget_minor: command.dailyBudgetMinor,
    p_lifetime_budget_minor: command.lifetimeBudgetMinor,
    p_duration_days: command.durationDays,
    p_cta_type: command.ctaType,
    p_destination_url: command.destinationUrl,
    p_clear_cta: command.clearCta,
    p_notes: command.notes || null,
  });

  if (error || typeof data !== "string") {
    rpcFailure("Der Beitrags-Override");
  }

  return { overrideId: data };
}

export type CustomerOrganicBoostResult = {
  outcome: string;
  planId?: string;
  status?: string;
  payloadHash?: string;
  contentCandidateId: string;
  objectStoryId?: string;
  budgetMode?: string;
  dailyBudgetMinor?: string | null;
  lifetimeBudgetMinor?: string | null;
  durationDays?: number;
  destinationUrl?: string | null;
  requireManualApproval?: boolean;
  campaignName?: string;
  adSetName?: string;
  creativeName?: string;
  adName?: string;
  objective?: string;
  reason?: string;
};

function parseOrganicBoostResult(value: unknown): CustomerOrganicBoostResult {
  const row = Array.isArray(value) ? value[0] : value;
  if (!row || typeof row !== "object") {
    rpcFailure("Die Beitrag-Push-Vorbereitung");
  }
  const record = row as Record<string, unknown>;
  if (typeof record.outcome !== "string" || typeof record.content_candidate_id !== "string") {
    rpcFailure("Die Beitrag-Push-Vorbereitung");
  }

  return {
    outcome: record.outcome,
    planId: typeof record.plan_id === "string" ? record.plan_id : undefined,
    status: typeof record.status === "string" ? record.status : undefined,
    payloadHash:
      typeof record.payload_hash === "string" ? record.payload_hash : undefined,
    contentCandidateId: record.content_candidate_id,
    objectStoryId:
      typeof record.object_story_id === "string" ? record.object_story_id : undefined,
    budgetMode: typeof record.budget_mode === "string" ? record.budget_mode : undefined,
    dailyBudgetMinor:
      record.daily_budget_minor === null || record.daily_budget_minor === undefined
        ? null
        : String(record.daily_budget_minor),
    lifetimeBudgetMinor:
      record.lifetime_budget_minor === null || record.lifetime_budget_minor === undefined
        ? null
        : String(record.lifetime_budget_minor),
    durationDays:
      typeof record.duration_days === "number" ? record.duration_days : undefined,
    destinationUrl:
      record.destination_url === null || record.destination_url === undefined
        ? null
        : typeof record.destination_url === "string"
          ? record.destination_url
          : null,
    requireManualApproval:
      typeof record.require_manual_approval === "boolean"
        ? record.require_manual_approval
        : undefined,
    campaignName:
      typeof record.campaign_name === "string" ? record.campaign_name : undefined,
    adSetName: typeof record.ad_set_name === "string" ? record.ad_set_name : undefined,
    creativeName:
      typeof record.creative_name === "string" ? record.creative_name : undefined,
    adName: typeof record.ad_name === "string" ? record.ad_name : undefined,
    objective: typeof record.objective === "string" ? record.objective : undefined,
    reason: typeof record.reason === "string" ? record.reason : undefined,
  };
}

export async function materializeCustomerOrganicBoost(
  customer: MetaCustomer,
  command: OrganicBoostPrepareCommand,
): Promise<CustomerOrganicBoostResult> {
  requireWriteReadyCustomer(customer, "einen Beitrag-Push vorbereitest");
  if (!customer.marketingSyncId) {
    serviceError(
      "fresh_sync_required",
      409,
      "Vor der Beitrag-Push-Vorbereitung ist ein aktueller erfolgreicher Meta-Abruf erforderlich.",
    );
  }

  const leaseToken = await claimMetaReadOperation({
    platformAccountId: customer.platformAccountId,
    userId: customer.userId,
    ownerId: `customer-organic-boost-prepare:${randomUUID()}`,
  });
  if (!leaseToken) {
    serviceError(
      "read_snapshot_busy",
      409,
      "Ein Meta-Sync oder Planer-Lauf ist aktiv. Bitte versuche die Vorbereitung in wenigen Minuten erneut.",
    );
  }

  let result: CustomerOrganicBoostResult | null = null;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc(
      "materialize_meta_customer_organic_boost_plan",
      {
        p_user_id: customer.userId,
        p_platform_account_id: customer.platformAccountId,
        p_read_lease_token: leaseToken,
        p_content_candidate_id: command.contentCandidateId,
        p_planned_at: new Date().toISOString(),
      },
    );
    if (error) {
      serviceError(
        "organic_boost_preparation_not_ready",
        409,
        "Dieser Beitrag konnte nicht vorbereitet werden. Prüf unter Autonomie die Einstellungen für Beitrag-Push und ob die Automatik an ist.",
      );
    }
    result = parseOrganicBoostResult(data);
  } finally {
    try {
      await releaseMetaAccountOperation({
        platformAccountId: customer.platformAccountId,
        userId: customer.userId,
        leaseToken,
      });
    } catch {
      if (!result) {
        serviceError(
          "read_lease_release_failed",
          500,
          "Adbot holt gerade Daten von Meta. Bitte versuch es in ein paar Minuten noch einmal.",
        );
      }
    }
  }

  if (!result) {
    rpcFailure("Die Beitrag-Push-Vorbereitung");
  }
  return result;
}

export async function approveCustomerOrganicBoost(
  customer: MetaCustomer,
  command: OrganicBoostApprovalCommand,
): Promise<{
  approvalId: string;
  planId: string;
  planStatus: "PENDING";
  executableAt: string;
  approvedAt: string;
}> {
  requireWriteReadyCustomer(customer, "einen Beitrag-Push freigibst");

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("approve_meta_organic_boost_canary_plan", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_plan_id: command.planId,
    p_expected_payload_hash: command.payloadHash,
    p_expected_object_story_id: command.objectStoryId,
    p_expected_budget_mode: command.budgetMode,
    p_expected_daily_budget_minor: command.dailyBudgetMinor,
    p_expected_lifetime_budget_minor: command.lifetimeBudgetMinor,
    p_expected_duration_days: command.durationDays,
    p_expected_destination_url: command.destinationUrl,
    p_reason: command.reason,
  });
  const row = Array.isArray(data) ? data[0] : null;

  if (error) {
    serviceError(
      "organic_boost_approval_not_ready",
      409,
      "Dieser Beitrag-Push passt nicht mehr zum aktuellen Stand. Bitte lade die Seite neu und bereite ihn erneut vor.",
    );
  }
  if (
    typeof row?.approval_id !== "string" ||
    row?.plan_id !== command.planId ||
    row?.plan_status !== "PENDING" ||
    typeof row?.executable_at !== "string" ||
    typeof row?.approved_at !== "string"
  ) {
    rpcFailure("Die Beitrag-Push-Freigabe");
  }

  return {
    approvalId: row.approval_id,
    planId: row.plan_id,
    planStatus: "PENDING",
    executableAt: row.executable_at,
    approvedAt: row.approved_at,
  };
}


function normalizeCampaignBriefNotes(notes: string): string | null {
  const trimmed = notes.trim();
  return trimmed ? trimmed : null;
}

function campaignBriefLandingHostname(landingUrl: string): string {
  return new URL(landingUrl).hostname.toLowerCase();
}

function hashCampaignBriefContent(input: {
  objective: string;
  landingUrl: string;
  notes: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        objective: input.objective,
        landingUrl: input.landingUrl,
        notes: input.notes,
      }),
    )
    .digest("hex");
}

export type CampaignBriefStatus = "DRAFT" | "READY" | "CONSUMED" | "ARCHIVED";

export type CampaignBriefRecord = {
  briefId: string;
  status: CampaignBriefStatus;
  objective: string;
  landingUrl: string;
  landingHostname: string;
  notes: string | null;
  briefHash: string;
  brandProfileId: string | null;
  createdAt: string;
  updatedAt: string;
  alreadyExisted?: boolean;
};

export async function saveCustomerCampaignBrief(
  customer: MetaCustomer,
  command: CampaignBriefCommand,
): Promise<{
  briefId: string;
  status: CampaignBriefStatus;
  alreadyExisted: boolean;
}> {
  const admin = createAdminClient();
  const notes = normalizeCampaignBriefNotes(command.notes);
  const landingHostname = campaignBriefLandingHostname(command.landingUrl);
  const briefHash = hashCampaignBriefContent({
    objective: command.objective,
    landingUrl: command.landingUrl,
    notes,
  });

  const { data: activeBrand, error: brandError } = await admin
    .from("brand_profiles")
    .select("id")
    .eq("user_id", customer.userId)
    .eq("platform_account_id", customer.platformAccountId)
    .eq("status", "ACTIVE")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (brandError) {
    serviceError(
      "campaign_brief_brand_lookup_failed",
      500,
      "Das aktive Brand-Profil konnte für den Kampagnen-Brief nicht geprüft werden.",
    );
  }

  const { data, error } = await admin.rpc("put_campaign_brief", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_objective: command.objective,
    p_landing_url: command.landingUrl,
    p_landing_hostname: landingHostname,
    p_brief_hash: briefHash,
    p_notes: notes,
    p_brand_profile_id: activeBrand?.id ?? null,
  });

  const row = firstRpcRow(data);
  if (error || !row || typeof row.brief_id !== "string") {
    rpcFailure("Der Kampagnen-Brief", error?.message);
  }

  const status = String(row.status || "DRAFT");
  if (
    status !== "DRAFT" &&
    status !== "READY" &&
    status !== "CONSUMED" &&
    status !== "ARCHIVED"
  ) {
    rpcFailure("Der Kampagnen-Brief", "unerwarteter Status");
  }

  return {
    briefId: row.brief_id,
    status,
    alreadyExisted: Boolean(row.already_existed),
  };
}

export async function archiveCustomerCampaignBrief(
  customer: MetaCustomer,
  command: CampaignBriefArchiveCommand,
): Promise<{ briefId: string; archived: true }> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("archive_campaign_brief", {
    p_user_id: customer.userId,
    p_platform_account_id: customer.platformAccountId,
    p_brief_id: command.briefId,
  });

  if (error) {
    rpcFailure("Die Brief-Archivierung", error.message);
  }

  if (data !== true) {
    serviceError(
      "campaign_brief_not_found",
      404,
      "Der Kampagnen-Brief wurde nicht gefunden oder ist bereits archiviert.",
    );
  }

  return { briefId: command.briefId, archived: true };
}
