(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const views = { files: window.FilesView, apps: window.AppsView, stats: window.StatsView };
  const TITLES = { apps: 'Uygulamalar', stats: 'İstatistik' };
  let current = 'files';
  let appsStale = true;
  let pending;

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* kota dolu */ } }
  };

  function refreshNow(name, force) {
    if (name === 'apps') appsStale = false;
    views[name].refresh(force);
  }

  function show(name, refresh = true) {
    current = name;
    store.set('cy.view', name);
    Object.keys(views).forEach((key) => { $(key).hidden = key !== name; });
    $('nav').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    $('btnSelect').hidden = name !== 'apps';
    views.files.setActive(name === 'files');
    if (TITLES[name]) {
      $('title').textContent = TITLES[name];
      $('btnBack').hidden = true;
    }
    // Önce sekme ekrana gelir; tazeleme geçiş bittikten sonra ve yalnızca gerekirse yapılır
    clearTimeout(pending);
    if (refresh && (name !== 'apps' || appsStale)) pending = setTimeout(() => refreshNow(name), 200);
  }

  // Android geri tuşu: pencere → açık sekmenin içi → Dosyalar sekmesi → uygulamadan çık
  window.__handleBack = () => {
    if (window.Theme.isOpen()) { window.Theme.close(); return true; }
    if (window.UI.dialogOpen()) { window.UI.closeDialog(); return true; }
    if (views[current].back()) return true;
    if (current !== 'files') { show('files'); return true; }
    return false;
  };

  window.Theme.init();
  $('btnRefresh').onclick = () => refreshNow(current, true);
  $('btnBack').onclick = () => views.files.goUp();
  $('nav').onclick = (e) => {
    const tab = e.target.closest('button');
    if (tab && tab.dataset.view !== current) show(tab.dataset.view);
  };

  views.apps.init({
    showBackups: () => {
      show('files', false);
      views.files.openBackups();
    }
  });
  views.stats.init({
    open: (view) => { show('files', false); views.files.open(view); },
    openApp: (pkg) => { show('apps', false); views.apps.open(pkg); }
  });
  views.files.init();
  const start = store.get('cy.view') === 'apps' ? 'apps' : 'files';
  show(start, start === 'apps');
  // Uygulama listesi arka planda hazırlanır, ilk geçiş beklemez
  if (start === 'files') setTimeout(() => { if (appsStale) refreshNow('apps'); }, 900);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    appsStale = true;
    refreshNow(current);
  });
})();
