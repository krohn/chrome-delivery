// Fetches shipments from all sources. Runs in the offscreen document (needs DOM + host-permission cookies).
// Every shipment: { carrier: 'dhl'|'amazon'|'other', carrierName, id, sender, status, url, source }
// source = the label of the fetch it came from ('Amazon', 'Mein DHL', 'DHL-Nummern'); errors use the same labels.

function relDay(dateStr) {
  const d = new Date(dateStr.length === 10 ? dateStr + 'T12:00:00' : dateStr);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((day - today) / 86400000);
  if (diff === 0) return 'heute';
  if (diff === 1) return 'morgen';
  if (diff > 1 && diff < 7) return d.toLocaleDateString('de-DE', { weekday: 'long' });
  return d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
}

// ---------- Amazon: render order history in a hidden iframe, amazon-content.js reports back ----------

async function fetchAmazon() {
  const url = `${AMAZON}/gp/css/order-history?timeFilter=last30`;
  const res = await fetch(url, { credentials: 'include' });
  if (/\/ap\/signin/.test(res.url)) throw new Error('nicht eingeloggt');

  const frame = document.createElement('iframe');
  frame.sandbox = 'allow-scripts allow-same-origin allow-forms';
  return new Promise((resolve, reject) => {
    const done = (fn, arg) => {
      clearTimeout(timer);
      chrome.runtime.onMessage.removeListener(onMsg);
      frame.remove();
      fn(arg);
    };
    const onMsg = (msg) => {
      if (msg.type !== 'amazonResult') return;
      if (msg.error) done(reject, new Error(msg.error));
      else done(resolve, msg.shipments);
    };
    const timer = setTimeout(() => done(reject, new Error('Zeitüberschreitung')), 45000);
    chrome.runtime.onMessage.addListener(onMsg);
    frame.src = url;
    document.body.append(frame);
  });
}

// ---------- DHL ----------

function findStops(obj) {
  // DHL live tracking (only present while the parcel is on the van); field names are undocumented.
  if (!obj || typeof obj !== 'object') return null;
  for (const [k, v] of Object.entries(obj)) {
    if (/stop/i.test(k) && Number.isInteger(v) && v >= 0) return v;
    const nested = findStops(v);
    if (nested != null) return nested;
  }
  return null;
}

function dhlShipment(s) {
  const sd = s.sendungsdetails || {};
  const info = s.sendungsinfo || {};
  // logged-in lists also contain archived (old) shipments, which carry no details
  if (sd.istZugestellt || info.sendungsrichtung === 'ABGEHEND' || info.sendungsliste === 'ARCHIVIERT') return null;
  const z = sd.zustellung || {};
  const stops = findStops(sd.liveTracking);
  // announced shipments may have no tracking data yet
  let status = sd.sendungsverlauf?.status || 'Angekündigt, noch keine Sendungsdaten';
  if (stops != null) status = stops === 0 ? 'Als Nächstes dran' : `Noch ${stops} ${stops === 1 ? 'Stopp' : 'Stopps'} entfernt`;
  else if (/Zustellfahrzeug/i.test(status)) status = 'In Zustellung, kommt heute';
  else if (z.zustellzeitfensterVon) {
    const von = relDay(z.zustellzeitfensterVon), bis = z.zustellzeitfensterBis && relDay(z.zustellzeitfensterBis);
    status = `Lieferung voraussichtlich ${bis && bis !== von ? `${von} bis ${bis}` : von}`;
  }
  const id = s.id || sd.sendungsnummern?.sendungsnummer;
  return {
    carrier: 'dhl', carrierName: 'DHL', id,
    sender: sd.versender?.name || info.sendungsname || 'Unbekannter Absender',
    status: status.replace(/\.$/, ''),
    url: `${DHL}/de/privatkunden/dhl-sendungsverfolgung.html?piececode=${encodeURIComponent(id)}`,
  };
}

// With cookies, piececode searches return the account list instead of the requested parcel,
// so manual lookups go anonymously.
async function dhlSearch(query, credentials = 'include') {
  const res = await fetch(`${DHL}/int-verfolgen/data/search?${query}noRedirect=true&language=de`, { credentials });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.rateLimited) throw new Error('Rate-Limit, später erneut');
  return json.sendungen || [];
}

// Logged in, every entry carries `sendungsliste` (AKTUELL/ARCHIVIERT) and announced parcels are included.
// Logged out, DHL silently returns just the shipments remembered by cookie, without that field.
async function fetchDhlAccount() {
  const list = await dhlSearch('');
  if (!list.some((s) => s.sendungsinfo?.sendungsliste)) throw new Error('nicht eingeloggt');
  return list.map(dhlShipment).filter(Boolean);
}

// Manual numbers: returns shipments plus the numbers that are delivered (to drop from storage).
async function fetchDhlManual(numbers) {
  const shipments = [], delivered = [];
  await Promise.all(numbers.map(async (n) => {
    const list = await dhlSearch(`piececode=${encodeURIComponent(n)}&`, 'omit');
    const s = list.find((x) => x.id === n || x.sendungsinfo?.gesuchteSendungsnummer === n) || list[0];
    if (!s) return;
    if (s.sendungsdetails?.istZugestellt) delivered.push(n);
    const ship = dhlShipment(s);
    if (ship) shipments.push({ ...ship, id: n });
  }));
  return { shipments, delivered };
}

// ---------- all ----------

async function fetchAll(manualNumbers = []) {
  const errors = [];
  const settle = (label, p) => p.catch((e) => { errors.push(`${label}: ${e.message}`); return null; });
  const [amazon, dhl, manual] = await Promise.all([
    settle('Amazon', fetchAmazon()),
    settle('Mein DHL', fetchDhlAccount()),
    settle('DHL-Nummern', fetchDhlManual(manualNumbers)),
  ]);

  const tag = (list, source) => (list || []).map((s) => ({ ...s, source }));
  const byId = new Map();
  // account entries last: they carry the sender name, anonymous manual lookups don't
  for (const s of [...tag(manual?.shipments, 'DHL-Nummern'), ...tag(dhl, 'Mein DHL')]) byId.set(s.id, s);
  for (const a of tag(amazon, 'Amazon')) {
    const d = byId.get(a.id);
    // Amazon order shipped with DHL: keep DHL status, but the product title is the better "sender"
    if (d) byId.set(a.id, { ...d, sender: a.sender, status: /Stopp/.test(a.status) ? a.status : d.status });
    else byId.set(a.id, a);
  }
  // sources whose session expired: their last known shipments are kept (marked stale) by the background
  const loggedOut = errors.filter((e) => /nicht eingeloggt|HTTP 40[13]/.test(e)).map((e) => e.split(':')[0]);
  return { shipments: [...byId.values()], errors, loggedOut, deliveredManual: manual?.delivered || [], updated: Date.now() };
}
