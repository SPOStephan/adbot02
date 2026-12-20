// Einordnung von Anzeigen-Kommentaren (Stufe 1, nur lesen).
//
// Reine Funktionen ohne Imports: der Sync nutzt sie serverseitig, die Tests
// laden die Datei direkt. Die Regeln sind bewusst vorsichtig: lieber einmal
// zu oft "bitte ansehen" als einen beleidigenden Kommentar übersehen.
// Optional verfeinert eine KI-Einordnung (ad-comments-sync.ts) die Fälle, die
// die Regeln nur als "neutral" erkennen.

export type AdCommentCategory =
  | "positive"
  | "question"
  | "criticism"
  | "abusive"
  | "spam"
  | "neutral";

export const AD_COMMENT_CATEGORIES: readonly AdCommentCategory[] = [
  "abusive",
  "spam",
  "criticism",
  "question",
  "positive",
  "neutral",
];

export const AD_COMMENT_CATEGORY_LABELS: Record<AdCommentCategory, string> = {
  abusive: "Beleidigend",
  spam: "Spam / Betrug",
  criticism: "Kritik",
  question: "Frage",
  positive: "Positiv",
  neutral: "Neutral",
};

export type AdCommentClassification = {
  category: AdCommentCategory;
  reason: string;
  needsAttention: boolean;
};

/** Kategorien, die im Dashboard als Alarm bzw. "bitte beantworten" erscheinen. */
export function adCommentNeedsAttention(category: AdCommentCategory): boolean {
  return category === "abusive" || category === "spam" || category === "question" || category === "criticism";
}

export function isAdCommentAlarm(category: AdCommentCategory): boolean {
  return category === "abusive" || category === "spam";
}

/** Kleinbuchstaben, Umlaute ohne Punkte (ü → u), ß → ss. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Zusätzlich verschleierte Schreibweisen ("a$$h0le", "s.c.h.e.i.s.s"). */
function deobfuscated(text: string): string {
  return text
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/\$/g, "s")
    .replace(/(?<=\w)[*_.\-]+(?=\w)/g, "");
}

// Deutsch + Englisch; Wortanfänge, damit Zusammensetzungen ("Drecksladen")
// mitzählen. Keine Namen von Gruppen: Hassrede wird über Beleidigungs-
// und Drohwörter erkannt, nicht über Begriffe für Menschengruppen.
const ABUSIVE_PATTERNS: readonly RegExp[] = [
  /\b(arschloch|arschgeig|wichser|hurensohn|hure\b|fotze|missgeburt|spast(i|en)?\b|vollidiot|idiot|depp|trottel|penner|schwachkopf|dummkopf|bastard)/,
  /\b(scheiss|kacke|dreck(s|ig)|verpiss|halt die fresse|fresse halten|fick|f(u|i)ck(t|en|er)?\b)/,
  /\b(asshole|bitch|bastard|moron|retard|fuck|shit|cunt|dickhead|scum)/,
  /\b(ich (bring|mach) (dich|euch) (um|fertig)|umbringen|abstechen|kill (you|yourself)|kys\b)/,
];

const SCAM_PATTERNS: readonly RegExp[] = [
  /\b(abzocke|abzocker|betrug|scam|fake|unserios|finger weg|nepp|bauernfang)/,
];

const SPAM_PATTERNS: readonly RegExp[] = [
  /(https?:\/\/|www\.)\S+/,
  /\b(whats ?app|telegram|t\.me\/|dm me|schreib mir (privat|per dm)|check my (profile|bio)|in meiner bio)\b/,
  /\b(krypto|crypto|bitcoin|forex|trading.?bot|passives einkommen|verdiene? \d+|earn \$?\d+|giveaway|gewinnspiel)\b/,
  /\b(ihre seite wird (gesperrt|deaktiviert)|page (will be|has been) (disabled|restricted)|meta support|copyright violation)\b/,
];

const QUESTION_PATTERNS: readonly RegExp[] = [
  /\?/,
  /^(wie|was|wo|wann|warum|wieso|weshalb|welche|wer|kann|k(o|oe)nnen|gibt es|habt ihr|haben sie|ist das|funktioniert|kostet)\b/,
];

const CRITICISM_PATTERNS: readonly RegExp[] = [
  /\b(schlecht|entt(a|ae)usch|mies|nervig|nervt|unn(o|oe)tig|(u|ue)berteuert|zu teuer|bl(o|oe)dsinn|quatsch|unsinn|nutzlos|braucht kein|keiner braucht|l(a|ae)cherlich|panikmache|angstmache|werbung nervt|nicht schon wieder)\b/,
  /\b(terrible|useless|overpriced|waste of|annoying|nonsense)\b/,
  /👎|🤮|😡|🤬|💩/u,
];

const POSITIVE_PATTERNS: readonly RegExp[] = [
  /\b(super|toll|klasse|genial|danke|top|stark|hilfreich|spannend|interessant|gut gemacht|cool|mega|empfehlenswert|great|awesome|thanks|love)\b/,
  /👍|❤|😍|🔥|👏|🙏|💯/u,
];

function firstMatch(patterns: readonly RegExp[], text: string): RegExpMatchArray | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match;
  }
  return null;
}

/** Regelbasierte Einordnung; deterministisch, ohne Netzwerk. */
export function classifyAdCommentByRules(message: string): AdCommentClassification {
  const raw = (message ?? "").trim();
  if (!raw) {
    return { category: "neutral", reason: "Leerer Kommentar (z. B. nur Bild oder Sticker).", needsAttention: false };
  }
  const text = plain(raw);

  const abusive = firstMatch(ABUSIVE_PATTERNS, text) ?? firstMatch(ABUSIVE_PATTERNS, deobfuscated(text));
  if (abusive) {
    return { category: "abusive", reason: "Enthält beleidigende oder bedrohliche Wörter.", needsAttention: true };
  }
  const scam = firstMatch(SCAM_PATTERNS, text);
  if (scam) {
    return { category: "abusive", reason: "Wirft Betrug oder Abzocke vor – öffentlich sichtbar, bitte reagieren.", needsAttention: true };
  }
  const spam = firstMatch(SPAM_PATTERNS, text);
  if (spam) {
    return { category: "spam", reason: "Sieht nach Spam, Fremdwerbung oder Phishing aus.", needsAttention: true };
  }
  const criticism = firstMatch(CRITICISM_PATTERNS, text);
  const question = firstMatch(QUESTION_PATTERNS, text);
  if (criticism && !question) {
    return { category: "criticism", reason: "Kritischer Kommentar – eine sachliche Antwort wirkt oft gut.", needsAttention: true };
  }
  if (question) {
    return { category: "question", reason: "Frage – bitte beantworten, das hilft auch der Anzeige.", needsAttention: true };
  }
  if (criticism) {
    return { category: "criticism", reason: "Kritischer Kommentar.", needsAttention: true };
  }
  if (firstMatch(POSITIVE_PATTERNS, text)) {
    return { category: "positive", reason: "Positive Rückmeldung.", needsAttention: false };
  }
  return { category: "neutral", reason: "Keine Auffälligkeit erkannt.", needsAttention: false };
}

/** Prüft eine KI-Antwort streng; ungültige Antworten werden verworfen. */
export function parseAiAdCommentCategory(value: unknown): AdCommentClassification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const category = typeof record.category === "string" ? record.category.trim().toLowerCase() : "";
  if (!(AD_COMMENT_CATEGORIES as readonly string[]).includes(category)) return null;
  const typed = category as AdCommentCategory;
  const reason =
    typeof record.reason === "string" && record.reason.trim()
      ? record.reason.replace(/\s+/g, " ").trim().slice(0, 280)
      : "Von der KI eingeordnet.";
  return { category: typed, reason, needsAttention: adCommentNeedsAttention(typed) };
}

/** Facebook-Link zum Beitrag hinter einer Anzeige (object_story_id = "<page>_<post>"). */
export function facebookPostUrl(objectStoryId: string | null | undefined): string | null {
  const id = (objectStoryId ?? "").trim();
  if (!/^\d{1,32}_\d{1,32}$/.test(id)) return null;
  const [pageId, postId] = id.split("_");
  return `https://www.facebook.com/${pageId}/posts/${postId}`;
}

/** Meta-Fehler, die auf fehlende Leserechte für Kommentare hindeuten. */
export function isMetaCommentPermissionError(code: number | null, subcode: number | null): boolean {
  if (code === 10 || code === 200 || code === 230 || code === 283) return true;
  return code !== null && code >= 200 && code <= 299 && subcode !== 33;
}

/** #100/33: Beitrag nicht lesbar – meist gelöscht oder nicht mehr verfügbar. */
export function isMetaObjectUnavailableError(code: number | null, subcode: number | null): boolean {
  return code === 100 && subcode === 33;
}

export type AdCommentSyncStatus = "ok" | "missing_permission" | "error" | "no_ads";

/**
 * Gesamtstatus eines Abrufs. Wichtig: Beiträge gelesen, aber keine Kommentare
 * ist "ok" – das ist kein Fehler.
 */
export function adCommentSyncStatus(input: {
  targets: number;
  facebookTargets: number;
  facebookOk: number;
  facebookPermissionDenied: boolean;
  postsChecked: number;
  failures: number;
}): AdCommentSyncStatus {
  if (input.targets === 0) return "no_ads";
  if (input.facebookTargets > 0 && input.facebookOk === 0 && input.facebookPermissionDenied) {
    return "missing_permission";
  }
  if (input.postsChecked === 0 && input.failures > 0) return "error";
  return "ok";
}
