// Fetches shipments from all sources. Runs in the offscreen document (needs DOM + host-permission cookies).
// Every shipment: { carrier: 'dhl'|'hermes'|'amazon'|'other', carrierName, id, sender, status, url, source }
// source = the label of the fetch it came from ('Amazon', 'Mein DHL', 'myHermes', 'Sendungsnummern'); errors use the same labels.

const NO_DATA = 'Angekündigt, noch keine Sendungsdaten';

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
  let status = sd.sendungsverlauf?.status || NO_DATA;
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

// ---------- Hermes ----------

const HERMES_MAX_LOOKUPS = 10; // tracking requests per refresh; further list entries keep the list's status
// Both endpoints are what myhermes.de itself calls; undocumented, so parsing stays defensive.

const hermesUrl = (id) => `${HERMES}/empfangen/sendungsverfolgung/sendungsinformation/#${encodeURIComponent(id)}`;
const hhmm = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

// Public tracking by number, no login. Returns null if Hermes does not know the number.
async function hermesTrack(id) {
  const res = await fetch(`${HERMES_API}/${encodeURIComponent(id)}`, { credentials: 'omit' });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const p = Array.isArray(json) ? json[0] : json;
  // an empty answer means "unknown" too, so DHL still gets asked
  return p?.parcelProgress?.length || p?.parcelAttributes ? p : null;
}

// The delivery window sits one level below the shipment object. Times are UTC, with or without "Z".
const asUtc = (t) => t && (/(Z|[+-]\d\d:?\d\d)$/.test(t) ? t : `${t}Z`);
function hermesWindow(p) {
  for (const v of [p, ...Object.values(p)]) {
    if (v && typeof v === 'object' && v.deliveryTimeFromUTC) return [asUtc(v.deliveryTimeFromUTC), asUtc(v.deliveryTimeToUTC)];
  }
  return [];
}

// Statuses that say more than a delivery window: on the van, at a PaketShop, failed, going back.
const HERMES_KEEP_STATUS = /Zustellfahrzeug|in Zustellung|PaketShop|abhol|nicht zugestellt|zurück|Absender/i;
const HERMES_KEEP_CODE = /^(DELIVERY_TOUR_STARTED|OUT_FOR_DELIVERY|NEXT_STOP|READY_FOR_COLLECTION|RETURN)/;

function hermesShipment(id, p, sender) {
  const latest = p.parcelProgress?.[0] || {};
  const code = String(latest.parcelStatus || '').toUpperCase();
  // a return to the sender is not "delivered": it stays visible with its own status
  const delivered = !!p.parcelAttributes?.delivered || /^(DELIVERED|PICKED_UP_BY_RECIPIENT|COLLECTED)/.test(code);
  let status = clean(latest.headlineText || latest.historyText) || NO_DATA;
  const [from, to] = hermesWindow(p);
  const windowAhead = from && new Date(to || from) >= new Date();
  if (windowAhead && !HERMES_KEEP_CODE.test(code) && !HERMES_KEEP_STATUS.test(status)) {
    status = `Lieferung voraussichtlich ${relDay(from)}${to ? `, ${hhmm(from)}–${hhmm(to)} Uhr` : ''}`;
  }
  return {
    carrier: 'hermes', carrierName: 'Hermes', id,
    sender: sender || clean(p.atg?.companyName) || 'Unbekannter Absender',
    status: status.replace(/\.$/, ''),
    url: hermesUrl(id),
    delivered,
  };
}

// "Empfangsübersicht" of the logged-in myhermes.de account. On 401 the web client renews the session once.
async function fetchHermesAccount() {
  const url = `${HERMES}/services/receivelist/shipments/`;
  let res = await fetch(url, { credentials: 'include' });
  if (res.status === 401 || res.status === 403) {
    const renewed = await fetch(`${HERMES}/services/login/token`, { method: 'PUT', credentials: 'include' });
    if (!renewed.ok) throw new Error('nicht eingeloggt');
    res = await fetch(url, { credentials: 'include' });
  }
  if (res.status === 401 || res.status === 403) throw new Error('nicht eingeloggt');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const list = Array.isArray(json) ? json : json.shipments || json.items || json.content || json.data || [];
  // the list keeps delivered parcels ("nicht zugestellt" is a failed attempt, so it stays);
  // newest first, so the detail lookups below go to the current parcels;
  // entries without lastModified count as newest (Hermes leaves it empty on active parcels)
  const changed = (e) => String(e.lastModified || '9');
  const open = list
    .filter((e) => e?.shipmentId && !/(?<!nicht\s)zugestellt/i.test(e.trackingStatus || ''))
    .sort((a, b) => changed(b).localeCompare(changed(a)));
  const shipments = await Promise.all(open.map(async (e, i) => {
    // "Meine Sendung"/"Versender" are Hermes placeholders
    const label = [e.userDescription, e.sender].map(clean).find((x) => x && x !== 'Meine Sendung' && x !== 'Versender');
    const p = i < HERMES_MAX_LOOKUPS ? await hermesTrack(e.shipmentId).catch(() => null) : null;
    if (p) return hermesShipment(e.shipmentId, p, label);
    return { carrier: 'hermes', carrierName: 'Hermes', id: e.shipmentId, sender: label || 'Unbekannter Absender',
      status: clean(e.trackingStatus).replace(/\.$/, '') || 'Unterwegs', url: hermesUrl(e.shipmentId) };
  }));
  return shipments.filter((s) => !s.delivered).map(({ delivered, ...s }) => s);
}

// ---------- manual numbers ----------

// DHL answers even for unknown numbers, Hermes answers 404. So ask Hermes first, DHL otherwise.
// Each number succeeds or fails on its own; `failed` numbers keep their last known state.
async function fetchManual(numbers) {
  const shipments = [], delivered = [], failed = [], errors = [];
  await Promise.all(numbers.map(async (n) => {
    try {
      let hermesError = null;
      const h = await hermesTrack(n).catch((e) => { hermesError = e; return null; });
      if (h) {
        const { delivered: done, ...ship } = hermesShipment(n, h);
        if (done) delivered.push(n);
        else shipments.push(ship);
        return;
      }
      const r = await fetchDhlManual([n]);
      // Hermes down and DHL knows nothing real: it may be a Hermes number, so don't show it as DHL
      if (hermesError && !r.delivered.length && r.shipments.every((s) => s.status === NO_DATA)) {
        throw new Error(`Hermes-Abfrage fehlgeschlagen (${hermesError.message.replace('HTTP ', '')})`);
      }
      shipments.push(...r.shipments);
      delivered.push(...r.delivered);
    } catch (e) {
      failed.push(n);
      errors.push(`${n}: ${e.message}`);
    }
  }));
  return { shipments, delivered, failed, errors };
}

// ---------- all ----------

async function fetchAll(manualNumbers = []) {
  const errors = [];
  const settle = (label, p) => p.catch((e) => { errors.push(`${label}: ${e.message}`); return null; });
  const [amazon, dhl, hermes, manual] = await Promise.all([
    settle('Amazon', fetchAmazon()),
    settle('Mein DHL', fetchDhlAccount()),
    settle('myHermes', fetchHermesAccount()),
    settle('Sendungsnummern', fetchManual(manualNumbers)),
  ]);

  const tag = (list, source) => (list || []).map((s) => ({ ...s, source }));
  const byId = new Map();
  // account entries last: they carry the sender name, anonymous manual lookups don't
  for (const s of [...tag(manual?.shipments, 'Sendungsnummern'), ...tag(dhl, 'Mein DHL'), ...tag(hermes, 'myHermes')]) byId.set(s.id, s);
  for (const a of tag(amazon, 'Amazon')) {
    const d = byId.get(a.id);
    // Amazon order shipped with DHL/Hermes: keep the carrier's status, but the product title is the better "sender"
    if (d) byId.set(a.id, { ...d, sender: a.sender, status: /Stopp/.test(a.status) ? a.status : d.status });
    else byId.set(a.id, a);
  }
  // sources whose session expired: their last known shipments are kept (marked stale) by the background
  const loggedOut = errors.filter((e) => /nicht eingeloggt|HTTP 40[13]/.test(e)).map((e) => e.split(':')[0]);
  // added after loggedOut: a failed number (even an HTTP 403) is not a logout of the whole source
  errors.push(...(manual?.errors || []).map((e) => `Sendungsnummern: ${e}`));
  return {
    shipments: [...byId.values()], errors, loggedOut, failedIds: manual?.failed || [],
    deliveredManual: manual?.delivered || [], updated: Date.now(),
  };
}
