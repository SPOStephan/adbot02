import { NextRequest, NextResponse } from "next/server";

import { isSiteAdmin } from "@/lib/auth/site-admin";
import {
  AccountHistoryProbeError,
  listProbeAdAccounts,
  runAccountChangeTimeline,
  runAccountHistoryProbe,
  type ProbeViewer,
} from "@/lib/meta/account-history-probe";
import {
  isDashboardSameOriginReadRequest,
  isDashboardSameOriginRequest,
} from "@/lib/meta/customer-control-route";
import { createClient } from "@/lib/supabase/server";

// Read-only Meta probe (Konto-Analyse). Customers see only their own
// connections, site admins all. Never writes to Meta or DB.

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

async function requireViewer(
  request: NextRequest,
  mode: "read" | "write",
): Promise<{ denied: NextResponse } | { viewer: ProbeViewer }> {
  const sameOrigin =
    mode === "read"
      ? isDashboardSameOriginReadRequest(request)
      : isDashboardSameOriginRequest(request);
  if (!sameOrigin) {
    return { denied: json({ ok: false, message: "Ungültige Herkunft." }, 403) };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { denied: json({ ok: false, message: "Nicht angemeldet." }, 401) };
  }
  return { viewer: { userId: user.id, isAdmin: await isSiteAdmin(user.id) } };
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
    const auth = await requireViewer(request, "read");
    if ("denied" in auth) return auth.denied;
    const platformAccountId =
      request.nextUrl.searchParams.get("platformAccountId") ?? "";
    const adAccounts = await listProbeAdAccounts(platformAccountId, auth.viewer);
    return json({ ok: true, adAccounts });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST { platformAccountId, adAccountId } → Reichweite von Protokoll und Insights. */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireViewer(request, "write");
    if ("denied" in auth) return auth.denied;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.action === "timeline") {
      const timeline = await runAccountChangeTimeline({
        platformAccountId: String(body.platformAccountId ?? ""),
        adAccountId: String(body.adAccountId ?? ""),
        viewer: auth.viewer,
        months: Number(body.months) || undefined,
      });
      return json({ ok: true, timeline });
    }
    const result = await runAccountHistoryProbe({
      platformAccountId: String(body.platformAccountId ?? ""),
      adAccountId: String(body.adAccountId ?? ""),
      viewer: auth.viewer,
    });
    return json({ ok: true, result });
  } catch (error) {
    return errorResponse(error);
  }
}
