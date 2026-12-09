"use client";

import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  CircleDot,
  FileJson2,
  Globe2,
  ImageDown,
  LoaderCircle,
  PlayCircle,
  ShieldCheck,
} from "lucide-react";

export type AllowedDomainView = {
  id: string;
  hostname: string;
  registrableDomain: string;
  status: "PENDING" | "VERIFIED";
  customerConfirmedAt: string | null;
};

export type ConfirmedPixelView = {
  id: string;
  pixelId: string;
  label: string;
  customEventType: string;
  status: "CONFIRMED";
  customerConfirmedAt: string | null;
  capiViaConnection: boolean;
  capiProbeStatus: "untested" | "ok" | "denied" | "error";
  capiProbeAt: string | null;
  capiProbeDetail: string | null;
};

export type ObjectiveBlueprintView = {
  id: string;
  objective: string;
  name: string;
  version: number;
  status: "DRAFT" | "ACTIVE" | "RETIRED";
  activatedAt: string | null;
};

export type ReadyBrandAssetView = {
  id: string;
  originalFilename: string;
  sourceMetaAssetId: string | null;
  width: number | null;
  height: number | null;
  metaImageHashPresent: boolean;
  parentAssetId: string | null;
  metaFormatKey: string | null;
};

export type SyncedCreativeView = {
  id: string;
  name: string;
  hasImportableImage: boolean;
};

export type RecentLaunchPlanView = {
  id: string;
  status: string;
  createdAt: string;
  /** Held canaries use far-future / infinity not_before while status stays PENDING. */
  notBefore: string | null;
  payloadHash: string | null;
  objective: string | null;
  /** ad_set.promoted_object.custom_event_type of the planned launch, if any. */
  customEventType?: string | null;
  destinationUrl: string | null;
  targetStatus: "ACTIVE" | null;
  budgetType: "DAILY" | "LIFETIME" | null;
  budgetOwnerType: "CAMPAIGN" | "AD_SET" | null;
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
  startTime: string | null;
  endTime: string | null;
  campaignName: string | null;
  adSetName: string | null;
  creativeName: string | null;
  adName: string | null;
  brandAssetIds: string[];
  /** Ad copy from planned creative link_data (customer preview). */
  primaryText: string | null;
  headline: string | null;
  description: string | null;
  /** Full variants from planned creative.asset_feed_spec, when present. */
  primaryTexts?: string[];
  headlines?: string[];
  descriptions?: string[];
};

type HeldLaunchPlanCommon = {
  id: string;
  status: "HELD";
  outcome: "CREATED" | "EXISTING" | null;
  createdAt: string;
  payloadHash: string;
  objective: string;
  destinationUrl: string;
  targetStatus: "ACTIVE";
  campaignName: string;
  adSetName: string;
  creativeName: string;
  adName: string;
  brandAssetIds: string[];
};

type HeldLaunchPlan = HeldLaunchPlanCommon &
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

function planLooksHeld(plan: RecentLaunchPlanView): boolean {
  if (plan.status === "HELD") return true;
  if (plan.status !== "PENDING" || !plan.notBefore) return false;
  if (plan.notBefore.toLowerCase() === "infinity") return true;
  const ms = Date.parse(plan.notBefore);
  return Number.isFinite(ms) && ms > Date.now() + 30 * 24 * 60 * 60 * 1000;
}

function toHeldLaunchPlan(plan: RecentLaunchPlanView): HeldLaunchPlan | null {
  if (
    !planLooksHeld(plan) ||
    !plan.payloadHash ||
    !plan.objective ||
    !plan.destinationUrl ||
    plan.targetStatus !== "ACTIVE" ||
    !plan.campaignName ||
    !plan.adSetName ||
    !plan.creativeName ||
    !plan.adName ||
    plan.brandAssetIds.length < 1
  ) {
    return null;
  }

  const common: HeldLaunchPlanCommon = {
    id: plan.id,
    status: "HELD",
    outcome: null,
    createdAt: plan.createdAt,
    payloadHash: plan.payloadHash,
    objective: plan.objective,
    destinationUrl: plan.destinationUrl,
    targetStatus: "ACTIVE",
    campaignName: plan.campaignName,
    adSetName: plan.adSetName,
    creativeName: plan.creativeName,
    adName: plan.adName,
    brandAssetIds: plan.brandAssetIds,
  };

  if (
    plan.budgetType === "DAILY" &&
    (plan.budgetOwnerType === "CAMPAIGN" || plan.budgetOwnerType === "AD_SET") &&
    plan.dailyBudgetMinor
  ) {
    return {
      ...common,
      budgetType: "DAILY",
      budgetOwnerType: plan.budgetOwnerType,
      dailyBudgetMinor: plan.dailyBudgetMinor,
    };
  }

  if (
    plan.budgetType === "LIFETIME" &&
    plan.budgetOwnerType === "CAMPAIGN" &&
    plan.lifetimeBudgetMinor &&
    plan.startTime &&
    plan.endTime
  ) {
    return {
      ...common,
      budgetType: "LIFETIME",
      budgetOwnerType: "CAMPAIGN",
      lifetimeBudgetMinor: plan.lifetimeBudgetMinor,
      startTime: plan.startTime,
      endTime: plan.endTime,
    };
  }

  return null;
}

export type AutomationOnboardingData = {
  domains: AllowedDomainView[];
  /** Confirmed Meta Pixels for Lead/offsite launches; unused by Traffic. */
  pixels: ConfirmedPixelView[];
  blueprints: ObjectiveBlueprintView[];
  brandAssets: ReadyBrandAssetView[];
  syncedCreatives: SyncedCreativeView[];
  recentLaunchPlans: RecentLaunchPlanView[];
  snapshotReady: boolean;
};

type Props = {
  brandProfileId: string | null;
  currency: string;
  killSwitchMode: "ALLOW" | "FREEZE_WRITES" | "PAUSE_MANAGED";
  policyLaunchReady: boolean;
  writeScopeGranted: boolean;
  data: AutomationOnboardingData;
};

type ApiPayload = Record<string, unknown> & {
  ok?: boolean;
  message?: string;
};

type Notice = { tone: "success" | "error"; message: string } | null;

const OBJECTIVES = [
  "OUTCOME_TRAFFIC",
  "OUTCOME_AWARENESS",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_LEADS",
  "OUTCOME_SALES",
  "OUTCOME_APP_PROMOTION",
] as const;

const DEFAULT_BLUEPRINT = JSON.stringify(
  {
    campaign: { special_ad_categories: [] },
    ad_set: {
      billing_event: "IMPRESSIONS",
      optimization_goal: "LINK_CLICKS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      targeting: { geo_locations: { countries: ["DE"] } },
    },
    creative: {
      object_story_spec: {
        link_data: {
          message: "Mehr erfahren.",
          call_to_action: { type: "LEARN_MORE" },
        },
      },
    },
    ad: {},
  },
  null,
  2,
);

function displayDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("de-DE", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "Europe/Berlin",
      }).format(date);
}

function displayMinorUnits(value: string): string {
  if (!/^[0-9]+$/.test(value)) return "—";
  const padded = value.padStart(3, "0");
  return `${padded.slice(0, -2)},${padded.slice(-2)} €`;
}

async function requestAutomationControl<T extends ApiPayload>(
  method: "POST" | "PUT",
  url: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as T;
  if (!response.ok || !result.ok) {
    throw new Error(
      typeof result.message === "string"
        ? result.message
        : "Das hat leider nicht geklappt. Bitte versuch es noch einmal.",
    );
  }
  return result;
}

function postAutomationControl<T extends ApiPayload>(
  url: string,
  body: Record<string, unknown>,
): Promise<T> {
  return requestAutomationControl<T>("POST", url, body);
}

function putAutomationControl<T extends ApiPayload>(
  url: string,
  body: Record<string, unknown>,
): Promise<T> {
  return requestAutomationControl<T>("PUT", url, body);
}

function NoticeBox({ notice }: { notice: Notice }) {
  if (!notice) return null;
  return (
    <p
      className={`mt-4 rounded-xl px-4 py-3 text-sm font-semibold ${
        notice.tone === "success"
          ? "bg-emerald-50 text-emerald-800"
          : "bg-red-50 text-red-800"
      }`}
      role={notice.tone === "error" ? "alert" : "status"}
    >
      {notice.message}
    </p>
  );
}

function ModuleHeader({
  description,
  icon: Icon,
  title,
}: {
  description: string;
  icon: typeof Globe2;
  title: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-700">
        <Icon className="size-5" />
      </span>
      <div>
        <h3 className="font-extrabold text-slate-950">{title}</h3>
        <p className="mt-1 text-sm leading-6 text-slate-500">{description}</p>
      </div>
    </div>
  );
}

export function AutomationOnboardingControls({
  brandProfileId,
  currency,
  data,
  killSwitchMode,
  policyLaunchReady,
  writeScopeGranted,
}: Props) {
  const router = useRouter();
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [domainNotice, setDomainNotice] = useState<Notice>(null);
  const [blueprintNotice, setBlueprintNotice] = useState<Notice>(null);
  const [assetNotice, setAssetNotice] = useState<Notice>(null);
  const [launchNotice, setLaunchNotice] = useState<Notice>(null);

  const [hostname, setHostname] = useState("");
  const [registrableDomain, setRegistrableDomain] = useState("");
  const [blueprintName, setBlueprintName] = useState("Vorlage Website-Besuche");
  const [objective, setObjective] = useState<(typeof OBJECTIVES)[number]>(
    "OUTCOME_TRAFFIC",
  );
  const [blueprintPayload, setBlueprintPayload] = useState(DEFAULT_BLUEPRINT);
  const [sourceCreativeId, setSourceCreativeId] = useState(
    data.syncedCreatives.find((creative) => creative.hasImportableImage)?.id ?? "",
  );

  const activeBlueprints = data.blueprints.filter(
    (blueprint) => blueprint.status === "ACTIVE",
  );
  const verifiedDomains = data.domains.filter(
    (domain) => domain.status === "VERIFIED",
  );
  const [launchBlueprintId, setLaunchBlueprintId] = useState(
    activeBlueprints[0]?.id ?? "",
  );
  const [launchDomainId, setLaunchDomainId] = useState(
    verifiedDomains[0]?.id ?? "",
  );
  const [launchAssetId, setLaunchAssetId] = useState(
    data.brandAssets[0]?.id ?? "",
  );
  const [budgetType, setBudgetType] = useState<"DAILY" | "LIFETIME">("DAILY");
  const [budgetOwnerType, setBudgetOwnerType] = useState<"CAMPAIGN" | "AD_SET">(
    "AD_SET",
  );
  const [dailyBudget, setDailyBudget] = useState("20.00");
  const [lifetimeBudget, setLifetimeBudget] = useState("15.00");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [campaignName, setCampaignName] = useState("");
  const [adSetName, setAdSetName] = useState("");
  const [creativeName, setCreativeName] = useState("");
  const [adName, setAdName] = useState("");
  const [launchReason, setLaunchReason] = useState("");
  const [launchPreparationConfirmation, setLaunchPreparationConfirmation] =
    useState("");
  const [launchApprovalReason, setLaunchApprovalReason] = useState("");
  const [launchApprovalConfirmation, setLaunchApprovalConfirmation] =
    useState("");
  const [materializedPlan, setMaterializedPlan] = useState<HeldLaunchPlan | null>(
    () => {
      const held = data.recentLaunchPlans
        .map(toHeldLaunchPlan)
        .find((plan): plan is HeldLaunchPlan => Boolean(plan));
      return held ?? null;
    },
  );

  const gateItems = useMemo(
    () => [
      { label: "Meta-Berechtigung", ready: writeScopeGranted },
      { label: "Werbekonto in Euro", ready: currency === "EUR" },
      { label: "Automatik darf Anzeigen starten", ready: policyLaunchReady },
      {
        label: "Sicherheitsmodus „Änderungen anhalten“",
        ready: killSwitchMode === "FREEZE_WRITES",
      },
      { label: "Aktuelle Daten von Meta", ready: data.snapshotReady },
      { label: "Bestätigte Website", ready: verifiedDomains.length > 0 },
      { label: "Aktive Kampagnenvorlage", ready: activeBlueprints.length > 0 },
      { label: "Freigegebenes Werbemittel", ready: data.brandAssets.length > 0 },
      { label: "Markenvorgaben gespeichert", ready: Boolean(brandProfileId) },
    ],
    [
      activeBlueprints.length,
      brandProfileId,
      currency,
      data.brandAssets.length,
      data.snapshotReady,
      killSwitchMode,
      policyLaunchReady,
      verifiedDomains.length,
      writeScopeGranted,
    ],
  );
  const allLaunchGatesReady = gateItems.every((gate) => gate.ready);
  const lifetimeStartMs = Date.parse(startTime);
  const lifetimeEndMs = Date.parse(endTime);
  const lifetimeDurationMs = lifetimeEndMs - lifetimeStartMs;
  const launchBudgetReady =
    budgetType === "DAILY"
      ? dailyBudget.trim().length > 0
      : budgetOwnerType === "CAMPAIGN" &&
        lifetimeBudget.trim().length > 0 &&
        Number.isFinite(lifetimeStartMs) &&
        Number.isFinite(lifetimeEndMs) &&
        lifetimeDurationMs >= 60 * 60 * 1000 &&
        lifetimeDurationMs <= 90 * 24 * 60 * 60 * 1000;

  function refresh() {
    router.refresh();
  }

  async function registerDomain(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPendingAction("domain-register");
    setDomainNotice(null);
    try {
      await postAutomationControl("/api/meta/automation/domain", {
        action: "register",
        hostname,
        registrableDomain,
        verificationMethod: "CUSTOMER_CONFIRMATION",
      });
      setDomainNotice({
        tone: "success",
        message:
          "Die Website ist hinzugefügt. Bitte bestätige sie jetzt noch.",
      });
      refresh();
    } catch (error) {
      setDomainNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "Die Website konnte nicht hinzugefügt werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function confirmDomain(domainId: string) {
    setPendingAction(`domain-confirm:${domainId}`);
    setDomainNotice(null);
    try {
      await postAutomationControl("/api/meta/automation/domain", {
        action: "confirm",
        domainId,
      });
      setDomainNotice({
        tone: "success",
        message: "Die Website ist bestätigt.",
      });
      refresh();
    } catch (error) {
      setDomainNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "Die Website konnte nicht bestätigt werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function saveBlueprint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPendingAction("blueprint-save");
    setBlueprintNotice(null);
    try {
      let payloadTemplate: unknown;
      try {
        payloadTemplate = JSON.parse(blueprintPayload);
      } catch {
        throw new Error("Die Vorlage enthält einen Formatfehler. Bitte prüf die Klammern und Anführungszeichen.");
      }
      await postAutomationControl("/api/meta/automation/blueprint", {
        action: "save",
        objective,
        name: blueprintName,
        payloadTemplate,
        requiredInputs: ["destination_url"],
      });
      setBlueprintNotice({
        tone: "success",
        message: "Die Vorlage ist als Entwurf gespeichert. Aktiviere sie, um sie zu nutzen.",
      });
      refresh();
    } catch (error) {
      setBlueprintNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "Die Vorlage konnte nicht gespeichert werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function activateBlueprint(blueprintId: string) {
    setPendingAction(`blueprint-activate:${blueprintId}`);
    setBlueprintNotice(null);
    try {
      await postAutomationControl("/api/meta/automation/blueprint", {
        action: "activate",
        blueprintId,
      });
      setBlueprintNotice({
        tone: "success",
        message: "Die Vorlage ist jetzt aktiv und ersetzt die vorherige.",
      });
      refresh();
    } catch (error) {
      setBlueprintNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "Die Vorlage konnte nicht aktiviert werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function importAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!brandProfileId) {
      setAssetNotice({ tone: "error", message: "Speichere zuerst deine Markenvorgaben." });
      return;
    }
    setPendingAction("asset-import");
    setAssetNotice(null);
    try {
      await postAutomationControl("/api/meta/automation/asset-import", {
        brandProfileId,
        sourceCreativeId,
      });
      setAssetNotice({
        tone: "success",
        message:
          "Das Werbemittel wurde aus Meta übernommen und steht dir jetzt zur Verfügung.",
      });
      refresh();
    } catch (error) {
      setAssetNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "Das Werbemittel konnte nicht übernommen werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !allLaunchGatesReady ||
      !launchBudgetReady ||
      !brandProfileId ||
      launchPreparationConfirmation !== "AKTIV-LAUNCH VORBEREITEN" ||
      launchReason.trim().length < 12
    ) {
      setLaunchNotice({
        tone: "error",
        message:
          "Das geht erst, wenn alle Punkte oben grün sind und du eine Begründung sowie den Bestätigungstext eingegeben hast.",
      });
      return;
    }
    setPendingAction("launch-prepare");
    setLaunchNotice(null);
    try {
      const launchBudgetPayload =
        budgetType === "DAILY"
          ? { budgetType, budgetOwnerType, dailyBudget }
          : {
              budgetType,
              budgetOwnerType: "CAMPAIGN" as const,
              lifetimeBudget,
              startTime: new Date(startTime).toISOString(),
              endTime: new Date(endTime).toISOString(),
            };
      const result = await postAutomationControl<
        ApiPayload & {
          planId?: string;
          status?: string;
          outcome?: "CREATED" | "EXISTING";
          payloadHash?: string;
          objective?: string;
          destinationUrl?: string;
          targetStatus?: string;
          budgetType?: string;
          budgetOwnerType?: string;
          dailyBudgetMinor?: string;
          lifetimeBudgetMinor?: string;
          startTime?: string;
          endTime?: string;
          campaignName?: string;
          adSetName?: string;
          creativeName?: string;
          adName?: string;
          brandAssetIds?: string[];
          preparedAt?: string;
        }
      >("/api/meta/automation/launch", {
        blueprintId: launchBlueprintId,
        brandProfileId,
        brandAssetId: launchAssetId,
        allowedDomainId: launchDomainId,
        ...launchBudgetPayload,
        destinationUrl,
        campaignName,
        adSetName,
        creativeName,
        adName,
        reason: launchReason,
        confirmation: launchPreparationConfirmation,
      });
      if (
        !result.planId ||
        result.status !== "HELD" ||
        (result.outcome !== "CREATED" && result.outcome !== "EXISTING") ||
        !result.payloadHash ||
        !result.objective ||
        !result.destinationUrl ||
        result.targetStatus !== "ACTIVE" ||
        !result.campaignName ||
        !result.adSetName ||
        !result.creativeName ||
        !result.adName ||
        !result.brandAssetIds?.length ||
        !result.preparedAt
      ) {
        throw new Error("Die Vorschau konnte nicht geladen werden. Bitte versuch es noch einmal.");
      }
      const commonPlan: HeldLaunchPlanCommon = {
        id: result.planId,
        status: "HELD",
        outcome: result.outcome,
        createdAt: result.preparedAt,
        payloadHash: result.payloadHash,
        objective: result.objective,
        destinationUrl: result.destinationUrl,
        targetStatus: "ACTIVE",
        campaignName: result.campaignName,
        adSetName: result.adSetName,
        creativeName: result.creativeName,
        adName: result.adName,
        brandAssetIds: result.brandAssetIds,
      };
      if (result.budgetType === "DAILY") {
        if (
          (result.budgetOwnerType !== "CAMPAIGN" &&
            result.budgetOwnerType !== "AD_SET") ||
          !result.dailyBudgetMinor
        ) {
          throw new Error("Die Vorschau konnte nicht geladen werden. Bitte versuch es noch einmal.");
        }
        setMaterializedPlan({
          ...commonPlan,
          budgetType: "DAILY",
          budgetOwnerType: result.budgetOwnerType,
          dailyBudgetMinor: result.dailyBudgetMinor,
        });
      } else if (result.budgetType === "LIFETIME") {
        if (
          result.budgetOwnerType !== "CAMPAIGN" ||
          !result.lifetimeBudgetMinor ||
          !result.startTime ||
          !result.endTime
        ) {
          throw new Error("Die Vorschau konnte nicht geladen werden. Bitte versuch es noch einmal.");
        }
        setMaterializedPlan({
          ...commonPlan,
          budgetType: "LIFETIME",
          budgetOwnerType: "CAMPAIGN",
          lifetimeBudgetMinor: result.lifetimeBudgetMinor,
          startTime: result.startTime,
          endTime: result.endTime,
        });
      } else {
        throw new Error("Die Budgetart konnte nicht erkannt werden. Bitte versuch es noch einmal.");
      }
      setLaunchPreparationConfirmation("");
      setLaunchApprovalReason(launchReason);
      setLaunchNotice({
        tone: "success",
        message:
          result.outcome === "EXISTING"
            ? "Diese Kampagne war schon vorbereitet. Bei Meta hat sich nichts geändert."
            : "Die Kampagne ist vorbereitet. Bei Meta hat sich noch nichts geändert. Prüf die Zusammenfassung unten und gib sie frei.",
      });
      refresh();
    } catch (error) {
      setLaunchNotice({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Die Kampagne konnte nicht vorbereitet werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function approveLaunch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !materializedPlan ||
      killSwitchMode !== "FREEZE_WRITES" ||
      launchApprovalConfirmation !== "AKTIV-LAUNCH FREIGEBEN" ||
      launchApprovalReason.trim().length < 12
    ) {
      setLaunchNotice({
        tone: "error",
        message:
          "Freigeben geht erst, wenn der Sicherheitsmodus auf „Änderungen anhalten“ steht und du eine Begründung sowie den Bestätigungstext eingegeben hast.",
      });
      return;
    }

    setPendingAction("launch-approve");
    setLaunchNotice(null);
    try {
      const approvalBudgetPayload =
        materializedPlan.budgetType === "DAILY"
          ? {
              budgetType: "DAILY" as const,
              budgetOwnerType: materializedPlan.budgetOwnerType,
              dailyBudgetMinor: materializedPlan.dailyBudgetMinor,
            }
          : {
              budgetType: "LIFETIME" as const,
              budgetOwnerType: "CAMPAIGN" as const,
              lifetimeBudgetMinor: materializedPlan.lifetimeBudgetMinor,
              startTime: materializedPlan.startTime,
              endTime: materializedPlan.endTime,
            };
      const result = await putAutomationControl<
        ApiPayload & {
          approvalId?: string;
          planId?: string;
          planStatus?: string;
          executableAt?: string;
          approvedAt?: string;
        }
      >("/api/meta/automation/launch", {
        planId: materializedPlan.id,
        payloadHash: materializedPlan.payloadHash,
        objective: materializedPlan.objective,
        destinationUrl: materializedPlan.destinationUrl,
        targetStatus: materializedPlan.targetStatus,
        ...approvalBudgetPayload,
        campaignName: materializedPlan.campaignName,
        adSetName: materializedPlan.adSetName,
        creativeName: materializedPlan.creativeName,
        adName: materializedPlan.adName,
        reason: launchApprovalReason,
        confirmation: launchApprovalConfirmation,
      });
      if (
        !result.approvalId ||
        result.planId !== materializedPlan.id ||
        result.planStatus !== "PENDING" ||
        !result.executableAt ||
        !result.approvedAt
      ) {
        throw new Error("Die Freigabe konnte nicht bestätigt werden. Bitte versuch es noch einmal.");
      }
      setLaunchApprovalConfirmation("");
      setMaterializedPlan(null);
      setLaunchNotice({
        tone: "success",
        message:
          "Die Kampagne ist freigegeben. Adbot legt sie bei Meta erst pausiert an und schaltet sie ein, sobald alles geprüft ist.",
      });
      refresh();
    } catch (error) {
      setLaunchNotice({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Die Kampagne konnte nicht freigegeben werden.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  const inputClass =
    "mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-500";
  const buttonClass =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="border-t border-slate-200 bg-slate-50/60 px-5 py-7 sm:px-7">
      <div className="mb-6 max-w-3xl">
        <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-blue-700">
          Eigene Kampagne starten
        </p>
        <h2 className="mt-2 text-xl font-extrabold text-slate-950">
          Alles vorbereiten, Schritt für Schritt
        </h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          Leg hier Website, Vorlage und Werbemittel fest. Adbot startet erst etwas, wenn alles
          vollständig ist, dein Werbekonto in Euro abrechnet und Meta die nötige Berechtigung erteilt hat.
        </p>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
          <ModuleHeader
            description="Füge die Website hinzu, auf die deine Anzeigen führen sollen, und bestätige sie danach. Die Freigabe gilt genau für diese Adresse."
            icon={Globe2}
            title="1. Deine Website"
          />
          <form className="mt-5 grid gap-4 sm:grid-cols-2" onSubmit={registerDomain}>
            <label className="text-sm font-bold text-slate-800">
              Adresse der Website
              <input
                className={inputClass}
                onChange={(event) => setHostname(event.target.value)}
                placeholder="www.example.de"
                required
                value={hostname}
              />
            </label>
            <label className="text-sm font-bold text-slate-800">
              Hauptdomain (ohne www)
              <input
                className={inputClass}
                onChange={(event) => setRegistrableDomain(event.target.value)}
                placeholder="example.de"
                required
                value={registrableDomain}
              />
            </label>
            <button
              className={`${buttonClass} sm:col-span-2 sm:justify-self-end`}
              disabled={Boolean(pendingAction)}
              type="submit"
            >
              <Globe2 className="size-4" />
              {pendingAction === "domain-register" ? "Wird hinzugefügt …" : "Website hinzufügen"}
            </button>
          </form>
          <div className="mt-5 space-y-2">
            {data.domains.length ? (
              data.domains.map((domain) => (
                <div
                  className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between"
                  key={domain.id}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-extrabold text-slate-900">{domain.hostname}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {domain.status === "PENDING" ? "Noch nicht bestätigt" : "Bestätigt"} · {domain.registrableDomain} · {displayDate(domain.customerConfirmedAt)}
                    </p>
                  </div>
                  {domain.status === "PENDING" ? (
                    <button
                      className={buttonClass}
                      disabled={Boolean(pendingAction) || !writeScopeGranted || currency !== "EUR"}
                      onClick={() => confirmDomain(domain.id)}
                      type="button"
                    >
                      {pendingAction === `domain-confirm:${domain.id}` ? (
                        <LoaderCircle className="size-4 animate-spin" />
                      ) : (
                        <ShieldCheck className="size-4" />
                      )}
                      Bestätigen
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-xs font-extrabold text-emerald-700">
                      <Check className="size-4" /> Bestätigt
                    </span>
                  )}
                </div>
              ))
            ) : (
              <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">
                Noch keine Website hinzugefügt.
              </p>
            )}
          </div>
          <NoticeBox notice={domainNotice} />
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
          <ModuleHeader
            description="Für Fortgeschrittene: Die Vorlage legt fest, wie Adbot neue Kampagnen anlegt. Speichern erstellt einen Entwurf, Aktivieren ersetzt die bisherige Vorlage."
            icon={FileJson2}
            title="2. Kampagnenvorlage"
          />
          <form className="mt-5" onSubmit={saveBlueprint}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-bold text-slate-800">
                Name
                <input
                  className={inputClass}
                  maxLength={255}
                  onChange={(event) => setBlueprintName(event.target.value)}
                  required
                  value={blueprintName}
                />
              </label>
              <label className="text-sm font-bold text-slate-800">
                Kampagnenziel
                <select
                  className={inputClass}
                  onChange={(event) =>
                    setObjective(event.target.value as (typeof OBJECTIVES)[number])
                  }
                  value={objective}
                >
                  {OBJECTIVES.map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="mt-4 block text-sm font-bold text-slate-800">
              Technische Vorlage (nur für Fortgeschrittene)
              <textarea
                className={`${inputClass} min-h-64 font-mono text-xs leading-5`}
                onChange={(event) => setBlueprintPayload(event.target.value)}
                spellCheck={false}
                value={blueprintPayload}
              />
            </label>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              Die Ziel-Website fragt Adbot beim Start ab. Budget, Status, Facebook-Seite
              und Bild setzt Adbot automatisch.
            </p>
            <button
              className={`${buttonClass} mt-4 w-full sm:w-auto`}
              disabled={Boolean(pendingAction)}
              type="submit"
            >
              <FileJson2 className="size-4" />
              {pendingAction === "blueprint-save" ? "Wird gespeichert …" : "Als Entwurf speichern"}
            </button>
          </form>
          <div className="mt-5 space-y-2">
            {data.blueprints.map((blueprint) => (
              <div
                className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between"
                key={blueprint.id}
              >
                <div>
                  <p className="text-sm font-extrabold text-slate-900">
                    {blueprint.name} · v{blueprint.version}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {blueprint.objective} · {blueprint.status === "ACTIVE" ? "Aktiv" : blueprint.status === "DRAFT" ? "Entwurf" : "Archiviert"}
                  </p>
                </div>
                {blueprint.status === "DRAFT" ? (
                  <button
                    className={buttonClass}
                    disabled={Boolean(pendingAction) || !writeScopeGranted || currency !== "EUR"}
                    onClick={() => activateBlueprint(blueprint.id)}
                    type="button"
                  >
                    <PlayCircle className="size-4" /> Aktivieren
                  </button>
                ) : (
                  <span className="text-xs font-extrabold text-emerald-700">Aktiv</span>
                )}
              </div>
            ))}
          </div>
          <NoticeBox notice={blueprintNotice} />
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
          <ModuleHeader
            description="Übernimm ein Bild aus einer Anzeige, die schon in diesem Werbekonto existiert."
            icon={ImageDown}
            title="3. Vorhandenes Werbemittel"
          />
          <form className="mt-5" onSubmit={importAsset}>
            <label className="block text-sm font-bold text-slate-800">
              Anzeige aus deinem Werbekonto
              <select
                className={inputClass}
                onChange={(event) => setSourceCreativeId(event.target.value)}
                required
                value={sourceCreativeId}
              >
                <option value="">Anzeige wählen</option>
                {data.syncedCreatives.map((creative) => (
                  <option
                    disabled={!creative.hasImportableImage}
                    key={creative.id}
                    value={creative.id}
                  >
                    {creative.name} · {creative.id}
                    {creative.hasImportableImage ? "" : " · kein Bild"}
                  </option>
                ))}
              </select>
            </label>
            <button
              className={`${buttonClass} mt-4 w-full sm:w-auto`}
              disabled={
                Boolean(pendingAction) ||
                !brandProfileId ||
                !sourceCreativeId ||
                !writeScopeGranted ||
                currency !== "EUR"
              }
              type="submit"
            >
              <ImageDown className="size-4" />
              {pendingAction === "asset-import" ? "Wird übernommen …" : "Übernehmen"}
            </button>
          </form>
          <div className="mt-5 grid gap-2 sm:grid-cols-2">
            {data.brandAssets.map((asset) => (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4" key={asset.id}>
                <p className="truncate text-sm font-extrabold text-slate-900">{asset.originalFilename}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {asset.width ?? "?"} × {asset.height ?? "?"} · {asset.metaImageHashPresent ? "Bereits bei Meta" : "Wird beim Start hochgeladen"}
                </p>
              </div>
            ))}
          </div>
          <NoticeBox notice={assetNotice} />
        </section>

        <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-sm sm:p-6">
          <ModuleHeader
            description="Adbot bereitet die Kampagne zuerst nur vor. Erst nach deiner Freigabe legt Adbot sie bei Meta an, prüft alles und schaltet sie dann ein."
            icon={PlayCircle}
            title="4. Kampagne starten"
          />
          <div className="mt-5 grid gap-2 sm:grid-cols-3">
            {gateItems.map((gate) => (
              <div
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold ${
                  gate.ready
                    ? "bg-emerald-50 text-emerald-800"
                    : "bg-amber-50 text-amber-900"
                }`}
                key={gate.label}
              >
                {gate.ready ? <Check className="size-3.5" /> : <AlertTriangle className="size-3.5" />}
                {gate.label}
              </div>
            ))}
          </div>

          <form className="mt-5" onSubmit={launch}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-bold text-slate-800">
                Kampagnenvorlage
                <select className={inputClass} onChange={(event) => setLaunchBlueprintId(event.target.value)} value={launchBlueprintId}>
                  <option value="">Vorlage wählen</option>
                  {activeBlueprints.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.objective}</option>)}
                </select>
              </label>
              <label className="text-sm font-bold text-slate-800">
                Website
                <select className={inputClass} onChange={(event) => setLaunchDomainId(event.target.value)} value={launchDomainId}>
                  <option value="">Website wählen</option>
                  {verifiedDomains.map((item) => <option key={item.id} value={item.id}>{item.hostname}</option>)}
                </select>
              </label>
              <label className="text-sm font-bold text-slate-800">
                Werbemittel
                <select className={inputClass} onChange={(event) => setLaunchAssetId(event.target.value)} value={launchAssetId}>
                  <option value="">Werbemittel wählen</option>
                  {data.brandAssets.map((item) => <option key={item.id} value={item.id}>{item.originalFilename}</option>)}
                </select>
              </label>
              <label className="text-sm font-bold text-slate-800">
                Budgetart
                <select
                  className={inputClass}
                  onChange={(event) => {
                    const nextBudgetType = event.target.value as "DAILY" | "LIFETIME";
                    setBudgetType(nextBudgetType);
                    if (nextBudgetType === "LIFETIME") {
                      setBudgetOwnerType("CAMPAIGN");
                    }
                  }}
                  value={budgetType}
                >
                  <option value="DAILY">Tagesbudget</option>
                  <option value="LIFETIME">Gesamtbudget für einen festen Zeitraum</option>
                </select>
              </label>
              <label className="text-sm font-bold text-slate-800">
                Budget gilt für
                <select
                  className={inputClass}
                  disabled={budgetType === "LIFETIME"}
                  onChange={(event) =>
                    setBudgetOwnerType(event.target.value as "CAMPAIGN" | "AD_SET")
                  }
                  value={budgetOwnerType}
                >
                  <option value="AD_SET">Anzeigengruppe</option>
                  <option value="CAMPAIGN">Gesamte Kampagne</option>
                </select>
                {budgetType === "LIFETIME" ? (
                  <span className="mt-2 block text-xs font-medium leading-5 text-slate-500">
                    Ein Gesamtbudget gilt immer für die ganze Kampagne.
                  </span>
                ) : null}
              </label>
              {budgetType === "DAILY" ? (
                <label className="text-sm font-bold text-slate-800">
                  Tagesbudget in Euro
                  <input
                    className={inputClass}
                    inputMode="decimal"
                    onChange={(event) => setDailyBudget(event.target.value)}
                    required
                    value={dailyBudget}
                  />
                </label>
              ) : (
                <>
                  <label className="text-sm font-bold text-slate-800">
                    Gesamtbudget in Euro
                    <input
                      className={inputClass}
                      inputMode="decimal"
                      onChange={(event) => setLifetimeBudget(event.target.value)}
                      required
                      value={lifetimeBudget}
                    />
                  </label>
                  <label className="text-sm font-bold text-slate-800">
                    Startzeit
                    <input
                      className={inputClass}
                      onChange={(event) => setStartTime(event.target.value)}
                      required
                      step={60}
                      type="datetime-local"
                      value={startTime}
                    />
                  </label>
                  <label className="text-sm font-bold text-slate-800">
                    Endzeit
                    <input
                      className={inputClass}
                      onChange={(event) => setEndTime(event.target.value)}
                      required
                      step={60}
                      type="datetime-local"
                      value={endTime}
                    />
                  </label>
                  <p className="text-xs font-medium leading-5 text-slate-500 sm:col-span-2">
                    Die Kampagne muss mindestens 1 Stunde und höchstens 90 Tage laufen. Meta
                    verteilt das Gesamtbudget selbst über den Zeitraum.
                  </p>
                </>
              )}
              <label className="text-sm font-bold text-slate-800">
                Ziel-Link (mit https://)
                <input className={inputClass} onChange={(event) => setDestinationUrl(event.target.value)} placeholder="https://www.example.de/angebot" required type="url" value={destinationUrl} />
              </label>
              <label className="text-sm font-bold text-slate-800">
                Kampagnenname · optional
                <input className={inputClass} maxLength={240} onChange={(event) => setCampaignName(event.target.value)} value={campaignName} />
              </label>
              <label className="text-sm font-bold text-slate-800">
                Name der Anzeigengruppe · optional
                <input className={inputClass} maxLength={240} onChange={(event) => setAdSetName(event.target.value)} value={adSetName} />
              </label>
              <label className="text-sm font-bold text-slate-800">
                Name des Werbemittels · optional
                <input className={inputClass} maxLength={240} onChange={(event) => setCreativeName(event.target.value)} value={creativeName} />
              </label>
              <label className="text-sm font-bold text-slate-800">
                Anzeigenname · optional
                <input className={inputClass} maxLength={240} onChange={(event) => setAdName(event.target.value)} value={adName} />
              </label>
              <label className="text-sm font-bold text-slate-800 sm:col-span-2">
                Warum startest du diese Kampagne?
                <textarea
                  className={inputClass}
                  maxLength={500}
                  minLength={12}
                  onChange={(event) => setLaunchReason(event.target.value)}
                  required
                  rows={3}
                  value={launchReason}
                />
              </label>
              <label className="text-sm font-bold text-slate-800 sm:col-span-2">
                Zur Sicherheit bitte „AKTIV-LAUNCH VORBEREITEN“ eintippen
                <input
                  autoComplete="off"
                  className={inputClass}
                  onChange={(event) =>
                    setLaunchPreparationConfirmation(event.target.value)
                  }
                  placeholder="AKTIV-LAUNCH VORBEREITEN"
                  required
                  value={launchPreparationConfirmation}
                />
              </label>
            </div>

            <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-950">
              Dieser Schritt bereitet die Kampagne nur vor. Bei Meta wird noch nichts angelegt
              und es entstehen keine Kosten.
            </div>
            <button
              className={`${buttonClass} mt-4 w-full bg-slate-950 hover:bg-slate-800`}
              disabled={
                Boolean(pendingAction) ||
                !allLaunchGatesReady ||
                !launchBudgetReady ||
                launchPreparationConfirmation !== "AKTIV-LAUNCH VORBEREITEN" ||
                launchReason.trim().length < 12 ||
                !launchBlueprintId ||
                !launchDomainId ||
                !launchAssetId
              }
              type="submit"
            >
              {pendingAction === "launch-prepare" ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <CircleDot className="size-4" />
              )}
              {pendingAction === "launch-prepare"
                ? "Wird vorbereitet …"
                : "Kampagne vorbereiten"}
            </button>
          </form>
          <NoticeBox notice={launchNotice} />

          {materializedPlan ? (
            <div className="mt-5 rounded-2xl border border-amber-300 bg-amber-50 p-5 text-amber-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em]">
                  Vorbereitete Kampagne
                </p>
                <span className="rounded-full bg-amber-200 px-3 py-1 text-xs font-extrabold">
                  Noch nicht bei Meta
                </span>
              </div>
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="font-extrabold">Nummer</dt>
                  <dd className="mt-1 break-all font-mono text-xs">{materializedPlan.id}</dd>
                </div>
                <div>
                  <dt className="font-extrabold">Vorbereitet</dt>
                  <dd className="mt-1">{displayDate(materializedPlan.createdAt)}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="font-extrabold">Prüfnummer</dt>
                  <dd className="mt-1 break-all font-mono text-xs">
                    {materializedPlan.payloadHash}
                  </dd>
                </div>
                <div>
                  <dt className="font-extrabold">Kampagnenziel</dt>
                  <dd className="mt-1">{materializedPlan.objective}</dd>
                </div>
                <div>
                  <dt className="font-extrabold">Budgetart</dt>
                  <dd className="mt-1">
                    {materializedPlan.budgetType === "DAILY"
                      ? "Tagesbudget"
                      : "Gesamtbudget für einen festen Zeitraum"}
                  </dd>
                </div>
                {materializedPlan.budgetType === "DAILY" ? (
                  <div>
                    <dt className="font-extrabold">Tagesbudget</dt>
                    <dd className="mt-1">
                      {displayMinorUnits(materializedPlan.dailyBudgetMinor)} · {materializedPlan.budgetOwnerType === "CAMPAIGN" ? "gesamte Kampagne" : "Anzeigengruppe"}
                    </dd>
                  </div>
                ) : (
                  <>
                    <div>
                      <dt className="font-extrabold">Gesamtbudget</dt>
                      <dd className="mt-1">
                        {displayMinorUnits(materializedPlan.lifetimeBudgetMinor)} · gesamte Kampagne
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="font-extrabold">Feste Laufzeit</dt>
                      <dd className="mt-1">
                        {displayDate(materializedPlan.startTime)} bis {displayDate(materializedPlan.endTime)} (deutsche Zeit)
                      </dd>
                      <dd className="mt-1 break-all font-mono text-xs">
                        {materializedPlan.startTime} → {materializedPlan.endTime} · UTC
                      </dd>
                    </div>
                  </>
                )}
                <div>
                  <dt className="font-extrabold">Status nach dem Start</dt>
                  <dd className="mt-1 font-extrabold text-red-800">{materializedPlan.targetStatus === "ACTIVE" ? "Läuft" : "Pausiert"}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="font-extrabold">Ziel-URL</dt>
                  <dd className="mt-1 break-all">{materializedPlan.destinationUrl}</dd>
                </div>
                <div>
                  <dt className="font-extrabold">Kampagne</dt>
                  <dd className="mt-1">{materializedPlan.campaignName}</dd>
                </div>
                <div>
                  <dt className="font-extrabold">Anzeigengruppe</dt>
                  <dd className="mt-1">{materializedPlan.adSetName}</dd>
                </div>
                <div>
                  <dt className="font-extrabold">Werbemittel</dt>
                  <dd className="mt-1">{materializedPlan.creativeName}</dd>
                </div>
                <div>
                  <dt className="font-extrabold">Anzeige</dt>
                  <dd className="mt-1">{materializedPlan.adName}</dd>
                </div>
              </dl>

              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold leading-6 text-red-950">
                Achtung, ab dieser Freigabe entstehen echte Werbekosten. Adbot legt die Kampagne
                bei Meta zuerst pausiert an, prüft Budget, Laufzeit und alle Einstellungen und
                schaltet sie erst dann ein. Passt etwas nicht, stoppt Adbot sofort und hält alle
                weiteren Änderungen an.
              </div>

              <form className="mt-4" onSubmit={approveLaunch}>
                <label className="text-sm font-bold">
                  Warum gibst du die Kampagne frei?
                  <textarea
                    className={inputClass}
                    maxLength={500}
                    minLength={12}
                    onChange={(event) => setLaunchApprovalReason(event.target.value)}
                    required
                    rows={3}
                    value={launchApprovalReason}
                  />
                </label>
                <label className="mt-4 block text-sm font-bold">
                  Zur Sicherheit bitte „AKTIV-LAUNCH FREIGEBEN“ eintippen
                  <input
                    autoComplete="off"
                    className={inputClass}
                    onChange={(event) =>
                      setLaunchApprovalConfirmation(event.target.value)
                    }
                    placeholder="AKTIV-LAUNCH FREIGEBEN"
                    required
                    value={launchApprovalConfirmation}
                  />
                </label>
                <button
                  className={`${buttonClass} mt-4 w-full bg-red-700 hover:bg-red-800`}
                  disabled={
                    Boolean(pendingAction) ||
                    killSwitchMode !== "FREEZE_WRITES" ||
                    launchApprovalReason.trim().length < 12 ||
                    launchApprovalConfirmation !== "AKTIV-LAUNCH FREIGEBEN"
                  }
                  type="submit"
                >
                  {pendingAction === "launch-approve" ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="size-4" />
                  )}
                  {pendingAction === "launch-approve"
                    ? "Wird geprüft …"
                    : "Kampagne freigeben und starten"}
                </button>
              </form>
            </div>
          ) : null}

          {data.recentLaunchPlans.length ? (
            <div className="mt-5">
              <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-slate-500">Zuletzt vorbereitete Kampagnen</p>
              <div className="mt-2 space-y-2">
                {data.recentLaunchPlans.map((plan) => (
                  <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-100 px-3 py-2" key={plan.id}>
                    <span className="min-w-0 truncate font-mono text-xs text-slate-700">{plan.id}</span>
                    <span className="shrink-0 text-xs font-extrabold text-slate-800">{plan.status === "RECONCILED" || plan.status === "SUCCEEDED" ? "Live" : plan.status === "HELD" ? "Vorbereitet" : plan.status === "FAILED" || plan.status === "REJECTED" || plan.status === "BLOCKED" ? "Fehlgeschlagen" : plan.status === "CANCELLED" ? "Abgebrochen" : "In Arbeit"} · {displayDate(plan.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
