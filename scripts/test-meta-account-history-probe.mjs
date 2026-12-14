import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  activityActorKind,
  humanOnlyWeek,
  isHumanChange,
  buildWeeklyTimeline,
  isBillingActivity,
  parseDailySpend,
  weekStartUtc,
  activityObjectLabel,
  describeActivityActor,
  activityWindowUnix,
  buildActivityProbeWindows,
  buildInsightsProbeRange,
  normalizeProbeAdAccountId,
  parseInsightsMonth,
  parseProbeActivity,
  subtractUtcMonths,
  summarizeActivityWindows,
  summarizeInsightsMonths,
} from "../src/lib/meta/account-history-probe-core.ts";

// IDs
assert.equal(normalizeProbeAdAccountId("act_123"), "act_123");
assert.equal(normalizeProbeAdAccountId(" 456 "), "act_456");
assert.equal(normalizeProbeAdAccountId("act_0"), null);
assert.equal(normalizeProbeAdAccountId("act_12/../me"), null);
assert.equal(normalizeProbeAdAccountId(42), null);

// Month arithmetic clamps to month end
assert.equal(subtractUtcMonths("2026-03-31", 1), "2026-02-28");
assert.equal(subtractUtcMonths("2026-12-14", 12), "2025-12-14");
assert.equal(subtractUtcMonths("2026-01-15", 3), "2025-10-15");

// Windows
const windows = buildActivityProbeWindows("2026-12-14");
assert.deepEqual(windows.map((w) => w.monthsAgo), [0, 1, 3, 6, 12, 24, 36]);
assert.deepEqual(windows[0], { monthsAgo: 0, since: "2026-12-08", until: "2026-12-14" });
assert.deepEqual(windows[3], { monthsAgo: 6, since: "2026-06-08", until: "2026-06-14" });
const unix = activityWindowUnix(windows[0]);
assert.equal(unix.since, Date.parse("2026-12-08T00:00:00Z") / 1000);
assert.equal(unix.until, Date.parse("2026-12-15T00:00:00Z") / 1000 - 1);

assert.deepEqual(buildInsightsProbeRange("2026-12-14"), {
  since: "2023-11-14",
  until: "2026-12-13",
});

// Activities
const activity = parseProbeActivity({
  event_time: "2026-06-10T08:00:00+0000",
  event_type: "update_campaign_budget",
  translated_event_type: "Budget geändert",
  actor_name: "Stephan",
  object_type: "CAMPAIGN",
  object_name: "Leads Juni",
  extra_data: '{"old_value":1000,"new_value":2000}',
});
assert.equal(activity.eventType, "update_campaign_budget");
assert.equal(parseProbeActivity(null), null);
assert.equal(parseProbeActivity([]), null);

const reach = summarizeActivityWindows([
  { ...windows[0], ok: true, count: 2, hasMore: false, error: null, samples: [
    { ...activity, eventTime: "2026-12-10T08:00:00+0000" },
    { ...activity, eventType: "update_ad_run_status", translatedEventType: null },
  ] },
  { ...windows[3], ok: true, count: 1, hasMore: false, error: null, samples: [activity] },
  { ...windows[4], ok: true, count: 0, hasMore: false, error: null, samples: [] },
  { ...windows[5], ok: false, count: 0, hasMore: false, error: "x", samples: [] },
]);
assert.equal(reach.deepestMonthsWithData, 6);
assert.equal(reach.oldestEventTime, "2026-06-10T08:00:00+0000");
assert.deepEqual(reach.eventTypes[0], {
  eventType: "update_campaign_budget",
  label: "Budget geändert",
  count: 2,
});
assert.equal(summarizeActivityWindows([]).deepestMonthsWithData, null);

// Actor labels
assert.equal(describeActivityActor({ actorName: "von Nicolas Eismann", applicationName: null }), "Nicolas Eismann");
assert.equal(describeActivityActor({ actorName: "Nicolas Eismann", applicationName: "Adbot" }), "Nicolas Eismann über Adbot");
assert.equal(describeActivityActor({ actorName: "Meta", applicationName: null }), "Meta (automatisch)");
assert.equal(describeActivityActor({ actorName: "by Facebook", applicationName: "x" }), "Meta (automatisch)");
assert.equal(describeActivityActor({ actorName: null, applicationName: "Adbot" }), "über Adbot");
assert.equal(describeActivityActor({ actorName: "Anna", applicationName: "Anna" }), "Anna");
assert.equal(describeActivityActor({ actorName: null, applicationName: null }), "unbekannt");

assert.equal(activityObjectLabel("ADGROUP"), "Anzeige");
assert.equal(activityObjectLabel("CAMPAIGN"), "Anzeigengruppe");
assert.equal(activityObjectLabel("CAMPAIGN_GROUP"), "Kampagne");
assert.equal(activityObjectLabel(null), "Objekt");
assert.equal(activityObjectLabel("PIXEL"), "PIXEL");

// Insights
const months = [
  { date_start: "2025-01-01", spend: "0", impressions: "0", clicks: "0" },
  { date_start: "2025-02-01", spend: "12.5", impressions: "1000", clicks: "10" },
  { date_start: "2025-04-01", spend: "7.25", impressions: "500", clicks: "3" },
  { date_start: "bad" },
].map(parseInsightsMonth).filter(Boolean);
assert.equal(months.length, 3);
assert.deepEqual(summarizeInsightsMonths(months), {
  firstMonthWithDelivery: "2025-02",
  lastMonthWithDelivery: "2025-04",
  monthsWithDelivery: 2,
  totalSpend: 19.75,
});

// Timeline
assert.equal(weekStartUtc("2026-12-14"), "2026-12-14"); // Monday
assert.equal(weekStartUtc("2026-12-13T23:00:00+0000"), "2026-12-07"); // Sunday
assert.equal(weekStartUtc("bad"), null);
assert.equal(activityActorKind({ actorName: "Meta", applicationName: null }), "meta");
assert.equal(activityActorKind({ actorName: "von Nicolas Eismann", applicationName: null }), "person");
assert.equal(activityActorKind({ actorName: null, applicationName: "x" }), "unknown");
assert.ok(isBillingActivity({ eventType: "ad_account_billing_charge", extraData: null }));
assert.ok(isBillingActivity({ eventType: "x", extraData: '{"type":"payment_amount"}' }));
assert.ok(!isBillingActivity({ eventType: "update_ad_run_status", extraData: '{"type":"run_status"}' }));
assert.deepEqual(parseDailySpend({ date_start: "2026-12-01", spend: "12.5" }), { date: "2026-12-01", spend: 12.5 });

const act = (eventTime, actorName, eventType = "update_ad_run_status", extraData = null) => ({
  eventTime, eventType, translatedEventType: eventType === "update_ad_run_status" ? "Status der Werbeanzeige aktualisiert" : null,
  actorName, applicationName: null, objectType: "ADGROUP", objectName: "A", extraData,
});
const weeks = buildWeeklyTimeline({
  since: "2026-11-01",
  until: "2026-11-20",
  activities: [
    act("2026-11-11T16:04:00+0000", "Nicolas Eismann"),
    act("2026-11-11T16:05:00+0000", "von Nicolas Eismann"),
    act("2026-11-11T16:09:00+0000", "Meta"),
    act("2026-11-12T17:22:00+0000", "Meta", "ad_account_billing_charge", '{"type":"payment_amount"}'),
    act("2026-10-01T00:00:00+0000", "Alt"), // outside range
  ],
  dailySpend: [
    { date: "2026-11-10", spend: 100 },
    { date: "2026-11-11", spend: 50.25 },
    { date: "2026-11-02", spend: 10 },
  ],
});
assert.deepEqual(weeks.map((w) => w.weekStart), ["2026-11-16", "2026-11-09", "2026-11-02", "2026-10-26"]);
const nov10 = weeks[1];
assert.equal(nov10.changes, 3);
assert.equal(nov10.byPerson, 2);
assert.equal(nov10.byMeta, 1);
assert.equal(nov10.billing, 1);
assert.equal(nov10.spend, 150.25);
assert.deepEqual(nov10.people, [{ name: "Nicolas Eismann", count: 2 }]);
assert.deepEqual(nov10.topTypes, [{ label: "Status der Werbeanzeige aktualisiert", count: 3 }]);
assert.equal(nov10.activities.length, 4);
assert.equal(nov10.activities[0].eventTime, "2026-11-12T17:22:00+0000");
assert.equal(weeks[2].changes, 0);
assert.equal(weeks[2].spend, 10); // 2026-11-02 is a Monday
assert.equal(weeks[3].spend, 0);

// Humans-only filter
assert.ok(isHumanChange(act("2026-11-11T16:04:00+0000", "Nicolas Eismann")));
assert.ok(!isHumanChange(act("2026-11-11T16:04:00+0000", "Meta")));
assert.ok(!isHumanChange(act("2026-11-11T16:04:00+0000", null)));
const human = humanOnlyWeek(nov10);
assert.equal(human.changes, 2);
assert.equal(human.byMeta, 0);
assert.equal(human.billing, 0);
assert.equal(human.activities.length, 2);
assert.equal(human.spend, 150.25);
assert.deepEqual(human.topTypes, [{ label: "Status der Werbeanzeige aktualisiert", count: 2 }]);

// Read-only guard: the probe module must only use the GET helper.
const probe = readFileSync(
  new URL("../src/lib/meta/account-history-probe.ts", import.meta.url),
  "utf8",
);
assert.ok(!/method:\s*"(POST|DELETE)"/.test(probe), "probe must not write to Meta");
assert.ok(!probe.includes('"DELETED"'), "Graph rejects DELETED on /campaigns");
assert.ok(!/\.(insert|update|upsert|delete)\(/.test(probe), "probe must not write to the DB");

// Customers only reach their own connections; admins all.
assert.match(probe, /if \(!viewer\.isAdmin\) query = query\.eq\("user_id", viewer\.userId\)/);
assert.equal(
  (probe.match(/if \(!viewer\.isAdmin\) query = query\.eq\("user_id", viewer\.userId\)/g) ?? []).length,
  2,
  "connection list and token load must both be scoped to the viewer",
);

console.log("meta account history probe tests passed");
