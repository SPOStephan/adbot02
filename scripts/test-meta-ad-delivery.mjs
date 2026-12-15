// Platzierungen und EU-Pflichtangaben (DSA) für neue Lead-, Verkaufs- und
// Besuche-Kampagnen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  adDeliveryIssue,
  applyAdDeliveryToAdSet,
  normalizeDsaText,
  normalizePlacementChoice,
  placementPublisherPlatforms,
} from "../src/lib/meta/ad-delivery.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Platzierungen
assert.equal(placementPublisherPlatforms("automatic"), null);
assert.deepEqual(placementPublisherPlatforms("instagram"), ["instagram"]);
assert.deepEqual(placementPublisherPlatforms("facebook"), ["facebook"]);
assert.deepEqual(placementPublisherPlatforms("facebook_instagram"), ["facebook", "instagram"]);
assert.equal(normalizePlacementChoice("irgendwas"), "automatic");
assert.equal(normalizePlacementChoice(undefined), "automatic");

// DSA-Texte
assert.equal(normalizeDsaText("  Muster   GmbH "), "Muster GmbH");
assert.equal(normalizeDsaText(42), "");
assert.equal(normalizeDsaText("x".repeat(600)).length, 512);

// Prüfung vor dem Start
const ok = { placement: "automatic", instagramActorId: "", dsaBeneficiary: "A GmbH", dsaPayor: "A GmbH" };
assert.equal(adDeliveryIssue(ok), null);
assert.match(adDeliveryIssue({ ...ok, dsaBeneficiary: " " }), /Werbetreibender/);
assert.match(adDeliveryIssue({ ...ok, dsaPayor: "" }), /Zahler/);
assert.match(adDeliveryIssue({ ...ok, placement: "instagram" }), /Instagram-Konto/);
assert.equal(adDeliveryIssue({ ...ok, placement: "instagram", instagramActorId: "1" }), null);

// Vorlage: Targeting bleibt erhalten, Plattformen und DSA kommen dazu.
const adSet = { name: "x", targeting: { geo_locations: { countries: ["DE"] } } };
applyAdDeliveryToAdSet(adSet, { placement: "instagram", dsaBeneficiary: " KIready ", dsaPayor: "DIFKS GmbH" });
assert.deepEqual(adSet.targeting, { geo_locations: { countries: ["DE"] }, publisher_platforms: ["instagram"] });
assert.equal(adSet.dsa_beneficiary, "KIready");
assert.equal(adSet.dsa_payor, "DIFKS GmbH");
applyAdDeliveryToAdSet(adSet, { placement: "automatic", dsaBeneficiary: "", dsaPayor: "" });
assert.equal("publisher_platforms" in adSet.targeting, false, "automatisch = keine publisher_platforms");

// Allowlists: Schreib-Client und SQL-Vorlage kennen beide Felder.
const writeClient = read("src/lib/meta/write-client.ts");
const adSetFields = writeClient.slice(
  writeClient.indexOf("const AD_SET_CREATE_FIELDS"),
  writeClient.indexOf("const CREATIVE_CREATE_FIELDS"),
);
assert.match(adSetFields, /"dsa_beneficiary"/);
assert.match(adSetFields, /"dsa_payor"/);
const migration = read("supabase/migrations/20261215140000_meta_launch_dsa_fields.sql");
assert.match(migration, /create or replace function public\.meta_launch_payload_keys_allowed/);
assert.match(migration, /when 'AD_SET' then array\[[\s\S]*'dsa_beneficiary', 'dsa_payor'[\s\S]*\]::text\[\]\s*when 'CREATIVE'/);

// Beide Masken nutzen die Felder und prüfen vor dem Start.
for (const file of ["src/components/LeadLaunchCanary.tsx", "src/components/TrafficLaunchCanary.tsx"]) {
  const source = read(file);
  assert.match(source, /<MetaAdDeliveryFields/, file);
  assert.match(source, /applyAdDeliveryToAdSet\(template\.ad_set as Record<string, unknown>/, file);
  assert.match(source, /if \(deliveryIssue\) \{\s*throw new Error\(deliveryIssue\);/, file);
  assert.match(source, /Facebook-Seite \(Absender der Anzeige\)/, file);
  assert.doesNotMatch(source, /Facebook-Seite \(Werbetreibender\)/, file);
}

// Entwürfe behalten Platzierung und DSA.
const draftTypes = read("src/lib/meta/campaign-draft-types.ts");
assert.match(draftTypes, /placement\?: MetaPlacementChoice;/);
assert.match(draftTypes, /dsaBeneficiary\?: string;/);
const draft = read("src/lib/meta/campaign-draft.ts");
assert.match(draft, /placement: placement\(payload\.placement\)/);
assert.match(draft, /dsaBeneficiary: dsaText\(payload\.dsaBeneficiary/);

console.log("meta ad delivery tests passed");
