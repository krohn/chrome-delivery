// Runs on the Amazon order-history page inside the extension's hidden iframe.
// Amazon decrypts the order list client-side, so it must be read from the rendered DOM.
(() => {
  if (window === window.top) return; // only when embedded by the extension

  const CLOSED = /^(Zugestellt|Storniert|Erstattet|Rückerstatt|Rücksendung|Zurückgegeben|Rückgabe|Abgegeben)/i;

  const decrypted = () => document.querySelector('.order-card') && !document.querySelector('.csd-encrypted-sensitive');

  async function waitForOrders(timeoutMs = 15000) {
    const start = Date.now();
    while (!decrypted()) {
      if (Date.now() - start > timeoutMs) {
        if (document.querySelector('.order-card') || document.querySelector('.your-orders-content-container')) return;
        throw new Error('Bestellliste nicht geladen');
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // Packages with several items show only images (no title element), so fall back to the image captions.
  function boxTitle(box) {
    const title = text(box, '.yohtmlc-product-title');
    if (title) return title;
    const names = [...box.querySelectorAll('img[alt]')].map((i) => clean(i.alt)).filter(Boolean);
    if (!names.length) return 'Amazon-Sendung';
    return names.length > 1 ? `${names[0]} + ${names.length - 1} weitere` : names[0];
  }

  function openShipments() {
    const open = [];
    for (const card of document.querySelectorAll('.order-card')) {
      const orderId = text(card, '.yohtmlc-order-id').replace(/^Bestellnr\.?\s*/i, '');
      for (const box of card.querySelectorAll('.delivery-box')) {
        const primary = text(box, '.yohtmlc-shipment-status-primaryText') || text(box, '.delivery-box__primary-text');
        if (!primary || CLOSED.test(primary)) continue;
        const track = box.querySelector('a[href*="progress-tracker"]');
        open.push({
          orderId,
          title: boxTitle(box),
          primary,
          trackUrl: track ? new URL(track.getAttribute('href'), AMAZON).href : null,
        });
      }
    }
    return open;
  }

  async function enrich(o) {
    const ship = {
      carrier: 'amazon', carrierName: 'Amazon', id: o.orderId, sender: o.title, status: o.primary,
      url: o.trackUrl || `${AMAZON}/gp/your-account/order-details?orderID=${encodeURIComponent(o.orderId)}`,
    };
    if (!o.trackUrl) return ship;
    try {
      const t = await getHtml(o.trackUrl); // tracking pages are not encrypted
      if (/^Zugestellt/i.test(text(t, '.pt-status-main-status'))) return null;
      const carrierInfo = text(t, '#carrierRelatedInfo-container');
      const via = carrierInfo.match(/Versendet mit\s*(.+?)\s*(Trackingnummer|Alle Aktualisierungen|$)/i)?.[1];
      // text runs together ("…DE6102602219Alle Aktualisierungen anzeigen"), so stop at the next label
      const trackingNo = carrierInfo.match(/Trackingnummer\s*([A-Z0-9]+?)(?=Alle Aktualisierungen|Lieferanweisungen|\s|$)/)?.[1];
      const stops = clean(t.body.textContent).match(/(Noch\s+)?\d+\s+Stopps?\s+entfernt/i)?.[0];
      if (via) { ship.carrierName = via; ship.carrier = carrierOf(via); }
      if (trackingNo) ship.id = trackingNo;
      ship.status = stops || text(t, '.pt-promise-main-slot') || ship.status;
    } catch { /* keep order-list info */ }
    return ship;
  }

  (async () => {
    try {
      await waitForOrders();
      const shipments = (await Promise.all(openShipments().map(enrich))).filter(Boolean);
      chrome.runtime.sendMessage({ type: 'amazonResult', shipments });
    } catch (e) {
      chrome.runtime.sendMessage({ type: 'amazonResult', error: e.message });
    }
  })();
})();
