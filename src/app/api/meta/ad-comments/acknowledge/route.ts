import { NextRequest, NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marks one flagged ad comment as seen. Own rows only (RPC checks auth.uid()). */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const commentId = typeof body?.commentId === "string" ? body.commentId.trim() : "";
  if (!UUID.test(commentId)) {
    return NextResponse.json({ ok: false, message: "Ungültiger Kommentar." }, { status: 400 });
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, message: "Bitte melde dich erneut an." }, { status: 401 });
  }
  const { error } = await supabase.rpc("acknowledge_meta_ad_comment", { p_comment: commentId });
  if (error) {
    return NextResponse.json(
      { ok: false, message: "Der Kommentar konnte nicht als gesehen markiert werden." },
      { status: 500 },
    );
  }
  return NextResponse.json({ ok: true });
}
