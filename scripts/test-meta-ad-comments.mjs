// Anzeigen-Kommentare (Stufe 1): Einordnung, Links, Berechtigungsfehler und
// die Absicherung des Syncs (nur lesen, nie reconnect, nie Meta-Writes).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  adCommentSyncStatus,
  classifyAdCommentByRules,
  facebookPostUrl,
  isAdCommentAlarm,
  isMetaCommentPermissionError,
  parseAiAdCommentCategory,
} from "../src/lib/meta/ad-comment-classify.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const cases = [
  ["Ihr seid doch alles Idioten", "abusive"],
  ["So ein Scheiß, verpiss dich", "abusive"],
  ["a$$h0le", "abusive"],
  ["Das ist reine Abzocke!!", "abusive"],
  ["Finger weg, unseriös", "abusive"],
  ["Verdiene 500€ am Tag mit Krypto, schreib mir per WhatsApp", "spam"],
  ["Mehr hier: https://example.com/x", "spam"],
  ["Ihre Seite wird gesperrt, bitte bestätigen", "spam"],
  ["Was kostet das genau?", "question"],
  ["Gibt es das auch für Vereine", "question"],
  ["Völlig überteuert", "criticism"],
  ["Panikmache, braucht kein Mensch", "criticism"],
  ["Super, danke für den Hinweis 👍", "positive"],
  ["Dennis Kassel", "neutral"],
  ["", "neutral"],
];
for (const [message, expected] of cases) {
  const result = classifyAdCommentByRules(message);
  assert.equal(result.category, expected, `${JSON.stringify(message)} → ${result.category}`);
  assert.ok(result.reason.length > 0 && result.reason.length <= 300);
}
assert.equal(classifyAdCommentByRules("Idiot").needsAttention, true);
assert.equal(classifyAdCommentByRules("Was kostet das?").needsAttention, true);
assert.equal(classifyAdCommentByRules("Top!").needsAttention, false);
assert.equal(isAdCommentAlarm("abusive"), true);
assert.equal(isAdCommentAlarm("question"), false);
// Kein Fehlalarm bei harmlosen Wörtern, die Teile enthalten
assert.equal(classifyAdCommentByRules("Topic Spastik-Therapie Hinweis").category, "neutral");

assert.deepEqual(parseAiAdCommentCategory({ category: "Spam", reason: "  Link  zu Krypto " }), {
  category: "spam",
  reason: "Link zu Krypto",
  needsAttention: true,
});
assert.equal(parseAiAdCommentCategory({ category: "hate" }), null);
assert.equal(parseAiAdCommentCategory("abusive"), null);

assert.equal(facebookPostUrl("123_456"), "https://www.facebook.com/123/posts/456");
assert.equal(facebookPostUrl("abc"), null);
assert.equal(facebookPostUrl("123_456/../x"), null);
assert.equal(facebookPostUrl(null), null);

assert.equal(isMetaCommentPermissionError(10, null), true);
assert.equal(isMetaCommentPermissionError(200, null), true);
assert.equal(isMetaCommentPermissionError(100, 33), false);
assert.equal(isMetaCommentPermissionError(190, null), false);
assert.equal(isMetaCommentPermissionError(4, null), false);

// Keine Kommentare ist kein Fehler
const base = { targets: 3, facebookTargets: 2, facebookOk: 2, facebookPermissionDenied: false, postsChecked: 3, failures: 0 };
assert.equal(adCommentSyncStatus(base), "ok");
assert.equal(adCommentSyncStatus({ ...base, failures: 1 }), "ok");
assert.equal(adCommentSyncStatus({ ...base, targets: 0, facebookTargets: 0, facebookOk: 0, postsChecked: 0 }), "no_ads");
assert.equal(
  adCommentSyncStatus({ ...base, facebookOk: 0, facebookPermissionDenied: true, postsChecked: 1 }),
  "missing_permission",
);
assert.equal(adCommentSyncStatus({ ...base, facebookOk: 0, postsChecked: 0, failures: 3 }), "error");

// Sync: nur lesen, nie werfen, nie reconnect, keine Writes an Meta
const sync = read("src/lib/meta/ad-comments-sync.ts");
assert.match(sync, /^import "server-only";/);
assert.doesNotMatch(sync, /method:\s*"(POST|DELETE)"[^]*graph\.facebook/);
assert.doesNotMatch(sync, /method:\s*"DELETE"|hide_comment|is_hidden:\s*true/);
assert.doesNotMatch(sync, /reconnect_required|markReconnect/);
assert.match(sync, /meta_ad_comment_sync_state/);
assert.match(sync, /onConflict: "platform_account_id,comment_id"/);
assert.match(sync, /isMetaCommentPermissionError/);
// Immer eine Rückmeldung: Meta-Fehlercode und -text je Plattform, auch bei internem Abbruch
assert.match(sync, /facebook_result: surfaceResult\("facebook", fb\)/);
assert.match(sync, /instagram_result: surfaceResult\("instagram", ig\)/);
assert.match(sync, /facebook_error_code: fb\.firstError\?\.code/);
assert.match(sync, /error\.diagnosticDetail/);
assert.match(sync, /Abruf in Adbot abgebrochen/);
assert.match(sync, /TOKEN_LIKE/);
assert.match(sync, /noch keine Kommentare/);
assert.match(sync, /adCommentSyncStatus\(/);
// Kundentexte gehen nur gekürzt an die KI und nur, wenn sie aktiviert ist
assert.match(sync, /AD_COMMENTS_AI_CLASSIFY/);
assert.match(sync, /slice\(0, 500\)/);

const metaSync = read("src/lib/meta/sync.ts");
const hook = metaSync.indexOf("syncMetaAdCommentsAfterSnapshot(");
assert.ok(hook > 0, "Sync ruft die Kommentar-Abfrage auf");
const block = metaSync.slice(metaSync.lastIndexOf("try {", hook), hook + 900);
assert.match(block, /catch \(error\)/);
assert.match(block, /meta_ad_comments_sync_failed/);
assert.match(metaSync, /pageTokens\.set\(pageId, pageAccessToken\)/);

// Optionale Leserechte brechen alte Verbindungen nicht
const policy = read("src/lib/meta/scope-policy.mjs");
assert.match(policy, /META_OPTIONAL_SCOPES = \["pages_read_user_content"\]/);
const callback = read("src/app/api/connectors/meta/callback/route.ts");
assert.match(callback, /p_scopes: \[\.\.\.META_ALLOWED_SCOPES, \.\.\.grantedOptionalScopes\]/);

// Migration: RLS nur lesen eigene Zeilen, keine Änderung an bestehenden Objekten
const migration = read("supabase/migrations/20261220090000_meta_ad_comments.sql");
assert.match(migration, /enable row level security/);
const feedbackMigration = read("supabase/migrations/20261220130000_meta_ad_comment_feedback.sql");
assert.match(feedbackMigration, /add column if not exists facebook_result text/);
assert.match(feedbackMigration, /add column if not exists instagram_error_code integer/);
assert.doesNotMatch(feedbackMigration, /drop table|drop column|delete from|truncate/i);
assert.match(migration, /using \(user_id = auth\.uid\(\)\)/);
assert.doesNotMatch(migration, /alter table public\.(ads|creatives|platform_accounts|mutation_plans)/);
assert.doesNotMatch(migration, /drop table|drop function public\.(?!acknowledge)/i);

// UI
const panel = read("src/components/MetaAdCommentsPanel.tsx");
assert.match(panel, /Kommentare ansehen/);
assert.match(panel, /acknowledge/);
assert.match(panel, /Rückmeldung von Meta/);
const overview = read("src/components/CampaignAdOverview.tsx");
assert.match(overview, /commentsUrl/);

console.log("Meta ad comments checks passed");
