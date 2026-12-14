# Meine Lieferungen

Chrome-Erweiterung, die offene Lieferungen von DHL, Hermes und Amazon an einem Ort zeigt.
Das Badge am Icon zeigt die Anzahl offener Sendungen. Das Popup zeigt Absender, Status und Sendungsnummer.

## Quellen

| Quelle | Was sie liefert | Voraussetzung |
| --- | --- | --- |
| Amazon | Offene Bestellungen der letzten 30 Tage, mit Versanddienst und Trackingnummer | In Chrome bei amazon.de angemeldet |
| Mein DHL | Alle Sendungen des DHL-Kontos, auch angekündigte | In Chrome bei dhl.de angemeldet |
| myHermes | Die Empfangsübersicht des Hermes-Kontos | In Chrome bei myhermes.de angemeldet |
| Sendungsnummern | Manuell eingetragene DHL- oder Hermes-Nummern | Keine |

Die Erweiterung nutzt die Anmeldung im Browser. Sie speichert keine Passwörter.
Liefert Hermes oder DHL eine Amazon-Bestellung, führt die Erweiterung beide Einträge zusammen.

## Installation

1. Öffne `chrome://extensions`.
2. Schalte oben rechts den „Entwicklermodus“ ein.
3. Klicke auf „Entpackte Erweiterung laden“.
4. Wähle diesen Ordner.

## Bedienung

- Die Erweiterung aktualisiert alle 15 Minuten. Zusätzlich aktualisiert sie beim Öffnen des Popups.
- Klicke auf ↻, um sofort zu aktualisieren.
- Klicke auf eine Sendung, um die Sendungsverfolgung des Versanddienstes zu öffnen.
- Trage eine Nummer unten im Popup ein, um eine Sendung ohne Konto zu verfolgen. Die Erweiterung fragt zuerst Hermes und danach DHL.
- Zugestellte manuelle Nummern entfernt die Erweiterung selbst. Mit ✕ entfernst du eine Nummer von Hand.
- Die Erweiterung benachrichtigt dich bei neuen Sendungen und bei Statuswechseln. Bei DHL-Livetracking benachrichtigt sie, wenn die Sendung 3 oder weniger Stopps entfernt ist.

Bist du bei einer Quelle abgemeldet, zeigt das Popup einen Anmeldelink. Die letzten bekannten Sendungen dieser Quelle bleiben mit ⚠ markiert sichtbar.

## Aufbau

| Datei | Aufgabe |
| --- | --- |
| `background.js` | Service Worker: Zeitplan, Badge, Benachrichtigungen, Header-Regeln |
| `offscreen.html`, `offscreen.js` | Unsichtbares Dokument, in dem die Abfragen laufen |
| `sources.js` | Abfrage und Auswertung aller Quellen |
| `amazon-content.js` | Liest die Amazon-Bestellliste im versteckten iframe aus |
| `common.js` | Gemeinsame Konstanten und Hilfsfunktionen |
| `popup.html`, `popup.js`, `popup.css` | Popup |

## Einschränkungen

Alle Schnittstellen sind inoffiziell und undokumentiert. DHL, Hermes und Amazon können sie jederzeit ändern.

- **Amazon:** Amazon entschlüsselt die Bestellliste erst im Browser. Deshalb lädt die Erweiterung die Seite in einem versteckten iframe. Dafür entfernt sie den Header `X-Frame-Options`, aber nur für dieses iframe.
- **Hermes:** Hermes lehnt Anfragen ab, die eine Erweiterung als Absender nennen. Deshalb setzt die Erweiterung `Origin` und `Referer` auf myhermes.de, aber nur für ihre eigenen Anfragen.
- **DHL:** Mit Anmeldung liefert die Nummernsuche die Kontoliste statt der gesuchten Sendung. Deshalb fragt die Erweiterung manuelle Nummern ohne Anmeldung ab.

## Repositories

- Haupt-Repository: GitLab, `git.krohn.io/chrome/delivery`
- Spiegel: GitHub, [krohn/chrome-delivery](https://github.com/krohn/chrome-delivery)

## Credits

Die Anbindung an Hermes beruht auf den Erkenntnissen aus [Jetiman/Versand-HA](https://github.com/Jetiman/Versand-HA) (MIT-Lizenz). Das Projekt ist eine Home-Assistant-Integration zur Paketverfolgung. Von dort stammen die Endpunkte für die Hermes-Sendungsverfolgung und die myHermes-Empfangsübersicht sowie das Wissen über ihre Antwortformate.
