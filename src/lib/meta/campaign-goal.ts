/**
 * Werbeziel beim Kampagnenstart (`/dashboard/traffic-launch?ziel=…`).
 * Steuert nur, welche Eingabemaske die Seite zeigt. Die Meta-Ziele selbst
 * bleiben in den Masken: Besuche = OUTCOME_TRAFFIC, Leads = OUTCOME_LEADS,
 * Verkäufe = OUTCOME_SALES.
 */
export type CampaignGoal = "besuche" | "leads" | "verkaeufe";

export const CAMPAIGN_GOALS: ReadonlyArray<{
  value: CampaignGoal;
  label: string;
  description: string;
}> = [
  {
    value: "besuche",
    label: "Besuche (Traffic)",
    description:
      "Mehr Menschen auf deine Website. Meta zeigt die Anzeige vor allem denen, die die Seite wahrscheinlich öffnen.",
  },
  {
    value: "leads",
    label: "Leads",
    description:
      "Anfragen und Anmeldungen über deine Landingpage. Meta optimiert auf das Ereignis „Lead“ an deinem Pixel.",
  },
  {
    value: "verkaeufe",
    label: "Verkäufe (Conversion)",
    description:
      "Käufe oder Abschlüsse auf deiner Website. Meta optimiert auf das Kauf-Ereignis an deinem Pixel.",
  },
];

/**
 * Liest `?ziel=` aus der URL. Alte Links mit `ideaId` oder `assetId` (aus der
 * Ideen-Pipeline und der Mediathek) führten bisher in die Besuche-Maske und
 * tun das ohne `ziel` weiterhin.
 */
export function parseCampaignGoal(query: {
  ziel?: string | string[];
  ideaId?: string | string[];
  assetId?: string | string[];
}): CampaignGoal | null {
  const raw = typeof query.ziel === "string" ? query.ziel : null;
  if (raw === "besuche" || raw === "leads" || raw === "verkaeufe") return raw;
  if (typeof query.ideaId === "string" || typeof query.assetId === "string") {
    return "besuche";
  }
  return null;
}
