const REFRESH_MINUTES = 15;
let inFlight = null;

// Amazon sends X-Frame-Options: SAMEORIGIN. Strip it only for frames that belong to no tab,
// i.e. the hidden iframe in our offscreen document. Normal browsing is unaffected.
// Hermes answers 403 to a chrome-extension:// Origin, so our own requests look like myhermes.de's.
chrome.declarativeNetRequest.updateSessionRules({
  removeRuleIds: [1, 2],
  addRules: [{
    id: 1,
    priority: 1,
    action: { type: 'modifyHeaders', responseHeaders: [{ header: 'x-frame-options', operation: 'remove' }] },
    condition: { requestDomains: ['www.amazon.de'], resourceTypes: ['sub_frame'], tabIds: [-1] }, // -1 = TAB_ID_NONE
  }, {
    id: 2,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'origin', operation: 'set', value: 'https://www.myhermes.de' },
        { header: 'referer', operation: 'set', value: 'https://www.myhermes.de/' },
      ],
    },
    condition: { requestDomains: ['api.my-deliveries.de', 'www.myhermes.de'], resourceTypes: ['xmlhttprequest'], tabIds: [-1] },
  }],
});

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_PARSER', 'IFRAME_SCRIPTING'],
    justification: 'Amazon-Bestellliste rendern und Sendungsdaten parsen',
  });
}

async function refresh() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    await chrome.storage.local.set({ loading: true });
    try {
      const { manual = [] } = await chrome.storage.sync.get('manual');
      await ensureOffscreen();
      const result = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'fetchAll', manual });
      if (result.deliveredManual.length) {
        await chrome.storage.sync.set({ manual: manual.filter((n) => !result.deliveredManual.includes(n)) });
      }
      const { data: previous } = await chrome.storage.local.get('data');
      if (previous) keepStale(previous, result);
      await chrome.storage.local.set({ data: result });
      updateBadge(result);
      if (previous) notifyChanges(previous, result);
    } finally {
      await chrome.storage.local.set({ loading: false });
      inFlight = null;
    }
  })();
  return inFlight;
}

// match by id or url: an Amazon order's id switches to the tracking number once one is assigned
const findShipment = (list, s) => list.find((x) => x.id === s.id || x.url === s.url);

// Logged out of a source, or a manual number failed: show the last known shipment (flagged) instead of dropping it.
function keepStale(previous, current) {
  for (const s of previous.shipments) {
    const failed = current.loggedOut.includes(s.source) || current.failedIds?.includes(s.id);
    if (failed && !findShipment(current.shipments, s)) {
      current.shipments.push({ ...s, stale: true });
    }
  }
}

const stopsOf = (status) => Number(status.match(/(\d+)\s+Stopp/)?.[1] ?? NaN);

// Stop counts tick down every few minutes; only notify when the parcel gets close.
function worthNotifying(oldStatus, newStatus) {
  if (oldStatus === newStatus) return false;
  const before = stopsOf(oldStatus), after = stopsOf(newStatus);
  if (Number.isNaN(before) || Number.isNaN(after)) return true;
  return after <= 3 && before > 3;
}

function notify(ship, message) {
  chrome.notifications.create(ship.url, {
    type: 'basic',
    iconUrl: 'icons/128.png',
    title: `${ship.carrierName}: ${ship.sender}`,
    message,
    priority: 1,
  });
}

function notifyChanges(previous, current) {
  const find = findShipment;
  for (const s of current.shipments) {
    const old = find(previous.shipments, s);
    if (!old) notify(s, `Neue Sendung: ${s.status}`);
    else if (worthNotifying(old.status, s.status)) notify(s, s.status);
  }
  // A shipment vanishing only means "delivered" if every source answered; otherwise it may just be a fetch error.
  if (current.errors.length) return;
  for (const s of previous.shipments) {
    if (!find(current.shipments, s)) notify(s, 'Zugestellt');
  }
}

chrome.notifications.onClicked.addListener((url) => {
  chrome.tabs.create({ url });
  chrome.notifications.clear(url);
});

function updateBadge({ shipments, errors }) {
  const n = shipments.length;
  chrome.action.setBadgeText({ text: n ? String(n) : errors.length ? '!' : '' });
  chrome.action.setBadgeBackgroundColor({ color: n ? '#d40511' : '#777' });
  chrome.action.setBadgeTextColor?.({ color: '#fff' });
  chrome.action.setTitle({ title: n ? `${n} offene Lieferung${n === 1 ? '' : 'en'}` : 'Keine offenen Lieferungen' });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('refresh', { periodInMinutes: REFRESH_MINUTES });
  refresh();
});
chrome.runtime.onStartup.addListener(refresh);
chrome.alarms.onAlarm.addListener((a) => a.name === 'refresh' && refresh());
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'refresh') refresh();
});
