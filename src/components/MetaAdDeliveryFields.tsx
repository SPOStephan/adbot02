"use client";

import { useEffect, useState } from "react";

import {
  DSA_TEXT_MAX_LENGTH,
  META_PLACEMENT_CHOICES,
  normalizeDsaText,
  normalizePlacementChoice,
  type MetaPlacementChoice,
} from "@/lib/meta/ad-delivery";

const DSA_STORAGE_KEY = "adbot:meta-dsa";

function readStoredDsa(): { beneficiary: string; payor: string } | null {
  try {
    const raw = window.localStorage.getItem(DSA_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { beneficiary?: unknown; payor?: unknown };
    const beneficiary = normalizeDsaText(parsed.beneficiary);
    const payor = normalizeDsaText(parsed.payor);
    return beneficiary ? { beneficiary, payor: payor || beneficiary } : null;
  } catch {
    return null;
  }
}

/**
 * Zustand für Platzierung und EU-Pflichtangaben. Startwerte: Entwurf, sonst
 * die zuletzt in diesem Browser verwendeten Angaben, sonst der Name der
 * gewählten Facebook-Seite als Vorschlag.
 */
export function useMetaAdDelivery(input: {
  initialPlacement?: unknown;
  initialDsaBeneficiary?: unknown;
  initialDsaPayor?: unknown;
  suggestedName: string;
}) {
  const fromDraftBeneficiary = normalizeDsaText(input.initialDsaBeneficiary);
  const fromDraftPayor = normalizeDsaText(input.initialDsaPayor);
  const [placement, setPlacement] = useState<MetaPlacementChoice>(() =>
    normalizePlacementChoice(input.initialPlacement),
  );
  const [dsaBeneficiary, setDsaBeneficiaryState] = useState(fromDraftBeneficiary);
  const [dsaPayorInput, setDsaPayor] = useState(fromDraftPayor);
  const [payorSameAsBeneficiary, setPayorSameAsBeneficiary] = useState(
    !fromDraftPayor || fromDraftPayor === fromDraftBeneficiary,
  );
  const [touched, setTouched] = useState(Boolean(fromDraftBeneficiary));

  // Nach dem Laden im Browser: gespeicherte Angaben übernehmen (nicht im
  // Server-Render, dort gibt es kein localStorage).
  useEffect(() => {
    if (fromDraftBeneficiary) return;
    const stored = readStoredDsa();
    if (!stored) return;
    setDsaBeneficiaryState(stored.beneficiary);
    setDsaPayor(stored.payor);
    setPayorSameAsBeneficiary(stored.payor === stored.beneficiary);
    setTouched(true);
    // Nur beim ersten Laden.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Solange niemand etwas eingetragen hat: Name der Facebook-Seite vorschlagen.
  useEffect(() => {
    if (!touched && input.suggestedName) {
      setDsaBeneficiaryState(normalizeDsaText(input.suggestedName));
    }
  }, [input.suggestedName, touched]);

  const dsaPayor = payorSameAsBeneficiary ? dsaBeneficiary : dsaPayorInput;

  function remember() {
    const beneficiary = normalizeDsaText(dsaBeneficiary);
    if (!beneficiary) return;
    try {
      window.localStorage.setItem(
        DSA_STORAGE_KEY,
        JSON.stringify({ beneficiary, payor: normalizeDsaText(dsaPayor) || beneficiary }),
      );
    } catch {
      // Ohne Speicher: beim nächsten Mal wieder Vorschlag aus der Seite.
    }
  }

  return {
    placement,
    setPlacement,
    dsaBeneficiary,
    setDsaBeneficiary: (value: string) => {
      setTouched(true);
      setDsaBeneficiaryState(value);
    },
    dsaPayor,
    setDsaPayor,
    payorSameAsBeneficiary,
    setPayorSameAsBeneficiary,
    remember,
  };
}

type Props = {
  disabled: boolean;
  inputClass: string;
  placement: MetaPlacementChoice;
  onPlacementChange: (value: MetaPlacementChoice) => void;
  instagramActorId: string;
  dsaBeneficiary: string;
  onDsaBeneficiaryChange: (value: string) => void;
  dsaPayor: string;
  onDsaPayorChange: (value: string) => void;
  payorSameAsBeneficiary: boolean;
  onPayorSameAsBeneficiaryChange: (value: boolean) => void;
};

/**
 * Platzierungen und EU-Pflichtangaben für neue Lead-, Verkaufs- und
 * Besuche-Kampagnen. Zwei Abschnitte im Formular-Raster (je volle Breite).
 */
export function MetaAdDeliveryFields({
  disabled,
  inputClass,
  placement,
  onPlacementChange,
  instagramActorId,
  dsaBeneficiary,
  onDsaBeneficiaryChange,
  dsaPayor,
  onDsaPayorChange,
  payorSameAsBeneficiary,
  onPayorSameAsBeneficiaryChange,
}: Props) {
  return (
    <>
      <fieldset className="rounded-xl border border-slate-200 p-4 lg:col-span-2">
        <legend className="px-1 text-sm font-bold text-slate-800">
          Wo soll die Anzeige laufen?
        </legend>
        <div className="mt-1 grid gap-2 sm:grid-cols-2">
          {META_PLACEMENT_CHOICES.map((choice) => (
            <label
              className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${
                placement === choice.value
                  ? "border-blue-600 bg-blue-50"
                  : "border-slate-200 bg-white"
              }`}
              key={choice.value}
            >
              <input
                checked={placement === choice.value}
                className="mt-1"
                disabled={disabled}
                name="meta-placement"
                onChange={() => onPlacementChange(choice.value)}
                type="radio"
                value={choice.value}
              />
              <span>
                <span className="block font-bold text-slate-900">{choice.label}</span>
                <span className="block text-xs font-medium text-slate-500">
                  {choice.hint}
                </span>
              </span>
            </label>
          ))}
        </div>
        {placement === "instagram" && !instagramActorId ? (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            Für „Nur Instagram“ bitte oben ein Instagram-Konto wählen.
          </p>
        ) : null}
        <p className="mt-2 text-xs font-medium text-slate-500">
          Gilt für neue Kampagnen. Weniger Plätze heißt weniger Reichweite, die
          Anzeige kann dadurch teurer werden.
        </p>
      </fieldset>

      <fieldset className="rounded-xl border border-slate-200 p-4 lg:col-span-2">
        <legend className="px-1 text-sm font-bold text-slate-800">
          EU-Pflichtangaben
        </legend>
        <p className="text-xs font-medium leading-5 text-slate-500">
          Für Anzeigen in der EU zeigt Meta an, wer beworben wird und wer zahlt.
          Die Facebook-Seite allein reicht dafür nicht. Meist ist es zweimal der
          Name deines Unternehmens.
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <label className="text-sm font-bold text-slate-800">
            Werbetreibender (wer wird beworben?)
            <input
              className={inputClass}
              disabled={disabled}
              maxLength={DSA_TEXT_MAX_LENGTH}
              onChange={(event) => onDsaBeneficiaryChange(event.target.value)}
              placeholder="z. B. Muster GmbH"
              required
              value={dsaBeneficiary}
            />
          </label>
          <label className="text-sm font-bold text-slate-800">
            Zahler (wer bezahlt die Anzeige?)
            <input
              className={inputClass}
              disabled={disabled || payorSameAsBeneficiary}
              maxLength={DSA_TEXT_MAX_LENGTH}
              onChange={(event) => onDsaPayorChange(event.target.value)}
              placeholder="z. B. Muster GmbH"
              required
              value={payorSameAsBeneficiary ? dsaBeneficiary : dsaPayor}
            />
          </label>
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs font-semibold text-slate-700">
          <input
            checked={payorSameAsBeneficiary}
            disabled={disabled}
            onChange={(event) => onPayorSameAsBeneficiaryChange(event.target.checked)}
            type="checkbox"
          />
          Zahler ist derselbe wie der Werbetreibende
        </label>
      </fieldset>
    </>
  );
}
