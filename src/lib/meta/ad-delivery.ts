/**
 * Ausspielung einer neuen Anzeigengruppe: Platzierungen und EU-Pflichtangaben.
 *
 * - Platzierungen: „Automatisch“ lässt Meta frei wählen (kein
 *   `publisher_platforms`). Jede andere Wahl setzt `targeting.publisher_platforms`
 *   und damit manuelle Platzierungen auf den gewählten Plattformen.
 * - EU-Pflichtangaben (Digital Services Act): Für Anzeigen in der EU verlangt
 *   Meta `dsa_beneficiary` (wer beworben wird) und `dsa_payor` (wer zahlt).
 *   Die Auswahl der Facebook-Seite ersetzt diese Angaben nicht.
 *
 * Nur Typ-Importe: scripts/test-meta-ad-delivery.mjs lädt diese Datei direkt
 * mit --experimental-strip-types.
 */

export type MetaPlacementChoice =
  | "automatic"
  | "facebook_instagram"
  | "instagram"
  | "facebook";

export const META_PLACEMENT_CHOICES: ReadonlyArray<{
  value: MetaPlacementChoice;
  label: string;
  hint: string;
}> = [
  {
    value: "automatic",
    label: "Automatisch (empfohlen)",
    hint: "Meta wählt die Plätze mit den besten Ergebnissen, auch Messenger und Partner-Apps.",
  },
  {
    value: "facebook_instagram",
    label: "Facebook und Instagram",
    hint: "Ohne Messenger und Partner-Apps.",
  },
  {
    value: "instagram",
    label: "Nur Instagram",
    hint: "Feed, Storys, Reels und Entdecken auf Instagram.",
  },
  {
    value: "facebook",
    label: "Nur Facebook",
    hint: "Feed, Storys, Reels und weitere Plätze auf Facebook.",
  },
];

export const DSA_TEXT_MAX_LENGTH = 512;

export function normalizePlacementChoice(value: unknown): MetaPlacementChoice {
  return value === "facebook_instagram" || value === "instagram" || value === "facebook"
    ? value
    : "automatic";
}

export function placementPublisherPlatforms(
  choice: MetaPlacementChoice,
): string[] | null {
  if (choice === "facebook_instagram") return ["facebook", "instagram"];
  if (choice === "instagram") return ["instagram"];
  if (choice === "facebook") return ["facebook"];
  return null;
}

export function placementIncludesInstagram(choice: MetaPlacementChoice): boolean {
  return choice !== "facebook";
}

export function normalizeDsaText(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, DSA_TEXT_MAX_LENGTH)
    : "";
}

/** Kundentaugliche Fehlermeldung oder null, wenn alles passt. */
export function adDeliveryIssue(input: {
  placement: MetaPlacementChoice;
  instagramActorId: string;
  dsaBeneficiary: string;
  dsaPayor: string;
}): string | null {
  if (!normalizeDsaText(input.dsaBeneficiary)) {
    return "Bitte gib an, wer mit der Anzeige beworben wird (EU-Pflichtangabe „Werbetreibender“).";
  }
  if (!normalizeDsaText(input.dsaPayor)) {
    return "Bitte gib an, wer für die Anzeige bezahlt (EU-Pflichtangabe „Zahler“).";
  }
  if (input.placement === "instagram" && !input.instagramActorId) {
    return "Für „Nur Instagram“ bitte oben ein Instagram-Konto wählen.";
  }
  return null;
}

/**
 * Ergänzt die Anzeigengruppe der Kampagnenvorlage um Platzierungen und
 * EU-Pflichtangaben. Ändert das übergebene Objekt und gibt es zurück.
 */
export function applyAdDeliveryToAdSet<T extends Record<string, unknown>>(
  adSet: T,
  input: {
    placement: MetaPlacementChoice;
    dsaBeneficiary: string;
    dsaPayor: string;
  },
): T {
  const target = adSet as Record<string, unknown>;
  const platforms = placementPublisherPlatforms(input.placement);
  const targeting =
    target.targeting && typeof target.targeting === "object" && !Array.isArray(target.targeting)
      ? { ...(target.targeting as Record<string, unknown>) }
      : {};
  if (platforms) {
    targeting.publisher_platforms = platforms;
  } else {
    delete targeting.publisher_platforms;
  }
  target.targeting = targeting;
  const beneficiary = normalizeDsaText(input.dsaBeneficiary);
  const payor = normalizeDsaText(input.dsaPayor);
  if (beneficiary) target.dsa_beneficiary = beneficiary;
  if (payor) target.dsa_payor = payor;
  return adSet;
}
