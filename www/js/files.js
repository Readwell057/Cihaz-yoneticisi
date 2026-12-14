window.FilesView = (() => {
  'use strict';

  const SHARED = new Set(['title', 'btnBack', 'btnRefresh', 'dialog', 'editor', 'editorTitle', 'editorText',
    'btnEditorSave', 'btnEditorClose', 'progress', 'progressText', 'btnCancelOp']);
  const $ = (id) => document.getElementById(SHARED.has(id) ? id : 'f-' + id);
  const { el, button, toast, errorText, collator, formatSize, dialog, confirmBox, promptBox } = window.UI;
  const cap = window.Capacitor;
  const fm = cap && cap.Plugins && cap.Plugins.FileManager;

  const CATEGORIES = [['image', 'Resimler'], ['video', 'Videolar'], ['audio', 'Müzik'],
    ['document', 'Belgeler'], ['archive', 'Arşivler'], ['apk', 'APK']];
  const TEXT_EXT = /\.(txt|md|json|xml|csv|log|ini|conf|cfg|yml|yaml|js|css|html|htm|java|kt|py|sh|gradle|properties|srt)$/i;

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* kota dolu */ } }
  };

  const state = {
    roots: [], downloads: '',
    view: null,            // {type:'folder', path} | {type:'category', kind, title} | {type:'recent'} | {type:'trash'}
    items: [], results: null, truncated: false,
    recentFilter: 'all', recentFolders: null,
    selected: new Set(),
    clipboard: null,       // {paths, move}
    sort: store.get('dy.sort', 'name-asc'),
    hidden: store.get('dy.hidden', false),
    grid: store.get('dy.grid', false),
    favorites: store.get('dy.favorites', []),
    busy: false
  };
  let loadToken = 0;
  let searchTimer;

  /* ---------- Önbellek: önce eldeki gösterilir, arka planda tazelenir ---------- */

  const PAGE = 150;
  let shown = PAGE;
  const listCache = new Map();
  const thumbCache = new Map(Object.entries(store.get('cy.thumbs', {})));
  let thumbSaveTimer;

  const cacheKey = (view) => view.type + ':' + (view.path || view.kind || '');

  function cacheGet(view) {
    const key = cacheKey(view);
    if (listCache.has(key)) return listCache.get(key);
    if (view.type === 'recent') return store.get('cy.list.recent', null);
    return view.type === 'category' ? store.get('cy.list.' + view.kind, null) : null;
  }

  function cachePut(view, result) {
    listCache.set(cacheKey(view), result);
    // Kategoriler uygulama kapanıp açılınca da anında görünsün
    if (view.type === 'recent') {
      store.set('cy.list.recent', { items: result.items.slice(0, 1000), truncated: false });
    } else if (view.type === 'category') {
      store.set('cy.list.' + view.kind, { items: result.items.slice(0, 1000), truncated: result.truncated || result.items.length > 1000 });
    }
  }

  function cacheClear() {
    listCache.clear();
    CATEGORIES.forEach(([kind]) => store.set('cy.list.' + kind, null));
    store.set('cy.list.recent', null);
    state.recentFolders = null;
  }

  const thumbKey = (item) => `${item.path}|${item.modified}|${item.size}`;

  function saveThumbs() {
    clearTimeout(thumbSaveTimer);
    thumbSaveTimer = setTimeout(() => {
      while (thumbCache.size > 3000) thumbCache.delete(thumbCache.keys().next().value);
      store.set('cy.thumbs', Object.fromEntries(thumbCache));
    }, 800);
  }

  async function prefetch() {
    try {
      cachePut({ type: 'recent' }, await fm.recent());
      renderHome();
    } catch { return; }
    for (const kind of ['image', 'video']) {
      try { cachePut({ type: 'category', kind }, await fm.category({ type: kind })); } catch { return; }
    }
  }

  const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);
  const formatDate = (ms) => ms > 0
    ? new Date(ms).toLocaleString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '-';
  let active = true;

  /* Değişiklik yapan işlemler: ilerleme penceresi, hata bildirimi, yenileme */
  async function operate(action, success) {
    if (state.busy) return;
    state.busy = true;
    $('progressText').textContent = 'İşlem sürüyor…';
    const timer = setTimeout(() => { $('progress').hidden = false; }, 250);
    try {
      await action();
      if (success) toast(success);
    } catch (e) {
      toast(errorText(e));
    } finally {
      clearTimeout(timer);
      $('progress').hidden = true;
      state.busy = false;
      state.selected.clear();
      cacheClear();
      await reload();
      loadRoots();
    }
  }

  /* ---------- Konumlar ---------- */

  async function loadRoots() {
    try {
      const result = await fm.getRoots();
      state.roots = result.roots;
      state.downloads = result.downloads;
      renderHome();
    } catch (e) { toast(errorText(e)); }
  }

  const isCurrent = (view) => JSON.stringify(view) === JSON.stringify(state.view);

  function place(title, subtitle, view, icon, kind) {
    const node = el('button', { type: 'button', className: 'place link', onclick: () => go(view) },
      el('span', { className: 'badge-icon k-' + kind }, window.Icons.get(icon)),
      el('span', { className: 'text' }, el('b', { textContent: title }), subtitle && el('small', { textContent: subtitle })),
      window.Icons.get('chevron'));
    node.classList.toggle('active', isCurrent(view));
    return node;
  }

  /* Depolama kartı: önce boş alan okunur */
  function storageCard(root) {
    const view = { type: 'folder', path: root.path };
    const used = root.total - root.free;
    const percent = root.total ? Math.round((used / root.total) * 100) : 0;
    const fill = el('i');
    fill.style.width = percent + '%';
    const node = el('button', { type: 'button', className: 'place storage', onclick: () => go(view) },
      el('span', { className: 'storage-name' }, el('b', { textContent: root.name }), window.Icons.get('chevron')),
      el('span', { className: 'storage-free' }, el('strong', { textContent: formatSize(root.free) }), ' boş'),
      el('span', { className: 'meter' }, fill),
      el('small', { textContent: `${formatSize(root.total)} alanın %${percent} kadarı dolu` }));
    node.classList.toggle('active', isCurrent(view));
    return node;
  }

  const relTime = (ms) => {
    const diff = Date.now() - ms;
    if (diff < 60000) return 'az önce';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' dk önce';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' sa önce';
    if (diff < 172800000) return 'Dün';
    if (diff < 30 * 86400000) return Math.floor(diff / 86400000) + ' gün önce';
    return formatDate(ms);
  };

  function recentPreview(item) {
    const icon = el('span', { className: 'badge-icon k-' + item.kind }, window.Icons.get(item.kind));
    const key = thumbKey(item);
    const ready = thumbCache.get(key);
    if (['image', 'video', 'apk'].includes(item.kind)) {
      if (ready) showThumb(icon, ready, key);
      else {
        fm.thumbnail({ path: item.path }).then((r) => {
          if (r && r.thumb) { thumbCache.set(key, r.thumb); saveThumbs(); showThumb(icon, r.thumb, key); }
        }).catch(() => {});
      }
    }
    return el('button', { type: 'button', className: 'place link', onclick: () => openItem(item) }, icon,
      el('span', { className: 'text' }, el('b', { textContent: item.name }),
        el('small', { textContent: (item.dir ? '' : formatSize(item.size) + ' · ') + relTime(item.modified) })),
      window.Icons.get('chevron'));
  }

  function openItem(item) {
    if (item.dir) go({ type: 'folder', path: item.path });
    else if (TEXT_EXT.test(item.name)) openEditor(item);
    else openExternal(item.path);
  }

  const group = (...children) => el('div', { className: 'group' }, ...children);

  function renderHome() {
    const home = $('home');
    const scroll = home.scrollTop;
    const nodes = state.roots.map(storageCard);

    nodes.push(el('div', { className: 'cats' }, ...CATEGORIES.map(([kind, title]) => {
      const view = { type: 'category', kind, title };
      const tile = el('button', { type: 'button', className: 'place', onclick: () => go(view) },
        el('span', { className: 'badge-icon k-' + kind }, window.Icons.get(kind)), title);
      tile.classList.toggle('active', isCurrent(view));
      return tile;
    })));

    const latest = (cacheGet({ type: 'recent' }) || { items: [] }).items.slice(0, 4);
    const recentView = { type: 'recent', title: 'Son dosyalar' };
    nodes.push(el('h2', { className: 'more', onclick: () => go(recentView) }, 'Son dosyalar', el('span', { textContent: 'Tümünü gör' })), group(
      ...latest.map(recentPreview),
      place('Tümünü gör', 'Yeni eklenen ve değişen öğeler', recentView, 'clock', 'other')));

    if (state.downloads) {
      nodes.push(el('h2', { textContent: 'Hızlı erişim' }), group(
        place('İndirilenler', '', { type: 'folder', path: state.downloads }, 'download', 'folder'),
        place('APK yedekleri', '', { type: 'folder', path: state.downloads + '/AppManager_Backups' }, 'apk', 'apk')));
    }
    if (state.favorites.length) {
      nodes.push(el('h2', { textContent: 'Sık kullanılanlar' }), group(...state.favorites.map((path) =>
        place(baseName(path), path, { type: 'folder', path }, 'star', 'archive'))));
    }
    nodes.push(group(place('Çöp kutusu', 'Silinenleri geri yükleyin', { type: 'trash' }, 'trash', 'other')));
    home.replaceChildren(...nodes);
    home.scrollTop = scroll;
  }

  /* Klasör değişiminde kısa bir giriş hareketi */
  function animateList() {
    const list = $('list');
    list.classList.remove('enter');
    void list.offsetWidth;
    list.classList.add('enter');
  }

  /* ---------- Gezinme ---------- */

  async function go(view) {
    if (view.type === 'recent') state.recentFilter = 'all';
    state.view = view;
    state.selected.clear();
    state.results = null;
    state.items = [];
    clearTimeout(searchTimer);
    $('search').value = '';
    $('list').replaceChildren();
    $('main').classList.add('browsing');
    renderHome();
    shown = PAGE;
    $('list').scrollTop = 0;
    animateList();
    await reload();
  }

  function goHome() {
    loadToken++;
    state.view = null;
    state.items = [];
    state.results = null;
    state.selected.clear();
    $('main').classList.remove('browsing');
    renderHome();
    render();
  }

  const rootFor = (path) => state.roots.find((r) => path === r.path || path.startsWith(r.path + '/'));

  function goUp() {
    if (state.selected.size) { state.selected.clear(); render(); return true; }
    const view = state.view;
    if (!view) return false;
    if (view.type === 'folder') {
      const root = rootFor(view.path);
      if (root && view.path !== root.path) {
        go({ type: 'folder', path: view.path.slice(0, view.path.lastIndexOf('/')) });
        return true;
      }
    }
    goHome();
    return true;
  }

  async function reload() {
    const view = state.view;
    if (!view) { render(); return; }
    const token = ++loadToken;
    const searching = () => view.type === 'folder' && $('search').value.trim();
    const cached = cacheGet(view);
    if (cached && !searching() && state.items !== cached.items) {
      state.items = cached.items;
      state.truncated = cached.truncated;
      render();
    } else if (!state.items.length) {
      render();
      setStatus('Yükleniyor…');
    }
    try {
      let result;
      if (view.type === 'folder') result = await fm.list({ path: view.path });
      else if (view.type === 'category') result = await fm.category({ type: view.kind });
      else if (view.type === 'recent') { result = await fm.recent(); state.recentFolders = null; }
      else result = await fm.listTrash();
      if (token !== loadToken) return;
      const unchanged = cached && !searching() && JSON.stringify(cached.items) === JSON.stringify(result.items);
      cachePut(view, result);
      state.items = result.items;
      state.truncated = result.truncated;
      if (searching()) { await runSearch($('search').value.trim()); return; }
      pruneSelection();
      if (!unchanged) render();
    } catch (e) {
      if (token !== loadToken) return;
      state.items = [];
      render();
      setStatus(errorText(e));
    }
  }

  function pruneSelection() {
    const paths = new Set((state.results || state.items).map((i) => i.path));
    state.selected.forEach((p) => { if (!paths.has(p)) state.selected.delete(p); });
  }

  async function runSearch(query) {
    const token = ++loadToken;
    setStatus('Aranıyor…');
    try {
      const result = await fm.search({ path: state.view.path, query });
      if (token !== loadToken) return;
      state.results = result.items;
      state.truncated = result.truncated;
      pruneSelection();
      render();
    } catch (e) { if (token === loadToken) toast(errorText(e)); }
  }

  function onSearch() {
    clearTimeout(searchTimer);
    shown = PAGE;
    const query = $('search').value.trim();
    if (state.view.type !== 'folder') { render(); return; }
    if (!query) { state.results = null; reload(); return; }
    searchTimer = setTimeout(() => runSearch(query), 350);
  }

  /* ---------- Liste ---------- */

  function setStatus(text) {
    $('status').textContent = text;
    $('status').hidden = !text;
  }

  function visibleItems() {
    if (!state.view) return [];
    // Kategorilerde isim sıralaması seçiliyken en yeni dosyalar üstte gösterilir
    const isRecent = state.view.type === 'recent';
    const sort = (state.view.type === 'category' || isRecent) && state.sort === 'name-asc' ? 'modified-desc' : state.sort;
    const [key, direction] = sort.split('-');
    const sign = direction === 'asc' ? 1 : -1;
    let items = state.results || state.items;
    if (isRecent) {
      if (state.recentFilter === 'folder') items = state.recentFolders || [];
      else if (state.recentFilter !== 'all') items = items.filter((i) => i.kind === state.recentFilter);
    }
    if (state.view.type === 'folder' && !state.results && !state.hidden) items = items.filter((i) => !i.name.startsWith('.'));
    if (state.view.type !== 'folder') {
      const q = $('search').value.trim().toLocaleLowerCase('tr');
      if (q) items = items.filter((i) => i.name.toLocaleLowerCase('tr').includes(q));
    }
    return [...items].sort((a, b) => (isRecent ? 0 : b.dir - a.dir)
      || (key === 'name' ? collator.compare(a.name, b.name) : a[key] - b[key]) * sign
      || collator.compare(a.name, b.name));
  }

  function showThumb(box, file, key) {
    const img = el('img', { alt: '', decoding: 'async' });
    img.onload = () => box.replaceChildren(img);
    // Sistem önbelleği temizlediyse yeniden üretilir
    img.onerror = () => {
      if (box.dataset.retried || !thumbCache.delete(key)) return;
      box.dataset.retried = '1';
      saveThumbs();
      thumbQueue.observe(box);
    };
    img.src = cap.convertFileSrc(file);
    if (thumbCache.has(key)) box.replaceChildren(img);
  }

  const thumbQueue = new IntersectionObserver((entries) => {
    entries.forEach(async (entry) => {
      if (!entry.isIntersecting) return;
      const box = entry.target;
      thumbQueue.unobserve(box);
      try {
        const { thumb } = await fm.thumbnail({ path: box.dataset.thumb });
        thumbCache.set(box.dataset.key, thumb);
        saveThumbs();
        showThumb(box, thumb, box.dataset.key);
      } catch { /* simge olarak kalır */ }
    });
  }, { rootMargin: '300px' });

  function renderRow(item) {
    const selected = state.selected.has(item.path);
    const icon = el('div', { className: 'icon k-' + item.kind }, window.Icons.get(selected ? 'check' : item.kind));
    if (!selected && ['image', 'video', 'apk'].includes(item.kind)) {
      icon.dataset.thumb = item.path;
      icon.dataset.key = thumbKey(item);
      const ready = thumbCache.get(icon.dataset.key);
      if (ready) showThumb(icon, ready, icon.dataset.key);
      else thumbQueue.observe(icon);
    }
    let detail = item.dir
      ? (item.children < 0 ? 'Erişilemiyor' : `${item.children} öğe`)
      : formatSize(item.size);
    detail += ' · ' + formatDate(item.modified);
    const where = item.origin || (state.results || state.view.type === 'category' || state.view.type === 'recent' ? item.path : '');
    const row = el('li', { className: 'row' + (selected ? ' selected' : ''), tabIndex: 0 }, icon,
      el('div', { className: 'info' },
        el('b', { textContent: item.name }),
        el('small', { textContent: detail }),
        where && el('small', { textContent: where })));
    row.dataset.path = item.path;
    return row;
  }

  function renderCrumbs() {
    const view = state.view;
    const crumbs = $('crumbs');
    if (!view) { crumbs.replaceChildren(); return; }
    if (view.type !== 'folder') {
      crumbs.replaceChildren(button(view.type === 'trash' ? 'Çöp kutusu' : view.type === 'recent' ? 'Son dosyalar' : view.title, () => {}, ''));
      return;
    }
    const root = rootFor(view.path);
    let path = root ? root.path : '';
    const nodes = root ? [button(root.name, () => go({ type: 'folder', path: root.path }), '')] : [];
    view.path.slice(path.length).split('/').filter(Boolean).forEach((part) => {
      path += '/' + part;
      const target = path;
      nodes.push(button('› ' + part, () => go({ type: 'folder', path: target }), ''));
    });
    crumbs.replaceChildren(...nodes);
    crumbs.scrollLeft = crumbs.scrollWidth;
  }

  function updateHeader() {
    if (!active) return;
    const view = state.view;
    const root = view && view.type === 'folder' ? rootFor(view.path) : null;
    $('title').textContent = !view ? 'Dosyalar'
      : view.type === 'folder' ? (root && root.path === view.path ? root.name : baseName(view.path))
        : view.type === 'trash' ? 'Çöp kutusu' : view.type === 'recent' ? 'Son dosyalar' : view.title;
    $('btnBack').hidden = !view;
  }

  function render() {
    const view = state.view;
    const isFolder = !!view && view.type === 'folder';
    const items = visibleItems();
    const list = $('list');
    const scroll = list.scrollTop;
    thumbQueue.disconnect();
    list.classList.toggle('grid', state.grid);
    list.replaceChildren(...items.slice(0, shown).map(renderRow));
    list.scrollTop = scroll;

    updateHeader();
    $('tools').hidden = !view;
    $('btnNew').hidden = !isFolder;
    $('btnHidden').hidden = !isFolder;
    const isRecent = !!view && view.type === 'recent';
    $('sort').options[0].textContent = view && (view.type === 'category' || isRecent) ? 'Varsayılan (en yeni)' : 'İsim (A-Z)';
    renderChips(isRecent);
    $('btnHidden').setAttribute('aria-pressed', String(state.hidden));
    $('btnView').replaceChildren(window.Icons.get(state.grid ? 'list' : 'grid'), state.grid ? 'Liste' : 'Izgara');
    $('search').placeholder = isFolder ? 'Bu klasörde ve altında ara' : 'Listede ara';
    renderCrumbs();

    if (!view) setStatus('Listeden bir konum seçin.');
    else if (!items.length) setStatus($('search').value ? 'Eşleşen öğe yok.' : view.type === 'trash' ? 'Çöp kutusu boş.' : 'Burada dosya yok.');
    else setStatus(state.truncated ? `${items.length} sonuç gösteriliyor; liste kısaltıldı.` : '');
    renderBars();
  }

  /* Uzun listeler parça parça çizilir */
  function appendMore() {
    const list = $('list');
    if (!state.view || list.scrollTop + list.clientHeight < list.scrollHeight - 600) return;
    const items = visibleItems();
    if (shown >= items.length) return;
    list.append(...items.slice(shown, shown + PAGE).map(renderRow));
    shown += PAGE;
  }

  const RECENT_FILTERS = [['all', 'Tümü'], ['image', 'Resimler'], ['video', 'Videolar'], ['audio', 'Müzik'],
    ['document', 'Belgeler'], ['archive', 'Arşivler'], ['apk', 'APK'], ['folder', 'Klasörler']];

  function renderChips(on) {
    const box = $('chips');
    box.hidden = !on;
    if (!on) return;
    box.replaceChildren(...RECENT_FILTERS.map(([key, title]) => {
      const b = button(title, () => setRecentFilter(key), 'btn small');
      b.setAttribute('aria-pressed', String(state.recentFilter === key));
      return b;
    }));
  }

  async function setRecentFilter(key) {
    state.recentFilter = key;
    shown = PAGE;
    $('list').scrollTop = 0;
    render();
    if (key === 'folder' && !state.recentFolders) {
      setStatus('Klasörler taranıyor…');
      try {
        const result = await fm.recentFolders();
        if (state.view && state.view.type === 'recent') { state.recentFolders = result.items; render(); }
      } catch (e) { toast(errorText(e)); }
    }
  }

  function renderBars() {
    const count = state.selected.size;
    const view = state.view;
    $('pasteBar').hidden = !state.clipboard || count > 0 || !view || view.type !== 'folder';
    if (state.clipboard) {
      $('pasteText').textContent = `${state.clipboard.paths.length} öğe ${state.clipboard.move ? 'taşınacak' : 'kopyalanacak'}`;
    }
    const bar = $('selectionBar');
    bar.hidden = count === 0;
    if (!count) return;
    const paths = [...state.selected];
    const items = (state.results || state.items).filter((i) => state.selected.has(i.path));
    const one = count === 1 ? items[0] : null;
    const nodes = [el('span', { textContent: `${count} seçili` }),
      button('Tümü', () => { visibleItems().forEach((i) => state.selected.add(i.path)); render(); })];

    if (view.type === 'trash') {
      nodes.push(button('Geri yükle', () => operate(() => fm.restore({ paths }), 'Geri yüklendi')),
        button('Kalıcı sil', async () => {
          if (await confirmBox(`${count} öğe kalıcı olarak silinecek. Bu işlem geri alınamaz.`, 'Kalıcı sil', 'danger')) {
            operate(() => fm.deleteForever({ paths }), 'Silindi');
          }
        }, 'btn small danger'));
    } else {
      const clip = (move) => {
        state.clipboard = { paths, move };
        state.selected.clear();
        render();
        toast('Hedef klasöre gidip "Buraya yapıştır"a dokunun');
      };
      if (one && view.type !== 'folder') {
        nodes.push(button('Klasörde göster', () => {
          const parent = one.path.slice(0, one.path.lastIndexOf('/'));
          state.selected.clear();
          go({ type: 'folder', path: parent });
        }));
      }
      nodes.push(button('Kopyala', () => clip(false)), button('Taşı', () => clip(true)),
        button('Sil', async () => {
          if (await confirmBox(`${count} öğe çöp kutusuna taşınsın mı?`, 'Çöpe taşı', 'danger')) {
            operate(() => fm.trash({ paths }), 'Çöp kutusuna taşındı');
          }
        }, 'btn small danger'));
      if (!items.some((i) => i.dir)) nodes.push(button('Paylaş', () => fm.share({ paths }).catch((e) => toast(errorText(e)))));
      nodes.push(button('ZIP', async () => {
        const name = await promptBox('Arşiv adı', (one ? one.name.replace(/\.[^.]+$/, '') : 'Arsiv') + '.zip', 'Sıkıştır');
        if (name) operate(() => fm.zip({ paths, name }), 'Arşiv oluşturuldu');
      }));
      if (one) {
        nodes.push(button('Ad değiştir', async () => {
          const name = await promptBox('Yeni ad', one.name, 'Kaydet');
          if (name && name !== one.name) operate(() => fm.rename({ path: one.path, name }));
        }), button('Bilgi', () => showDetails(one)));
        if (one.dir) {
          const fav = state.favorites.includes(one.path);
          nodes.push(button(fav ? '★ Çıkar' : '☆ Favori', () => {
            state.favorites = fav ? state.favorites.filter((p) => p !== one.path) : [...state.favorites, one.path];
            store.set('dy.favorites', state.favorites);
            state.selected.clear();
            renderHome();
            render();
          }));
        } else {
          nodes.push(button('Birlikte aç', () => openExternal(one.path)));
        }
      }
    }
    nodes.push(button('Vazgeç', () => { state.selected.clear(); render(); }));
    bar.replaceChildren(...nodes);
  }

  async function showDetails(item) {
    try {
      const d = await fm.details({ path: item.path });
      await dialog([d.name, '', 'Konum: ' + d.path, 'Boyut: ' + formatSize(d.totalSize),
        d.dir ? `İçerik: ${d.files} dosya, ${d.folders} klasör` : '', 'Değiştirilme: ' + formatDate(d.modified)]
        .filter((line, i) => line || i === 1).join('\n'), [['Kapat', null, 'primary']]);
    } catch (e) { toast(errorText(e)); }
  }

  /* ---------- Açma ve metin düzenleyici ---------- */

  const openExternal = (path) => fm.open({ path }).catch((e) => toast(errorText(e)));

  let editing = null;
  async function openEditor(item) {
    try {
      const { text } = await fm.readText({ path: item.path });
      $('editorTitle').textContent = item.name;
      $('editorText').value = text;
      // textarea satır sonlarını \n yapar; kaydederken özgün biçim korunur
      editing = { path: item.path, original: $('editorText').value, crlf: text.includes('\r\n') };
      $('editor').hidden = false;
    } catch (e) {
      toast(errorText(e));
    }
  }
  async function saveEditor() {
    const value = $('editorText').value;
    try {
      await fm.writeText({ path: editing.path, text: editing.crlf ? value.replace(/\n/g, '\r\n') : value });
      editing.original = value;
      toast('Kaydedildi');
      reload();
    } catch (e) { toast(errorText(e)); }
  }
  async function closeEditor() {
    if ($('editorText').value !== editing.original
      && !(await confirmBox('Kaydedilmemiş değişiklikler silinsin mi?', 'Sil ve kapat', 'danger'))) return;
    $('editor').hidden = true;
    editing = null;
  }

  async function activate(item) {
    if (state.selected.size) { toggle(item.path); return; }
    if (state.view.type === 'trash') { toggle(item.path); return; }
    if (item.dir) { go({ type: 'folder', path: item.path }); return; }
    if (/\.zip$/i.test(item.name)) {
      const choice = await dialog(item.name, [['Vazgeç', null], ['Birlikte aç', 'open'], ['Buraya çıkar', 'unzip', 'primary']]);
      if (choice === 'open') openExternal(item.path);
      if (choice === 'unzip') operate(() => fm.unzip({ path: item.path }), 'Arşiv çıkarıldı');
    } else if (TEXT_EXT.test(item.name)) {
      openEditor(item);
    } else {
      openExternal(item.path);
    }
  }

  function toggle(path) {
    if (!state.selected.delete(path)) state.selected.add(path);
    render();
  }

  function setupGestures() {
    const list = $('list');
    let timer, x = 0, y = 0, long = false;
    const cancel = () => clearTimeout(timer);
    list.addEventListener('pointerdown', (e) => {
      const row = e.target.closest('.row');
      long = false;
      cancel();
      if (!row || e.button !== 0) return;
      x = e.clientX; y = e.clientY;
      timer = setTimeout(() => {
        long = true;
        if (navigator.vibrate) navigator.vibrate(20);
        toggle(row.dataset.path);
      }, 450);
    });
    list.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => list.addEventListener(t, cancel));
    list.addEventListener('scroll', cancel, { passive: true });
    list.addEventListener('contextmenu', (e) => e.preventDefault());
    const use = (e) => {
      const row = e.target.closest('.row');
      if (!row) return;
      const item = (state.results || state.items).find((i) => i.path === row.dataset.path);
      if (item) activate(item);
    };
    list.addEventListener('click', (e) => { if (long) { long = false; return; } use(e); });
    list.addEventListener('keydown', (e) => { if (e.key === 'Enter') use(e); });
  }

  /* ---------- Başlangıç ve dış arayüz ---------- */

  function back() {
    if (!$('progress').hidden) return true;
    if (!$('editor').hidden) { closeEditor(); return true; }
    return goUp();
  }

  let ready = false;
  async function checkAccess() {
    const { granted } = await fm.hasAccess();
    $('permission').hidden = granted;
    $('main').hidden = !granted;
    if (!granted) { ready = false; return false; }
    if (!ready) {
      ready = true;
      await loadRoots();
      render();
      prefetch();
    } else if (!state.busy) {
      loadRoots();
      if (state.view) reload();
    }
    return true;
  }

  const refresh = () => (fm ? checkAccess() : Promise.resolve()).catch((e) => toast(errorText(e)));

  async function openView(view) {
    try {
      if (await checkAccess()) await go(view);
    } catch (e) { toast(errorText(e)); }
  }

  function setActive(on) {
    active = on;
    if (on) updateHeader();
  }

  async function openBackups() {
    try {
      if (await checkAccess()) await go({ type: 'folder', path: state.downloads + '/AppManager_Backups' });
    } catch (e) { toast(errorText(e)); }
  }

  function init() {
    $('tools').hidden = true;
    if (!fm) {
      setStatus('Dosyalar yalnızca Android uygulaması içinde okunabilir.');
      return;
    }

    $('sort').value = state.sort;
    $('list').addEventListener('scroll', appendMore, { passive: true });
    $('sort').onchange = () => { shown = PAGE; state.sort = $('sort').value; store.set('dy.sort', state.sort); render(); };
    $('btnHidden').onclick = () => { state.hidden = !state.hidden; store.set('dy.hidden', state.hidden); render(); };
    $('btnView').onclick = () => { state.grid = !state.grid; store.set('dy.grid', state.grid); render(); };
    $('search').oninput = onSearch;
    $('btnGrant').onclick = async () => {
      try { await fm.requestAccess(); await checkAccess(); } catch (e) { toast(errorText(e)); }
    };
    $('btnNew').onclick = async () => {
      const path = state.view.path;
      const type = await dialog('Ne oluşturulsun?', [['Vazgeç', null], ['Metin dosyası', 'file'], ['Klasör', 'folder', 'primary']]);
      if (!type) return;
      const name = await promptBox('Ad', type === 'folder' ? 'Yeni klasör' : 'Yeni dosya.txt', 'Oluştur');
      if (name) operate(() => fm.create({ path, name, folder: type === 'folder' }), 'Oluşturuldu');
    };
    $('btnPaste').onclick = () => {
      const { paths, move } = state.clipboard;
      const dest = state.view.path;
      operate(async () => {
        await fm.transfer({ paths, dest, move });
        state.clipboard = null;
      }, move ? 'Taşındı' : 'Kopyalandı');
    };
    $('btnPasteCancel').onclick = () => { state.clipboard = null; renderBars(); };
    $('btnCancelOp').onclick = () => { $('progressText').textContent = 'İptal ediliyor…'; fm.cancel(); };
    $('btnEditorSave').onclick = saveEditor;
    $('btnEditorClose').onclick = closeEditor;
    setupGestures();

    if (fm.addListener) {
      fm.addListener('progress', (p) => { $('progressText').textContent = `${p.count}. dosya işleniyor:\n${p.name}`; });
    }
    refresh();
  }

  return { init, back, refresh, setActive, goUp, openBackups, open: openView };
})();
