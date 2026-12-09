export type MetaConnectGuideSection = {
  id: string;
  title: string;
  summary: string;
  steps: string[];
};

export const META_CONNECT_GUIDE = {
  anchor: "meta-verbinden",
  title: "Meta verbinden: Schritt für Schritt",
  intro:
    "Adbot verbindet sich über den offiziellen Meta-Dialog mit deinem Business-Portfolio. Adbot sieht nur die Seiten, Instagram-Profile und Werbekonten, die du dort auswählst. Erledige zuerst die Vorbereitung in Meta, dann dauert die Verbindung etwa zwei Minuten.",
} as const;

export const META_CONNECT_SECTIONS: MetaConnectGuideSection[] = [
  {
    id: "vorbereitung",
    title: "1. Vorbereitung im Meta Business-Portfolio",
    summary:
      "Alles, was Adbot nutzen soll, muss in deinem Business-Portfolio liegen und dort richtig verknüpft sein.",
    steps: [
      "Öffne business.facebook.com und wähle oben dein Business-Portfolio. Du brauchst dort vollen Zugriff (Admin).",
      "Facebook-Seite: Unter Einstellungen → Konten → Seiten muss deine Facebook-Seite dem Portfolio gehören.",
      "Werbekonto: Unter Einstellungen → Konten → Werbekonten muss ein Werbekonto mit hinterlegter Zahlungsmethode vorhanden sein.",
      "Instagram-Profil (optional, aber empfohlen): Es muss ein Business- oder Creator-Profil sein. Verknüpfe es unter Einstellungen → Konten → Instagram-Konten mit dem Portfolio UND mit deiner Facebook-Seite. Adbot findet Instagram ausschließlich über die verknüpfte Facebook-Seite.",
      "Für Instagram-Anzeigen weise das Instagram-Profil zusätzlich dem Werbekonto zu (Instagram-Konto → Verbundene Assets → Werbekonto hinzufügen).",
      "Für Lead-Kampagnen: Lege im Events Manager ein Pixel/Dataset an und weise es dem Werbekonto zu. Das kannst du auch später erledigen.",
    ],
  },
  {
    id: "verbinden",
    title: "2. In Adbot verbinden",
    summary: "Der Meta-Dialog öffnet sich direkt aus Adbot heraus.",
    steps: [
      "In Adbot unter Übersicht → Meta Ads auf „Meta verbinden“ klicken.",
      "Mit dem Facebook-Konto anmelden, das Admin im Business-Portfolio ist.",
      "Das richtige Business-Portfolio auswählen.",
      "Facebook-Seite, Instagram-Profil und Werbekonto auswählen (bei Bedarf auch das Pixel). Nur ausgewählte Assets sieht Adbot.",
      "Alle angefragten Berechtigungen aktiviert lassen und bestätigen.",
      "Auf „Fertigstellen“ klicken. Du landest wieder in Adbot und siehst „Meta wurde erfolgreich verbunden“.",
    ],
  },
  {
    id: "pruefen",
    title: "3. Verbindung prüfen",
    summary: "Die Karte „Meta Ads“ in der Übersicht zeigt, was Adbot sieht.",
    steps: [
      "Unter „Verbundene Assets“ stehen Werbekonto, Facebook-Seiten und Instagram-Profile.",
      "Fehlt etwas: Vorbereitung in Meta nachholen und danach „Assets erweitern“ klicken. Bestehende Verbindungen bleiben dabei erhalten.",
      "„Meta trennen“ entfernt die Autorisierung und alle verbundenen Assets. Historische Berichtsdaten bleiben erhalten.",
    ],
  },
  {
    id: "fehler",
    title: "Häufige Probleme",
    summary: "Was die Meldungen bedeuten und was hilft.",
    steps: [
      "„Assets nicht lesbar“: Meta hat keine Facebook-Seite oder kein Werbekonto geliefert. Prüfe, dass beide dem Portfolio gehören und im Dialog ausgewählt sind, dann erneut verbinden.",
      "„Verbunden – ohne Instagram-Profil“: Das Instagram-Profil ist nicht mit der Facebook-Seite verknüpft oder wurde nicht ausgewählt. Verknüpfung in Meta nachholen, dann „Assets erweitern“.",
      "„Verbindung abgebrochen“: Der Meta-Dialog wurde geschlossen. Einfach erneut auf „Meta verbinden“ klicken.",
      "„Berechtigungen entsprechen nicht …“: Im Dialog wurde eine Berechtigung abgewählt. Erneut verbinden und alle Berechtigungen aktiviert lassen.",
      "Steht in der Fehlermeldung „Diagnose für den Support“, schicke uns diese Zeile oder einen Screenshot. Sie enthält keine Passwörter oder Zugangsdaten.",
    ],
  },
];
