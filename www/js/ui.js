window.UI = (() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // Dosya ve uygulama adları güvenilmez metindir: her zaman textContent ile yazılır
  function el(tag, props, ...children) {
    const node = Object.assign(document.createElement(tag), props || {});
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }
  const button = (label, onclick, className = 'btn small') =>
    el('button', { type: 'button', textContent: label, className, onclick });

  const collator = new Intl.Collator('tr', { sensitivity: 'base', numeric: true });
  const errorText = (e) => (e && e.message) || 'Bilinmeyen hata';

  function formatSize(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
    return (i ? bytes.toFixed(1).replace('.', ',') : bytes) + ' ' + units[i];
  }

  let toastTimer;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
  }

  let dialogDone = null;
  function closeDialog(value = null) {
    $('dialog').hidden = true;
    const done = dialogDone;
    dialogDone = null;
    if (done) done(value);
  }
  // choices: [[etiket, değer, sınıf]]; input verilirse onay düğmesi yazılan metni döndürür
  function dialog(text, choices, input) {
    closeDialog();
    $('dialogText').textContent = text;
    const field = $('dialogInput');
    field.hidden = input === undefined;
    field.value = input || '';
    $('dialogActions').replaceChildren(...choices.map(([label, value, className]) =>
      button(label, () => closeDialog(value === 'input' ? field.value.trim() : value), 'btn ' + (className || ''))));
    $('dialog').hidden = false;
    if (input !== undefined) {
      field.focus();
      const dot = field.value.lastIndexOf('.');
      field.setSelectionRange(0, dot > 0 ? dot : field.value.length);
    }
    return new Promise((resolve) => { dialogDone = resolve; });
  }
  const confirmBox = (text, yes, className = 'primary', no = 'Vazgeç') =>
    dialog(text, [[no, null], [yes, true, className]]);
  const promptBox = (text, value, yes) => dialog(text, [['Vazgeç', null], [yes, 'input', 'primary']], value);
  const dialogOpen = () => !$('dialog').hidden;

  return { el, button, collator, errorText, formatSize, toast, dialog, closeDialog, dialogOpen, confirmBox, promptBox };
})();
