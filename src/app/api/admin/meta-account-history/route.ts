import { NextRequest, NextResponse } from "next/server";

import { isSiteAdmin } from "@/lib/auth/site-admin";
import {
  AccountHistoryProbeError,
  listProbeAdAccounts,
  runAccountHistoryProbe,
} from "@/lib/meta/account-history-probe";
import {
  isDashboardSameOriginReadRequest,
  isDashboardSameOriginRequest,
} from "@/lib/meta/customer-control-route";
import { createClient } from "@/lib/supabase/server";

// Admin-only, read-only Meta probe (Konto-Analyse). Never writes to Meta or DB.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const NO_STORE = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

async function requireAdmin(request: NextRequest, mode: "read" | "write") {
  const sameOrigin =
    mode === "read"
      ? isDashboardSameOriginReadRequest(request)
      : isDashboardSameOriginRequest(request);
  if (!sameOrigin) {
    return json({ ok: false, message: "Ungültige Herkunft." }, 403);
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json({ ok: false, message: "Nicht angemeldet." }, 401);
  if (!(await isSiteAdmin(user.id))) {
    return json({ ok: false, message: "Nur für Admins." }, 403);
  }
  return null;
}

function errorResponse(error: unknown) {
  if (error instanceof AccountHistoryProbeError) {
    return json({ ok: false, code: error.code, message: error.message }, error.status);
  }
  console.error("meta_account_history_probe_failed", {
    message: error instanceof Error ? error.message : "unknown",
  });
  return json({ ok: false, message: "Konto-Analyse fehlgeschlagen." }, 500);
}

/** GET ?platformAccountId=… → Werbekonten, auf die diese Verbindung Zugriff hat. */
export async function GET(request: NextRequest) {
  try {
    const denied = await requireAdmin(request, "read");
    if (denied) return denied;
    const platformAccountId =
      request.nextUrl.searchParams.get("platformAccountId") ?? "";
    const adAccounts = await listProbeAdAccounts(platformAccountId);
    return json({ ok: true, adAccounts });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST { platformAccountId, adAccountId } → Reichweite von Protokoll und Insights. */
export async function POST(request: NextRequest) {
  try {
    const denied = await requireAdmin(request, "write");
    if (denied) return denied;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await runAccountHistoryProbe({
      platformAccountId: String(body.platformAccountId ?? ""),
      adAccountId: String(body.adAccountId ?? ""),
    });
    return json({ ok: true, result });
  } catch (error) {
    return errorResponse(error);
  }
}
