// Werbeziel-Auswahl oben auf /dashboard/traffic-launch: erst Ziel wählen,
// dann nur die passende Maske (Besuche, Leads, Verkäufe).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { CAMPAIGN_GOALS, parseCampaignGoal } from "../src/lib/meta/campaign-goal.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// parseCampaignGoal
assert.equal(parseCampaignGoal({}), null);
assert.equal(parseCampaignGoal({ ziel: "besuche" }), "besuche");
assert.equal(parseCampaignGoal({ ziel: "leads" }), "leads");
assert.equal(parseCampaignGoal({ ziel: "verkaeufe" }), "verkaeufe");
assert.equal(parseCampaignGoal({ ziel: "irgendwas" }), null);
assert.equal(parseCampaignGoal({ ziel: ["leads"] }), null);
// Alte Links aus Ideen-Pipeline und Mediathek landen weiter in der Besuche-Maske.
assert.equal(parseCampaignGoal({ ideaId: "x" }), "besuche");
assert.equal(parseCampaignGoal({ assetId: "x" }), "besuche");
assert.equal(parseCampaignGoal({ ziel: "leads", ideaId: "x" }), "leads");
assert.deepEqual(
  CAMPAIGN_GOALS.map((goal) => goal.value),
  ["besuche", "leads", "verkaeufe"],
);

// Seite: Auswahl nur ohne Funnel, Masken nur zum gewählten Ziel.
const page = read("src/app/dashboard/traffic-launch/page.tsx");
assert.match(page, /\{!initialFunnelUrl \? <CampaignGoalPicker selected=\{campaignGoal\} \/> : null\}/);
assert.match(page, /funnelTrafficMode \|\| \(!initialFunnelUrl && campaignGoal === "besuche"\) \? \(\s*<TrafficLaunchCanary/);
assert.match(page, /!initialFunnelUrl && \(campaignGoal === "leads" \|\| campaignGoal === "verkaeufe"\) \? \(\s*<LeadLaunchCanary/);
assert.match(page, /goal=\{campaignGoal === "verkaeufe" \? "sales" : "leads"\}/);

// Picker verlinkt alle drei Ziele.
const picker = read("src/components/CampaignGoalPicker.tsx");
assert.match(picker, /href=\{`\/dashboard\/traffic-launch\?ziel=\$\{goal\.value\}`\}/);

// Lead-Maske: Ziel grenzt die Ereignisgruppen ein, Kauf ist Standard bei Verkäufen.
const lead = read("src/components/LeadLaunchCanary.tsx");
assert.match(lead, /goal\?: "leads" \| "sales" \| null;/);
assert.match(lead, /goalObjective === "OUTCOME_SALES" \? "PURCHASE" : DEFAULT_META_CONVERSION_EVENT_TYPE/);
assert.match(lead, /\{goalObjective !== "OUTCOME_SALES" \? \(\s*<optgroup label="Lead-Kampagne/);
assert.match(lead, /\{goalObjective !== "OUTCOME_LEADS" \? \(\s*<optgroup label="Conversion-Kampagne/);
// Funnel-Ablauf ohne Ziel bleibt unverändert.
assert.match(lead, /"2\. Anzeige gestalten und Kampagne starten"/);

console.log("campaign goal picker tests passed");
