const $ = (id) => document.getElementById(id);

const LOGOS = {
  dhl: '<svg width="36" height="12" viewBox="0 0 36 12"><text x="18" y="10.5" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-style="italic" font-size="12" fill="#d40511">DHL</text></svg>',
  hermes: '<svg width="40" height="12" viewBox="0 0 40 12"><text x="20" y="10" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="10" fill="#fff">Hermes</text></svg>',
  amazon: '<svg width="38" height="18" viewBox="0 0 38 18"><text x="19" y="10" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="10" fill="#fff">amazon</text><path d="M7 13 Q19 18 31 13" stroke="#ff9900" stroke-width="1.6" fill="none" stroke-linecap="round"/><path d="M28.5 11.6 L31.4 12.8 L30.3 15.6" stroke="#ff9900" stroke-width="1.4" fill="none" stroke-linecap="round"/></svg>',
};

const LOGIN = {
  Amazon: 'https://www.amazon.de/gp/css/order-history',
  'Mein DHL': 'https://www.dhl.de/de/privatkunden/dhl-sendungsverfolgung.html',
  myHermes: 'https://www.myhermes.de/meinkonto/empfangsuebersicht/',
};

function el(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
}

async function render() {
  const { data, loading } = await chrome.storage.local.get(['data', 'loading']);
  const { manual = [] } = await chrome.storage.sync.get('manual');
  $('refresh').classList.toggle('spin', !!loading);

  const list = $('list');
  list.replaceChildren();
  const shipments = data?.shipments || [];
  for (const s of shipments) {
    const a = el('a');
    a.href = s.url;
    a.target = '_blank';
    const logo = el('div', `logo ${s.carrier}`);
    if (LOGOS[s.carrier]) logo.innerHTML = LOGOS[s.carrier];
    else logo.textContent = s.carrierName;
    logo.title = s.carrierName;
    const info = el('div', 'info');
    const sender = el('div', 'sender', s.sender);
    sender.title = s.sender;
    const status = el('div', 'status', s.status);
    if (s.stale) {
      const warn = el('span', 'warn', '⚠ ');
      status.prepend(warn);
      a.classList.add('stale');
      a.title = data.loggedOut?.includes(s.source)
        ? `Bei ${s.source} nicht eingeloggt – Stand kann veraltet sein`
        : 'Abfrage fehlgeschlagen – Stand kann veraltet sein';
    }
    info.append(sender, status, el('div', 'id', s.id));
    a.append(logo, info);
    if (manual.includes(s.id)) {
      const rm = el('button', 'remove', '✕');
      rm.title = 'Nummer entfernen';
      rm.onclick = async (ev) => {
        ev.preventDefault();
        await chrome.storage.sync.set({ manual: manual.filter((n) => n !== s.id) });
        // drop it from the cache too, so the next refresh doesn't report it as delivered
        await chrome.storage.local.set({ data: { ...data, shipments: shipments.filter((x) => x.id !== s.id) } });
        chrome.runtime.sendMessage({ type: 'refresh' });
      };
      a.append(rm);
    }
    const li = el('li');
    li.append(a);
    list.append(li);
  }
  $('empty').hidden = !data || shipments.length > 0;

  $('errors').replaceChildren(...(data?.errors || []).map((msg) => {
    const p = el('p');
    const src = Object.keys(LOGIN).find((k) => msg.startsWith(k));
    if (src && data.loggedOut?.includes(src)) {
      const link = el('a', null, `⚠ Bei ${src} nicht eingeloggt – hier anmelden`);
      link.href = LOGIN[src];
      link.target = '_blank';
      p.append(link);
    } else p.textContent = msg;
    return p;
  }));

  $('updated').textContent = data
    ? `Stand: ${new Date(data.updated).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`
    : 'Lade …';
}

$('refresh').onclick = () => chrome.runtime.sendMessage({ type: 'refresh' });

$('add').onsubmit = async (ev) => {
  ev.preventDefault();
  const n = $('number').value.replace(/\s+/g, '').toUpperCase();
  if (!n) return;
  const { manual = [] } = await chrome.storage.sync.get('manual');
  if (!manual.includes(n)) await chrome.storage.sync.set({ manual: [...manual, n] });
  $('number').value = '';
  chrome.runtime.sendMessage({ type: 'refresh' });
};

chrome.storage.onChanged.addListener(render);
render();
chrome.runtime.sendMessage({ type: 'refresh' });
