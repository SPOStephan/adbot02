/**
 * Customer-safe Meta Conversions API helpers.
 * Graph list/send live in connection-capi.ts so this file stays importable
 * from Node tests (no server-only, no token crypto).
 */

export const CAPI_PROBE_CONTENT_NAME = "Adbot CAPI probe";
export const CAPI_PROBE_EVENT_NAME = "Lead";

export type CapiProbeStatus = "untested" | "ok" | "denied" | "error";

export type CapiGraphError = {
  type?: string;
  code?: number;
  subcode?: number;
  traceId?: string;
};

export type CapiGraphResponse = {
  eventsReceived?: number;
  traceId?: string;
  error?: CapiGraphError;
};

export type ConnectionPixel = {
  pixelId: string;
  name: string;
};

export function parseCapiGraphResponse(value: unknown): CapiGraphResponse {
  if (!value || typeof value !== "object") return {};
  const body = value as Record<string, unknown>;
  const rawError =
    body.error && typeof body.error === "object"
      ? (body.error as Record<string, unknown>)
      : undefined;
  return {
    eventsReceived:
      typeof body.events_received === "number"
        ? body.events_received
        : undefined,
    traceId: typeof body.fbtrace_id === "string" ? body.fbtrace_id : undefined,
    error: rawError
      ? {
          type: typeof rawError.type === "string" ? rawError.type : undefined,
          code: typeof rawError.code === "number" ? rawError.code : undefined,
          subcode:
            typeof rawError.error_subcode === "number"
              ? rawError.error_subcode
              : undefined,
          traceId:
            typeof rawError.fbtrace_id === "string"
              ? rawError.fbtrace_id
              : undefined,
        }
      : undefined,
  };
}

export function classifyCapiGraphFailure(input: {
  httpStatus: number;
  code?: number | null;
}): Exclude<CapiProbeStatus, "untested" | "ok"> {
  if (
    input.code === 10 ||
    input.code === 190 ||
    input.code === 200 ||
    input.code === 294
  ) {
    return "denied";
  }
  if (input.httpStatus === 401 || input.httpStatus === 403) return "denied";
  if (input.httpStatus === 400) return "denied";
  return "error";
}

export function connectionCapiCustomerMessage(
  status: CapiProbeStatus,
  extras?: { listedCount?: number },
): string {
  if (status === "ok") {
    return "Das Tracking funktioniert. Neue Kontakte und deine Bewertungen (gut/schlecht) meldet Adbot automatisch an Meta, ohne dass du etwas einrichten musst.";
  }
  if (status === "denied") {
    return "Adbot darf für dieses Pixel noch keine Daten an Meta senden. Bitte trenne Meta und verbinde es neu. Wähle dabei im Meta-Fenster auch dein Pixel aus.";
  }
  if (status === "untested") {
    if (extras?.listedCount === 0) {
      return "Adbot sieht noch kein Pixel. Bitte trenne Meta und verbinde es neu. Wähle dabei im Meta-Fenster auch dein Pixel aus.";
    }
    return "Das Tracking ist noch nicht geprüft.";
  }
  return "Die Prüfung hat gerade nicht geklappt. Bitte versuch es später noch einmal.";
}

export function listPixelsEmptyMessage(): string {
  return connectionCapiCustomerMessage("untested", { listedCount: 0 });
}

export function listPixelsDeniedMessage(): string {
  return "Meta zeigt Adbot deine Pixel noch nicht an. Das Pixel muss beim Verbinden extra ausgewählt werden. Bitte verbinde Meta neu und wähle im Meta-Fenster auch dein Pixel aus.";
}

export function buildCapiProbeEvent(input: {
  pixelId: string;
  eventId: string;
  eventTime?: number;
}): Record<string, unknown> {
  return {
    event_name: CAPI_PROBE_EVENT_NAME,
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
    event_id: input.eventId,
    action_source: "system_generated",
    user_data: {
      external_id: [input.eventId],
    },
    custom_data: {
      content_name: CAPI_PROBE_CONTENT_NAME,
      content_category: "Adbot",
      lead_event_source: "adbot",
      event_source: "capi_probe",
    },
  };
}

export function parseAdAccountPixels(value: unknown): ConnectionPixel[] {
  if (!value || typeof value !== "object") return [];
  const body = value as Record<string, unknown>;
  const rows = Array.isArray(body.data) ? body.data : [];
  const pixels: ConnectionPixel[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const pixelId = String(record.id ?? "").trim();
    if (!/^\d{5,25}$/.test(pixelId)) continue;
    const name =
      typeof record.name === "string" && record.name.trim()
        ? record.name.trim().slice(0, 120)
        : "Meta Pixel";
    pixels.push({ pixelId, name });
  }
  return pixels;
}
