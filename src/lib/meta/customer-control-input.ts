const MAX_POSTGRES_BIGINT = BigInt("9223372036854775807");
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const MULTILINE_CONTROL_CHARACTERS = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;

type JsonObject = Record<string, unknown>;

export class CustomerControlInputError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CustomerControlInputError";
    this.code = code;
  }
}

function inputError(code: string, message: string): never {
  throw new CustomerControlInputError(code, message);
}

export function asJsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    inputError("invalid_body", "Die Anfrage war unvollständig. Bitte lade die Seite neu und versuch es noch einmal.");
  }

  return value as JsonObject;
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    inputError("invalid_boolean", `${field} muss eindeutig bestätigt oder abgewählt werden.`);
  }

  return value;
}

function requiredText(
  value: unknown,
  field: string,
  minimumLength: number,
  maximumLength: number,
): string {
  if (typeof value !== "string") {
    inputError("invalid_text", `${field} ist ungültig.`);
  }

  const normalized = value.trim();

  if (
    normalized.length < minimumLength ||
    normalized.length > maximumLength ||
    CONTROL_CHARACTERS.test(normalized)
  ) {
    inputError(
      "invalid_text",
      `${field} muss zwischen ${minimumLength} und ${maximumLength} Zeichen lang sein.`,
    );
  }

  return normalized;
}

function optionalText(value: unknown, field: string, maximumLength: number): string {
  if (value === undefined || value === null || value === "") {
    return "";
  }

  return requiredText(value, field, 1, maximumLength);
}

export function parseEuroAmountToMinor(value: unknown, field: string): string {
  if (typeof value !== "string") {
    inputError("invalid_amount", `${field} muss als EUR-Betrag angegeben werden.`);
  }

  const normalized = value.trim().replace(",", ".");

  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    inputError(
      "invalid_amount",
      `${field} muss ein positiver EUR-Betrag mit höchstens zwei Nachkommastellen sein.`,
    );
  }

  const [major, fraction = ""] = normalized.split(".");
  const minor = BigInt(major) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));

  if (minor <= BigInt(0) || minor > MAX_POSTGRES_BIGINT) {
    inputError("invalid_amount", `${field} liegt außerhalb des zulässigen Wertebereichs.`);
  }

  return minor.toString();
}

export type PolicyCommand = {
  accountDailyHardCapMinor: string;
  campaignDailyHardCapMinor: string;
  allowBudgetChanges: boolean;
  allowStatusChanges: boolean;
  allowNewLaunches: boolean;
  enableAutomation: boolean;
};

export function parsePolicyCommand(value: unknown): PolicyCommand {
  const body = asJsonObject(value);
  const accountDailyHardCapMinor = parseEuroAmountToMinor(
    body.accountDailyHardCap,
    "Das Konto-Tageslimit",
  );
  const campaignDailyHardCapMinor = parseEuroAmountToMinor(
    body.campaignDailyHardCap,
    "Das Kampagnen-Tageslimit",
  );
  const allowBudgetChanges = requiredBoolean(
    body.allowBudgetChanges,
    "Budgetänderungen",
  );
  const allowStatusChanges = requiredBoolean(
    body.allowStatusChanges,
    "Statusänderungen",
  );
  const allowNewLaunches = requiredBoolean(
    body.allowNewLaunches,
    "Neue aktive Ads",
  );
  const enableAutomation = requiredBoolean(
    body.enableAutomation,
    "Die Autonomie-Aktivierung",
  );

  if (BigInt(campaignDailyHardCapMinor) > BigInt(accountDailyHardCapMinor)) {
    inputError(
      "campaign_cap_above_account_cap",
      "Das Kampagnen-Tageslimit darf das Konto-Tageslimit nicht überschreiten.",
    );
  }

  if (allowNewLaunches && !allowStatusChanges) {
    inputError(
      "launch_requires_status_changes",
      "Neue aktive Ads benötigen die Freigabe für Statusänderungen.",
    );
  }

  return {
    accountDailyHardCapMinor,
    campaignDailyHardCapMinor,
    allowBudgetChanges,
    allowStatusChanges,
    allowNewLaunches,
    enableAutomation,
  };
}

const KILL_SWITCH_MODES = ["ALLOW", "FREEZE_WRITES", "PAUSE_MANAGED"] as const;
export type KillSwitchMode = (typeof KILL_SWITCH_MODES)[number];

export type KillSwitchCommand = {
  mode: KillSwitchMode;
  reason: string;
};

const DEFAULT_KILL_SWITCH_REASONS: Record<KillSwitchMode, string> = {
  ALLOW: "Kunde hat automatische Meta-Schreibvorgänge freigegeben",
  FREEZE_WRITES: "Kunde hat neue Meta-Schreibvorgänge gestoppt",
  PAUSE_MANAGED: "Kunde hat verwaltete Kampagnen pausiert",
};

export function parseKillSwitchCommand(value: unknown): KillSwitchCommand {
  const body = asJsonObject(value);

  if (
    typeof body.mode !== "string" ||
    !KILL_SWITCH_MODES.includes(body.mode as KillSwitchMode)
  ) {
    inputError("invalid_kill_switch_mode", "Der gewählte Sicherheitsmodus ist ungültig.");
  }

  const mode = body.mode as KillSwitchMode;
  const provided =
    typeof body.reason === "string" ? body.reason.trim() : "";

  return {
    mode,
    reason:
      provided.length >= 8
        ? requiredText(body.reason, "Die Begründung", 8, 500)
        : DEFAULT_KILL_SWITCH_REASONS[mode],
  };
}

const APPROVAL_MODES = ["AUTONOMOUS_POLICY", "CUSTOMER_REVIEW"] as const;
export type GeneratedAssetApprovalMode = (typeof APPROVAL_MODES)[number];

export type BrandCommand = {
  displayName: string;
  brandName: string;
  guidelines: {
    toneOfVoice: string;
    visualStyle: string;
    colorPalette: string[];
  };
  forbiddenContent: string[];
  generationDefaults: {
    callToActionStyle: string;
    preferredFormat: string;
  };
  generatedAssetApprovalMode: GeneratedAssetApprovalMode;
};

function parseList(
  value: unknown,
  field: string,
  separator: RegExp,
  maximumItems: number,
  maximumItemLength: number,
): string[] {
  if (value === undefined || value === null || value === "") {
    return [];
  }

  if (typeof value !== "string") {
    inputError("invalid_list", `${field} ist ungültig.`);
  }

  const text = value.trim();

  if (
    text.length > maximumItems * (maximumItemLength + 1) ||
    MULTILINE_CONTROL_CHARACTERS.test(text)
  ) {
    inputError("invalid_list", `${field} enthält unzulässige Zeichen oder ist zu lang.`);
  }

  const items = [...new Set(text.split(separator).map((item) => item.trim()).filter(Boolean))];

  if (
    items.length > maximumItems ||
    items.some(
      (item) => item.length > maximumItemLength || CONTROL_CHARACTERS.test(item),
    )
  ) {
    inputError("invalid_list", `${field} enthält zu viele oder zu lange Einträge.`);
  }

  return items;
}

export function parseBrandCommand(value: unknown): BrandCommand {
  const body = asJsonObject(value);

  if (
    typeof body.generatedAssetApprovalMode !== "string" ||
    !APPROVAL_MODES.includes(
      body.generatedAssetApprovalMode as GeneratedAssetApprovalMode,
    )
  ) {
    inputError("invalid_approval_mode", "Der Freigabemodus für neue Assets ist ungültig.");
  }

  return {
    displayName: requiredText(body.displayName, "Der Profilname", 1, 120),
    brandName: requiredText(body.brandName, "Der Markenname", 1, 120),
    guidelines: {
      toneOfVoice: optionalText(body.toneOfVoice, "Die Tonalität", 500),
      visualStyle: optionalText(body.visualStyle, "Der visuelle Stil", 1_000),
      colorPalette: parseList(body.colorPalette, "Die Farbpalette", /[,;\n]/, 12, 64),
    },
    forbiddenContent: parseList(
      body.forbiddenContent,
      "Ausgeschlossene Inhalte",
      /\n/,
      50,
      200,
    ),
    generationDefaults: {
      callToActionStyle: optionalText(
        body.callToActionStyle,
        "Der Call-to-Action-Stil",
        300,
      ),
      preferredFormat: optionalText(
        body.preferredFormat,
        "Das bevorzugte Format",
        120,
      ),
    },
    generatedAssetApprovalMode:
      body.generatedAssetApprovalMode as GeneratedAssetApprovalMode,
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const META_OBJECT_ID_PATTERN = /^[0-9]{1,64}$/;
const META_IMAGE_HASH_PATTERN = /^[0-9a-f]{16,128}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MIME_TYPES = ["image/png", "image/jpeg"] as const;

function requiredUuid(value: unknown, field: string): string {
  const normalized = requiredText(value, field, 36, 36);
  if (!UUID_PATTERN.test(normalized)) {
    inputError("invalid_uuid", `${field} ist ungültig.`);
  }
  return normalized.toLowerCase();
}

function optionalUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return requiredUuid(value, field);
}

function requiredEnum<const T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  if (typeof value !== "string" || !allowed.includes(value as T[number])) {
    inputError("invalid_option", `${field} ist ungültig.`);
  }
  return value as T[number];
}

function assertExactKeys(
  body: Record<string, unknown>,
  allowedKeys: readonly string[],
  field: string,
): void {
  const allowed = new Set(allowedKeys);
  const unknownKeys = Object.keys(body).filter((key) => !allowed.has(key));
  if (unknownKeys.length > 0) {
    inputError(
      "unknown_field",
      `${field} enthält ein nicht erlaubtes Feld: ${unknownKeys[0]}.`,
    );
  }
}

const AUTOMATION_SCOPE_SELECTION_TYPES = ["CAMPAIGN", "TARGET"] as const;
const AUTOMATION_SCOPE_STATUSES = ["MANAGED", "SUSPENDED"] as const;

export type AutomationScopeCommand = {
  selectionType: (typeof AUTOMATION_SCOPE_SELECTION_TYPES)[number];
  selectionId: string;
  status: (typeof AUTOMATION_SCOPE_STATUSES)[number];
  reason: string;
};

export function parseAutomationScopeCommand(value: unknown): AutomationScopeCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    ["selectionType", "selectionId", "status", "reason"],
    "Der Automationsbereich-Befehl",
  );

  return {
    selectionType: requiredEnum(
      body.selectionType,
      "Der Auswahltyp",
      AUTOMATION_SCOPE_SELECTION_TYPES,
    ),
    selectionId: requiredUuid(body.selectionId, "Die Auswahl-ID"),
    status: requiredEnum(
      body.status,
      "Der Zielstatus",
      AUTOMATION_SCOPE_STATUSES,
    ),
    reason: requiredText(body.reason, "Die Begründung", 8, 500),
  };
}

function requiredPositiveMinorUnits(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    inputError("invalid_minor_units", `${field} ist ungültig.`);
  }

  const parsed = BigInt(value);
  if (parsed > MAX_POSTGRES_BIGINT) {
    inputError("invalid_minor_units", `${field} liegt außerhalb des zulässigen Wertebereichs.`);
  }

  return parsed.toString();
}

export type BudgetCanaryMaterializationCommand = {
  reason: string;
};

export function parseBudgetCanaryMaterializationCommand(
  value: unknown,
): BudgetCanaryMaterializationCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    ["reason", "confirmation"],
    "Der Budget-Canary-Vorbereitungsbefehl",
  );

  if (body.confirmation !== "CANARY VORBEREITEN") {
    inputError(
      "confirmation_required",
      "Geben Sie zur Vorbereitung exakt „CANARY VORBEREITEN“ ein.",
    );
  }

  return {
    reason: requiredText(body.reason, "Die Begründung", 12, 500),
  };
}

export type BudgetCanaryApprovalCommand = {
  planId: string;
  payloadHash: string;
  currentBudgetMinor: string;
  intendedBudgetMinor: string;
  reason: string;
};

export function parseBudgetCanaryApprovalCommand(
  value: unknown,
): BudgetCanaryApprovalCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    [
      "planId",
      "payloadHash",
      "currentBudgetMinor",
      "intendedBudgetMinor",
      "reason",
      "confirmation",
    ],
    "Der Budget-Canary-Befehl",
  );

  const payloadHash = requiredText(body.payloadHash, "Die Prüfnummer des Plans", 64, 64);
  if (!SHA256_PATTERN.test(payloadHash)) {
    inputError("invalid_hash", "Der Plan hat sich inzwischen geändert. Bitte lade die Seite neu.");
  }

  if (body.confirmation !== "BUDGET ÄNDERN") {
    inputError(
      "confirmation_required",
      "Geben Sie zur Bestätigung exakt „BUDGET ÄNDERN“ ein.",
    );
  }

  return {
    planId: requiredUuid(body.planId, "Die Plan-ID"),
    payloadHash,
    currentBudgetMinor: requiredPositiveMinorUnits(
      body.currentBudgetMinor,
      "Das aktuelle Budget",
    ),
    intendedBudgetMinor: requiredPositiveMinorUnits(
      body.intendedBudgetMinor,
      "Das Zielbudget",
    ),
    reason: requiredText(body.reason, "Die Begründung", 12, 500),
  };
}

function normalizedHostname(value: unknown, field: string): string {
  const text = requiredText(value, field, 3, 253).toLowerCase().replace(/\.$/, "");
  if (
    !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(text) ||
    text.includes("..") ||
    !text.includes(".") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)
  ) {
    inputError("invalid_hostname", `${field} muss ein gültiger öffentlicher Hostname sein.`);
  }

  const labels = text.split(".");
  if (
    labels.some(
      (label) =>
        label.length < 1 ||
        label.length > 63 ||
        label.startsWith("-") ||
        label.endsWith("-"),
    )
  ) {
    inputError("invalid_hostname", `${field} muss ein gültiger öffentlicher Hostname sein.`);
  }

  return text;
}

const DOMAIN_ACTIONS = ["register", "confirm"] as const;
const DOMAIN_VERIFICATION_METHODS = ["CUSTOMER_CONFIRMATION"] as const;
const PIXEL_ACTIONS = ["list", "probe", "confirm", "revoke"] as const;
const DEFAULT_LEAD_CUSTOM_EVENT = "LEAD";

export type DomainCommand =
  | {
      action: "register";
      hostname: string;
      registrableDomain: string;
      verificationMethod: "CUSTOMER_CONFIRMATION";
      verificationEvidence: Record<string, unknown>;
    }
  | { action: "confirm"; domainId: string };

export type PixelCommand =
  | { action: "list" }
  | {
      action: "probe";
      pixelId: string;
      testEventCode: string;
    }
  | {
      action: "confirm";
      pixelId: string;
      label: string;
      customEventType: string;
      testEventCode: string;
    }
  | { action: "revoke"; pixelRowId: string };

function requiredPixelId(value: unknown, field: string): string {
  const text = requiredText(value, field, 5, 25);
  if (!/^\d{5,25}$/.test(text)) {
    inputError("invalid_pixel_id", `${field} muss aus 5–25 Ziffern bestehen.`);
  }
  return text;
}

function requiredCustomEventType(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_LEAD_CUSTOM_EVENT;
  }
  const text = requiredText(value, "Das Conversion-Event", 1, 64).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(text)) {
    inputError(
      "invalid_custom_event_type",
      "Das Conversion-Event muss mit einem Buchstaben beginnen und nur A–Z, Ziffern oder _ enthalten.",
    );
  }
  return text;
}

/**
 * Launch events allowed as promoted_object.custom_event_type. Mirror of
 * META_CONVERSION_EVENTS in src/lib/meta/conversion-events.ts (this file stays
 * import-free for the standalone test transpiles; scripts/test-meta-conversion-events.mjs
 * asserts both lists match).
 */
const LAUNCH_CUSTOM_EVENT_TYPES = [
  "LEAD",
  "COMPLETE_REGISTRATION",
  "CONTACT",
  "SUBMIT_APPLICATION",
  "SCHEDULE",
  "PURCHASE",
  "SUBSCRIBE",
  "START_TRIAL",
  "INITIATED_CHECKOUT",
  "ADD_PAYMENT_INFO",
  "ADD_TO_CART",
  "SEARCH",
  "CONTENT_VIEW",
] as const;
const LAUNCH_CUSTOM_EVENT_TYPE_ALIASES: Readonly<Record<string, string>> = {
  VIEW_CONTENT: "CONTENT_VIEW",
  INITIATE_CHECKOUT: "INITIATED_CHECKOUT",
};

/**
 * Launch event: validated against the central conversion event table
 * (not only the regex). Empty stays LEAD; aliases resolve to the Meta enum.
 */
function requiredLaunchCustomEventType(value: unknown): string {
  const text = requiredCustomEventType(value);
  const canonical = LAUNCH_CUSTOM_EVENT_TYPE_ALIASES[text] ?? text;
  if (!(LAUNCH_CUSTOM_EVENT_TYPES as readonly string[]).includes(canonical)) {
    inputError(
      "invalid_custom_event_type",
      `Das Conversion-Event ${text} wird nicht unterstützt. Erlaubt: ${LAUNCH_CUSTOM_EVENT_TYPES.join(", ")}.`,
    );
  }
  return canonical;
}

export type PixelSignalCommand = {
  pixelId: string;
  customEventType: string;
};

/** Read-only check: did the chosen event reach the pixel recently? */
export function parsePixelSignalCommand(value: unknown): PixelSignalCommand {
  const body = asJsonObject(value);
  assertExactKeys(body, ["pixelId", "customEventType"], "Die Pixel-Signal-Prüfung");
  return {
    pixelId: requiredPixelId(body.pixelId, "Die Pixel-ID"),
    customEventType: requiredLaunchCustomEventType(body.customEventType),
  };
}

function optionalTestEventCode(value: unknown): string {
  const text = optionalText(value, "Der Test-Event-Code", 160);
  if (!text) return "";
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(text)) {
    inputError(
      "invalid_test_event_code",
      "Der Test-Event-Code darf nur Buchstaben, Ziffern, _ oder - enthalten.",
    );
  }
  return text;
}

export function parsePixelCommand(value: unknown): PixelCommand {
  const body = asJsonObject(value);
  const action = requiredEnum(body.action, "Die Pixel-Aktion", PIXEL_ACTIONS);

  if (action === "list") {
    assertExactKeys(body, ["action"], "Der Pixel-Befehl");
    return { action };
  }

  if (action === "revoke") {
    assertExactKeys(body, ["action", "pixelRowId"], "Der Pixel-Befehl");
    return {
      action,
      pixelRowId: requiredUuid(body.pixelRowId, "Die Pixel-Zeilen-ID"),
    };
  }

  if (action === "probe") {
    assertExactKeys(
      body,
      ["action", "pixelId", "testEventCode"],
      "Der Pixel-Befehl",
    );
    return {
      action,
      pixelId: requiredPixelId(body.pixelId, "Die Pixel-ID"),
      testEventCode: optionalTestEventCode(body.testEventCode),
    };
  }

  assertExactKeys(
    body,
    ["action", "pixelId", "label", "customEventType", "testEventCode"],
    "Der Pixel-Befehl",
  );
  return {
    action,
    pixelId: requiredPixelId(body.pixelId, "Die Pixel-ID"),
    label: optionalText(body.label, "Die Pixel-Bezeichnung", 120),
    testEventCode: optionalTestEventCode(body.testEventCode),
    customEventType: requiredCustomEventType(body.customEventType),
  };
}

export function parseDomainCommand(value: unknown): DomainCommand {
  const body = asJsonObject(value);
  const action = requiredEnum(body.action, "Die Domain-Aktion", DOMAIN_ACTIONS);

  if (action === "confirm") {
    assertExactKeys(body, ["action", "domainId"], "Der Domain-Befehl");
    return {
      action,
      domainId: requiredUuid(body.domainId, "Die Domain-ID"),
    };
  }

  assertExactKeys(
    body,
    ["action", "hostname", "registrableDomain", "verificationMethod"],
    "Der Domain-Befehl",
  );
  const hostname = normalizedHostname(body.hostname, "Der Hostname");
  const registrableDomain = normalizedHostname(
    body.registrableDomain,
    "Die registrierbare Domain",
  );
  if (
    hostname !== registrableDomain &&
    !hostname.endsWith(`.${registrableDomain}`)
  ) {
    inputError(
      "domain_scope_mismatch",
      "Der Hostname gehört nicht zur angegebenen registrierbaren Domain.",
    );
  }

  return {
    action,
    hostname,
    registrableDomain,
    verificationMethod: requiredEnum(
      body.verificationMethod,
      "Die Verifikationsmethode",
      DOMAIN_VERIFICATION_METHODS,
    ),
    verificationEvidence: {
      contractVersion: 1,
      confirmation: "customer_entered_domain",
    },
  };
}

export const META_OBJECTIVES = [
  "APP_INSTALLS",
  "BRAND_AWARENESS",
  "CONVERSIONS",
  "EVENT_RESPONSES",
  "LEAD_GENERATION",
  "LINK_CLICKS",
  "LOCAL_AWARENESS",
  "MESSAGES",
  "OFFER_CLAIMS",
  "OUTCOME_APP_PROMOTION",
  "OUTCOME_AWARENESS",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_LEADS",
  "OUTCOME_SALES",
  "OUTCOME_TRAFFIC",
  "PAGE_LIKES",
  "POST_ENGAGEMENT",
  "PRODUCT_CATALOG_SALES",
  "REACH",
  "STORE_VISITS",
  "VIDEO_VIEWS",
] as const;
export type MetaObjective = (typeof META_OBJECTIVES)[number];

/** Customer-facing Kampagnen-Assistent objectives (Outcome-API subset). */
export const CAMPAIGN_ASSISTANT_OBJECTIVES = [
  "OUTCOME_TRAFFIC",
  "OUTCOME_AWARENESS",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_LEADS",
  "OUTCOME_SALES",
  "OUTCOME_APP_PROMOTION",
] as const;
export type CampaignAssistantObjective =
  (typeof CAMPAIGN_ASSISTANT_OBJECTIVES)[number];

export type CampaignBriefCommand = {
  objective: CampaignAssistantObjective;
  landingUrl: string;
  notes: string;
};

export function parseCampaignBriefCommand(value: unknown): CampaignBriefCommand {
  const body = asJsonObject(value);
  assertExactKeys(body, ["objective", "landingUrl", "notes"], "Der Kampagnen-Brief");

  return {
    objective: requiredEnum(
      body.objective,
      "Das Werbeziel",
      CAMPAIGN_ASSISTANT_OBJECTIVES,
    ),
    landingUrl: requiredHttpsUrl(body.landingUrl),
    notes: optionalText(body.notes, "Die Notiz", 500),
  };
}

export type CampaignBriefArchiveCommand = {
  briefId: string;
};

export function parseCampaignBriefArchiveCommand(
  value: unknown,
): CampaignBriefArchiveCommand {
  const body = asJsonObject(value);
  assertExactKeys(body, ["briefId"], "Die Brief-Archivierung");
  return {
    briefId: requiredUuid(body.briefId, "Die Brief-ID"),
  };
}

const BLUEPRINT_ACTIONS = ["save", "activate"] as const;
const BLUEPRINT_REQUIRED_INPUTS = [
  "destination_url",
  "campaign_name",
  "ad_set_name",
  "creative_name",
  "ad_name",
] as const;
type BlueprintRequiredInput = (typeof BLUEPRINT_REQUIRED_INPUTS)[number];

function secretLikeKey(key: string): boolean {
  return new Set([
    "accesstoken",
    "authorization",
    "clientsecret",
    "appsecret",
    "refreshtoken",
    "password",
    "privatekey",
    "apikey",
  ]).has(key.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

function assertSafeJson(value: unknown, field: string, depth = 0): void {
  if (depth > 20) {
    inputError("json_too_deep", `${field} ist zu tief verschachtelt.`);
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry) => assertSafeJson(entry, field, depth + 1));
    return;
  }
  if (value && typeof value === "object") {
    Object.entries(value).forEach(([key, nested]) => {
      if (secretLikeKey(key)) {
        inputError("secret_field_forbidden", `${field} enthält ein geheimes Feld.`);
      }
      assertSafeJson(nested, field, depth + 1);
    });
    return;
  }
  inputError("invalid_json", `${field} enthält einen ungültigen JSON-Wert.`);
}

function parseBlueprintPayload(value: unknown): Record<string, unknown> {
  const payload = asJsonObject(value);
  const exactSections = ["ad", "ad_set", "campaign", "creative"];
  const keys = Object.keys(payload).sort();
  if (
    keys.length !== exactSections.length ||
    keys.some((key, index) => key !== exactSections[index]) ||
    exactSections.some(
      (section) =>
        !payload[section] ||
        typeof payload[section] !== "object" ||
        Array.isArray(payload[section]),
    )
  ) {
    inputError(
      "invalid_blueprint_payload",
      "Die Kampagnenvorlage braucht genau die Bereiche campaign, ad_set, creative und ad.",
    );
  }

  assertSafeJson(payload, "Das Blueprint");
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > 256 * 1024) {
    inputError("blueprint_too_large", "Die Kampagnenvorlage ist zu groß.");
  }
  return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
}

function parseRequiredInputs(value: unknown): BlueprintRequiredInput[] {
  if (!Array.isArray(value)) {
    inputError("invalid_required_inputs", "Die erforderlichen Launch-Felder sind ungültig.");
  }
  const unique = [...new Set(value)];
  if (
    unique.length !== value.length ||
    unique.length > BLUEPRINT_REQUIRED_INPUTS.length ||
    unique.some(
      (entry) =>
        typeof entry !== "string" ||
        !BLUEPRINT_REQUIRED_INPUTS.includes(entry as BlueprintRequiredInput),
    )
  ) {
    inputError(
      "invalid_required_inputs",
      "Die erforderlichen Launch-Felder sind nicht erlaubt oder nicht eindeutig.",
    );
  }
  return unique as BlueprintRequiredInput[];
}

export type BlueprintCommand =
  | {
      action: "save";
      objective: MetaObjective;
      name: string;
      payloadTemplate: Record<string, unknown>;
      requiredInputs: BlueprintRequiredInput[];
    }
  | { action: "activate"; blueprintId: string };

export function parseBlueprintCommand(value: unknown): BlueprintCommand {
  const body = asJsonObject(value);
  const action = requiredEnum(body.action, "Die Blueprint-Aktion", BLUEPRINT_ACTIONS);
  if (action === "activate") {
    assertExactKeys(body, ["action", "blueprintId"], "Der Blueprint-Befehl");
    return {
      action,
      blueprintId: requiredUuid(body.blueprintId, "Die Blueprint-ID"),
    };
  }

  assertExactKeys(
    body,
    ["action", "objective", "name", "payloadTemplate", "requiredInputs"],
    "Der Blueprint-Befehl",
  );
  const objective = requiredEnum(body.objective, "Das Kampagnenziel", META_OBJECTIVES);
  const payloadTemplate = parseBlueprintPayload(body.payloadTemplate);
  const campaign = payloadTemplate.campaign as Record<string, unknown>;
  if (
    campaign.objective !== undefined &&
    campaign.objective !== objective
  ) {
    inputError(
      "blueprint_objective_mismatch",
      "Das Kampagnenziel passt nicht zur gewählten Vorlage.",
    );
  }

  return {
    action,
    objective,
    name: requiredText(body.name, "Der Name der Vorlage", 1, 255),
    payloadTemplate,
    requiredInputs: parseRequiredInputs(body.requiredInputs),
  };
}

export type AssetImportCommand = {
  brandProfileId: string;
  sourceCreativeId: string;
};

export function parseAssetImportCommand(value: unknown): AssetImportCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    ["brandProfileId", "sourceCreativeId"],
    "Der Asset-Import-Befehl",
  );
  const sourceCreativeId = requiredText(
    body.sourceCreativeId,
    "Die Meta-Creative-ID",
    1,
    64,
  );
  if (!META_OBJECT_ID_PATTERN.test(sourceCreativeId)) {
    inputError("invalid_meta_creative_id", "Diese Anzeige konnte nicht gefunden werden.");
  }
  return {
    brandProfileId: requiredUuid(body.brandProfileId, "Die Brand-Profil-ID"),
    sourceCreativeId,
  };
}

export type ValidatedImportedAsset = {
  sha256: string;
  mimeType: (typeof MIME_TYPES)[number];
  byteSize: number;
  width: number;
  height: number;
  metaImageHash: string | null;
};

export function assertValidatedImportedAsset(
  value: ValidatedImportedAsset,
): ValidatedImportedAsset {
  if (!SHA256_PATTERN.test(value.sha256)) {
    inputError("invalid_asset_sha256", "Der Asset-Hash ist ungültig.");
  }
  if (!MIME_TYPES.includes(value.mimeType)) {
    inputError("invalid_asset_mime", "Der Asset-MIME-Typ ist ungültig.");
  }
  if (
    !Number.isSafeInteger(value.byteSize) ||
    value.byteSize <= 0 ||
    value.byteSize > 10 * 1024 * 1024 ||
    !Number.isSafeInteger(value.width) ||
    value.width < 256 ||
    value.width > 4096 ||
    !Number.isSafeInteger(value.height) ||
    value.height < 256 ||
    value.height > 4096 ||
    (value.metaImageHash !== null &&
      !META_IMAGE_HASH_PATTERN.test(value.metaImageHash))
  ) {
    inputError("invalid_asset_metadata", "Die validierten Asset-Metadaten sind ungültig.");
  }
  return value;
}

const BUDGET_OWNER_TYPES = ["CAMPAIGN", "AD_SET"] as const;

function optionalLaunchName(value: unknown, field: string): string | undefined {
  const normalized = optionalText(value, field, 240);
  return normalized || undefined;
}

function requiredHttpsUrl(value: unknown): string {
  const text = requiredText(value, "Die Ziel-URL", 9, 2_048);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    inputError("invalid_destination_url", "Die Ziel-URL ist ungültig.");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname.includes(".") ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  ) {
    inputError(
      "invalid_destination_url",
      "Die Ziel-URL muss eine öffentliche HTTPS-URL ohne Login, Port oder Fragment sein.",
    );
  }
  return url.toString();
}

const LAUNCH_BUDGET_TYPES = ["DAILY", "LIFETIME"] as const;

function optionalMetaObjectId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "string" || !META_OBJECT_ID_PATTERN.test(value.trim())) {
    inputError("invalid_meta_object_id", `${field} ist ungültig.`);
  }
  return value.trim();
}

export type StructuralLaunchAd = {
  message: string;
  name: string;
  description: string;
};

type LaunchCommon = {
  blueprintId: string;
  /**
   * Optional: server auto-ensures an ACTIVE brand profile (page/IG from Meta)
   * when omitted — customers must not fill a brand form just to launch Traffic.
   */
  brandProfileId: string | null;
  brandAssetId: string;
  allowedDomainId: string;
  /** Preferred Facebook Page for the ad identity (required when multiple pages). */
  facebookPageId: string | null;
  /** Preferred Instagram actor for placements (optional). */
  instagramActorId: string | null;
  reason: string;
  launchInputs: {
    destination_url: string;
    campaign_draft_id?: string;
    campaign_name?: string;
    ad_set_name?: string;
    creative_name?: string;
    ad_name?: string;
    /** Optional Lead/offsite override — omitted for Traffic launches. */
    promoted_object?: {
      pixel_id: string;
      custom_event_type: string;
    };
    /** Opt-in structural multi-ad. Default omitted (=1). */
    structural_ad_count?: 1 | 2;
    /** 1 = two ads in one ad set; 2 = two ad sets with one ad each. Requires structural_ad_count=2. */
    structural_ad_set_count?: 1 | 2;
    structural_ads?: StructuralLaunchAd[];
    /** Opt-in: multiple library images in one Dynamic Creative. */
    use_dynamic_creative_images?: boolean;
    /** Extra brand assets besides brandAssetId. Requires use_dynamic_creative_images. */
    dynamic_creative_asset_ids?: string[];
    /** Adbot may add same-motif format siblings (1:1 / 4:5 / 9:16). Default true when opted in. */
    include_format_siblings?: boolean;
    /** Funnel B URL for Ad Set 2. Requires structural_ad_set_count=2. */
    variant_destination_url?: string;
    /** Optional second verified domain when Funnel B uses another hostname. */
    variant_allowed_domain_id?: string;
    /** Request a post-launch Meta Ad Study (SPLIT_TEST) around the two ad sets. */
    use_meta_experiment?: boolean;
  };
};

export type LaunchCommand = LaunchCommon &
  (
    | {
        budgetType: "DAILY";
        budgetOwnerType: (typeof BUDGET_OWNER_TYPES)[number];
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

function requiredUtcTimestamp(value: unknown, field: string): string {
  const text = requiredText(value, field, 20, 30);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(text)) {
    inputError("invalid_timestamp", `${field} muss ein UTC-Zeitpunkt im ISO-8601-Format sein.`);
  }
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    inputError("invalid_timestamp", `${field} ist kein gültiger Zeitpunkt.`);
  }
  return new Date(parsed).toISOString();
}

function assertLifetimeWindow(startTime: string, endTime: string): void {
  const durationMs = Date.parse(endTime) - Date.parse(startTime);
  if (durationMs <= 60 * 60 * 1000 || durationMs > 90 * 24 * 60 * 60 * 1000) {
    inputError(
      "invalid_lifetime_window",
      "Die Laufzeit muss länger als eine Stunde und höchstens 90 Tage sein.",
    );
  }
}

function parseStructuralLaunchAds(body: Record<string, unknown>): {
  structural_ad_count: 1 | 2;
  structural_ad_set_count?: 1 | 2;
  structural_ads?: StructuralLaunchAd[];
  explicitCount1: boolean;
} {
  const rawCount = body.structuralAdCount;
  const rawAdSetCount = body.structuralAdSetCount;
  const rawAds = body.structuralAds;
  const hasCount = rawCount !== undefined && rawCount !== null && rawCount !== "";
  const hasAdSetCount =
    rawAdSetCount !== undefined && rawAdSetCount !== null && rawAdSetCount !== "";
  const hasAds = rawAds !== undefined && rawAds !== null;

  if (!hasCount && !hasAds && !hasAdSetCount) {
    return { structural_ad_count: 1, explicitCount1: false };
  }

  if (hasAdSetCount && rawAdSetCount !== 1 && rawAdSetCount !== 2) {
    inputError(
      "invalid_structural_ad_set_count",
      "Struktur-Test erlaubt nur 1 oder 2 Anzeigengruppen.",
    );
  }

  if (!hasCount && hasAdSetCount) {
    inputError(
      "structural_ad_count_required",
      "structuralAdSetCount erfordert structuralAdCount=2.",
    );
  }

  if (rawCount !== 1 && rawCount !== 2) {
    inputError(
      "invalid_structural_ad_count",
      "Struktur-Test erlaubt nur 1 oder 2 Anzeigen.",
    );
  }

  if (rawCount === 1) {
    if (hasAds) {
      inputError(
        "structural_ads_not_allowed",
        "Bei einer Anzeige dürfen keine structuralAds gesendet werden.",
      );
    }
    if (hasAdSetCount && rawAdSetCount === 2) {
      inputError(
        "invalid_structural_topology",
        "2 Anzeigengruppen erfordern structuralAdCount=2 (nicht 1).",
      );
    }
    return {
      structural_ad_count: 1,
      ...(hasAdSetCount ? { structural_ad_set_count: 1 as const } : {}),
      explicitCount1: true,
    };
  }

  if (!Array.isArray(rawAds) || rawAds.length !== 2) {
    inputError(
      "invalid_structural_ads",
      "Struktur-Test mit 2 Anzeigen benötigt genau zwei Textgruppen.",
    );
  }

  const structural_ads = rawAds.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      inputError(
        "invalid_structural_ads",
        `Anzeige ${index + 1} ist ungültig.`,
      );
    }
    const ad = entry as Record<string, unknown>;
    const unknown = Object.keys(ad).filter(
      (key) => !["message", "name", "description"].includes(key),
    );
    if (unknown.length > 0) {
      inputError(
        "unknown_field",
        `Anzeige ${index + 1} enthält ein nicht erlaubtes Feld: ${unknown[0]}.`,
      );
    }
    return {
      message: requiredText(
        ad.message,
        `Anzeigentext (Anzeige ${index + 1})`,
        1,
        2_200,
      ),
      name: requiredText(
        ad.name,
        `Überschrift (Anzeige ${index + 1})`,
        1,
        255,
      ),
      description: optionalText(
        ad.description,
        `Beschreibung (Anzeige ${index + 1})`,
        255,
      ),
    };
  });

  // Omitted structuralAdSetCount → treat as 1 (backward compat with 2-ads mode).
  const structural_ad_set_count: 1 | 2 = hasAdSetCount
    ? (rawAdSetCount as 1 | 2)
    : 1;

  return {
    structural_ad_count: 2,
    structural_ad_set_count,
    structural_ads,
    explicitCount1: false,
  };
}

function parseDynamicCreativeImages(body: Record<string, unknown>): {
  use_dynamic_creative_images?: boolean;
  dynamic_creative_asset_ids?: string[];
  include_format_siblings?: boolean;
} {
  const rawFlag = body.useDynamicCreativeImages;
  const rawExtras = body.extraBrandAssetIds;
  const rawSiblings = body.includeFormatSiblings;
  const hasFlag = rawFlag !== undefined && rawFlag !== null;
  const hasExtras = rawExtras !== undefined && rawExtras !== null;
  const hasSiblings = rawSiblings !== undefined && rawSiblings !== null;

  if (!hasFlag && !hasExtras && !hasSiblings) {
    return {};
  }

  const optedIn = hasFlag ? requiredBoolean(rawFlag, "Mehrere Motive") : hasExtras;
  if (!optedIn) {
    if (hasExtras) {
      inputError(
        "dynamic_creative_images_required",
        "Zusätzliche Motive erfordern useDynamicCreativeImages=true.",
      );
    }
    return {
      use_dynamic_creative_images: false,
      ...(hasSiblings
        ? {
            include_format_siblings: requiredBoolean(
              rawSiblings,
              "Format-Geschwister",
            ),
          }
        : {}),
    };
  }

  let extras: string[] = [];
  if (hasExtras) {
    if (!Array.isArray(rawExtras) || rawExtras.length > 9) {
      inputError(
        "invalid_dynamic_creative_assets",
        "Du kannst höchstens 10 Bilder pro Anzeige verwenden.",
      );
    }
    extras = rawExtras.map((entry, index) =>
      requiredUuid(entry, `Zusätzliches Motiv ${index + 1}`),
    );
    extras = [...new Set(extras)];
  }

  return {
    use_dynamic_creative_images: true,
    ...(extras.length > 0 ? { dynamic_creative_asset_ids: extras } : {}),
    include_format_siblings: hasSiblings
      ? requiredBoolean(rawSiblings, "Format-Geschwister")
      : true,
  };
}

export function parseLaunchCommand(value: unknown): LaunchCommand {
  const body = asJsonObject(value);
  const budgetType =
    body.budgetType === undefined
      ? "DAILY"
      : requiredEnum(body.budgetType, "Die Budgetart", LAUNCH_BUDGET_TYPES);
  const commonKeys = [
    "blueprintId",
    "campaignDraftId",
    "brandProfileId",
    "brandAssetId",
    "allowedDomainId",
    "facebookPageId",
    "instagramActorId",
    "budgetOwnerType",
    "budgetType",
    "destinationUrl",
    "campaignName",
    "adSetName",
    "creativeName",
    "adName",
    "reason",
    "confirmation",
    // Optional Lead fields — Traffic Canary simply omits them.
    "pixelId",
    "customEventType",
    // Optional structural multi-ad (mutually exclusive with DCA text variants).
    "structuralAdCount",
    "structuralAdSetCount",
    "structuralAds",
    // Optional multi-image Dynamic Creative (mutually exclusive with structural).
    "useDynamicCreativeImages",
    "extraBrandAssetIds",
    "includeFormatSiblings",
    // Optional funnel URL split + Meta Ad Study try.
    "variantDestinationUrl",
    "variantAllowedDomainId",
    "useMetaExperiment",
  ];
  assertExactKeys(
    body,
    budgetType === "DAILY"
      ? [...commonKeys, "dailyBudget"]
      : [...commonKeys, "lifetimeBudget", "startTime", "endTime"],
    "Der Aktiv-Launch-Vorbereitungsbefehl",
  );

  if (body.confirmation !== "AKTIV-LAUNCH VORBEREITEN") {
    inputError(
      "confirmation_required",
      "Geben Sie zur Vorbereitung exakt „AKTIV-LAUNCH VORBEREITEN“ ein.",
    );
  }

  const pixelIdRaw = body.pixelId;
  const hasPixel =
    pixelIdRaw !== undefined && pixelIdRaw !== null && pixelIdRaw !== "";
  const promotedObject = hasPixel
    ? {
        pixel_id: requiredPixelId(pixelIdRaw, "Die Pixel-ID"),
        custom_event_type: requiredLaunchCustomEventType(body.customEventType),
      }
    : undefined;
  if (
    !hasPixel &&
    body.customEventType !== undefined &&
    body.customEventType !== null &&
    body.customEventType !== ""
  ) {
    inputError(
      "pixel_required_for_event",
      "Ein Conversion-Event ohne bestätigte Pixel-ID ist nicht erlaubt.",
    );
  }

  const structural = parseStructuralLaunchAds(body);
  const dynamicImages = parseDynamicCreativeImages(body);
  if (
    structural.structural_ad_count === 2 &&
    dynamicImages.use_dynamic_creative_images
  ) {
    inputError(
      "dynamic_creative_images_structural_conflict",
      "Mehrere Motive lassen sich nicht mit dem Anzeigen-Vergleich kombinieren. Bitte wähle eins von beiden.",
    );
  }

  const variantDestinationRaw =
    typeof body.variantDestinationUrl === "string"
      ? body.variantDestinationUrl.trim()
      : body.variantDestinationUrl;
  const hasVariantDestination =
    variantDestinationRaw !== undefined &&
    variantDestinationRaw !== null &&
    variantDestinationRaw !== "";
  const variantAllowedDomainId = optionalUuid(
    body.variantAllowedDomainId,
    "Die Funnel-B-Domain-ID",
  );
  const useMetaExperimentRaw = body.useMetaExperiment;
  const hasMetaExperiment =
    useMetaExperimentRaw !== undefined && useMetaExperimentRaw !== null;
  const useMetaExperiment = hasMetaExperiment
    ? requiredBoolean(useMetaExperimentRaw, "Meta-Experiment")
    : undefined;
  const destinationUrl = requiredHttpsUrl(body.destinationUrl);
  const variantDestinationUrl = hasVariantDestination
    ? requiredHttpsUrl(variantDestinationRaw)
    : undefined;
  if (variantDestinationUrl && variantDestinationUrl === destinationUrl) {
    inputError(
      "invalid_variant_destination_url",
      "Funnel B braucht eine andere URL als Funnel A.",
    );
  }
  if (
    (variantDestinationUrl || useMetaExperiment) &&
    (structural.structural_ad_set_count ?? 1) !== 2
  ) {
    inputError(
      "funnel_split_requires_two_adsets",
      "Zielseiten-Vergleich und A/B-Test brauchen 2 Anzeigengruppen.",
    );
  }
  if (variantAllowedDomainId && !variantDestinationUrl) {
    inputError(
      "variant_destination_required",
      "Eine zweite Domain braucht die Funnel-B-URL.",
    );
  }

  const structuralLaunchInputs =
    structural.structural_ad_count === 2
      ? {
          structural_ad_count: 2 as const,
          structural_ad_set_count: (structural.structural_ad_set_count ??
            1) as 1 | 2,
          structural_ads: structural.structural_ads,
        }
      : structural.explicitCount1
        ? {
            structural_ad_count: 1 as const,
            ...(structural.structural_ad_set_count === 1
              ? { structural_ad_set_count: 1 as const }
              : {}),
          }
        : {};

  const campaignDraftId = optionalUuid(
    body.campaignDraftId,
    "Die Kampagnenentwurfs-ID",
  );
  const common: LaunchCommon = {
    blueprintId: requiredUuid(body.blueprintId, "Die Blueprint-ID"),
    brandProfileId: optionalUuid(body.brandProfileId, "Die Brand-Profil-ID"),
    brandAssetId: requiredUuid(body.brandAssetId, "Die Brand-Asset-ID"),
    allowedDomainId: requiredUuid(body.allowedDomainId, "Die Domain-ID"),
    facebookPageId: optionalMetaObjectId(
      body.facebookPageId,
      "Die Facebook-Seiten-ID",
    ),
    instagramActorId: optionalMetaObjectId(
      body.instagramActorId,
      "Die Instagram-Konto-ID",
    ),
    reason: requiredText(body.reason, "Die Begründung", 12, 500),
    launchInputs: {
      destination_url: destinationUrl,
      ...(campaignDraftId ? { campaign_draft_id: campaignDraftId } : {}),
      campaign_name: optionalLaunchName(body.campaignName, "Der Kampagnenname"),
      ad_set_name: optionalLaunchName(body.adSetName, "Der Ad-Set-Name"),
      creative_name: optionalLaunchName(body.creativeName, "Der Name des Werbemittels"),
      ad_name: optionalLaunchName(body.adName, "Der Anzeigenname"),
      ...(promotedObject ? { promoted_object: promotedObject } : {}),
      ...structuralLaunchInputs,
      ...dynamicImages,
      ...(variantDestinationUrl
        ? { variant_destination_url: variantDestinationUrl }
        : {}),
      ...(variantAllowedDomainId
        ? { variant_allowed_domain_id: variantAllowedDomainId }
        : {}),
      ...(useMetaExperiment ? { use_meta_experiment: true } : {}),
    },
  };
  const budgetOwnerType = requiredEnum(
    body.budgetOwnerType,
    "Der Budgetträger",
    BUDGET_OWNER_TYPES,
  );

  if (budgetType === "DAILY") {
    const dailyBudgetMinor = parseEuroAmountToMinor(
      body.dailyBudget,
      "Das Launch-Tagesbudget",
    );
    if (
      structural.structural_ad_count === 2 &&
      (structural.structural_ad_set_count ?? 1) === 2
    ) {
      if (budgetOwnerType !== "AD_SET") {
        inputError(
          "structural_two_adsets_requires_ad_set_budget",
          "Bei 2 Anzeigengruppen muss das Budget pro Anzeigengruppe gelten.",
        );
      }
      if (BigInt(dailyBudgetMinor) < BigInt(200)) {
        inputError(
          "structural_two_adsets_budget_too_small",
          "Für 2 Anzeigengruppen muss das Tagesbudget mindestens 2,00 € betragen (je Gruppe mindestens 1,00 €).",
        );
      }
    }
    return {
      ...common,
      budgetType,
      budgetOwnerType,
      dailyBudgetMinor,
    };
  }

  if (budgetOwnerType !== "CAMPAIGN") {
    inputError(
      "invalid_budget_owner",
      "Ein Gesamtbudget gilt immer für die ganze Kampagne.",
    );
  }
  if (
    structural.structural_ad_count === 2 &&
    (structural.structural_ad_set_count ?? 1) === 2
  ) {
    inputError(
      "structural_two_adsets_daily_only",
      "2 Anzeigengruppen gehen nur mit Tagesbudget pro Anzeigengruppe.",
    );
  }
  const startTime = requiredUtcTimestamp(body.startTime, "Der Laufzeitbeginn");
  const endTime = requiredUtcTimestamp(body.endTime, "Das Laufzeitende");
  assertLifetimeWindow(startTime, endTime);

  return {
    ...common,
    budgetType,
    budgetOwnerType: "CAMPAIGN",
    lifetimeBudgetMinor: parseEuroAmountToMinor(
      body.lifetimeBudget,
      "Das Launch-Laufzeitbudget",
    ),
    startTime,
    endTime,
  };
}

type LaunchApprovalCommon = {
  planId: string;
  payloadHash: string;
  objective: string;
  destinationUrl: string;
  targetStatus: "ACTIVE";
  campaignName: string;
  adSetName: string;
  creativeName: string;
  adName: string;
  reason: string;
};

export type LaunchApprovalCommand = LaunchApprovalCommon &
  (
    | {
        budgetType: "DAILY";
        budgetOwnerType: (typeof BUDGET_OWNER_TYPES)[number];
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

export function parseLaunchApprovalCommand(value: unknown): LaunchApprovalCommand {
  const body = asJsonObject(value);
  const budgetType =
    body.budgetType === undefined
      ? "DAILY"
      : requiredEnum(body.budgetType, "Die Budgetart", LAUNCH_BUDGET_TYPES);
  const commonKeys = [
    "planId",
    "payloadHash",
    "objective",
    "destinationUrl",
    "targetStatus",
    "budgetOwnerType",
    "budgetType",
    "campaignName",
    "adSetName",
    "creativeName",
    "adName",
    "reason",
    "confirmation",
  ];
  assertExactKeys(
    body,
    budgetType === "DAILY"
      ? [...commonKeys, "dailyBudgetMinor"]
      : [...commonKeys, "lifetimeBudgetMinor", "startTime", "endTime"],
    "Der Aktiv-Launch-Freigabebefehl",
  );

  const payloadHash = requiredText(body.payloadHash, "Die Prüfnummer des Plans", 64, 64);
  if (!SHA256_PATTERN.test(payloadHash)) {
    inputError("invalid_hash", "Der Plan hat sich inzwischen geändert. Bitte lade die Seite neu.");
  }
  if (body.confirmation !== "AKTIV-LAUNCH FREIGEBEN") {
    inputError(
      "confirmation_required",
      "Geben Sie zur Freigabe exakt „AKTIV-LAUNCH FREIGEBEN“ ein.",
    );
  }

  const objective = requiredText(body.objective, "Das Kampagnenziel", 3, 64);
  if (!/^[A-Z0-9_]+$/.test(objective)) {
    inputError("invalid_objective", "Das Kampagnenziel ist ungültig.");
  }
  const common: LaunchApprovalCommon = {
    planId: requiredUuid(body.planId, "Die Plan-ID"),
    payloadHash,
    objective,
    destinationUrl: requiredHttpsUrl(body.destinationUrl),
    targetStatus: requiredEnum(body.targetStatus, "Der Launch-Zielstatus", ["ACTIVE"] as const),
    campaignName: requiredText(body.campaignName, "Der Kampagnenname", 1, 240),
    adSetName: requiredText(body.adSetName, "Der Ad-Set-Name", 1, 240),
    creativeName: requiredText(body.creativeName, "Der Name des Werbemittels", 1, 240),
    adName: requiredText(body.adName, "Der Anzeigenname", 1, 240),
    reason: requiredText(body.reason, "Die Begründung", 12, 500),
  };
  const budgetOwnerType = requiredEnum(
    body.budgetOwnerType,
    "Der Budgetträger",
    BUDGET_OWNER_TYPES,
  );

  if (budgetType === "DAILY") {
    return {
      ...common,
      budgetType,
      budgetOwnerType,
      dailyBudgetMinor: requiredPositiveMinorUnits(
        body.dailyBudgetMinor,
        "Das Launch-Tagesbudget",
      ),
    };
  }

  if (budgetOwnerType !== "CAMPAIGN") {
    inputError(
      "invalid_budget_owner",
      "Ein Gesamtbudget gilt immer für die ganze Kampagne.",
    );
  }
  const startTime = requiredUtcTimestamp(body.startTime, "Der Laufzeitbeginn");
  const endTime = requiredUtcTimestamp(body.endTime, "Das Laufzeitende");
  assertLifetimeWindow(startTime, endTime);

  return {
    ...common,
    budgetType,
    budgetOwnerType: "CAMPAIGN",
    lifetimeBudgetMinor: requiredPositiveMinorUnits(
      body.lifetimeBudgetMinor,
      "Das Launch-Laufzeitbudget",
    ),
    startTime,
    endTime,
  };
}

const BOOST_SOURCE_FILTERS = ["facebook", "instagram", "both"] as const;
const BOOST_OBJECTIVES = ["OUTCOME_ENGAGEMENT", "POST_ENGAGEMENT"] as const;
const BOOST_MODES = ["OFF", "REVIEW", "AUTO"] as const;
const BOOST_ASSET_SCOPES = ["ALL", "SELECTED"] as const;
const BOOST_OVERRIDE_MODES = ["INHERIT", "SKIP", "BOOST"] as const;
const BOOST_COUNTRIES = [
  "DE", "AT", "CH", "NL", "BE", "FR", "IT", "ES", "PL", "US", "GB", "IE",
  "SE", "DK", "NO", "FI", "CZ", "PT", "LU",
] as const;

export type BoostMode = (typeof BOOST_MODES)[number];
export type BoostAssetScope = (typeof BOOST_ASSET_SCOPES)[number];

export type BoostAssetSettingCommand = {
  metaAssetId: string;
  included: boolean;
  dailyBudgetMinor: string | null;
  durationDays: number | null;
};

export type BoostSettingsCommand = {
  boostMode: BoostMode;
  budgetMode: "DAILY" | "LIFETIME";
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
  durationDays: number;
  budgetOwnerType: "CAMPAIGN" | "AD_SET";
  objective: (typeof BOOST_OBJECTIVES)[number];
  sourceFilter: (typeof BOOST_SOURCE_FILTERS)[number];
  defaultCountries: string[];
  defaultCtaType: string | null;
  defaultDestinationUrl: string | null;
  assetScope: BoostAssetScope;
  assetSettings: BoostAssetSettingCommand[];
};

export type BoostOverrideCommand = {
  contentCandidateId: string;
  mode: (typeof BOOST_OVERRIDE_MODES)[number];
  budgetMode: "DAILY" | "LIFETIME" | null;
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
  durationDays: number | null;
  ctaType: string | null;
  destinationUrl: string | null;
  clearCta: boolean;
  notes: string;
};

export type OrganicBoostPrepareCommand = {
  contentCandidateId: string;
};

export type OrganicBoostApprovalCommand = {
  planId: string;
  payloadHash: string;
  objectStoryId: string;
  budgetMode: "DAILY" | "LIFETIME";
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
  durationDays: number;
  destinationUrl: string | null;
  reason: string;
};

function optionalHttpsUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return requiredHttpsUrl(value);
}

function requiredDurationDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 90) {
    inputError(
      "invalid_duration_days",
      "Die Laufzeit muss eine ganze Zahl zwischen 1 und 90 Tagen sein.",
    );
  }
  return value;
}

export function parseBoostSettingsCommand(value: unknown): BoostSettingsCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    [
      "boostMode",
      "budgetMode",
      "dailyBudgetMinor",
      "lifetimeBudgetMinor",
      "durationDays",
      "budgetOwnerType",
      "objective",
      "sourceFilter",
      "defaultCountries",
      "defaultCtaType",
      "defaultDestinationUrl",
      "assetScope",
      "assetSettings",
    ],
    "Der Beitrag-Push-Befehl",
  );

  const boostMode = requiredEnum(body.boostMode, "Der Beitrag-Push-Modus", BOOST_MODES);
  const budgetMode = requiredEnum(
    body.budgetMode,
    "Der Budgetmodus",
    LAUNCH_BUDGET_TYPES,
  );
  const budgetOwnerType = requiredEnum(
    body.budgetOwnerType,
    "Der Budgetträger",
    BUDGET_OWNER_TYPES,
  );
  // Contribution pushes optimize for post interactions / likes by default.
  const objective = requiredEnum(body.objective, "Das Werbeziel", BOOST_OBJECTIVES);
  const sourceFilter = requiredEnum(
    body.sourceFilter,
    "Der Quellenfilter",
    BOOST_SOURCE_FILTERS,
  );
  const assetScope = requiredEnum(
    body.assetScope,
    "Der Asset-Umfang",
    BOOST_ASSET_SCOPES,
  );
  const durationDays = requiredDurationDays(body.durationDays);

  if (boostMode === "AUTO" && budgetMode !== "DAILY") {
    inputError(
      "invalid_auto_budget",
      "Der Automatik-Modus benötigt ein Tagesbudget und eine Laufzeit in Tagen.",
    );
  }

  if (!Array.isArray(body.defaultCountries) || body.defaultCountries.length < 1) {
    inputError("invalid_countries", "Mindestens ein Zielland ist erforderlich.");
  }
  const defaultCountries = body.defaultCountries.map((country) => {
    if (typeof country !== "string" || !(BOOST_COUNTRIES as readonly string[]).includes(country)) {
      inputError("invalid_countries", "Ein Zielland ist nicht zulässig.");
    }
    return country;
  });

  let dailyBudgetMinor: string | null = null;
  let lifetimeBudgetMinor: string | null = null;
  if (budgetMode === "DAILY") {
    if (body.lifetimeBudgetMinor !== null && body.lifetimeBudgetMinor !== undefined) {
      inputError("invalid_budget", "Tagesbudget und Laufzeitbudget schließen sich aus.");
    }
    dailyBudgetMinor = parseEuroAmountToMinor(body.dailyBudgetMinor, "Das Tagesbudget");
  } else {
    if (body.dailyBudgetMinor !== null && body.dailyBudgetMinor !== undefined) {
      inputError("invalid_budget", "Tagesbudget und Laufzeitbudget schließen sich aus.");
    }
    if (budgetOwnerType !== "CAMPAIGN") {
      inputError(
        "invalid_budget_owner",
        "Ein Laufzeitbudget muss auf Kampagnenebene liegen.",
      );
    }
    lifetimeBudgetMinor = parseEuroAmountToMinor(
      body.lifetimeBudgetMinor,
      "Das Laufzeitbudget",
    );
  }

  const defaultCtaType =
    body.defaultCtaType === null || body.defaultCtaType === undefined || body.defaultCtaType === ""
      ? null
      : requiredText(body.defaultCtaType, "Der CTA-Typ", 2, 64).toUpperCase();
  if (defaultCtaType && !/^[A-Z0-9_]+$/.test(defaultCtaType)) {
    inputError("invalid_cta_type", "Der CTA-Typ ist ungültig.");
  }
  const defaultDestinationUrl = optionalHttpsUrl(body.defaultDestinationUrl);
  if ((defaultCtaType === null) !== (defaultDestinationUrl === null)) {
    inputError(
      "invalid_cta_pair",
      "CTA-Typ und Linkziel müssen gemeinsam gesetzt oder gemeinsam leer sein.",
    );
  }

  if (!Array.isArray(body.assetSettings) || body.assetSettings.length > 100) {
    inputError(
      "invalid_asset_settings",
      "Die Asset-Auswahl für den Beitrag-Push ist ungültig.",
    );
  }

  const seenAssetIds = new Set<string>();
  const assetSettings: BoostAssetSettingCommand[] = body.assetSettings.map((entry) => {
    const asset = asJsonObject(entry);
    assertExactKeys(
      asset,
      ["metaAssetId", "included", "dailyBudgetMinor", "durationDays"],
      "Die Asset-Einstellung",
    );
    const metaAssetId = requiredUuid(asset.metaAssetId, "Das Asset");
    if (seenAssetIds.has(metaAssetId)) {
      inputError("duplicate_asset", "Ein Asset wurde mehrfach ausgewählt.");
    }
    seenAssetIds.add(metaAssetId);
    const included = requiredBoolean(asset.included, "Die Asset-Auswahl");
    let assetDailyBudgetMinor: string | null = null;
    if (
      asset.dailyBudgetMinor !== null &&
      asset.dailyBudgetMinor !== undefined &&
      asset.dailyBudgetMinor !== ""
    ) {
      assetDailyBudgetMinor = parseEuroAmountToMinor(
        asset.dailyBudgetMinor,
        "Das Asset-Tagesbudget",
      );
    }
    let assetDurationDays: number | null = null;
    if (
      asset.durationDays !== null &&
      asset.durationDays !== undefined &&
      asset.durationDays !== ""
    ) {
      assetDurationDays = requiredDurationDays(
        typeof asset.durationDays === "string"
          ? Number(asset.durationDays)
          : asset.durationDays,
      );
    }
    return {
      metaAssetId,
      included,
      dailyBudgetMinor: assetDailyBudgetMinor,
      durationDays: assetDurationDays,
    };
  });

  if (
    boostMode !== "OFF" &&
    assetScope === "SELECTED" &&
    !assetSettings.some((asset) => asset.included)
  ) {
    inputError(
      "no_selected_assets",
      "Bitte mindestens eine Seite oder ein Instagram-Konto für den Beitrag-Push auswählen.",
    );
  }

  return {
    boostMode,
    budgetMode,
    dailyBudgetMinor,
    lifetimeBudgetMinor,
    durationDays,
    budgetOwnerType: budgetMode === "LIFETIME" ? "CAMPAIGN" : budgetOwnerType,
    objective,
    sourceFilter,
    defaultCountries,
    defaultCtaType,
    defaultDestinationUrl,
    assetScope,
    assetSettings,
  };
}

export function parseBoostOverrideCommand(value: unknown): BoostOverrideCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    [
      "contentCandidateId",
      "mode",
      "budgetMode",
      "dailyBudgetMinor",
      "lifetimeBudgetMinor",
      "durationDays",
      "ctaType",
      "destinationUrl",
      "clearCta",
      "notes",
    ],
    "Der Beitrags-Override-Befehl",
  );

  const mode = requiredEnum(body.mode, "Der Override-Modus", BOOST_OVERRIDE_MODES);
  const clearCta = requiredBoolean(body.clearCta, "Das CTA-Zurücksetzen");
  const budgetMode =
    body.budgetMode === null || body.budgetMode === undefined || body.budgetMode === ""
      ? null
      : requiredEnum(body.budgetMode, "Der Budgetmodus", LAUNCH_BUDGET_TYPES);

  let dailyBudgetMinor: string | null = null;
  let lifetimeBudgetMinor: string | null = null;
  if (budgetMode === "DAILY") {
    dailyBudgetMinor = parseEuroAmountToMinor(body.dailyBudgetMinor, "Das Override-Tagesbudget");
    if (body.lifetimeBudgetMinor !== null && body.lifetimeBudgetMinor !== undefined) {
      inputError("invalid_budget", "Tagesbudget und Laufzeitbudget schließen sich aus.");
    }
  } else if (budgetMode === "LIFETIME") {
    lifetimeBudgetMinor = parseEuroAmountToMinor(
      body.lifetimeBudgetMinor,
      "Das Override-Laufzeitbudget",
    );
    if (body.dailyBudgetMinor !== null && body.dailyBudgetMinor !== undefined) {
      inputError("invalid_budget", "Tagesbudget und Laufzeitbudget schließen sich aus.");
    }
  } else if (
    (body.dailyBudgetMinor !== null && body.dailyBudgetMinor !== undefined)
    || (body.lifetimeBudgetMinor !== null && body.lifetimeBudgetMinor !== undefined)
  ) {
    inputError("invalid_budget", "Budgetbeträge erfordern einen Budgetmodus.");
  }

  const durationDays =
    body.durationDays === null || body.durationDays === undefined || body.durationDays === ""
      ? null
      : requiredDurationDays(body.durationDays);

  const ctaType =
    clearCta || body.ctaType === null || body.ctaType === undefined || body.ctaType === ""
      ? null
      : requiredText(body.ctaType, "Der CTA-Typ", 2, 64).toUpperCase();
  if (ctaType && !/^[A-Z0-9_]+$/.test(ctaType)) {
    inputError("invalid_cta_type", "Der CTA-Typ ist ungültig.");
  }
  const destinationUrl = clearCta ? null : optionalHttpsUrl(body.destinationUrl);
  if (!clearCta && (ctaType === null) !== (destinationUrl === null)) {
    inputError(
      "invalid_cta_pair",
      "CTA-Typ und Linkziel müssen gemeinsam gesetzt oder gemeinsam leer sein.",
    );
  }

  return {
    contentCandidateId: requiredUuid(body.contentCandidateId, "Die Beitrags-ID"),
    mode,
    budgetMode,
    dailyBudgetMinor,
    lifetimeBudgetMinor,
    durationDays,
    ctaType,
    destinationUrl,
    clearCta,
    notes: optionalText(body.notes, "Die Notiz", 500),
  };
}

export function parseOrganicBoostPrepareCommand(
  value: unknown,
): OrganicBoostPrepareCommand {
  const body = asJsonObject(value);
  assertExactKeys(body, ["contentCandidateId"], "Der Beitrag-Push-Prepare-Befehl");
  return {
    contentCandidateId: requiredUuid(body.contentCandidateId, "Die Beitrags-ID"),
  };
}

export function parseOrganicBoostApprovalCommand(
  value: unknown,
): OrganicBoostApprovalCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    [
      "planId",
      "payloadHash",
      "objectStoryId",
      "budgetMode",
      "dailyBudgetMinor",
      "lifetimeBudgetMinor",
      "durationDays",
      "destinationUrl",
      "reason",
      "confirmation",
    ],
    "Der Beitrag-Push-Freigabebefehl",
  );

  if (body.confirmation !== "BEITRAG BEWERBEN") {
    inputError(
      "confirmation_required",
      "Geben Sie zur Freigabe exakt „BEITRAG BEWERBEN“ ein.",
    );
  }

  const payloadHash = requiredText(body.payloadHash, "Die Prüfnummer des Plans", 64, 64);
  if (!SHA256_PATTERN.test(payloadHash)) {
    inputError("invalid_hash", "Der Plan hat sich inzwischen geändert. Bitte lade die Seite neu.");
  }

  const budgetMode = requiredEnum(
    body.budgetMode,
    "Der Budgetmodus",
    LAUNCH_BUDGET_TYPES,
  );
  let dailyBudgetMinor: string | null = null;
  let lifetimeBudgetMinor: string | null = null;
  if (budgetMode === "DAILY") {
    dailyBudgetMinor = requiredPositiveMinorUnits(
      body.dailyBudgetMinor,
      "Das Boost-Tagesbudget",
    );
  } else {
    lifetimeBudgetMinor = requiredPositiveMinorUnits(
      body.lifetimeBudgetMinor,
      "Das Boost-Laufzeitbudget",
    );
  }

  return {
    planId: requiredUuid(body.planId, "Die Plan-ID"),
    payloadHash,
    objectStoryId: requiredText(body.objectStoryId, "Die Object-Story-ID", 3, 255),
    budgetMode,
    dailyBudgetMinor,
    lifetimeBudgetMinor,
    durationDays: requiredDurationDays(body.durationDays),
    destinationUrl: optionalHttpsUrl(body.destinationUrl),
    reason: requiredText(body.reason, "Die Begründung", 12, 500),
  };
}

export type AdStudyCommand = {
  planId: string;
};

export function parseAdStudyCommand(value: unknown): AdStudyCommand {
  const body = asJsonObject(value);
  assertExactKeys(body, ["planId"], "Der Meta-Experiment-Befehl");
  return {
    planId: requiredUuid(body.planId, "Die Plan-ID"),
  };
}

const CAMPAIGN_IDEA_SOURCE_TYPES = ["LINK", "SCREENSHOT", "KEYWORDS"] as const;

export type CampaignIdeaCommand = {
  sourceType: (typeof CAMPAIGN_IDEA_SOURCE_TYPES)[number];
  sourceUrl: string | null;
  keywords: string;
  notes: string;
  screenshotAssetId: string | null;
  destinationUrl: string | null;
  objective: CampaignAssistantObjective | null;
};

export function parseCampaignIdeaCommand(value: unknown): CampaignIdeaCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    [
      "sourceType",
      "sourceUrl",
      "keywords",
      "notes",
      "screenshotAssetId",
      "destinationUrl",
      "objective",
    ],
    "Die Kampagnen-Idee",
  );
  const sourceType = requiredEnum(
    body.sourceType,
    "Die Ideen-Quelle",
    CAMPAIGN_IDEA_SOURCE_TYPES,
  );
  const sourceUrl = optionalHttpsUrl(body.sourceUrl);
  const keywords = optionalText(body.keywords, "Die Stichworte", 500);
  const notes = optionalText(body.notes, "Die Notiz", 500);
  const screenshotAssetId = optionalUuid(
    body.screenshotAssetId,
    "Die Screenshot-Asset-ID",
  );
  const destinationUrl = optionalHttpsUrl(body.destinationUrl);
  const objectiveRaw = body.objective;
  const objective =
    objectiveRaw === undefined || objectiveRaw === null || objectiveRaw === ""
      ? null
      : requiredEnum(objectiveRaw, "Das Werbeziel", CAMPAIGN_ASSISTANT_OBJECTIVES);

  if (sourceType === "LINK" && !sourceUrl) {
    inputError("campaign_idea_link_required", "Bitte einen HTTPS-Link zur Idee einfügen.");
  }
  if (sourceType === "KEYWORDS" && !keywords) {
    inputError(
      "campaign_idea_keywords_required",
      "Bitte Stichworte zur Idee eingeben.",
    );
  }
  if (sourceType === "SCREENSHOT" && !screenshotAssetId) {
    inputError(
      "campaign_idea_screenshot_required",
      "Bitte zuerst einen Screenshot hochladen.",
    );
  }
  if (!sourceUrl && !keywords && !screenshotAssetId) {
    inputError(
      "campaign_idea_empty",
      "Link, Screenshot oder Stichworte — mindestens eines davon.",
    );
  }

  return {
    sourceType,
    sourceUrl,
    keywords,
    notes,
    screenshotAssetId,
    destinationUrl,
    objective,
  };
}

export type CampaignIdeaIdCommand = {
  ideaId: string;
};

export function parseCampaignIdeaIdCommand(value: unknown): CampaignIdeaIdCommand {
  const body = asJsonObject(value);
  assertExactKeys(body, ["ideaId"], "Die Kampagnen-Idee");
  return { ideaId: requiredUuid(body.ideaId, "Die Ideen-ID") };
}

export type CampaignIdeaRealizeCommand = {
  ideaId: string;
  destinationUrl: string;
  objective: CampaignAssistantObjective;
  generateCreative: boolean;
};

export function parseCampaignIdeaRealizeCommand(
  value: unknown,
): CampaignIdeaRealizeCommand {
  const body = asJsonObject(value);
  assertExactKeys(
    body,
    ["ideaId", "destinationUrl", "objective", "generateCreative"],
    "Die Ideen-Umsetzung",
  );
  return {
    ideaId: requiredUuid(body.ideaId, "Die Ideen-ID"),
    destinationUrl: requiredHttpsUrl(body.destinationUrl),
    objective: requiredEnum(
      body.objective,
      "Das Werbeziel",
      CAMPAIGN_ASSISTANT_OBJECTIVES,
    ),
    generateCreative: requiredBoolean(body.generateCreative, "Neues Motiv erzeugen"),
  };
}
