// Shared helpers (loaded by the offscreen document and the Amazon content script).
const AMAZON = 'https://www.amazon.de';
const DHL = 'https://www.dhl.de';
const HERMES = 'https://www.myhermes.de';
const HERMES_API = 'https://api.my-deliveries.de/tnt/v2/shipments/search';

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const text = (root, sel) => clean(root.querySelector(sel)?.textContent);

function carrierOf(name) {
  if (/dhl|deutsche post/i.test(name)) return 'dhl';
  if (/hermes/i.test(name)) return 'hermes';
  if (/amazon/i.test(name)) return 'amazon';
  return 'other';
}

async function getHtml(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (/\/ap\/signin/.test(res.url)) throw new Error('nicht eingeloggt');
  return new DOMParser().parseFromString(await res.text(), 'text/html');
}
