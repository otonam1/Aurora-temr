const { invoke, Channel } = window.__TAURI__.core;
const win = window.__TAURI__.window.getCurrentWindow();
const clip = window.__TAURI__.clipboardManager;
const $ = s => document.querySelector(s);

// фон (RGB), текст, два акцента, чёрный
const THEMES = [
  ['13 16 32', '#e4e7ff', '#7cf5d0', '#a78bfa', '#2a2f4d'], // Сияние
  ['32 18 30', '#ffe9ef', '#ffb86b', '#ff7eb6', '#4a2c44'], // Закат
  ['8 28 34', '#dff7f4', '#5eead4', '#60a5fa', '#1d434d'],  // Глубина
];
let theme = Number(localStorage.getItem('theme')) || 0;
let fontSize = Number(localStorage.getItem('size')) || 15;
const tabs = new Map();
let active, nextId = 1;

function colors() {
  const [, fg, a, b, black] = THEMES[theme];
  return { background: '#00000000', foreground: fg, cursor: a, selectionBackground: b + '55',
    black, red: '#ff7a90', green: '#8ee6a8', yellow: '#ffd580', blue: '#82aaff', magenta: b, cyan: a, white: fg,
    brightBlack: '#7a809f', brightRed: '#ff9aab', brightGreen: '#adf2c2', brightYellow: '#ffe3a8',
    brightBlue: '#a8c4ff', brightMagenta: '#d0bcff', brightCyan: '#b0fbe6', brightWhite: '#ffffff' };
}

function applyLook() {
  const [bg, fg, a, b] = THEMES[theme];
  Object.entries({ '--bg': bg, '--fg': fg, '--a': a, '--b': b })
    .forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
  tabs.forEach(t => { t.term.options.theme = colors(); t.term.options.fontSize = fontSize; });
  tabs.get(active)?.fit.fit();
  localStorage.setItem('theme', theme);
  localStorage.setItem('size', fontSize);
}

function select(id) {
  active = id;
  tabs.forEach((t, k) => { t.el.classList.toggle('on', k === id); t.pane.classList.toggle('on', k === id); });
  const t = tabs.get(id);
  t.fit.fit();
  t.term.focus();
}

function closeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  invoke('kill', { id });
  t.term.dispose(); t.el.remove(); t.pane.remove();
  tabs.delete(id);
  if (!tabs.size) win.close();
  else if (id === active) select([...tabs.keys()].pop());
}

async function newTab() {
  const id = nextId++;
  const el = document.createElement('div');
  el.className = 'tab';
  el.innerHTML = '<span>PowerShell</span><button title="Закрыть вкладку">×</button>';
  el.onclick = () => tabs.has(id) && select(id);
  el.querySelector('button').onclick = e => { e.stopPropagation(); closeTab(id); };
  const pane = document.createElement('div');
  pane.className = 'pane';
  $('#tabs').append(el);
  $('main').append(pane);

  const term = new Terminal({ allowTransparency: true, cursorBlink: true, cursorStyle: 'bar', cursorWidth: 2,
    fontFamily: '"Cascadia Code","Cascadia Mono",Consolas,monospace', fontSize, lineHeight: 1.2,
    scrollback: 5000, theme: colors(), windowsPty: { backend: 'conpty' } });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(pane);
  tabs.set(id, { term, fit, el, pane });
  term.attachCustomKeyEventHandler(e => keys(e, term));
  term.onData(data => invoke('write', { id, data }));
  term.onResize(({ cols, rows }) => invoke('resize', { id, cols, rows }));
  term.onTitleChange(title => el.querySelector('span').textContent = title.split('\\').pop());
  select(id);

  const onOutput = new Channel();
  onOutput.onmessage = d => d.length ? term.write(new Uint8Array(d)) : closeTab(id);
  try {
    await invoke('spawn', { id, cols: term.cols, rows: term.rows, onOutput });
  } catch (err) {
    term.write('Не удалось запустить PowerShell: ' + err);
  }
}

// Возвращает false, если сочетание обработал сам терминал
function keys(e, term) {
  if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
  let action;
  const c = e.code;
  if (c === 'KeyC' && term.hasSelection()) action = () => { clip.writeText(term.getSelection()); term.clearSelection(); };
  else if (c === 'KeyV') action = async () => term.paste(await clip.readText());
  else if (e.shiftKey && c === 'KeyT') action = newTab;
  else if (e.shiftKey && c === 'KeyW') action = () => closeTab(active);
  else if (e.shiftKey && c === 'KeyP') action = () => { theme = (theme + 1) % THEMES.length; applyLook(); };
  else if (c === 'Tab') action = () => {
    const ids = [...tabs.keys()];
    select(ids[(ids.indexOf(active) + (e.shiftKey ? ids.length - 1 : 1)) % ids.length]);
  };
  else if (c === 'Equal' || c === 'Minus') action = () => {
    fontSize = Math.min(32, Math.max(10, fontSize + (c === 'Equal' ? 1 : -1))); applyLook();
  };
  else return true;
  e.preventDefault();
  action();
  return false;
}

$('#new').onclick = newTab;
$('#theme').onclick = () => { theme = (theme + 1) % THEMES.length; applyLook(); tabs.get(active).term.focus(); };
$('#min').onclick = () => win.minimize();
$('#max').onclick = () => win.toggleMaximize();
$('#close').onclick = () => win.close();
new ResizeObserver(() => tabs.get(active)?.fit.fit()).observe($('main'));
applyLook();
document.fonts.ready.then(newTab);
