// Armazenamento do dono: lista, envio (em pedaços de 8 MB) e download dos arquivos guardados no Telegram.
const $ = (s) => document.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k.nodeType ? k : String(k));
  return n;
}

async function api(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch('/api/storage' + url, opts);
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401) location.href = '/';
  if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { status: res.status, data });
  return data;
}

const fmtSize = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toLocaleString('pt-BR', { maximumFractionDigits: i > 1 ? 1 : 0 })} ${u[i]}`;
};
const fmtDate = (s) => new Date(s * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtTime = (s) => {
  if (!isFinite(s) || s <= 0) return '';
  if (s < 60) return `${Math.ceil(s)} s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};
const ext = (n) => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');
function kind(f) {
  const e = ext(f.name);
  const m = f.mime || '';
  if (m.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'bmp'].includes(e)) return 'image';
  if (m.startsWith('video/') || ['mp4', 'mov', 'mkv', 'avi', '3gp', 'webm'].includes(e)) return 'video';
  if (m.startsWith('audio/') || ['mp3', 'm4a', 'ogg', 'opus', 'wav', 'aac'].includes(e)) return 'audio';
  if (e === 'pdf') return 'pdf';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(e)) return 'zip';
  if (['doc', 'docx', 'odt', 'txt', 'rtf'].includes(e)) return 'doc';
  if (['xls', 'xlsx', 'csv', 'ods'].includes(e)) return 'sheet';
  return 'other';
}
const ICON = { image: '🖼️', video: '🎬', audio: '🎵', pdf: '📕', zip: '🗜️', doc: '📄', sheet: '📊', other: '📦' };
const previewable = (f) => ['image', 'video', 'audio', 'pdf'].includes(kind(f)) && !(kind(f) === 'image' && ext(f.name) === 'heic');
const dlUrl = (f, inline) => `/api/storage/files/${f.id}/download${inline ? '?inline=1' : ''}`;

const state = { status: null, files: [], folders: [], cwd: '', q: '', queue: [], running: false, sent: 0, total: 0, errors: [], startedAt: 0, bytesDone: 0 };

// ---------------- topo ----------------
function renderUsage() {
  const s = state.status;
  $('#st-usage').replaceChildren(
    ...(s?.connected
      ? [
          el('span', { class: 'st-pill ok' }, '● Telegram conectado', s.account ? ` · ${s.account}` : ''),
          el('span', { class: 'st-pill' }, el('b', {}, s.files.toLocaleString('pt-BR')), ' arquivos'),
          el('span', { class: 'st-pill' }, el('b', {}, fmtSize(s.bytes)), ' guardados · espaço ilimitado'),
        ]
      : [el('span', { class: 'st-pill' }, 'Telegram não conectado')])
  );
}

async function refresh() {
  state.status = await api('GET', '/status');
  renderUsage();
  if (!state.status.connected) return renderSetup();
  const d = await api('GET', '/list');
  state.files = d.files;
  state.folders = d.folders;
  render();
}

// ---------------- conectar ao Telegram ----------------
function renderSetup() {
  const err = el('p', { class: 'st-err' });
  const f1 = el('form', { class: 'st-form' },
    el('label', {}, 'api_id', el('input', { class: 'input', name: 'apiId', inputmode: 'numeric', required: true, placeholder: 'Ex.: 12345678', autocomplete: 'off' })),
    el('label', {}, 'api_hash', el('input', { class: 'input', name: 'apiHash', required: true, placeholder: '32 letras e números', autocomplete: 'off' })),
    el('label', {}, 'Telefone do Telegram', el('input', { class: 'input', name: 'phone', type: 'tel', required: true, placeholder: '+55 11 99999-8888', autocomplete: 'tel' })),
    err,
    el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Enviar código'));
  f1.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = f1.querySelector('button');
    b.disabled = true;
    err.textContent = '';
    try {
      await api('POST', '/login/start', Object.fromEntries(new FormData(f1)));
      renderCode();
    } catch (x) {
      err.textContent = x.message;
    }
    b.disabled = false;
  });
  $('#st-main').replaceChildren(
    el('section', { class: 'st-setup glass' },
      el('h2', {}, '🗄️ Conectar o Telegram'),
      el('p', { class: 'muted' }, 'Os arquivos ficam guardados num canal privado do seu Telegram: grátis e sem limite de espaço. O site guarda só a lista.'),
      el('ol', { class: 'st-steps' },
        el('li', {}, 'Abra ', el('a', { href: 'https://my.telegram.org/apps', target: '_blank', rel: 'noopener' }, 'my.telegram.org/apps'), ' e entre com seu número.'),
        el('li', {}, 'Crie um app (qualquer nome, ex.: ', el('b', {}, 'Kenfeh'), ').'),
        el('li', {}, 'Copie o ', el('b', {}, 'api_id'), ' e o ', el('b', {}, 'api_hash'), ' para cá.')),
      f1,
      el('p', { class: 'st-note' }, 'Isso é feito uma vez só. Um canal "Armazenamento Kenfeh" é criado na sua conta: não apague as mensagens dele.')));
}

function renderCode(needPassword = false) {
  const err = el('p', { class: 'st-err' });
  const f = el('form', { class: 'st-form' },
    el('label', {}, 'Código que chegou no Telegram', el('input', { class: 'input', name: 'code', inputmode: 'numeric', required: true, autocomplete: 'one-time-code', placeholder: '12345' })),
    needPassword ? el('label', {}, 'Senha da verificação em duas etapas', el('input', { class: 'input', name: 'password', type: 'password', required: true, autocomplete: 'current-password' })) : null,
    err,
    el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Conectar'),
    el('button', { class: 'btn btn-ghost', type: 'button', onclick: renderSetup }, 'Voltar'));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = f.querySelector('button');
    b.disabled = true;
    err.textContent = '';
    try {
      await api('POST', '/login/code', Object.fromEntries(new FormData(f)));
      await refresh();
    } catch (x) {
      if (x.data?.needPassword && !needPassword) return renderCode(true);
      err.textContent = x.message;
      b.disabled = false;
    }
  });
  $('#st-main').replaceChildren(el('section', { class: 'st-setup glass' }, el('h2', {}, '🔐 Código'), el('p', { class: 'muted' }, 'O Telegram mandou um código pro seu app (no chat "Telegram"). Digite aqui.'), f));
  f.querySelector('input').focus();
}

// ---------------- navegador de arquivos ----------------
const go = (p) => {
  state.cwd = p;
  state.q = '';
  render();
  scrollTo({ top: 0 });
};

function render() {
  const { cwd, q } = state;
  const ql = q.trim().toLowerCase();
  const childFolders = state.folders.filter((f) => (cwd ? f.startsWith(cwd + '/') : true) && !f.slice(cwd ? cwd.length + 1 : 0).includes('/') && f !== cwd);
  const files = ql ? state.files.filter((f) => (f.folder + '/' + f.name).toLowerCase().includes(ql)) : state.files.filter((f) => f.folder === cwd);
  const inside = (p) => state.files.filter((f) => f.folder === p || f.folder.startsWith(p + '/'));

  const crumbs = el('div', { class: 'st-crumbs' }, el('button', { onclick: () => go('') }, '🏠 Início'));
  let acc = '';
  for (const part of cwd ? cwd.split('/') : []) {
    acc = acc ? `${acc}/${part}` : part;
    const p = acc;
    crumbs.append(el('i', {}, '›'), el('button', { onclick: () => go(p) }, part));
  }

  const search = el('input', { class: 'input st-search', type: 'search', placeholder: '🔎 Buscar em tudo…', value: q });
  search.addEventListener('input', () => {
    state.q = search.value;
    render();
    const s = document.querySelector('.st-search');
    s.focus();
    s.setSelectionRange(s.value.length, s.value.length);
  });

  const pickFiles = el('input', { type: 'file', multiple: true, class: 'hidden', onchange: (e) => { enqueue([...e.target.files].map((f) => ({ file: f, folder: state.cwd }))); e.target.value = ''; } });
  const pickDir = el('input', { type: 'file', webkitdirectory: true, multiple: true, class: 'hidden', onchange: (e) => { enqueue([...e.target.files].map((f) => ({ file: f, folder: joinPath(state.cwd, dirOf(f.webkitRelativePath)) }))); e.target.value = ''; } });

  const bar = el('div', { class: 'st-bar' }, crumbs,
    el('div', { class: 'st-actions' }, search,
      el('button', { class: 'btn btn-ghost', onclick: newFolder }, '📁 Nova pasta'),
      el('button', { class: 'btn btn-ghost', onclick: () => pickDir.click() }, '📂 Enviar pasta'),
      el('button', { class: 'btn btn-primary', onclick: () => pickFiles.click() }, '⬆️ Enviar arquivos'),
      pickFiles, pickDir));

  const body = [];
  if (!ql && childFolders.length) {
    body.push(el('div', { class: 'st-section' }, 'PASTAS'),
      el('div', { class: 'st-folders' }, childFolders.map((p) => {
        const list = inside(p);
        return el('button', { class: 'st-folder', onclick: () => go(p), oncontextmenu: (e) => { e.preventDefault(); if (!list.length) delFolder(p); } },
          el('span', { class: 'fi' }, '📁'),
          el('div', {}, el('b', {}, p.split('/').pop()), el('small', {}, list.length ? `${list.length} itens · ${fmtSize(list.reduce((a, f) => a + f.size, 0))}` : 'vazia')));
      })));
  }
  if (files.length) {
    body.push(el('div', { class: 'st-section' }, ql ? `RESULTADOS — ${files.length}` : `ARQUIVOS — ${files.length}`),
      el('div', { class: 'st-files' }, files.slice(0, 1500).map(fileRow)));
    if (files.length > 1500) body.push(el('p', { class: 'muted small' }, `Mostrando 1500 de ${files.length}. Use a busca para achar o resto.`));
  }
  if (!body.length) {
    body.push(el('div', { class: 'st-empty' },
      el('div', { class: 'big' }, ql ? '🔎' : '📥'),
      el('b', {}, ql ? 'Nada encontrado.' : cwd ? 'Pasta vazia' : 'Nada guardado ainda'),
      el('p', { class: 'muted small' }, ql ? 'Tente outra palavra.' : 'Arraste arquivos ou pastas para cá, ou use os botões acima.'),
      !ql ? el('p', { class: 'muted small' }, '📱 Arquivos no celular? Abra esta página no próprio celular e toque em "Enviar arquivos". Pelo cabo USB o Windows não entrega o celular pro navegador.') : null,
      !ql && cwd ? el('button', { class: 'btn btn-ghost btn-sm', onclick: () => delFolder(cwd) }, 'Apagar pasta vazia') : null));
  }
  $('#st-main').replaceChildren(bar, ...body);
}

function fileRow(f) {
  const k = kind(f);
  const open = () => (previewable(f) ? preview(f) : download(f));
  return el('div', { class: 'st-file' },
    el('div', { class: 'st-ficon' }, ICON[k]),
    el('div', { class: 'st-fname' }, el('b', { title: f.name, onclick: open }, f.name), state.q ? el('small', {}, '📁 ' + (f.folder || 'Início')) : null),
    el('span', { class: 'st-fsize' }, fmtSize(f.size)),
    el('span', { class: 'st-fdate' }, fmtDate(f.createdAt)),
    el('div', { class: 'st-fact' },
      previewable(f) ? el('button', { class: 'st-ib', title: 'Ver', onclick: () => preview(f) }, '👁️') : null,
      el('button', { class: 'st-ib', title: 'Baixar', onclick: () => download(f) }, '⬇️'),
      el('button', { class: 'st-ib', title: 'Renomear / mover', onclick: () => editFile(f) }, '✏️'),
      el('button', { class: 'st-ib del', title: 'Apagar', onclick: () => delFile(f) }, '🗑️')));
}

function download(f) {
  const a = el('a', { href: dlUrl(f), download: f.name });
  document.body.append(a);
  a.click();
  a.remove();
}

function preview(f) {
  const k = kind(f);
  const src = dlUrl(f, true);
  const media = k === 'image' ? el('img', { src, alt: f.name }) : k === 'video' ? el('video', { src, controls: true, autoplay: true, playsinline: true }) : k === 'audio' ? el('audio', { src, controls: true, autoplay: true }) : el('iframe', { src });
  const modal = $('#st-modal');
  const close = () => { modal.classList.add('hidden'); modal.replaceChildren(); };
  modal.onclick = (e) => e.target === modal && close();
  modal.replaceChildren(el('div', { class: 'st-view' },
    el('div', { class: 'st-view-bar' }, el('b', {}, f.name), el('span', { class: 'st-pill' }, fmtSize(f.size)),
      el('button', { class: 'btn btn-ghost btn-sm', onclick: () => download(f) }, '⬇️ Baixar'),
      el('button', { class: 'btn btn-ghost btn-sm', onclick: close }, '✕ Fechar')),
    media));
  modal.classList.remove('hidden');
}
addEventListener('keydown', (e) => e.key === 'Escape' && $('#st-modal').click());

async function newFolder() {
  const name = prompt('Nome da nova pasta:');
  if (!name?.trim()) return;
  try {
    const { path } = await api('POST', '/folders', { path: joinPath(state.cwd, name) });
    if (!state.folders.includes(path)) state.folders.push(path);
    state.folders.sort();
    go(path);
  } catch (x) {
    alert(x.message);
  }
}

async function delFolder(p) {
  if (!confirm(`Apagar a pasta vazia "${p.split('/').pop()}"?`)) return;
  try {
    await api('DELETE', '/folders', { path: p });
    state.folders = state.folders.filter((f) => f !== p && !f.startsWith(p + '/'));
    go(p.split('/').slice(0, -1).join('/'));
  } catch (x) {
    alert(x.message);
  }
}

async function editFile(f) {
  const name = prompt('Nome do arquivo:', f.name);
  if (name == null) return;
  const folder = prompt('Pasta (use / para subpastas, vazio = Início):', f.folder);
  if (folder == null) return;
  try {
    await api('PATCH', `/files/${f.id}`, { name, folder });
    await refresh();
  } catch (x) {
    alert(x.message);
  }
}

async function delFile(f) {
  if (!confirm(`Apagar "${f.name}" para sempre? Ele sai do Telegram também e não dá para recuperar.`)) return;
  try {
    await api('DELETE', `/files/${f.id}`);
    await refresh();
  } catch (x) {
    alert(x.message);
  }
}

// ---------------- envio ----------------
const dirOf = (p) => String(p || '').split('/').slice(0, -1).join('/');
const joinPath = (a, b) => [a, b].filter(Boolean).join('/');

function enqueue(items) {
  if (!items.length) return;
  state.queue.push(...items);
  state.total += items.length;
  state.totalBytes = (state.totalBytes || 0) + items.reduce((a, i) => a + i.file.size, 0);
  if (!state.running) runQueue();
  renderQueue();
}

function renderQueue(cur, curFrac = 0) {
  const box = $('#st-queue');
  if (!state.running && !state.errors.length && !state.finishedMsg) return box.classList.add('hidden');
  box.classList.remove('hidden');
  const done = state.bytesDone + (cur ? cur.file.size * curFrac : 0);
  const frac = state.totalBytes ? done / state.totalBytes : 1;
  const secs = (Date.now() - state.startedAt) / 1000;
  const speed = secs > 2 ? (done - state.bytesAtStart) / secs : 0;
  const eta = speed ? (state.totalBytes - done) / speed : 0;
  box.replaceChildren(...[
    el('div', { class: 'st-q-head' }, el('span', {}, state.running ? '⬆️' : '✅'), el('b', {}, state.running ? `Guardando ${Math.min(state.sent + 1, state.total)} de ${state.total}` : state.finishedMsg || 'Pronto'),
      !state.running ? el('button', { class: 'st-ib', title: 'Fechar', onclick: () => { state.errors = []; state.finishedMsg = ''; state.total = state.sent = 0; state.totalBytes = state.bytesDone = 0; renderQueue(); } }, '✕') : null),
    el('div', { class: 'st-q-bar' }, el('i', { style: `width:${(frac * 100).toFixed(1)}%` })),
    el('div', { class: 'st-q-info' }, el('span', {}, `${fmtSize(done)} de ${fmtSize(state.totalBytes)}`), el('span', {}, speed ? `${fmtSize(speed)}/s · falta ${fmtTime(eta)}` : '')),
    state.running ? el('div', { class: 'st-q-cur' }, '📱 No celular: deixe esta página aberta na frente até terminar.') : null,
    cur ? el('div', { class: 'st-q-cur' }, `${cur.folder ? cur.folder + '/' : ''}${cur.file.name}`) : null,
    state.errors.length ? el('div', { class: 'st-q-errs' }, state.errors.map((e) => el('div', {}, '⚠️ ' + e))) : null,
  ].filter(Boolean));
}

addEventListener('beforeunload', (e) => {
  if (state.running) {
    e.preventDefault();
    e.returnValue = '';
  }
});

async function sendChunk(uid, i, blob, tries = 0) {
  try {
    const res = await fetch(`/api/storage/upload/${uid}/${i}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { fatal: true });
    throw new Error(data.error || `Erro ${res.status}`);
  } catch (err) {
    if (err.fatal || tries >= 8) throw err;
    await new Promise((r) => setTimeout(r, Math.min(30000, 1500 * 2 ** tries)));
    return sendChunk(uid, i, blob, tries + 1);
  }
}

// vários pedaços ao mesmo tempo: enquanto um sobe do PC, o servidor já repassa outro pro Telegram
async function uploadOne(item) {
  const { file, folder } = item;
  const start = await api('POST', '/upload/start', { name: file.name, folder, size: file.size, mime: file.type });
  if (start.skipped || start.finished) return start.skipped ? 'skipped' : 'ok';
  const { uid, chunkSize } = start;
  const total = Math.max(1, Math.ceil(file.size / chunkSize));
  const startAt = start.startAt || 0;
  state.bytesAtStart += Math.min(file.size, startAt * chunkSize); // o que já estava guardado não conta na velocidade
  let next = startAt;
  let acked = startAt;
  renderQueue(item, acked / total);
  const worker = async () => {
    while (next < total) {
      const i = next++;
      await sendChunk(uid, i, file.slice(i * chunkSize, (i + 1) * chunkSize));
      acked++;
      renderQueue(item, acked / total);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(start.parallel || 1, total - startAt)) }, worker));
  return 'ok';
}

// no celular a tela apagando pausa o envio: segura a tela acesa enquanto envia
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } else if (!on && wakeLock) await wakeLock.release();
  } catch {}
}
document.addEventListener('visibilitychange', () => state.running && document.visibilityState === 'visible' && keepAwake(true));

async function runQueue() {
  state.running = true;
  keepAwake(true);
  state.startedAt = Date.now();
  state.bytesAtStart = state.bytesDone;
  let skipped = 0;
  let lastList = Date.now();
  while (state.queue.length) {
    const item = state.queue.shift();
    renderQueue(item, 0);
    try {
      if ((await uploadOne(item)) === 'skipped') skipped++;
    } catch (err) {
      state.errors.push(`${item.file.name}: ${err.message}`);
    }
    state.sent++;
    state.bytesDone += item.file.size;
    // atualiza a lista de vez em quando (não a cada arquivo, pra não pesar)
    if (Date.now() - lastList > 8000 || !state.queue.length) {
      lastList = Date.now();
      refresh().catch(() => {});
    }
  }
  state.running = false;
  keepAwake(false);
  const ok = state.sent - skipped - state.errors.length;
  state.finishedMsg = `${ok} guardado(s)${skipped ? `, ${skipped} já existia(m)` : ''}${state.errors.length ? `, ${state.errors.length} com erro` : ''}`;
  renderQueue();
}

// ---------------- arrastar e soltar (arquivos e pastas) ----------------
let dragDepth = 0;
const dropBox = $('#st-drop');
const canDrop = () => state.status?.connected;
addEventListener('dragenter', (e) => { if (!canDrop() || !e.dataTransfer?.types.includes('Files')) return; dragDepth++; dropBox.classList.remove('hidden'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; dropBox.classList.add('hidden'); } });
addEventListener('dragover', (e) => canDrop() && e.preventDefault());
addEventListener('drop', async (e) => {
  if (!canDrop()) return;
  e.preventDefault();
  dragDepth = 0;
  dropBox.classList.add('hidden');
  const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const out = [];
  const readAll = (reader) => new Promise((res, rej) => {
    const all = [];
    const next = () => reader.readEntries((batch) => (batch.length ? (all.push(...batch), next()) : res(all)), rej);
    next();
  });
  async function walk(entry, base) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, folder: base });
    } else if (entry.isDirectory) {
      for (const child of await readAll(entry.createReader())) await walk(child, joinPath(base, entry.name));
    }
  }
  if (entries.length) for (const en of entries) await walk(en, state.cwd);
  else for (const file of e.dataTransfer.files) out.push({ file, folder: state.cwd });
  enqueue(out);
});

refresh().catch((err) => {
  $('#st-main').replaceChildren(el('p', { class: 'st-err st-loading' }, err.message));
});
