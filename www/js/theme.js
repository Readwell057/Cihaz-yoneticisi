window.Theme = (() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { el } = window.UI;
  const plugins = (window.Capacitor && window.Capacitor.Plugins) || {};
  const KEY = 'cy.look';

  const GROUPS = [
    ['mode', 'Görünüm', [['system', 'Sistem'], ['light', 'Açık'], ['dark', 'Koyu'], ['black', 'Siyah']]],
    ['tint', 'Arka plan tonu', [['neutral', 'Grafit'], ['blue', 'Lacivert'], ['green', 'Orman'], ['purple', 'Mor'], ['warm', 'Sıcak']]],
    ['text', 'Yazı boyutu', [[0.9, 'Küçük'], [1, 'Normal'], [1.15, 'Büyük']]],
    ['round', 'Köşeler', [[0.25, 'Keskin'], [1, 'Yumuşak'], [1.7, 'Yuvarlak']]],
    ['density', 'Liste sıklığı', [['compact', 'Sıkı'], ['normal', 'Rahat']]]
  ];
  const ACCENTS = [['Kobalt', '#3d6df2'], ['Zümrüt', '#10b981'], ['Turkuaz', '#06b6d4'], ['Mor', '#8b5cf6'],
    ['Pembe', '#ec4899'], ['Kırmızı', '#ef4444'], ['Turuncu', '#f97316'], ['Sarı', '#eab308']];
  const TINTS = { neutral: [222, 13], blue: [222, 32], green: [160, 20], purple: [265, 24], warm: [28, 16] };
  const LEVELS = { dark: [6, 10.5, 15, 19], black: [0, 6, 10.5, 15], light: [95.5, 100, 92.5, 88] };
  const DEFAULTS = { mode: 'dark', tint: 'neutral', accent: '#3d6df2', text: 1, round: 1, density: 'normal' };

  const media = window.matchMedia('(prefers-color-scheme: light)');
  let look = { ...DEFAULTS };

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved) look = { ...DEFAULTS, ...saved };
      else if (localStorage.getItem('cy.theme') === 'light') look.mode = 'light';
    } catch { /* varsayılan kullanılır */ }
  }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(look)); } catch { /* kota dolu */ } };

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(c * 255).toString(16).padStart(2, '0');
    };
    return '#' + f(0) + f(8) + f(4);
  }
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  function luminance(hex) {
    const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }
  const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');

  // Seçilen rengin yazı olarak her temada okunabilmesini sağlar
  function readable(color, surface, towards) {
    let result = color;
    for (let t = 0.1; contrast(result, surface) < 3.2 && t <= 1; t += 0.1) result = mix(color, towards, t);
    return result;
  }

  function apply() {
    const mode = look.mode === 'system' ? (media.matches ? 'light' : 'dark') : look.mode;
    const dark = mode !== 'light';
    const [hue, saturation] = TINTS[look.tint] || TINTS.neutral;
    const [bg, surface, surface2, border] = LEVELS[mode].map((l) => hslToHex(hue, l === 0 ? 0 : saturation, l));
    const accent = readable(look.accent, dark ? surface2 : bg, dark ? '#ffffff' : '#000000');
    const onAccent = contrast(accent, '#ffffff') >= contrast(accent, '#0b0d0f') ? '#ffffff' : '#0b0d0f';

    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.density = look.density;
    Object.entries({ '--bg': bg, '--surface': surface, '--surface-2': surface2, '--border': border,
      '--accent': accent, '--on-accent': onAccent, '--round': look.round,
      '--accent-soft': `rgba(${rgb(accent).join(',')},${dark ? 0.18 : 0.12})` })
      .forEach(([name, value]) => root.style.setProperty(name, value));
    if (plugins.FileManager) plugins.FileManager.setTheme({ dark, color: bg, textScale: look.text }).catch(() => {});
  }

  function change(key, value) {
    look[key] = value;
    save();
    apply();
    renderPanel();
  }

  function renderPanel() {
    const choice = (label, selected, onclick) => {
      const b = el('button', { type: 'button', className: 'btn small', textContent: label, onclick });
      b.setAttribute('aria-pressed', String(selected));
      return b;
    };
    const swatches = ACCENTS.map(([name, color]) => {
      const b = el('button', { type: 'button', className: 'swatch', title: name, onclick: () => change('accent', color) });
      b.setAttribute('aria-label', name);
      b.setAttribute('aria-pressed', String(look.accent === color));
      b.style.background = color;
      return b;
    });
    const hue = el('input', { type: 'range', id: 'hue', min: 0, max: 359, step: 1 });
    hue.setAttribute('aria-label', 'Özel vurgu rengi');
    const stored = Number(look.hue);
    hue.value = Number.isFinite(stored) ? stored : 160;
    // Kaydırırken panel yeniden çizilmez, yalnızca renk güncellenir
    hue.oninput = () => {
      look.hue = Number(hue.value);
      look.accent = hslToHex(look.hue, 75, 52);
      save();
      apply();
      swatches.forEach((s) => s.setAttribute('aria-pressed', 'false'));
    };

    const groups = GROUPS.map(([key, title, options]) => el('div', null,
      el('h3', { textContent: title }),
      el('div', { className: 'choices' }, ...options.map(([value, label]) =>
        choice(label, look[key] === value, () => change(key, value))))));
    groups.splice(2, 0, el('div', null, el('h3', { textContent: 'Vurgu rengi' }),
      el('div', { className: 'choices' }, ...swatches), hue));

    const body = $('themeBody');
    const scroll = body.scrollTop;
    body.replaceChildren(...groups);
    body.scrollTop = scroll;
  }

  const isOpen = () => !$('themePanel').hidden;
  const close = () => { $('themePanel').hidden = true; };

  function init() {
    load();
    apply();
    media.addEventListener('change', () => { if (look.mode === 'system') apply(); });
    $('btnTheme').onclick = () => { renderPanel(); $('themePanel').hidden = false; };
    $('themeClose').onclick = close;
    $('themeReset').onclick = () => { look = { ...DEFAULTS }; save(); apply(); renderPanel(); };
    $('themePanel').onclick = (e) => { if (e.target === $('themePanel')) close(); };
  }

  return { init, isOpen, close };
})();
