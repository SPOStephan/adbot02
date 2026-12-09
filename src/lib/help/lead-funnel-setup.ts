export type LiveSetupStep = {
  id: string;
  title: string;
  summary: string;
  href: string;
  external?: boolean;
  actionLabel: string;
  details: string[];
};

export const LIVE_SETUP_GUIDE = {
  title: "Funnel mit Meta bewerben",
  intro:
    "Mit diesen Schritten startet Adbot deine Meta-Kampagne, meldet jede neue Anfrage aus deinem Funnel an Meta und gibt deine Bewertungen (gut oder schlecht) an Meta weiter, damit die Werbung immer besser wird.",
} as const;

export const LIVE_SETUP_STEPS: LiveSetupStep[] = [
  {
    id: "pixel",
    title: "Meta Pixel in Adbot verbinden",
    summary:
      "Beim Kampagnenstart dein Pixel auswählen und bestätigen. Funnel und Freebie übernehmen es automatisch, falls dort noch kein anderes eingetragen ist.",
    href: "/dashboard/traffic-launch",
    actionLabel: "Kampagne einrichten",
    details: [
      "Meta muss bereits verbunden sein. Adbot zeigt dir die Pixel aus deinem Werbekonto an, du musst nichts aus Meta kopieren.",
      "Pixel wählen und auf „Tracking prüfen und Pixel bestätigen“ klicken. Adbot schickt dann ein Testsignal an Meta.",
      "Kommt das Testsignal an, ist alles bereit. Neue Anfragen meldet Adbot ab dann automatisch an Meta.",
      "Siehst du kein Pixel oder klappt der Test nicht: Meta trennen, neu verbinden und im Meta-Fenster dein Pixel mit auswählen. Einen Zugangsschlüssel aus Meta brauchst du nicht, das ist nicht der Kundenweg.",
    ],
  },
  {
    id: "funnel-tracking",
    title: "Meta-Tracking im Funnel einschalten",
    summary:
      "Adbot prüft beim Kampagnenstart, ob das Tracking in deinem Funnel aktiv ist, und schaltet es bei Bedarf automatisch ein.",
    href: "/api/funnel/sso",
    external: true,
    actionLabel: "Funnel öffnen",
    details: [
      "Funnel öffnen → gewünschter Funnel → Einstellungen → Meta Conversion Tracking.",
      "„Meta-Tracking aktiv“ einschalten. Dein Pixel ist meist schon eingetragen.",
      "Eventname auf „Lead“ lassen. Zeitpunkt: „Beim Absenden“.",
      "Neue Anfragen und deine Bewertungen schickt Adbot automatisch an Meta. Einen Zugangsschlüssel aus Meta brauchst du nicht, das ist nicht der Kundenweg.",
    ],
  },
  {
    id: "domain",
    title: "Bestehende Domain anbinden und bestätigen",
    summary:
      "Deine Anzeige braucht eine Zielseite auf einer eigenen Domain, die du schon besitzt und mit Adbot verbindest.",
    href: "/dashboard/domains",
    actionLabel: "Zu Domains",
    details: [
      "Unter Domains oder im Funnel eine bestehende Subdomain verbinden (zum Beispiel funnel.deine-firma.de). Du trägst nur einen Eintrag bei deinem Domain-Anbieter ein, den Rest erledigt Adbot.",
      "Domain für alle Funnel: Jeder Funnel bekommt eine eigene Unterseite. Domain für einen Funnel: Die Domain zeigt direkt diesen einen Funnel.",
      "Auf „DNS prüfen“ klicken, bis die Domain als bereit angezeigt wird. Eine Domain nicht gleichzeitig für Funnel und Freebie nutzen.",
    ],
  },
  {
    id: "canary",
    title: "Meta-Kampagne einrichten",
    summary:
      "Funnel, Zielgebiet, Pixel, Werbemittel, Texte und Tagesbudget direkt im Kampagnenstart festlegen.",
    href: "/dashboard/traffic-launch",
    actionLabel: "Kampagne einrichten",
    details: [
      "Meta muss verbunden sein, unter Autonomie müssen Automatik und „Freigeben“ aktiv sein, dein Pixel bestätigt und eine fertig eingerichtete Domain gewählt.",
      "Adbot sorgt zuerst für möglichst viele Anfragen über deinen Funnel. Sobald genug Bewertungen vorliegen, kann eine neue Kampagne gezielt auf gute Anfragen ausgerichtet werden.",
      "Vor dem Start zeigt Adbot Werbemittel, Texte, Funnel, Pixel und Tagesbudget in einer Vorschau.",
    ],
  },
  {
    id: "test-lead",
    title: "Prüfen, ob Anfragen ankommen",
    summary:
      "Nach dem Kampagnenstart in Meta kontrollieren, ob neue Anfragen aus deinem Funnel ankommen.",
    href: "/dashboard/tracking",
    actionLabel: "Zu Tracking",
    details: [
      "Im Meta Events Manager sollte „Lead“ erscheinen. Meta zählt jede Anfrage nur einmal, auch wenn sie doppelt gemeldet wird.",
      "Adbot speichert den Funnel-Abschluss parallel in der Eingangsübersicht.",
      "Bei einer Fehlermeldung das Tracking direkt im Kampagnenstart erneut prüfen.",
    ],
  },
  {
    id: "quality",
    title: "Gute und schlechte Leads bewerten",
    summary:
      "Einzelne Bewerbungen mit Gut oder Schlecht bewerten. Zusätzlich können zentrale Antworten automatisch einen höheren oder niedrigeren Wert bekommen.",
    href: "/api/funnel/sso?next=/admin/applications",
    external: true,
    actionLabel: "Bewerbungen öffnen",
    details: [
      "Im Funnel unter Eingänge eine Einsendung öffnen und Gut oder Schlecht wählen. Adbot sagt Meta damit, welche Anfragen wertvoll waren.",
      "Im Funnel-Editor kannst du pro Antwortoption einen Euro-Wert setzen (zum Beispiel mehr Berufserfahrung = höherer Wert). Die Summe geht schon beim Absenden mit dem Lead an Meta.",
      "So lernt Meta, welche Menschen gute Anfragen schicken. Laufende Kampagnen ändert Adbot dabei nicht heimlich. Das neue Ziel wählst du bei einer neuen Kampagne selbst.",
    ],
  },
];
