"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  ImagePlus,
  LoaderCircle,
  PlayCircle,
  Rocket,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import type {
  AutomationOnboardingData,
  RecentLaunchPlanView,
} from "@/components/AutomationOnboardingControls";
import {
  CreativePickerModal,
  type PickerAsset,
} from "@/components/CreativePickerModal";
import { CreativeTextVariantFields } from "@/components/CreativeTextVariantFields";
import { DynamicCreativeImagesField } from "@/components/DynamicCreativeImagesField";
import { SelectedCreativesByFormat } from "@/components/SelectedCreativesByFormat";
import {
  MetaAdPreviewGallery,
  type MetaAdPreviewCard,
} from "@/components/MetaAdPreviewGallery";
import { buildMetaAdPreviewCombinations } from "@/lib/meta/ad-preview-combinations";
import {
  fallbackCountryCode,
  toMetaEmploymentAdSetTargeting,
  toMetaAdSetTargeting,
  type MetaAdSetTargeting,
} from "@/lib/campaign-geo/adapters";
import { fetchCampaignGeoTarget } from "@/lib/campaign-geo/client";
import type { FunnelPurposeHint } from "@/lib/funnel-purpose-hint-types";
import { buildLinkCreativeBlueprintParts } from "@/lib/meta/creative-text-variants";
import {
  MetaAdDeliveryFields,
  useMetaAdDelivery,
} from "@/components/MetaAdDeliveryFields";
import { adDeliveryIssue, applyAdDeliveryToAdSet } from "@/lib/meta/ad-delivery";
import {
  DEFAULT_META_URL_TAGS,
  metaUrlTagsForDestinations,
} from "@/lib/meta/conversion-events";
import {
  MAX_DYNAMIC_CREATIVE_IMAGES,
  normalizeLaunchAssetIds,
  resolveDynamicCreativeAssetIds,
  type LaunchLibraryAsset,
} from "@/lib/meta/creative-image-variants";

type Notice = { tone: "success" | "error"; message: string } | null;

type HeldPlan = {
  id: string;
  payloadHash: string;
  objective: string;
  destinationUrl: string;
  campaignName: string;
  adSetName: string;
  creativeName: string;
  adName: string;
  brandAssetIds: string[];
  budgetType: "DAILY";
  budgetOwnerType: "CAMPAIGN" | "AD_SET";
  dailyBudgetMinor: string;
  primaryTexts: string[];
  headlines: string[];
  descriptions: string[];
  structuralAdCount: 1 | 2;
  structuralAdSetCount?: 1 | 2;
  structuralAds?: Array<{
    message: string;
    name: string;
    description: string;
  }>;
  dynamicCreativeImages?: boolean;
  variantDestinationUrl?: string;
  useMetaExperiment?: boolean;
};

/** Same realistic Meta ad cards as the lead campaign preview. */
function buildHeldPlanPreview(plan: HeldPlan): {
  cards: MetaAdPreviewCard[];
  total: number;
  isTruncated: boolean;
  mode: "single" | "dynamic" | "structural";
} {
  if (plan.structuralAdCount === 2 && plan.structuralAds) {
    const assetId = plan.brandAssetIds[0];
    const cards: MetaAdPreviewCard[] = assetId
      ? plan.structuralAds.slice(0, 2).map((ad, index) => ({
          assetId,
          primaryText: ad.message || "Anzeigentext",
          headline: ad.name || "Überschrift",
          description: ad.description,
          destinationUrl:
            index === 1 && plan.variantDestinationUrl
              ? plan.variantDestinationUrl
              : plan.destinationUrl,
          previewLabel: `Anzeige ${index + 1}${
            plan.structuralAdSetCount === 2 ? ` · Anzeigengruppe ${index + 1}` : ""
          }`,
        }))
      : [];
    return { cards, total: cards.length, isTruncated: false, mode: "structural" };
  }
  const combinations = buildMetaAdPreviewCombinations({
    assetIds: plan.brandAssetIds,
    primaryTexts: plan.primaryTexts,
    headlines: plan.headlines,
    descriptions: plan.descriptions,
    defaultPrimaryText: "Mehr erfahren.",
    defaultHeadline: "Jetzt mehr erfahren",
  });
  return {
    cards: combinations.combinations.map((combination) => ({
      ...combination,
      destinationUrl: plan.destinationUrl,
    })),
    total: combinations.totalCombinationCount,
    isTruncated: combinations.isTruncated,
    mode:
      plan.dynamicCreativeImages || combinations.totalCombinationCount > 1
        ? "dynamic"
        : "single",
  };
}

function objectiveLabel(objective: string): string {
  if (objective === "OUTCOME_TRAFFIC") {
    return "Traffic (Landingpage-Aufrufe)";
  }
  if (objective === "OUTCOME_LEADS") {
    return "Lead-Generierung";
  }
  return objective;
}

function friendlyCampaignLabel(name: string): string {
  // Strip technical stamp / hash noise for customers.
  const trimmed = name.replace(/\s*\[[0-9a-f-]{8,}\]\s*$/i, "").trim();
  const withoutStamp = trimmed.replace(
    /\s+\d{4}-\d{2}-\d{2}T[\d-]+$/i,
    "",
  );
  return withoutStamp.trim() || "Traffic-Kampagne";
}

export type LaunchAdActorOption = {
  id: string;
  label: string;
};

type Props = {
  brandProfileId: string | null;
  currency: string;
  killSwitchMode: "ALLOW" | "FREEZE_WRITES" | "PAUSE_MANAGED";
  policyLaunchReady: boolean;
  writeScopeGranted: boolean;
  data: AutomationOnboardingData;
  initialAssetId?: string | null;
  facebookPages?: LaunchAdActorOption[];
  instagramAccounts?: LaunchAdActorOption[];
  initialFacebookPageId?: string | null;
  initialInstagramActorId?: string | null;
  initialDestinationUrl?: string | null;
  initialPrimaryText?: string | null;
  initialHeadline?: string | null;
  initialDescription?: string | null;
  funnelPurposeHint?: FunnelPurposeHint | null;
};

const DEFAULT_TRAFFIC_BLUEPRINT = {
  campaign: { special_ad_categories: [] as string[] },
  ad_set: {
    billing_event: "IMPRESSIONS",
    optimization_goal: "LANDING_PAGE_VIEWS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    destination_type: "WEBSITE",
    targeting: { geo_locations: { countries: ["DE"] } } as MetaAdSetTargeting,
  },
  creative: {
    object_story_spec: {
      link_data: {
        message: "Mehr erfahren.",
        name: "Jetzt mehr erfahren",
        description: "",
        call_to_action: { type: "LEARN_MORE" },
      },
    },
  },
  ad: {},
};

/** Protocol-only; never shown in the customer dashboard. */
const PROTOCOL_APPROVE_REASON =
  "Kontrollierter Traffic-Canary mit hochgeladenem Creative";


/** Soft Meta guidance — hard caps stay generous so longer copy is still allowed. */
const COPY_LIMITS = {
  primary: { recommended: 125, max: 500 },
  headline: { recommended: 40, max: 255 },
  description: { recommended: 30, max: 255 },
} as const;

function copyLengthHint(value: string, recommended: number, max: number): string {
  const length = value.length;
  const tone =
    length === 0
      ? "noch leer"
      : length <= recommended
        ? "im empfohlenen Bereich"
        : "länger als empfohlen — oft ok, kürzer wirkt meist klarer";
  return `${length}/${max} Zeichen · Meta empfiehlt ca. ${recommended} · ${tone}`;
}

async function apiJson<T extends Record<string, unknown> = Record<string, unknown>>(
  method: "POST" | "PUT",
  url: string,
  body: Record<string, unknown>,
): Promise<T & { ok?: boolean; message?: string }> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as T & {
    ok?: boolean;
    message?: string;
  };
  if (!response.ok || !result.ok) {
    throw new Error(
      typeof result.message === "string"
        ? result.message
        : "Das hat leider nicht geklappt. Bitte versuch es noch einmal.",
    );
  }
  return result;
}

function guessRegistrableDomain(hostname: string): string {
  const parts = hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .split(".")
    .filter(Boolean);
  if (parts.length <= 2) {
    return parts.join(".");
  }
  const lastTwo = parts.slice(-2).join(".");
  const multiTld = new Set(["co.uk", "com.au", "co.at", "com.br"]);
  if (multiTld.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

function parseLandingUrl(raw: string): { href: string; hostname: string } {
  const url = new URL(raw.trim());
  if (url.protocol !== "https:") {
    throw new Error("Die Zielseite muss mit https:// beginnen.");
  }
  if (url.username || url.password || url.port || url.hash) {
    throw new Error(
      "Bitte nutze eine normale Webadresse ohne Zusätze wie Benutzername, Passwort oder #.",
    );
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname.includes(".")) {
    throw new Error("Die Zielseite ist keine gültige, öffentlich erreichbare Webadresse.");
  }
  return { href: url.toString(), hostname };
}

function displayMinor(value: string): string {
  if (!/^[0-9]+$/.test(value)) return "—";
  const padded = value.padStart(3, "0");
  return `${padded.slice(0, -2)},${padded.slice(-2)} €`;
}

function planLooksHeld(plan: RecentLaunchPlanView): boolean {
  if (plan.status === "HELD") return true;
  if (plan.status !== "PENDING") return false;
  if (!plan.notBefore) return false;
  if (plan.notBefore.toLowerCase() === "infinity") return true;
  const ms = Date.parse(plan.notBefore);
  return Number.isFinite(ms) && ms > Date.now() + 30 * 24 * 60 * 60 * 1000;
}

function toHeldFromRecent(plan: RecentLaunchPlanView): HeldPlan | null {
  if (
    !planLooksHeld(plan) ||
    !plan.payloadHash ||
    plan.objective !== "OUTCOME_TRAFFIC" ||
    !plan.destinationUrl ||
    plan.targetStatus !== "ACTIVE" ||
    plan.budgetType !== "DAILY" ||
    (plan.budgetOwnerType !== "CAMPAIGN" && plan.budgetOwnerType !== "AD_SET") ||
    !plan.dailyBudgetMinor ||
    !plan.campaignName ||
    !plan.adSetName ||
    !plan.creativeName ||
    !plan.adName ||
    plan.brandAssetIds.length < 1
  ) {
    return null;
  }
  return {
    id: plan.id,
    payloadHash: plan.payloadHash,
    objective: plan.objective,
    destinationUrl: plan.destinationUrl,
    campaignName: plan.campaignName,
    adSetName: plan.adSetName,
    creativeName: plan.creativeName,
    adName: plan.adName,
    brandAssetIds: plan.brandAssetIds,
    budgetType: "DAILY",
    budgetOwnerType: plan.budgetOwnerType,
    dailyBudgetMinor: plan.dailyBudgetMinor,
    primaryTexts: plan.primaryText ? [plan.primaryText] : [""],
    headlines: plan.headline ? [plan.headline] : [""],
    descriptions: plan.description ? [plan.description] : [""],
    structuralAdCount: 1,
    structuralAdSetCount: 1,
    dynamicCreativeImages: plan.brandAssetIds.length > 1,
  };
}

export function TrafficLaunchCanary({
  brandProfileId,
  currency,
  killSwitchMode,
  policyLaunchReady,
  writeScopeGranted,
  data,
  initialAssetId = null,
  facebookPages = [],
  instagramAccounts = [],
  initialFacebookPageId = null,
  initialInstagramActorId = null,
  initialDestinationUrl = null,
  initialPrimaryText = null,
  initialHeadline = null,
  initialDescription = null,
  funnelPurposeHint = null,
}: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [suggestPending, setSuggestPending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [prepareElapsedSec, setPrepareElapsedSec] = useState(0);
  const [destinationUrl, setDestinationUrl] = useState(
    initialDestinationUrl?.trim() ?? "",
  );
  const [dailyBudget, setDailyBudget] = useState("20.00");
  const [facebookPageId, setFacebookPageId] = useState(
    initialFacebookPageId &&
      facebookPages.some((page) => page.id === initialFacebookPageId)
      ? initialFacebookPageId
      : (facebookPages[0]?.id ?? ""),
  );
  const [instagramActorId, setInstagramActorId] = useState(
    initialInstagramActorId &&
      instagramAccounts.some((account) => account.id === initialInstagramActorId)
      ? initialInstagramActorId
      : (instagramAccounts[0]?.id ?? ""),
  );
  const delivery = useMetaAdDelivery({
    suggestedName: facebookPages.find((page) => page.id === facebookPageId)?.label ?? "",
  });
  const [primaryTexts, setPrimaryTexts] = useState<string[]>([
    initialPrimaryText?.trim() || "Mehr erfahren.",
  ]);
  const [headlines, setHeadlines] = useState<string[]>([
    initialHeadline?.trim() || "Jetzt mehr erfahren",
  ]);
  const [descriptions, setDescriptions] = useState<string[]>([
    initialDescription?.trim() || "",
  ]);
  const [structuralMode, setStructuralMode] = useState<
    "off" | "two_ads" | "two_ad_sets" | "funnel_split"
  >("off");
  const structuralOn = structuralMode !== "off";
  const [variantDestinationUrl, setVariantDestinationUrl] = useState("");
  // UTM-Parameter: standardmäßig an, pro Kampagne abschaltbar.
  const [urlTagsEnabled, setUrlTagsEnabled] = useState(true);
  const [useMetaExperiment, setUseMetaExperiment] = useState(false);
  const [pendingStudyPlanId, setPendingStudyPlanId] = useState<string | null>(
    null,
  );
  const [dynamicCreativeImages, setDynamicCreativeImages] = useState(false);
  const [includeFormatSiblings, setIncludeFormatSiblings] = useState(true);
  const [extraAssetIds, setExtraAssetIds] = useState<string[]>([]);
  const [ad2Primary, setAd2Primary] = useState("Mehr erfahren — Variante B.");
  const [ad2Headline, setAd2Headline] = useState("Jetzt entdecken");
  const [ad2Description, setAd2Description] = useState("");
  const [pickerAssets, setPickerAssets] = useState<PickerAsset[]>(() =>
    data.brandAssets.map((asset) => ({
      id: asset.id,
      originalFilename: asset.originalFilename,
      width: asset.width,
      height: asset.height,
      label: null,
    })),
  );
  const [assetId, setAssetId] = useState(
    initialAssetId &&
      data.brandAssets.some((asset) => asset.id === initialAssetId)
      ? initialAssetId
      : (data.brandAssets[0]?.id ?? ""),
  );
  const libraryAssets: LaunchLibraryAsset[] = pickerAssets.map((asset) => {
    const fromDashboard = data.brandAssets.find((row) => row.id === asset.id);
    return {
      id: asset.id,
      originalFilename: asset.originalFilename,
      width: asset.width,
      height: asset.height,
      parentAssetId: fromDashboard?.parentAssetId ?? null,
      metaFormatKey: fromDashboard?.metaFormatKey ?? null,
    };
  });
  const resolvedDynamicAssets = resolveDynamicCreativeAssetIds({
    primaryId: assetId,
    extraIds: extraAssetIds,
    library: libraryAssets,
    includeFormatSiblings: dynamicCreativeImages && includeFormatSiblings,
  });
  const pickerSelectedAssetIds = normalizeLaunchAssetIds(
    [assetId, ...extraAssetIds],
    { max: MAX_DYNAMIC_CREATIVE_IMAGES },
  );
  function applyCreativeSelection(ids: string[]) {
    setAssetId(ids[0] ?? "");
    setExtraAssetIds(ids.slice(1));
    setDynamicCreativeImages(ids.length > 1);
    if (ids.length > 1) setStructuralMode("off");
  }
  const selectedAsset =
    pickerAssets.find((asset) => asset.id === assetId) ?? null;
  const [heldPlan, setHeldPlan] = useState<HeldPlan | null>(() => {
    for (const plan of data.recentLaunchPlans) {
      const held = toHeldFromRecent(plan);
      if (held) return held;
    }
    return null;
  });
  const prepareInFlight = pending && !heldPlan;
  const [launchState, setLaunchState] = useState<"IDLE" | "QUEUED" | "ACTIVE">(
    "IDLE",
  );
  const launchSucceeded = launchState !== "IDLE";

  const gates = useMemo(
    () => [
      { label: "Meta-Berechtigung", ready: writeScopeGranted },
      { label: "Werbekonto in Euro", ready: currency === "EUR" },
      { label: "Automatik darf Anzeigen starten", ready: policyLaunchReady },
      {
        label: "Werbemittel ausgewählt",
        ready: pickerAssets.length > 0 || Boolean(assetId),
      },
    ],
    [
      assetId,
      currency,
      pickerAssets.length,
      policyLaunchReady,
      writeScopeGranted,
    ],
  );
  const gatesReady = gates.every((gate) => gate.ready);

  function refresh() {
    router.refresh();
  }

  useEffect(() => {
    if (!prepareInFlight) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a completed request must reset the displayed timer immediately
      setPrepareElapsedSec(0);
      return;
    }
    setPrepareElapsedSec(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setPrepareElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [prepareInFlight]);

  /**
   * No save required: reads the URL from the form, fills the same editable
   * copy fields. Customer can edit further or prepare the launch immediately.
   */
  async function suggestCopyFromUrl() {
    setSuggestPending(true);
    setNotice(null);
    try {
      const landing = parseLandingUrl(destinationUrl);
      const result = await apiJson<{
        primaryText?: string;
        headline?: string;
        description?: string;
        billing?: { creditsCharged?: number };
      }>("POST", "/api/meta/automation/ad-copy-suggest", {
        destinationUrl: landing.href,
        objective: "OUTCOME_TRAFFIC",
      });
      if (!result.primaryText || !result.headline) {
        throw new Error("Die Textvorschläge waren unvollständig. Bitte versuch es noch einmal.");
      }
      setPrimaryTexts([result.primaryText]);
      setHeadlines([result.headline]);
      setDescriptions([
        typeof result.description === "string" ? result.description : "",
      ]);
      const credits =
        typeof result.billing?.creditsCharged === "number"
          ? result.billing.creditsCharged
          : null;
      setNotice({
        tone: "success",
        message:
          credits !== null
            ? `Textvorschlag eingefügt (${credits} Credits). Du kannst die Felder noch anpassen.`
            : "Textvorschlag eingefügt. Du kannst die Felder noch anpassen.",
      });
      refresh();
    } catch (error) {
      setNotice({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Textvorschlag konnte nicht erzeugt werden.",
      });
    } finally {
      setSuggestPending(false);
    }
  }

  async function ensureFreeze(): Promise<void> {
    // Always set FREEZE before approve — killSwitchMode prop can still say
    // FREEZE after prepare already restored ALLOW for Beitrag-Push.
    await apiJson("POST", "/api/meta/automation/kill-switch", {
      mode: "FREEZE_WRITES",
      reason: "Traffic-Canary: kurze Freeze-Phase für Freigabe",
    });
  }

  /**
   * Blueprint = Rezept. Kunden-Eingaben in diesem Formular haben für den
   * aktuellen Launch immer Vorrang: wir speichern/aktivieren deshalb jedes
   * Mal eine frische Version mit den aktuellen Texten.
   */
  async function ensureTrafficBlueprint(): Promise<string> {
    const template = structuredClone(DEFAULT_TRAFFIC_BLUEPRINT);
    const employment = funnelPurposeHint?.category === "employment";
    // Structural modes: classic link_data only (Ad-1 texts). DCA forbidden.
    const parts = buildLinkCreativeBlueprintParts({
      primaryTexts: structuralOn
        ? [primaryTexts[0] ?? "Mehr erfahren."]
        : primaryTexts,
      headlines: structuralOn
        ? [headlines[0] ?? "Jetzt mehr erfahren"]
        : headlines,
      descriptions: structuralOn
        ? [descriptions[0] ?? ""]
        : descriptions,
      callToActionType: "LEARN_MORE",
      defaultPrimary: "Mehr erfahren.",
      defaultHeadline: "Jetzt mehr erfahren",
      forceDynamicCreative:
        !structuralOn &&
        dynamicCreativeImages &&
        resolvedDynamicAssets.assetIds.length > 1,
    });
    template.creative.object_story_spec = parts.objectStorySpec as typeof template.creative.object_story_spec;
    const urlTags = urlTagsEnabled
      ? metaUrlTagsForDestinations([
          destinationUrl,
          structuralMode === "funnel_split" ? variantDestinationUrl : null,
        ])
      : null;
    if (urlTags) {
      (template.creative as Record<string, unknown>).url_tags = urlTags;
    }
    if (!structuralOn && parts.assetFeedSpec) {
      (template.creative as Record<string, unknown>).asset_feed_spec =
        parts.assetFeedSpec;
      (template.ad_set as Record<string, unknown>).is_dynamic_creative = true;
    }
    const geo = await fetchCampaignGeoTarget();
    if (employment) {
      template.campaign.special_ad_categories = ["EMPLOYMENT"];
      (template.campaign as Record<string, unknown>).special_ad_category_country = [
        fallbackCountryCode(geo),
      ];
      template.ad_set.targeting = toMetaEmploymentAdSetTargeting(geo);
    } else {
      template.campaign.special_ad_categories = [];
      delete (template.campaign as Record<string, unknown>)
        .special_ad_category_country;
      template.ad_set.targeting = toMetaAdSetTargeting(geo);
    }
    applyAdDeliveryToAdSet(template.ad_set as Record<string, unknown>, {
      placement: delivery.placement,
      dsaBeneficiary: delivery.dsaBeneficiary,
      dsaPayor: delivery.dsaPayor,
    });

    const saved = await apiJson<{ blueprintId?: string }>(
      "POST",
      "/api/meta/automation/blueprint",
      {
        action: "save",
        objective: "OUTCOME_TRAFFIC",
        name: "Traffic-Kampagne",
        payloadTemplate: template,
        requiredInputs: ["destination_url"],
      },
    );
    if (!saved.blueprintId) {
      throw new Error("Die Kampagnenvorlage konnte nicht gespeichert werden.");
    }
    await apiJson("POST", "/api/meta/automation/blueprint", {
      action: "activate",
      blueprintId: saved.blueprintId,
    });
    return saved.blueprintId;
  }

  async function ensureDomain(hostname: string): Promise<string> {
    const existing = data.domains.find(
      (domain) =>
        domain.hostname === hostname && domain.status === "VERIFIED",
    );
    if (existing) {
      return existing.id;
    }

    const pendingDomain = data.domains.find(
      (domain) =>
        domain.hostname === hostname && domain.status === "PENDING",
    );
    if (pendingDomain) {
      const confirmed = await apiJson<{ domainId?: string }>(
        "POST",
        "/api/meta/automation/domain",
        { action: "confirm", domainId: pendingDomain.id },
      );
      if (!confirmed.domainId) {
        throw new Error("Die Website konnte nicht bestätigt werden.");
      }
      return confirmed.domainId;
    }

    const registered = await apiJson<{ domainId?: string }>(
      "POST",
      "/api/meta/automation/domain",
      {
        action: "register",
        hostname,
        registrableDomain: guessRegistrableDomain(hostname),
        verificationMethod: "CUSTOMER_CONFIRMATION",
      },
    );
    if (!registered.domainId) {
      throw new Error("Die Website konnte nicht hinzugefügt werden.");
    }
    const confirmed = await apiJson<{ domainId?: string }>(
      "POST",
      "/api/meta/automation/domain",
      { action: "confirm", domainId: registered.domainId },
    );
    if (!confirmed.domainId) {
      throw new Error("Die Website konnte nicht bestätigt werden.");
    }
    return confirmed.domainId;
  }

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setNotice(null);
    try {
      if (!gatesReady) {
        throw new Error(
          "Es fehlen noch Voraussetzungen. Prüf die Punkte oben (Meta-Berechtigung, Euro-Konto, Automatik, Werbemittel).",
        );
      }
      if (!assetId) {
        throw new Error("Bitte wähle ein Werbemittel aus.");
      }
      if (facebookPages.length > 0 && !facebookPageId) {
        throw new Error("Bitte die Facebook-Seite für die Anzeige wählen.");
      }
      const deliveryIssue = adDeliveryIssue({
        placement: delivery.placement,
        instagramActorId,
        dsaBeneficiary: delivery.dsaBeneficiary,
        dsaPayor: delivery.dsaPayor,
      });
      if (deliveryIssue) {
        throw new Error(deliveryIssue);
      }
      delivery.remember();

      const landing = parseLandingUrl(destinationUrl);
      // Do NOT freeze here: server prepare uses a transient FREEZE window and
      // restores Freigeben so Beitrag-Push AUTO is not stranded.
      const blueprintId = await ensureTrafficBlueprint();
      const allowedDomainId = await ensureDomain(landing.hostname);

      const stamp = new Date()
        .toISOString()
        .replace(/[:.]/g, "-")
        .slice(0, 19);
      const structuralAds = structuralOn
        ? [
            {
              message: (primaryTexts[0] ?? "").trim() || "Mehr erfahren.",
              name: (headlines[0] ?? "").trim() || "Jetzt mehr erfahren",
              description: (descriptions[0] ?? "").trim(),
            },
            {
              message: ad2Primary.trim() || "Mehr erfahren — Variante B.",
              name: ad2Headline.trim() || "Jetzt entdecken",
              description: ad2Description.trim(),
            },
          ]
        : undefined;
      const structuralAdSetCount =
        structuralMode === "two_ad_sets" || structuralMode === "funnel_split"
          ? 2
          : structuralMode === "two_ads"
            ? 1
            : undefined;
      const variantLanding =
        structuralMode === "funnel_split"
          ? parseLandingUrl(variantDestinationUrl)
          : null;
      if (variantLanding && variantLanding.href === landing.href) {
        throw new Error("Zielseite B braucht eine andere Adresse als Zielseite A.");
      }
      const variantAllowedDomainId =
        variantLanding && variantLanding.hostname !== landing.hostname
          ? await ensureDomain(variantLanding.hostname)
          : undefined;
      const result = await apiJson<{
        planId?: string;
        status?: string;
        outcome?: string;
        payloadHash?: string;
        objective?: string;
        destinationUrl?: string;
        targetStatus?: string;
        budgetType?: string;
        budgetOwnerType?: string;
        dailyBudgetMinor?: string;
        campaignName?: string;
        adSetName?: string;
        creativeName?: string;
        adName?: string;
        brandAssetIds?: string[];
      }>("POST", "/api/meta/automation/launch", {
        blueprintId,
        ...(brandProfileId ? { brandProfileId } : {}),
        ...(facebookPageId ? { facebookPageId } : {}),
        ...(instagramActorId ? { instagramActorId } : {}),
        brandAssetId: assetId,
        allowedDomainId,
        budgetType: "DAILY",
        budgetOwnerType: "AD_SET",
        dailyBudget,
        destinationUrl: landing.href,
        campaignName: `Adbot Traffic ${stamp}`,
        adSetName: `Traffic Anzeigengruppe ${stamp}`,
        creativeName: `Traffic Werbemittel ${stamp}`,
        adName: `Traffic Ad ${stamp}`,
        reason: PROTOCOL_APPROVE_REASON,
        confirmation: "AKTIV-LAUNCH VORBEREITEN",
        ...(structuralOn
          ? {
              structuralAdCount: 2,
              structuralAdSetCount,
              structuralAds,
              ...(variantLanding
                ? {
                    variantDestinationUrl: variantLanding.href,
                    ...(variantAllowedDomainId
                      ? { variantAllowedDomainId }
                      : {}),
                  }
                : {}),
              ...(useMetaExperiment && structuralAdSetCount === 2
                ? { useMetaExperiment: true }
                : {}),
            }
          : dynamicCreativeImages
            ? {
                useDynamicCreativeImages: true,
                extraBrandAssetIds: extraAssetIds.filter(
                  (id) => id !== assetId,
                ),
                includeFormatSiblings,
              }
            : {}),
      });

      if (
        !result.planId ||
        result.status !== "HELD" ||
        !result.payloadHash ||
        result.objective !== "OUTCOME_TRAFFIC" ||
        !result.destinationUrl ||
        result.targetStatus !== "ACTIVE" ||
        result.budgetType !== "DAILY" ||
        (result.budgetOwnerType !== "CAMPAIGN" &&
          result.budgetOwnerType !== "AD_SET") ||
        !result.dailyBudgetMinor ||
        !result.campaignName ||
        !result.adSetName ||
        !result.creativeName ||
        !result.adName ||
        !result.brandAssetIds?.length
      ) {
        throw new Error("Die Vorschau konnte nicht geladen werden. Bitte versuch es noch einmal.");
      }

      setHeldPlan({
        id: result.planId,
        payloadHash: result.payloadHash,
        objective: result.objective,
        destinationUrl: result.destinationUrl,
        campaignName: result.campaignName,
        adSetName: result.adSetName,
        creativeName: result.creativeName,
        adName: result.adName,
        brandAssetIds: result.brandAssetIds,
        budgetType: "DAILY",
        budgetOwnerType: result.budgetOwnerType,
        dailyBudgetMinor: result.dailyBudgetMinor,
        primaryTexts: structuralOn
          ? [structuralAds![0].message]
          : primaryTexts,
        headlines: structuralOn
          ? [structuralAds![0].name]
          : headlines,
        descriptions: structuralOn
          ? [structuralAds![0].description]
          : descriptions,
        structuralAdCount: structuralOn ? 2 : 1,
        ...(structuralAdSetCount
          ? { structuralAdSetCount: structuralAdSetCount as 1 | 2 }
          : {}),
        ...(structuralOn ? { structuralAds } : {}),
        dynamicCreativeImages:
          !structuralOn &&
          (dynamicCreativeImages || result.brandAssetIds.length > 1),
        ...(variantLanding
          ? { variantDestinationUrl: variantLanding.href }
          : {}),
        ...(useMetaExperiment && structuralAdSetCount === 2
          ? { useMetaExperiment: true }
          : {}),
      });
      setNotice({
        tone: "success",
        message:
          "Kampagne vorbereitet (noch nichts an Meta). Prüfe die Vorschau unten und starte mit Freigabe.",
      });
      refresh();
    } catch (error) {
      setNotice({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Die Kampagne konnte nicht vorbereitet werden.",
      });
    } finally {
      setPending(false);
    }
  }

  async function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!heldPlan) return;
    setPending(true);
    setNotice(null);
    try {
      await ensureFreeze();
      const result = await apiJson<{
        planStatus?: string;
        approvalId?: string;
        executionPlanStatus?: string | null;
        executorSucceeded?: number;
        executionState?: "ACTIVE" | "QUEUED";
      }>("PUT", "/api/meta/automation/launch", {
        planId: heldPlan.id,
        payloadHash: heldPlan.payloadHash,
        objective: heldPlan.objective,
        destinationUrl: heldPlan.destinationUrl,
        targetStatus: "ACTIVE",
        budgetType: "DAILY",
        budgetOwnerType: heldPlan.budgetOwnerType,
        dailyBudgetMinor: heldPlan.dailyBudgetMinor,
        campaignName: heldPlan.campaignName,
        adSetName: heldPlan.adSetName,
        creativeName: heldPlan.creativeName,
        adName: heldPlan.adName,
        reason: PROTOCOL_APPROVE_REASON,
        confirmation: "AKTIV-LAUNCH FREIGEBEN",
      });
      if (
        !result.approvalId ||
        result.planStatus !== "PENDING" ||
        (result.executionState !== "ACTIVE" && result.executionState !== "QUEUED")
      ) {
        throw new Error("Die Freigabe konnte nicht bestätigt werden. Bitte versuch es noch einmal.");
      }
      const studyPlanId = heldPlan.useMetaExperiment ? heldPlan.id : null;
      setHeldPlan(null);
      let experimentNote = "";
      if (studyPlanId) {
        setPendingStudyPlanId(studyPlanId);
        if (result.executorSucceeded === 1) {
          try {
            const study = await apiJson<{ studyId?: string }>(
              "POST",
              "/api/meta/automation/ad-study",
              { planId: studyPlanId },
            );
            if (study.studyId) {
              experimentNote = " A/B-Test bei Meta gestartet.";
              setPendingStudyPlanId(null);
            }
          } catch (error) {
            experimentNote = ` A/B-Test bei Meta noch nicht gestartet: ${
              error instanceof Error ? error.message : "bitte später erneut versuchen"
            }`;
          }
        } else {
          experimentNote =
            " Den A/B-Test bei Meta kannst du starten, sobald beide Anzeigengruppen angelegt sind (Button unten).";
        }
      }
      if (result.executionState === "ACTIVE") {
        setLaunchState("ACTIVE");
        setNotice({
          tone: "success",
          message:
            `Kampagne an Meta übermittelt und aktiviert. Sie ist ab jetzt jederzeit in der Kampagnen-Übersicht einsehbar.${experimentNote}`,
        });
      } else {
        setLaunchState("QUEUED");
        setNotice({
          tone: "success",
          message:
            `Kampagnenstart angenommen. Adbot legt die Kampagne gleich automatisch bei Meta an und schaltet sie ein. Kein weiterer Klick nötig.${experimentNote}`,
        });
      }
    } catch (error) {
      setNotice({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Die Traffic-Kampagne konnte nicht gestartet werden.",
      });
    } finally {
      setPending(false);
    }
  }

  async function retryMetaExperiment() {
    if (!pendingStudyPlanId) return;
    setPending(true);
    try {
      const study = await apiJson<{ studyId?: string }>(
        "POST",
        "/api/meta/automation/ad-study",
        { planId: pendingStudyPlanId },
      );
      if (!study.studyId) {
        throw new Error("Meta hat den A/B-Test nicht bestätigt.");
      }
      setPendingStudyPlanId(null);
      setNotice({
        tone: "success",
        message: "A/B-Test bei Meta gestartet.",
      });
    } catch (error) {
      setNotice({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Der A/B-Test konnte bei Meta nicht gestartet werden.",
      });
    } finally {
      setPending(false);
    }
  }

  function startAnotherTrafficCampaign() {
    setLaunchState("IDLE");
    setHeldPlan(null);
    setPendingStudyPlanId(null);
    setNotice(null);
  }

  const inputClass =
    "mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100 disabled:bg-slate-100";
  const buttonClass =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50";

  if (launchSucceeded) {
    return (
      <section
        className="border-t border-slate-200 bg-white px-5 py-7 sm:px-7"
        id="traffic-launch"
      >
        <div
          className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-6"
          role="status"
        >
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-emerald-100 text-emerald-700">
              <Check className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-extrabold text-emerald-950">
                {launchState === "ACTIVE"
                  ? "Kampagne erfolgreich an Meta übermittelt"
                  : "Kampagnenstart angenommen — automatische Ausführung läuft"}
              </h2>
              <p className="mt-2 text-sm font-semibold leading-6 text-emerald-900">
                {notice?.tone === "success"
                  ? notice.message
                  : launchState === "ACTIVE"
                    ? "Kampagne an Meta übermittelt und aktiviert. Sie ist ab jetzt jederzeit in der Kampagnen-Übersicht einsehbar."
                    : "Adbot arbeitet den Auftrag automatisch ab. Kein weiterer Klick nötig."}
              </p>
              {pendingStudyPlanId ? (
                <button
                  className={`${buttonClass} mt-5`}
                  disabled={pending}
                  onClick={() => void retryMetaExperiment()}
                  type="button"
                >
                  {pending ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <PlayCircle className="size-4" />
                  )}
                  A/B-Test erneut versuchen
                </button>
              ) : null}
              <div className="mt-5 flex flex-wrap gap-3">
                <button
                  className={buttonClass}
                  onClick={() => router.push("/dashboard/kampagnen")}
                  type="button"
                >
                  Kampagnen-Übersicht öffnen
                </button>
                <button
                  className={buttonClass}
                  disabled={pending}
                  onClick={startAnotherTrafficCampaign}
                  type="button"
                >
                  <Rocket className="size-4" />
                  Weitere Traffic-Kampagne starten
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="border-t border-slate-200 bg-white px-5 py-7 sm:px-7"
      id="traffic-launch"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
          <Rocket className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-emerald-700">
            Traffic-Kampagne
          </p>
          <h2 className="mt-1 text-xl font-extrabold text-slate-950">
            Kampagne mit hochgeladenem Werbemittel starten
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Bring mehr Besucher auf deine Website. Meta zeigt die Anzeige vor allem
            Menschen, die deine Seite wahrscheinlich auch wirklich öffnen. Website und
            Vorlage legt Adbot automatisch an.
          </p>
          <p className="mt-3 inline-flex rounded-full bg-blue-50 px-3 py-1.5 text-xs font-extrabold text-blue-800 ring-1 ring-inset ring-blue-200">
            Ziel: Besuche auf deiner Website
          </p>
        </div>
      </div>

      <ul className="mt-5 flex flex-wrap gap-2">
        {gates.map((gate) => (
          <li
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ring-1 ring-inset ${
              gate.ready
                ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
                : "bg-amber-50 text-amber-900 ring-amber-200"
            }`}
            key={gate.label}
          >
            {gate.ready ? (
              <Check className="size-3.5" />
            ) : (
              <LoaderCircle className="size-3.5" />
            )}
            {gate.label}
          </li>
        ))}
        <li
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ring-1 ring-inset ${
            killSwitchMode === "FREEZE_WRITES"
              ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
              : "bg-slate-100 text-slate-700 ring-slate-200"
          }`}
        >
          <ShieldCheck className="size-3.5" />
          Adbot sichert den Start automatisch ab
        </li>
      </ul>

      <form className="mt-6 grid gap-4 lg:grid-cols-2" onSubmit={prepare}>
        {facebookPages.length > 0 ? (
          <label className="text-sm font-bold text-slate-800">
            Facebook-Seite (Absender der Anzeige)
            <select
              className={inputClass}
              disabled={pending}
              onChange={(event) => setFacebookPageId(event.target.value)}
              required
              value={facebookPageId}
            >
              {facebookPages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {instagramAccounts.length > 0 ? (
          <label className="text-sm font-bold text-slate-800">
            Instagram-Konto{" "}
            <span className="font-medium text-slate-500">(empfohlen)</span>
            <select
              className={inputClass}
              disabled={pending}
              onChange={(event) => setInstagramActorId(event.target.value)}
              value={instagramActorId}
            >
              <option value="">Ohne Instagram-Platzierung</option>
              {instagramAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <MetaAdDeliveryFields
          disabled={pending}
          dsaBeneficiary={delivery.dsaBeneficiary}
          dsaPayor={delivery.dsaPayor}
          inputClass={inputClass}
          instagramActorId={instagramActorId}
          onDsaBeneficiaryChange={delivery.setDsaBeneficiary}
          onDsaPayorChange={delivery.setDsaPayor}
          onPayorSameAsBeneficiaryChange={delivery.setPayorSameAsBeneficiary}
          onPlacementChange={delivery.setPlacement}
          payorSameAsBeneficiary={delivery.payorSameAsBeneficiary}
          placement={delivery.placement}
        />
        <div className="text-sm font-bold text-slate-800 lg:col-span-2">
          Werbemittel
          <button
            className="mt-2 flex w-full items-center gap-3 rounded-xl border border-slate-300 bg-white p-3 text-left transition hover:border-blue-400 hover:bg-slate-50 disabled:opacity-50"
            disabled={pending}
            onClick={() => setPickerOpen(true)}
            type="button"
          >
            <span className="relative size-14 shrink-0 overflow-hidden rounded-lg bg-slate-100">
              {selectedAsset ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  alt=""
                  className="size-full object-cover"
                  src={`/api/media-library/preview?assetId=${selectedAsset.id}`}
                />
              ) : (
                <span className="grid size-full place-items-center text-slate-400">
                  <ImagePlus className="size-5" />
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-extrabold text-slate-950">
                {pickerSelectedAssetIds.length > 1
                  ? `${pickerSelectedAssetIds.length} Werbemittel ausgewählt`
                  : selectedAsset
                    ? selectedAsset.originalFilename
                    : "Werbemittel wählen oder hochladen"}
              </span>
              <span className="mt-1 block text-xs font-medium text-slate-500">
                {`Bis zu ${MAX_DYNAMIC_CREATIVE_IMAGES} Motive in den Formaten 1:1, 4:5 und 9:16 · Meta optimiert die Ausspielung`}
              </span>
            </span>
          </button>
          {pickerSelectedAssetIds.length > 0 ? (
            <SelectedCreativesByFormat
              assets={libraryAssets}
              disabled={pending || Boolean(heldPlan)}
              onOpenPicker={() => setPickerOpen(true)}
              onRemove={(id) =>
                applyCreativeSelection(
                  pickerSelectedAssetIds.filter((selectedId) => selectedId !== id),
                )
              }
              selectedIds={pickerSelectedAssetIds}
            />
          ) : null}
        </div>
        <label className="text-sm font-bold text-slate-800">
          Tagesbudget (EUR)
          <input
            className={inputClass}
            disabled={pending}
            inputMode="decimal"
            onChange={(event) => setDailyBudget(event.target.value)}
            placeholder="20.00"
            required
            value={dailyBudget}
          />
        </label>
        <label className="text-sm font-bold text-slate-800 lg:col-span-2">
          Landingpage (HTTPS)
          <input
            className={inputClass}
            disabled={pending || suggestPending}
            onChange={(event) => setDestinationUrl(event.target.value)}
            placeholder="https://www.example.de/angebot"
            required
            type="url"
            value={destinationUrl}
          />
        </label>
        <label className="flex items-start gap-2 text-sm font-bold text-slate-800 lg:col-span-2">
          <input
            checked={urlTagsEnabled}
            className="mt-1"
            disabled={pending || Boolean(heldPlan)}
            onChange={(event) => setUrlTagsEnabled(event.target.checked)}
            type="checkbox"
          />
          <span>
            UTM-Parameter an die Anzeigen-Links hängen (empfohlen)
            <span className="mt-1 block text-xs font-medium text-slate-500">
              {DEFAULT_META_URL_TAGS}
            </span>
            <span className="mt-1 block text-xs font-medium text-slate-500">
              Tracking-Angaben, die schon in deinem Link stehen, bleiben erhalten.
              Bereits laufende Anzeigen bleiben unverändert.
            </span>
          </span>
        </label>
        <div className="lg:col-span-2">
          <button
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-800 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={
              pending ||
              suggestPending ||
              !destinationUrl.trim() ||
              Boolean(heldPlan)
            }
            onClick={() => void suggestCopyFromUrl()}
            type="button"
          >
            {suggestPending ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Sparkles className="size-4" />
            )}
            Textvorschlag aus URL
          </button>
        </div>
        {notice && !heldPlan ? (
          <p
            className={`rounded-xl px-4 py-3 text-sm font-semibold lg:col-span-2 ${
              notice.tone === "success"
                ? "bg-emerald-50 text-emerald-800"
                : "bg-rose-50 text-rose-800"
            }`}
            role="status"
          >
            {notice.message}
          </p>
        ) : null}
        <fieldset className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 lg:col-span-2">
          <legend className="px-1 text-sm font-bold text-slate-800">
            Anzeigenvarianten
          </legend>
          <p className="mt-1 text-xs font-medium text-slate-500">
            Optional: mehrere getrennte Anzeigen gegeneinander testen. Standard ist eine
            Anzeige, bei der Meta die Texte selbst kombiniert. Geht nicht zusammen mit mehreren Motiven.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-4">
            {(
              [
                { value: "off" as const, label: "Aus" },
                { value: "two_ads" as const, label: "2 Anzeigen" },
                { value: "two_ad_sets" as const, label: "2 Anzeigengruppen" },
                {
                  value: "funnel_split" as const,
                  label: "Zwei Zielseiten vergleichen",
                },
              ] as const
            ).map((option) => (
              <label
                className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-800"
                key={option.value}
              >
                <input
                  checked={structuralMode === option.value}
                  className="size-4 border-slate-300 text-blue-700 focus:ring-blue-500"
                  disabled={
                    pending ||
                    Boolean(heldPlan) ||
                    (dynamicCreativeImages && option.value !== "off")
                  }
                  name="structural-mode"
                  onChange={() => {
                    setStructuralMode(option.value);
                    if (option.value !== "off") {
                      setDynamicCreativeImages(false);
                    }
                  }}
                  type="radio"
                  value={option.value}
                />
                {option.label}
              </label>
            ))}
          </div>
          {structuralMode === "two_ads" ? (
            <p className="mt-2 text-xs font-medium text-slate-500">
              Eine Kampagne, eine Anzeigengruppe, zwei getrennte Anzeigen mit
              gleichem Bild und unterschiedlichem Text. Automatisch kombinierte
              Textvarianten sind dabei aus.
            </p>
          ) : null}
          {structuralMode === "two_ad_sets" ? (
            <p className="mt-2 text-xs font-medium text-slate-500">
              Eine Kampagne, zwei Anzeigengruppen, je eine Anzeige.
              Startbudget wird zunächst aufgeteilt; danach schichtet Adbot nach
              Erfolg um (Summe bleibt gleich). Automatisch kombinierte
              Textvarianten sind dabei aus.
            </p>
          ) : null}
          {structuralMode === "funnel_split" ? (
            <p className="mt-2 text-xs font-medium text-slate-500">
              Vergleich zweier Zielseiten: eine Kampagne, zwei Anzeigengruppen, je eine
              Anzeige mit eigener Zielseite. Budget wie beim Test mit zwei Anzeigengruppen
              hälftig, danach Erfolgsumschichtung. Automatisch kombinierte
              Textvarianten sind dabei aus.
            </p>
          ) : null}
          {structuralMode === "funnel_split" ? (
            <label className="mt-3 block text-sm font-bold text-slate-800">
              Funnel B (HTTPS)
              <input
                className={inputClass}
                disabled={pending || Boolean(heldPlan)}
                onChange={(event) =>
                  setVariantDestinationUrl(event.target.value)
                }
                placeholder="https://www.example.de/funnel-b"
                required
                type="url"
                value={variantDestinationUrl}
              />
            </label>
          ) : null}
          {structuralMode === "two_ad_sets" ||
          structuralMode === "funnel_split" ? (
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm font-semibold text-slate-800">
              <input
                checked={useMetaExperiment}
                className="mt-0.5 size-4 border-slate-300 text-blue-700 focus:ring-blue-500"
                disabled={pending || Boolean(heldPlan)}
                onChange={(event) => setUseMetaExperiment(event.target.checked)}
                type="checkbox"
              />
              <span>
                Nach dem Start einen offiziellen A/B-Test bei Meta anlegen
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  Meta vergleicht dann beide Anzeigengruppen sauber. Lehnt Meta den
                  Test ab, läuft deine Kampagne trotzdem normal.
                </span>
              </span>
            </label>
          ) : null}
        </fieldset>
        {!structuralOn ? (
          <DynamicCreativeImagesField
            assets={libraryAssets}
            disabled={pending || Boolean(heldPlan)}
            enabled={dynamicCreativeImages}
            extraAssetIds={extraAssetIds}
            includeFormatSiblings={includeFormatSiblings}
            onEnabledChange={setDynamicCreativeImages}
            onExtraAssetIdsChange={setExtraAssetIds}
            onIncludeFormatSiblingsChange={setIncludeFormatSiblings}
            primaryAssetId={assetId}
          />
        ) : null}
        {structuralOn ? (
          <>
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-2">
              <p className="text-sm font-extrabold text-slate-900">Anzeige 1</p>
              <label className="block">
                <span className="text-sm font-bold text-slate-800">
                  Anzeigentext (Primary Text)
                </span>
                <textarea
                  className={`${inputClass} min-h-24 resize-y`}
                  disabled={pending}
                  maxLength={COPY_LIMITS.primary.max}
                  onChange={(event) =>
                    setPrimaryTexts([event.target.value])
                  }
                  required
                  value={primaryTexts[0] ?? ""}
                />
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {copyLengthHint(
                    primaryTexts[0] ?? "",
                    COPY_LIMITS.primary.recommended,
                    COPY_LIMITS.primary.max,
                  )}
                </span>
              </label>
              <label className="block">
                <span className="text-sm font-bold text-slate-800">
                  Überschrift (Headline)
                </span>
                <input
                  className={inputClass}
                  disabled={pending}
                  maxLength={COPY_LIMITS.headline.max}
                  onChange={(event) => setHeadlines([event.target.value])}
                  required
                  value={headlines[0] ?? ""}
                />
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {copyLengthHint(
                    headlines[0] ?? "",
                    COPY_LIMITS.headline.recommended,
                    COPY_LIMITS.headline.max,
                  )}
                </span>
              </label>
              <label className="block">
                <span className="text-sm font-bold text-slate-800">
                  Beschreibung{" "}
                  <span className="font-medium text-slate-500">(optional)</span>
                </span>
                <input
                  className={inputClass}
                  disabled={pending}
                  maxLength={COPY_LIMITS.description.max}
                  onChange={(event) => setDescriptions([event.target.value])}
                  value={descriptions[0] ?? ""}
                />
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {copyLengthHint(
                    descriptions[0] ?? "",
                    COPY_LIMITS.description.recommended,
                    COPY_LIMITS.description.max,
                  )}
                </span>
              </label>
            </div>
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-2">
              <p className="text-sm font-extrabold text-slate-900">Anzeige 2</p>
              <label className="block">
                <span className="text-sm font-bold text-slate-800">
                  Anzeigentext (Primary Text)
                </span>
                <textarea
                  className={`${inputClass} min-h-24 resize-y`}
                  disabled={pending}
                  maxLength={COPY_LIMITS.primary.max}
                  onChange={(event) => setAd2Primary(event.target.value)}
                  required
                  value={ad2Primary}
                />
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {copyLengthHint(
                    ad2Primary,
                    COPY_LIMITS.primary.recommended,
                    COPY_LIMITS.primary.max,
                  )}
                </span>
              </label>
              <label className="block">
                <span className="text-sm font-bold text-slate-800">
                  Überschrift (Headline)
                </span>
                <input
                  className={inputClass}
                  disabled={pending}
                  maxLength={COPY_LIMITS.headline.max}
                  onChange={(event) => setAd2Headline(event.target.value)}
                  required
                  value={ad2Headline}
                />
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {copyLengthHint(
                    ad2Headline,
                    COPY_LIMITS.headline.recommended,
                    COPY_LIMITS.headline.max,
                  )}
                </span>
              </label>
              <label className="block">
                <span className="text-sm font-bold text-slate-800">
                  Beschreibung{" "}
                  <span className="font-medium text-slate-500">(optional)</span>
                </span>
                <input
                  className={inputClass}
                  disabled={pending}
                  maxLength={COPY_LIMITS.description.max}
                  onChange={(event) => setAd2Description(event.target.value)}
                  value={ad2Description}
                />
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {copyLengthHint(
                    ad2Description,
                    COPY_LIMITS.description.recommended,
                    COPY_LIMITS.description.max,
                  )}
                </span>
              </label>
            </div>
          </>
        ) : (
          <>
            <CreativeTextVariantFields
              disabled={pending}
              hint="eine Anzeige, Meta kombiniert die Texte"
              inputClass={inputClass}
              label="Anzeigentext"
              lengthHint={copyLengthHint}
              maxLength={COPY_LIMITS.primary.max}
              multiline
              onChange={setPrimaryTexts}
              recommended={COPY_LIMITS.primary.recommended}
              values={primaryTexts}
            />
            <CreativeTextVariantFields
              disabled={pending}
              hint="Varianten für dieselbe Anzeige"
              inputClass={inputClass}
              label="Überschrift"
              lengthHint={copyLengthHint}
              maxLength={COPY_LIMITS.headline.max}
              onChange={setHeadlines}
              recommended={COPY_LIMITS.headline.recommended}
              values={headlines}
            />
            <CreativeTextVariantFields
              disabled={pending}
              hint="optional"
              inputClass={inputClass}
              label="Beschreibung"
              lengthHint={copyLengthHint}
              maxLength={COPY_LIMITS.description.max}
              onChange={setDescriptions}
              optional
              recommended={COPY_LIMITS.description.recommended}
              values={descriptions}
            />
          </>
        )}
        {prepareInFlight ? (
          <div
            className="flex gap-3 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-4 text-sm text-blue-950 lg:col-span-2"
            role="status"
            aria-live="polite"
          >
            <LoaderCircle className="mt-0.5 size-5 shrink-0 animate-spin text-blue-700" />
            <div className="min-w-0 space-y-1">
              <p className="font-extrabold">Kampagne wird vorbereitet…</p>
              <p className="font-medium leading-6 text-blue-900/90">
                Adbot erstellt die Vorschau. Meist dauert das nur wenige
                Sekunden — bitte diese Seite nicht schließen.
              </p>
              {prepareElapsedSec >= 20 ? (
                <p className="text-xs font-bold text-blue-800">
                  Noch aktiv ({prepareElapsedSec}s). Adbot holt gerade noch
                  Daten von Meta, bitte warten.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center lg:col-span-2">
          <button
            className={buttonClass}
            disabled={pending || !gatesReady || !assetId || Boolean(heldPlan)}
            type="submit"
          >
            {prepareInFlight ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <PlayCircle className="size-4" />
            )}
            {prepareInFlight ? "Bitte warten…" : "Kampagne vorbereiten"}
          </button>
          <button
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            disabled={pending}
            onClick={() => setPickerOpen(true)}
            type="button"
          >
            <ImagePlus className="size-4" />
            Werbemittel wechseln
          </button>
        </div>
      </form>

      <CreativePickerModal
        assets={pickerAssets}
        brandProfileId={brandProfileId}
        maxSelected={MAX_DYNAMIC_CREATIVE_IMAGES}
        multiSelect
        onClose={() => setPickerOpen(false)}
        onSelect={(id) => setAssetId(id)}
        onSelectionChange={applyCreativeSelection}
        onUploaded={({ assets }) => {
          setPickerAssets((previous) => {
            const map = new Map(previous.map((asset) => [asset.id, asset]));
            for (const asset of assets) {
              map.set(asset.id, asset);
            }
            return [...map.values()];
          });
          // Soft refresh so Control Center / Media Library stay in sync.
          refresh();
        }}
        open={pickerOpen}
        selectedAssetId={assetId || null}
        selectedAssetIds={pickerSelectedAssetIds}
      />

      {heldPlan ? (
        <form
          className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-5"
          onSubmit={approve}
        >
          <h3 className="font-extrabold text-slate-950">Vorschau prüfen</h3>
          <p className="mt-1 text-sm text-slate-600">
            So geht die Anzeige live — noch nichts ist bei Meta angelegt.
          </p>

          {(() => {
            const preview = buildHeldPlanPreview(heldPlan);
            return (
              <div className="mt-4 space-y-4">
                {heldPlan.structuralAdCount === 2 ? (
                  <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700">
                    {heldPlan.variantDestinationUrl
                      ? "Zielseiten-Vergleich: 1 Kampagne → 2 Anzeigengruppen → je 1 Anzeige + eigene URL (Startbudget aufgeteilt, danach Erfolgsumschichtung)"
                      : heldPlan.structuralAdSetCount === 2
                        ? "Struktur: 1 Kampagne → 2 Anzeigengruppen → je 1 Anzeige (Startbudget aufgeteilt, danach Erfolgsumschichtung)"
                        : "Struktur: 1 Kampagne → 1 Anzeigengruppe → 2 Anzeigen"}
                  </p>
                ) : null}
                <MetaAdPreviewGallery
                  advertiserName={
                    facebookPages.find((page) => page.id === facebookPageId)
                      ?.label ?? "Facebook-Seite der Kampagne"
                  }
                  assets={pickerAssets}
                  callToActionLabel="Mehr erfahren"
                  cards={preview.cards}
                  instagramLabel={
                    instagramAccounts.find(
                      (account) => account.id === instagramActorId,
                    )?.label ?? null
                  }
                  isTruncated={preview.isTruncated}
                  mode={preview.mode}
                  totalCombinationCount={preview.total}
                />
                {heldPlan.structuralAdCount === 2 ? (
                  <div className="space-y-1">
                    <p className="break-all text-xs font-medium text-blue-700">
                      Funnel A: {heldPlan.destinationUrl}
                    </p>
                    {heldPlan.variantDestinationUrl ? (
                      <p className="break-all text-xs font-medium text-blue-700">
                        Funnel B: {heldPlan.variantDestinationUrl}
                      </p>
                    ) : null}
                    {heldPlan.useMetaExperiment ? (
                      <p className="text-xs font-semibold text-slate-600">
                        Nach dem Start: A/B-Test bei Meta anlegen
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })()}

          <dl className="mt-4 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
            <div>
              <dt className="font-bold text-slate-500">Ziel</dt>
              <dd>{objectiveLabel(heldPlan.objective)}</dd>
            </div>
            <div>
              <dt className="font-bold text-slate-500">Budget / Tag</dt>
              <dd>{displayMinor(heldPlan.dailyBudgetMinor)}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-bold text-slate-500">Kampagne</dt>
              <dd>{friendlyCampaignLabel(heldPlan.campaignName)}</dd>
            </div>
          </dl>

          {notice ? (
            <p
              className={`mt-4 rounded-xl px-4 py-3 text-sm font-semibold ${
                notice.tone === "success"
                  ? "bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200"
                  : "bg-rose-50 text-rose-900 ring-1 ring-rose-200"
              }`}
              role="status"
            >
              {notice.message}
            </p>
          ) : null}

          <button className={`${buttonClass} mt-4`} disabled={pending} type="submit">
            {pending ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Rocket className="size-4" />
            )}
            Kampagne starten
          </button>
        </form>
      ) : null}
    </section>
  );
}
