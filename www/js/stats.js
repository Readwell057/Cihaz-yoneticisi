window.StatsView = (() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { el, button, toast, errorText, formatSize, dialog } = window.UI;
  const cap = window.Capacitor;
  const fm = cap && cap.Plugins && cap.Plugins.FileManager;
  const am = cap && cap.Plugins && cap.Plugins.AppManager;

  const KEY = 'cy.stats.v1';
  const STALE = 10 * 60 * 1000;
  const KINDS = [['image', 'Resimler'], ['video', 'Videolar'], ['audio', 'Müzik'], ['document', 'Belgeler'],
    ['archive', 'Arşivler'], ['apk', 'APK dosyaları'], ['other', 'Diğer dosyalar']];
  const TITLES = Object.fromEntries(KINDS);
  const STEP = 30;

  const state = {
    data: null, at: 0, scanning: false, noAccess: false,
    filter: 'all', filesShown: STEP, appsShown: STEP,
    apps: [], sizes: null, usage: null, sizesAt: 0
  };
  let hooks = {};

  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && saved.data) { state.data = saved.data; state.at = saved.at; }
  } catch { /* önbellek yok sayılır */ }
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ data: state.data, at: state.at })); } catch { /* kota dolu */ } };

  const count = (n) => n.toLocaleString('tr-TR');
  const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));

  /* ---------- Veri ---------- */

  async function scan() {
    if (state.scanning || !fm) return;
    state.scanning = true;
    render();
    try {
      const { granted } = await fm.hasAccess();
      state.noAccess = !granted;
      if (granted) {
        state.data = await fm.scanStorage();
        state.at = Date.now();
        persist();
      }
    } catch (e) {
      toast(errorText(e));
    } finally {
      state.scanning = false;
      render();
    }
  }

  async function loadApps() {
    if (!am) return;
    try {
      const { apps } = await am.getApps();
      state.apps = apps;
      const { granted } = await am.usageAccess();
      state.usage = granted;
      if (granted && Date.now() - state.sizesAt > 5 * 60 * 1000) {
        state.sizes = (await am.getSizes()).sizes;
        state.sizesAt = Date.now();
      }
    } catch (e) { /* APK boyutları gösterilir */ }
    render();
  }

  function refresh(force) {
    if (!fm) { render(); return; }
    if (force === true || !state.data || Date.now() - state.at > STALE) scan();
    loadApps();
    render();
  }

  /* ---------- Parçalar ---------- */

  function row(icon, kind, title, subtitle, right, onclick) {
    const node = el(onclick ? 'button' : 'div', { className: 's-row' },
      el('span', { className: 'badge-icon k-' + kind }, window.Icons.get(icon)),
      el('span', { className: 'text' }, el('b', { textContent: title }), subtitle && el('small', { textContent: subtitle })),
      el('strong', { textContent: right }));
    if (onclick) { node.type = 'button'; node.onclick = onclick; }
    return node;
  }

  function storageCard() {
    const d = state.data;
    const used = Math.max(0, d.total - d.free);
    const files = KINDS.reduce((sum, [kind]) => sum + d.kinds[kind].bytes, 0);
    const system = Math.max(0, used - files - d.trash);
    const pct = (n) => d.total ? (n / d.total) * 100 : 0;

    const bar = el('div', { className: 's-bar', role: 'img', 'aria-label': 'Depolama dağılımı' });
    const segment = (kind, bytes) => {
      if (pct(bytes) < 0.3) return;
      const part = el('i', { className: 'k-' + kind });
      part.style.width = pct(bytes) + '%';
      bar.append(part);
    };
    const sorted = [...KINDS].sort((a, b) => d.kinds[b[0]].bytes - d.kinds[a[0]].bytes);
    sorted.forEach(([kind]) => segment(kind, d.kinds[kind].bytes));
    segment('system', d.trash);
    segment('system', system);

    const percent = (n) => '%' + (pct(n) < 1 && n > 0 ? '<1' : Math.round(pct(n)));
    const legend = sorted.filter(([kind]) => d.kinds[kind].count > 0).map(([kind, title]) => {
      const k = d.kinds[kind];
      const view = kind === 'other' ? null : { type: 'category', kind, title: TITLES[kind] };
      return row(kind, kind, title, `${count(k.count)} dosya · ${percent(k.bytes)}`, formatSize(k.bytes),
        view && (() => hooks.open(view)));
    });
    if (d.trash > 0) legend.push(row('trash', 'other', 'Çöp kutusu', percent(d.trash), formatSize(d.trash), () => hooks.open({ type: 'trash' })));
    legend.push(row('apps', 'other', 'Sistem ve uygulama verileri', percent(system), formatSize(system)));
    legend.push(row('folder', 'folder', 'Boş alan', percent(d.free), formatSize(d.free)));

    return el('section', { className: 's-card' },
      el('div', { className: 's-total' }, el('strong', { textContent: formatSize(d.free) }),
        el('span', { textContent: `boş · ${formatSize(used)} dolu · toplam ${formatSize(d.total)}` })),
      bar, ...legend);
  }

  function topFiles() {
    const d = state.data;
    const items = state.filter === 'all'
      ? KINDS.flatMap(([kind]) => d.top[kind]).sort((a, b) => b.size - a.size)
      : d.top[state.filter];
    const chips = [['all', 'Tümü'], ...KINDS].map(([kind, title]) => {
      const chip = button(title, () => { state.filter = kind; state.filesShown = STEP; render(); }, 'btn small');
      chip.setAttribute('aria-pressed', String(state.filter === kind));
      return chip;
    });
    const list = el('ul', { className: 'list' }, ...items.slice(0, state.filesShown).map(fileRow));
    const nodes = [el('h2', { textContent: 'Telefondaki en büyük dosyalar' }), el('div', { className: 'chips' }, ...chips), list];
    if (!items.length) nodes.push(el('p', { className: 'status', textContent: 'Bu türde dosya yok.' }));
    if (items.length > state.filesShown) {
      nodes.push(button('Daha fazla göster', () => { state.filesShown += STEP; render(); }, 'btn more'));
    }
    return nodes;
  }

  function fileRow(item) {
    const node = el('li', { className: 'row', tabIndex: 0 },
      el('div', { className: 'icon k-' + item.kind }, window.Icons.get(item.kind)),
      el('div', { className: 'info' }, el('b', { textContent: item.name }), el('small', { textContent: parentOf(item.path) })),
      el('div', { className: 'meta' }, el('b', { textContent: formatSize(item.size) })));
    node.onclick = () => fileMenu(item);
    node.onkeydown = (e) => { if (e.key === 'Enter') fileMenu(item); };
    return node;
  }

  async function fileMenu(item) {
    const choice = await dialog(`${item.name}\n${formatSize(item.size)}\n${parentOf(item.path)}`,
      [['Kapat', null], ['Klasörde göster', 'show'], ['Aç', 'open'], ['Çöpe taşı', 'trash', 'danger']]);
    try {
      if (choice === 'show') hooks.open({ type: 'folder', path: parentOf(item.path) });
      else if (choice === 'open') await fm.open({ path: item.path });
      else if (choice === 'trash') {
        await fm.trash({ paths: [item.path] });
        forget(item);
        toast('Çöp kutusuna taşındı');
      }
    } catch (e) { toast(errorText(e)); }
  }

  function forget(item) {
    const d = state.data;
    const kind = d.kinds[item.kind] ? item.kind : 'other';
    d.kinds[kind].bytes = Math.max(0, d.kinds[kind].bytes - item.size);
    d.kinds[kind].count = Math.max(0, d.kinds[kind].count - 1);
    d.top[kind] = d.top[kind].filter((i) => i.path !== item.path);
    d.trash += item.size;
    persist();
    render();
  }

  function appList() {
    const sizeOf = (a) => (state.sizes && state.sizes[a.packageName] ? state.sizes[a.packageName].total : a.size);
    const apps = [...state.apps].sort((a, b) => sizeOf(b) - sizeOf(a));
    const nodes = [el('h2', { textContent: state.sizes ? 'Uygulamalar (veri ve önbellek dahil)' : 'Uygulamalar (yalnızca APK boyutu)' })];
    if (am && state.usage === false) {
      nodes.push(el('div', { className: 's-note' },
        el('p', { textContent: 'Uygulamaların veri ve önbellek boyutlarını da görmek için "Kullanım erişimi" izni gerekir. Açılan listeden Cihaz Yöneticisi\'ni bulup izni açın.' }),
        button('Kullanım erişimi ver', () => am.requestUsageAccess().catch((e) => toast(errorText(e))), 'btn primary')));
    }
    const list = el('ul', { className: 'list' }, ...apps.slice(0, state.appsShown).map((app) => {
      const info = state.sizes && state.sizes[app.packageName];
      const icon = el('div', { className: 'icon app' }, app.name.charAt(0).toLocaleUpperCase('tr'));
      if (app.icon) {
        const img = el('img', { alt: '', loading: 'lazy' });
        img.onload = () => icon.replaceChildren(img);
        img.src = cap.convertFileSrc(app.icon);
      }
      const detail = info ? `Uygulama ${formatSize(info.app)} · Veri ${formatSize(info.data)} · Önbellek ${formatSize(info.cache)}` : app.packageName;
      const node = el('li', { className: 'row', tabIndex: 0 }, icon,
        el('div', { className: 'info' }, el('b', { textContent: app.name }), el('small', { textContent: detail })),
        el('div', { className: 'meta' }, el('b', { textContent: formatSize(sizeOf(app)) })));
      node.onclick = () => hooks.openApp(app.packageName);
      node.onkeydown = (e) => { if (e.key === 'Enter') hooks.openApp(app.packageName); };
      return node;
    }));
    nodes.push(list);
    if (!apps.length) nodes.push(el('p', { className: 'status', textContent: 'Uygulamalar yükleniyor…' }));
    if (apps.length > state.appsShown) nodes.push(button('Daha fazla göster', () => { state.appsShown += STEP; render(); }, 'btn more'));
    return nodes;
  }

  /* ---------- Çizim ---------- */

  function render() {
    const body = $('s-body');
    if (!body) return;
    const scroll = body.scrollTop;
    const nodes = [];
    if (!fm) {
      nodes.push(el('p', { className: 'status', textContent: 'İstatistikler yalnızca Android uygulaması içinde görünür.' }));
    } else {
      if (state.noAccess) {
        nodes.push(el('p', { className: 'status', textContent: 'Dosyaları tarayabilmek için önce Dosyalar sekmesinden "Tüm dosyalara erişim" iznini verin.' }));
      } else if (state.scanning) {
        nodes.push(el('p', { className: 'scan', textContent: state.data ? 'Güncelleniyor…' : 'Dosyalar taranıyor. İlk seferde birkaç saniye sürebilir.' }));
      }
      if (state.data) {
        nodes.push(storageCard(), ...topFiles());
        if (!state.scanning) {
          nodes.push(el('p', { className: 'stamp', textContent: 'Son tarama: ' + new Date(state.at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) }));
        }
      }
      nodes.push(...appList());
    }
    body.replaceChildren(...nodes);
    body.scrollTop = scroll;
  }

  function init(options) {
    hooks = options;
    render();
  }

  return { init, back: () => false, refresh };
})();
