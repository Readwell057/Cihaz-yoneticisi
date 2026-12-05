(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const views = { files: window.FilesView, apps: window.AppsView };
  let current = 'files';

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* kota dolu */ } }
  };

  function show(name, refresh = true) {
    current = name;
    store.set('cy.view', name);
    Object.keys(views).forEach((key) => { $(key).hidden = key !== name; });
    $('nav').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    $('btnSelect').hidden = name !== 'apps';
    views.files.setActive(name === 'files');
    if (name === 'apps') {
      $('title').textContent = 'Uygulamalar';
      $('btnBack').hidden = true;
    }
    // Diğer sekmede yapılan kurulum, silme veya yedekleme burada görünsün
    if (refresh) views[name].refresh();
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
  $('btnRefresh').onclick = () => views[current].refresh();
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
  views.files.init();
  const start = store.get('cy.view') === 'apps' ? 'apps' : 'files';
  show(start, start === 'apps');

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') views[current].refresh();
  });
})();
