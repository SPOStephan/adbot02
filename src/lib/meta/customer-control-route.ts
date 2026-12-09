import "server-only";

import { NextRequest, NextResponse } from "next/server";

import { CustomerControlInputError } from "@/lib/meta/customer-control-input";
import { CustomerControlServiceError } from "@/lib/meta/customer-control-service";

const MAX_BODY_BYTES = 32_768;
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

export function controlJson(
  body: Record<string, unknown>,
  status = 200,
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

export function isDashboardSameOriginRequest(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  return Boolean(
    origin &&
      origin === request.nextUrl.origin &&
      (!fetchSite || fetchSite === "same-origin"),
  );
}

/**
 * GET fetches often omit Origin. Same-origin dashboard reads still send
 * Sec-Fetch-Site: same-origin (or a same-origin Referer).
 */
export function isDashboardSameOriginReadRequest(request: NextRequest): boolean {
  if (isDashboardSameOriginRequest(request)) return true;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "same-origin") return true;
  const referer = request.headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === request.nextUrl.origin;
  } catch {
    return false;
  }
}

export async function readControlJson(request: NextRequest): Promise<unknown> {
  if (!isDashboardSameOriginRequest(request)) {
    throw new CustomerControlServiceError(
      "invalid_origin",
      403,
      "Die Anfrage konnte nicht als Dashboard-Aktion bestätigt werden.",
    );
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

  if (!contentType.startsWith("application/json")) {
    throw new CustomerControlInputError(
      "invalid_content_type",
      "Die Anfrage war unvollständig. Bitte lade die Seite neu und versuch es noch einmal.",
    );
  }

  const declaredLength = Number(request.headers.get("content-length"));

  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new CustomerControlInputError(
      "request_too_large",
      "Die Anfrage ist zu groß.",
    );
  }

  const rawBody = await request.text();

  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    throw new CustomerControlInputError(
      "request_too_large",
      "Die Anfrage ist zu groß.",
    );
  }

  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new CustomerControlInputError(
      "invalid_json",
      "Die Anfrage war unvollständig. Bitte lade die Seite neu und versuch es noch einmal.",
    );
  }
}

export function controlErrorResponse(error: unknown): NextResponse {
  if (error instanceof CustomerControlInputError) {
    return controlJson(
      {
        ok: false,
        error: error.code,
        message: error.message,
      },
      400,
    );
  }

  if (error instanceof CustomerControlServiceError) {
    return controlJson(
      {
        ok: false,
        error: error.code,
        message: error.message,
      },
      error.status,
    );
  }

  return controlJson(
    {
      ok: false,
      error: "internal_error",
      message:
        "Die Aktion konnte nicht sicher abgeschlossen werden. Bitte versuche es erneut.",
    },
    500,
  );
}
