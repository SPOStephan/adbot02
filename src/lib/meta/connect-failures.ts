import "server-only";

import { createAdminClient } from "../supabase/admin";

export type MetaConnectFailure = {
  id: string;
  user_id: string | null;
  reason: string;
  stage: string | null;
  diagnostics: string;
  created_at: string;
};

/**
 * Best effort: never let failure logging break the connect redirect.
 * Missing table (migration not yet applied) is logged and ignored.
 */
export async function recordMetaConnectFailure(input: {
  userId: string | null;
  reason: string;
  stage?: string | null;
  diagnostics: string;
}): Promise<void> {
  try {
    const admin = createAdminClient();
    const { error } = await admin.from("meta_connect_failures").insert({
      user_id: input.userId,
      reason: input.reason.slice(0, 80),
      stage: input.stage ? input.stage.slice(0, 80) : null,
      diagnostics: input.diagnostics.slice(0, 1000),
    });
    if (error) {
      console.warn("[meta-oauth] Fehlversuch nicht gespeichert", { code: error.code });
    }
  } catch (error) {
    console.warn("[meta-oauth] Fehlversuch nicht gespeichert", {
      name: error instanceof Error ? error.name : "unknown",
    });
  }
}

export async function listRecentMetaConnectFailures(
  sinceDays = 7,
  limit = 20,
): Promise<{ failures: MetaConnectFailure[]; available: boolean }> {
  try {
    const admin = createAdminClient();
    const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
    const { data, error } = await admin
      .from("meta_connect_failures")
      .select("id,user_id,reason,stage,diagnostics,created_at")
      .gte("created_at", since.toISOString())
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) {
      return { failures: [], available: false };
    }
    return { failures: (data ?? []) as MetaConnectFailure[], available: true };
  } catch {
    return { failures: [], available: false };
  }
}
