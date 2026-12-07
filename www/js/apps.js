window.AppsView = (() => {
  'use strict';

  const CACHE_KEY = 'am.apps.v1';
  const THEME_KEY = 'am.theme';
  const LONG_PRESS_MS = 450;
  const ICON_BATCH = 24;
  const PERMISSION_PREFIX = 'android.permission.';

  const CRITICAL = [
    ['Kamera', ['CAMERA']],
    ['Mikrofon', ['RECORD_AUDIO']],
    ['Konum', ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_BACKGROUND_LOCATION']],
    ['Rehber', ['READ_CONTACTS', 'WRITE_CONTACTS', 'GET_ACCOUNTS']],
    ['Depolama', ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'MANAGE_EXTERNAL_STORAGE',
      'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_AUDIO', 'READ_MEDIA_VISUAL_USER_SELECTED',
      'ACCESS_MEDIA_LOCATION']],
    ['SMS', ['SEND_SMS', 'RECEIVE_SMS', 'READ_SMS', 'RECEIVE_MMS', 'RECEIVE_WAP_PUSH']]
  ];

  const SHARED = new Set(['btnSelect', 'btnRefresh']);
  const $ = (id) => document.getElementById(SHARED.has(id) ? id : 'a-' + id);
  const { el, toast, errorText, collator, formatSize, confirmBox } = window.UI;
  const cap = window.Capacitor;
  const native = cap && cap.Plugins && cap.Plugins.AppManager;

  const state = {
    apps: [], filter: 'all', query: '', sort: 'name-asc',
    selecting: false, selected: new Set(), current: null,
    busy: false, loading: false, reload: false
  };
  let detailRequest = 0;

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* kota dolu */ } }
  };

  const normalize = (s) => s.replace(/[İIı]/g, 'i').toLowerCase();
  const formatDate = (ms) => ms > 0
    ? new Date(ms).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' })
    : '-';
  const ask = (message, yes = 'Devam et') => confirmBox(message, yes);
  let showBackups = () => {};

  const findApp = (pkg) => state.apps.find((a) => a.packageName === pkg);
  const canUninstall = (app) => !app.isSelf && (!app.system || app.updatedSystem);

  /* ---------- İkonlar ---------- */

  function iconElement(app) {
    const box = el('div', { className: 'icon' });
    box.dataset.icon = app.packageName;
    fillIcon(box, app);
    return box;
  }

  function fillIcon(box, app) {
    const letter = (app.name || '?').charAt(0).toLocaleUpperCase('tr');
    if (!app.icon) { box.textContent = letter; return; }
    const img = el('img', { alt: '', loading: 'lazy', decoding: 'async' });
    img.onerror = () => { box.textContent = letter; };
    img.src = cap.convertFileSrc(app.icon);
    box.replaceChildren(img);
  }

  async function loadMissingIcons() {
    const missing = visibleApps().concat(state.apps).filter((a) => !a.icon).map((a) => a.packageName);
    const queue = [...new Set(missing)];
    for (let i = 0; i < queue.length; i += ICON_BATCH) {
      try {
        const { icons } = await native.getIcons({ packages: queue.slice(i, i + ICON_BATCH) });
        for (const [pkg, path] of Object.entries(icons)) {
          const app = findApp(pkg);
          if (!app) continue;
          app.icon = path;
          document.querySelectorAll(`[data-icon="${CSS.escape(pkg)}"]`).forEach((box) => fillIcon(box, app));
        }
      } catch (e) {
        console.warn('İkonlar alınamadı', e);
        return;
      }
    }
    saveCache();
  }

  /* ---------- Veri ---------- */

  const saveCache = () => store.set(CACHE_KEY, JSON.stringify(state.apps));

  function loadCache() {
    try {
      const cached = JSON.parse(store.get(CACHE_KEY));
      if (Array.isArray(cached)) state.apps = cached;
    } catch { /* bozuk önbellek yok sayılır */ }
  }

  async function refresh() {
    if (state.loading) { state.reload = true; return; }
    state.loading = true;
    $('btnRefresh').disabled = true;
    try {
      const { apps } = await native.getApps();
      // Değişiklik yoksa liste yeniden çizilmez
      const signature = (list) => JSON.stringify(list.map(({ icon, ...rest }) => rest));
      const unchanged = state.apps.length > 0 && signature(apps) === signature(state.apps)
        && apps.every((a) => a.icon === '' || a.icon === (findApp(a.packageName) || {}).icon);
      if (unchanged) {
        if (state.current) showDetail(state.current, false);
        loadMissingIcons();
        return;
      }
      state.apps = apps;
      for (const pkg of [...state.selected]) if (!findApp(pkg)) state.selected.delete(pkg);
      saveCache();
      renderSummary();
      renderList();
      if (state.current) {
        if (findApp(state.current)) showDetail(state.current, false);
        else closeDetail();
      }
      loadMissingIcons();
    } catch (e) {
      toast('Liste alınamadı: ' + errorText(e));
      if (!state.apps.length) $('status').textContent = 'Uygulama listesi alınamadı. Yenile düğmesine dokunun.';
    } finally {
      state.loading = false;
      $('btnRefresh').disabled = false;
      if (state.reload) { state.reload = false; refresh(); }
    }
  }

  /* ---------- Liste ---------- */

  function visibleApps() {
    const query = normalize(state.query.trim());
    const [key, direction] = state.sort.split('-');
    const sign = direction === 'asc' ? 1 : -1;
    const field = { size: 'size', install: 'firstInstall', update: 'lastUpdate' }[key];

    return state.apps
      .filter((a) => state.filter === 'all'
        || (state.filter === 'user' && !a.system)
        || (state.filter === 'system' && a.system)
        || (state.filter === 'disabled' && !a.enabled))
      .filter((a) => !query || normalize(a.name).includes(query) || normalize(a.packageName).includes(query))
      .sort((a, b) => (field ? (a[field] - b[field]) * sign : collator.compare(a.name, b.name) * sign)
        || collator.compare(a.name, b.name));
  }

  function renderSummary() {
    const system = state.apps.filter((a) => a.system).length;
    $('sumTotal').textContent = state.apps.length;
    $('sumUser').textContent = state.apps.length - system;
    $('sumSystem').textContent = system;
    $('sumSize').textContent = formatSize(state.apps.reduce((sum, a) => sum + a.size, 0));
  }

  function rowSubtitle(app) {
    if (state.sort.startsWith('install')) return 'Kurulum: ' + formatDate(app.firstInstall);
    if (state.sort.startsWith('update')) return 'Güncelleme: ' + formatDate(app.lastUpdate);
    return app.packageName;
  }

  function renderRow(app) {
    const selected = state.selected.has(app.packageName);
    const locked = state.selecting && !canUninstall(app);
    const row = el('li', { className: 'row', tabIndex: 0 },
      state.selecting && el('span', { className: 'check' }, selected && window.Icons.get('check')),
      iconElement(app),
      el('div', { className: 'info' },
        el('b', { textContent: app.name }),
        el('small', { textContent: rowSubtitle(app) }),
        el('small', { textContent: `Sürüm ${app.versionName} (${app.versionCode})` })),
      el('div', { className: 'meta' },
        el('div', { textContent: formatSize(app.size) }),
        !app.enabled ? el('span', { className: 'tag', textContent: 'Devre dışı' })
          : app.system && el('span', { className: 'tag', textContent: 'Sistem' })));
    row.dataset.pkg = app.packageName;
    row.classList.toggle('selected', selected);
    row.classList.toggle('locked', locked);
    row.classList.toggle('current', !state.selecting && state.current === app.packageName);
    return row;
  }

  /* Uzun liste parça parça çizilir: sekme geçişi beklemez */
  const PAGE = 60;
  let shown = PAGE;

  function appendMore() {
    const list = $('list');
    if (list.scrollTop + list.clientHeight < list.scrollHeight - 600) return;
    const apps = visibleApps();
    if (shown >= apps.length) return;
    list.append(...apps.slice(shown, shown + PAGE).map(renderRow));
    shown += PAGE;
  }

  function renderList() {
    const apps = visibleApps();
    const list = $('list');
    const scroll = list.scrollTop;
    list.replaceChildren(...apps.slice(0, shown).map(renderRow));
    list.scrollTop = scroll;
    $('status').hidden = apps.length > 0;
    if (!apps.length) {
      $('status').textContent = state.query ? 'Aramayla eşleşen uygulama yok.' : 'Bu filtrede uygulama yok.';
    }
    renderSelectionBar();
  }

  function renderSelectionBar() {
    $('selectionBar').hidden = !state.selecting;
    $('btnSelect').setAttribute('aria-pressed', String(state.selecting));
    $('selCount').textContent = `${state.selected.size} seçili`;
    $('btnSelUninstall').disabled = state.selected.size === 0 || state.busy;
  }

  function setSelecting(on) {
    state.selecting = on;
    if (!on) state.selected.clear();
    renderList();
  }

  function toggleSelected(pkg) {
    const app = findApp(pkg);
    if (!app) return;
    if (!canUninstall(app)) {
      toast(app.isSelf ? 'Bu uygulama kendisini toplu kaldıramaz.' : 'Sistem uygulaması kaldırılamaz.');
      return;
    }
    if (!state.selected.delete(pkg)) state.selected.add(pkg);
    renderList();
  }

  function activateRow(pkg) {
    if (state.selecting) toggleSelected(pkg);
    else showDetail(pkg, true);
  }

  /* Uzun basma ile çoklu seçim */
  function setupListGestures() {
    const list = $('list');
    let timer = null, startX = 0, startY = 0, longPressed = false;
    const cancel = () => { clearTimeout(timer); timer = null; };

    list.addEventListener('pointerdown', (e) => {
      const row = e.target.closest('.row');
      longPressed = false;
      cancel();
      if (!row || e.button !== 0) return;
      startX = e.clientX;
      startY = e.clientY;
      timer = setTimeout(() => {
        longPressed = true;
        if (navigator.vibrate) navigator.vibrate(20);
        state.selecting = true;
        toggleSelected(row.dataset.pkg);
        renderList();
      }, LONG_PRESS_MS);
    });
    list.addEventListener('pointermove', (e) => {
      if (timer && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancel();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => list.addEventListener(type, cancel));
    list.addEventListener('scroll', cancel, { passive: true });
    list.addEventListener('contextmenu', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const row = e.target.closest('.row');
      if (longPressed) { longPressed = false; return; }
      if (row) activateRow(row.dataset.pkg);
    });
    list.addEventListener('keydown', (e) => {
      const row = e.target.closest('.row');
      if (row && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        activateRow(row.dataset.pkg);
      }
    });
  }

  /* ---------- Detay paneli ---------- */

  function closeDetail() {
    state.current = null;
    detailRequest++;
    $('detail').classList.remove('open');
    $('detail').replaceChildren(el('p', { className: 'empty', textContent: 'Detayları görmek için listeden bir uygulama seçin.' }));
    document.querySelectorAll('#apps .row.current').forEach((r) => r.classList.remove('current'));
  }

  async function showDetail(pkg, resetScroll) {
    const request = ++detailRequest;
    state.current = pkg;
    document.querySelectorAll('#apps .row').forEach((r) => r.classList.toggle('current', r.dataset.pkg === pkg));
    $('detail').classList.add('open');
    try {
      const details = await native.getDetails({ packageName: pkg });
      if (request !== detailRequest) return;
      const cached = findApp(pkg);
      if (!details.icon && cached) details.icon = cached.icon;
      renderDetail(details);
      if (resetScroll) $('detail').scrollTop = 0;
    } catch (e) {
      if (request !== detailRequest) return;
      toast('Detay alınamadı: ' + errorText(e));
      closeDetail();
    }
  }

  function actionButton(label, handler, options = {}) {
    const button = el('button', { type: 'button', className: 'btn ' + (options.className || ''), textContent: label });
    button.disabled = !!options.disabled;
    button.onclick = async () => {
      button.disabled = true;
      try { await handler(); }
      catch (e) { toast(errorText(e)); }
      finally { button.disabled = false; }
    };
    return button;
  }

  function infoCard(title, rows) {
    const list = el('dl');
    rows.forEach(([key, value]) => list.append(el('dt', { textContent: key }), el('dd', { textContent: value })));
    return el('section', { className: 'card' }, el('h3', { textContent: title }), list);
  }

  function categoryOf(name) {
    if (!name.startsWith(PERMISSION_PREFIX)) return null;
    const short = name.slice(PERMISSION_PREFIX.length);
    const match = CRITICAL.find(([, names]) => names.includes(short));
    return match ? match[0] : null;
  }

  function permissionCard(permissions) {
    const items = permissions
      .map((p) => ({ ...p, category: categoryOf(p.name) }))
      .sort((a, b) => (b.category ? 1 : 0) - (a.category ? 1 : 0) || collator.compare(a.label, b.label));
    const categories = [...new Set(items.map((p) => p.category).filter(Boolean))];

    const card = el('section', { className: 'card' },
      el('h3', { textContent: `İzin Denetleyici (${items.length})` }));
    if (categories.length) {
      card.append(el('div', { className: 'badges' },
        ...categories.map((c) => el('span', { className: 'badge', textContent: '⚠ ' + c }))));
    } else {
      card.append(el('p', { className: 'note', textContent: 'Kamera, mikrofon, konum, rehber, depolama veya SMS izni istemiyor.' }));
    }
    items.forEach((p) => card.append(el('div', { className: 'perm' },
      el('div', null,
        p.category && el('span', { className: 'badge', textContent: p.category }),
        el('span', { textContent: ' ' + p.label }),
        el('small', { textContent: p.name })),
      el('span', { className: 'state' + (p.granted ? ' on' : ''), textContent: p.granted ? 'Verildi' : 'Verilmedi' }))));
    return card;
  }

  function renderDetail(app) {
    const packageName = app.packageName;
    const back = el('button', { type: 'button', className: 'btn small back', textContent: '← Listeye dön', onclick: closeDetail });
    const copy = el('button', { type: 'button', className: 'pkg', textContent: packageName + '  ⧉' });
    copy.onclick = async () => {
      try {
        await native.copyText({ text: packageName });
        toast('Paket adı kopyalandı');
      } catch (e) { toast(errorText(e)); }
    };

    const actions = el('div', { className: 'actions' },
      actionButton('Uygulamayı Aç', () => native.openApp({ packageName }),
        { className: 'primary', disabled: !app.launchable || !app.enabled }),
      actionButton('APK Yedekle', async () => {
        toast('Yedekleniyor…');
        const r = await native.exportApk({ packageName });
        const message = `Kaydedildi: ${r.location}/${r.fileName}` + (r.split ? ' (parçalı uygulama)' : '');
        if (await confirmBox(message, 'Dosyalarda göster', 'primary', 'Kapat')) showBackups();
      }),
      actionButton('APK Paylaş', () => native.shareApk({ packageName })),
      actionButton('Sistem Ayarları', () => native.openAppSettings({ packageName })),
      actionButton(app.updatedSystem ? 'Güncellemeleri Kaldır' : 'Kaldır', () => uninstallOne(packageName),
        { className: 'danger wide', disabled: app.system && !app.updatedSystem }));

    $('detail').replaceChildren(
      back,
      el('div', { className: 'hero' },
        iconElement(app),
        el('div', null, el('h2', { textContent: app.name }), copy)),
      actions,
      app.splitCount > 0 && el('p', { className: 'note', textContent: `Bu uygulama ${app.splitCount + 1} APK parçasından oluşuyor. Yedek ve paylaşım .apks arşivi olarak hazırlanır; kurmak için bir "split APK" yükleyici gerekir.` }) || '',
      infoCard('Sürüm', [
        ['Sürüm adı', app.versionName],
        ['Sürüm kodu', String(app.versionCode)],
        ['Hedef SDK', String(app.targetSdk)],
        ['Minimum SDK', String(app.minSdk)],
        ['Tür', app.system ? 'Sistem' : 'Kullanıcı'],
        ['Durum', app.enabled ? 'Etkin' : 'Devre dışı'],
        ['Yükleyen', app.installer || 'Bilinmiyor']
      ]),
      infoCard('Depolama ve tarih', [
        ['APK boyutu', formatSize(app.size)],
        ['İlk kurulum', formatDate(app.firstInstall)],
        ['Son güncelleme', formatDate(app.lastUpdate)]
      ]),
      permissionCard(app.permissions));
  }

  /* ---------- Kaldırma ---------- */

  async function uninstallOne(packageName) {
    state.busy = true;
    try {
      const { removed } = await native.uninstall({ packageName });
      if (removed) toast('Kaldırma tamamlandı');
    } finally {
      state.busy = false;
      await refresh();
    }
  }

  async function uninstallSelected() {
    const queue = [...state.selected].map(findApp).filter(Boolean);
    if (!queue.length) return;
    const total = formatSize(queue.reduce((s, a) => s + a.size, 0));
    const ok = await ask(`${queue.length} uygulama (${total}) sırayla kaldırılacak. Her biri için Android onay isteyecek.`, 'Başlat');
    if (!ok) return;

    state.busy = true;
    renderSelectionBar();
    let removedCount = 0;
    for (let i = 0; i < queue.length; i++) {
      const app = queue[i];
      let removed = false;
      try {
        ({ removed } = await native.uninstall({ packageName: app.packageName }));
      } catch (e) {
        toast(`${app.name}: ${errorText(e)}`);
      }
      if (removed) removedCount++;
      else if (i < queue.length - 1
        && !(await ask(`"${app.name}" kaldırılmadı. Kalan ${queue.length - i - 1} uygulamayla devam edilsin mi?`))) break;
    }
    state.busy = false;
    setSelecting(false);
    toast(`${removedCount} / ${queue.length} uygulama kaldırıldı`);
    await refresh();
  }

  /* ---------- Başlangıç ve dış arayüz ---------- */

  function back() {
    if (state.current && window.matchMedia('(max-width: 767px)').matches) { closeDetail(); return true; }
    if (state.selecting) { setSelecting(false); return true; }
    if (state.current) { closeDetail(); return true; }
    return false;
  }

  function init(options) {
    showBackups = options.showBackups;
    if (!native) {
      $('status').textContent = 'Yüklü uygulamalar yalnızca Android uygulaması içinde okunabilir.';
      return;
    }

    $('search').addEventListener('input', (e) => {
      state.query = e.target.value;
      shown = PAGE;
      $('list').scrollTop = 0;
      renderList();
    });
    $('sort').onchange = (e) => {
      state.sort = e.target.value;
      shown = PAGE;
      renderList();
      $('list').scrollTop = 0;
    };
    $('tabs').onclick = (e) => {
      const tab = e.target.closest('button');
      if (!tab) return;
      state.filter = tab.dataset.filter;
      shown = PAGE;
      $('tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === tab));
      renderList();
      $('list').scrollTop = 0;
    };
    $('btnSelect').onclick = () => setSelecting(!state.selecting);
    $('btnSelCancel').onclick = () => setSelecting(false);
    $('btnSelAll').onclick = () => {
      visibleApps().filter(canUninstall).forEach((a) => state.selected.add(a.packageName));
      renderList();
    };
    $('btnSelUninstall').onclick = uninstallSelected;
    setupListGestures();
    $('list').addEventListener('scroll', appendMore, { passive: true });

    loadCache();
    if (state.apps.length) { renderSummary(); renderList(); }
  }

  return { init, back, open: (pkg) => showDetail(pkg, true), refresh: () => { if (native && !state.busy) refresh(); } };
})();
