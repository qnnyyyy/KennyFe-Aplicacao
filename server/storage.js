// Armazenamento (só o dono do site): os arquivos ficam num canal privado do Telegram,
// o banco do Kenfeh guarda só a lista (nome, pasta, tamanho e onde está no Telegram).
// Nada passa pelo disco da VM: os pedaços vêm do navegador e vão direto pro Telegram, e na volta o mesmo.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { db, DATA_DIR } = require('./db');
const auth = require('./auth');
const stats = require('./stats');

db.exec(`
  CREATE TABLE IF NOT EXISTS storage_files (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    folder     TEXT NOT NULL DEFAULT '',
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
    parts      TEXT NOT NULL,              -- JSON [{ msg, size }] (arquivo > ~1,9 GB vira várias mensagens)
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS idx_storage_folder ON storage_files(folder);
  CREATE TABLE IF NOT EXISTS storage_folders (
    path TEXT PRIMARY KEY
  );
  -- envio grande que caiu no meio: partes de ~2 GB que já estão no Telegram (para continuar de onde parou)
  CREATE TABLE IF NOT EXISTS storage_partial (
    key        TEXT PRIMARY KEY,
    done       TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
`);

const CONF_PATH = path.join(DATA_DIR, 'telegram.json');
const PART = 512 * 1024; // pedaço do Telegram
const CHUNK = 16 * PART; // pedaço que o navegador manda (8 MB)
const SEG_CHUNKS = Number(process.env.STORAGE_SEG_CHUNKS) || 237; // 237 x 8 MB ≈ 1,98 GB por mensagem (limite do Telegram é 2 GB)
const SEG = SEG_CHUNKS * CHUNK;
const SMALL = 10 * 1024 * 1024;

const readConf = () => {
  try {
    return JSON.parse(fs.readFileSync(CONF_PATH, 'utf8'));
  } catch {
    return {};
  }
};
const writeConf = (c) => fs.writeFileSync(CONF_PATH, JSON.stringify(c), { mode: 0o600 });

let tg = null; // { client, Api, bigInt }
let pendingLogin = null;

function lib() {
  const { TelegramClient, Api } = require('telegram');
  const { StringSession } = require('telegram/sessions');
  const { generateRandomLong } = require('telegram/Helpers');
  const bigInt = require('big-integer');
  return { TelegramClient, Api, StringSession, generateRandomLong, bigInt };
}

async function makeClient(conf) {
  const L = lib();
  const client = new L.TelegramClient(new L.StringSession(conf.session || ''), Number(conf.apiId), conf.apiHash, {
    connectionRetries: 10,
    autoReconnect: true,
    floodSleepThreshold: 300,
  });
  client.setLogLevel('error');
  await client.connect();
  return client;
}

async function getTg() {
  if (tg) return tg;
  const conf = readConf();
  if (!conf.session || !conf.channelId) throw Object.assign(new Error('O Telegram ainda não está conectado.'), { status: 409 });
  const client = await makeClient(conf);
  const L = lib();
  tg = { client, ...L, peer: new L.Api.InputPeerChannel({ channelId: L.bigInt(conf.channelId), accessHash: L.bigInt(conf.accessHash) }) };
  return tg;
}

// ---------- pastas ----------
const cleanName = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 200);
const cleanFolder = (s) =>
  String(s || '')
    .split(/[\\/]+/)
    .map(cleanName)
    .filter((p) => p && p !== '.' && p !== '..')
    .join('/');

function folderList() {
  const set = new Set(db.prepare('SELECT path FROM storage_folders').all().map((r) => r.path));
  for (const r of db.prepare('SELECT DISTINCT folder FROM storage_files').all()) set.add(r.folder);
  // inclui as pastas "mãe" (a/b/c → a, a/b)
  for (const f of [...set]) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'));
  }
  set.delete('');
  return [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

const fileJson = (r) => ({ id: r.id, folder: r.folder, name: r.name, size: r.size, mime: r.mime, createdAt: r.created_at });

// ---------- envio (o navegador manda pedaços de 8 MB, um de cada vez) ----------
const uploads = new Map(); // uid -> estado

function newSegment(up, index) {
  const start = index * SEG;
  const size = Math.min(SEG, up.size - start);
  return { index, size, fileId: tg.generateRandomLong(), totalParts: Math.max(1, Math.ceil(size / PART)), big: size > SMALL };
}

async function sendSegment(up, seg) {
  const { Api } = tg;
  const segCount = Math.ceil(up.size / SEG) || 1;
  const fileName = segCount > 1 ? `${up.name}.parte${String(seg.index + 1).padStart(2, '0')}de${String(segCount).padStart(2, '0')}` : up.name;
  const file = seg.big
    ? new Api.InputFileBig({ id: seg.fileId, parts: seg.totalParts, name: fileName })
    : new Api.InputFile({ id: seg.fileId, parts: seg.totalParts, name: fileName, md5Checksum: '' });
  const result = await tg.client.invoke(
    new Api.messages.SendMedia({
      peer: tg.peer,
      media: new Api.InputMediaUploadedDocument({
        file,
        mimeType: up.mime,
        forceFile: true,
        attributes: [new Api.DocumentAttributeFilename({ fileName })],
      }),
      message: `📁 ${up.folder ? up.folder + '/' : ''}${up.name}${segCount > 1 ? ` (parte ${seg.index + 1} de ${segCount})` : ''}`.slice(0, 1000),
      randomId: tg.generateRandomLong(),
    })
  );
  const upd = (result.updates || []).find((u) => u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage);
  if (!upd) throw new Error('O Telegram não confirmou o envio.');
  return { msg: upd.message.id, size: seg.size };
}

// ---------- download ----------
async function documentOf(msgId) {
  const [m] = await tg.client.getMessages(tg.peer, { ids: [msgId] });
  const doc = m?.media?.document;
  if (!doc) throw Object.assign(new Error('Arquivo não encontrado no Telegram.'), { status: 404 });
  return doc;
}

async function streamFile(row, req, res) {
  const parts = JSON.parse(row.parts);
  if (parts.length) await getTg();
  const total = row.size;
  let start = 0;
  let end = total - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && total > 0) {
    if (range[1] === '') start = Math.max(0, total - Number(range[2]));
    else {
      start = Number(range[1]);
      if (range[2] !== '') end = Math.min(total - 1, Number(range[2]));
    }
    if (start > end || start >= total) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`);
      return res.end();
    }
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  }
  const inline = req.query.inline === '1';
  res.setHeader('Content-Type', row.mime || 'application/octet-stream');
  res.setHeader('Content-Length', String(end - start + 1));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`);
  if (req.method === 'HEAD') return res.end();

  let closed = false;
  req.on('close', () => (closed = true));
  const REQ = 1024 * 1024;
  let segStart = 0;
  for (const p of parts) {
    const segEnd = segStart + p.size - 1;
    if (segEnd >= start && segStart <= end) {
      const doc = await documentOf(p.msg);
      const from = Math.max(start, segStart) - segStart; // posição dentro da parte
      const to = Math.min(end, segEnd) - segStart;
      const aligned = Math.floor(from / REQ) * REQ;
      let pos = aligned;
      const location = new tg.Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: '' });
      for await (const chunk of tg.client.iterDownload({ file: location, dcId: doc.dcId, fileSize: doc.size, offset: tg.bigInt(aligned), requestSize: REQ })) {
        if (closed) return;
        let buf = chunk;
        const cStart = pos;
        pos += chunk.length;
        if (pos <= from) continue;
        const a = Math.max(0, from - cStart);
        const b = Math.min(buf.length, to - cStart + 1);
        buf = buf.subarray(a, b);
        if (buf.length && !res.write(buf)) await new Promise((r) => res.once('drain', r));
        if (pos > to) break;
      }
    }
    segStart += p.size;
    if (segStart > end) break;
  }
  res.end();
}

// ---------- rotas ----------
function buildStorageRouter() {
  const r = express.Router();
  r.use(auth.requireAuth, (req, res, next) => {
    if (!stats.isAdmin(req.user)) return res.status(404).json({ error: 'Não encontrado.' });
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const wrap = (fn) => (req, res) =>
    Promise.resolve(fn(req, res)).catch((err) => {
      console.error('[armazenamento]', err);
      const msg = err.errorMessage ? `Telegram: ${err.errorMessage}` : err.message || 'Erro interno.';
      if (!res.headersSent) res.status(err.status || 500).json({ error: msg });
      else res.destroy();
    });

  r.get('/status', (_req, res) => {
    const conf = readConf();
    const t = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM storage_files').get();
    res.json({ connected: Boolean(conf.session && conf.channelId), account: conf.account || null, files: t.n, bytes: t.bytes, waitingCode: Boolean(pendingLogin) });
  });

  // 1) chave do app (my.telegram.org) + telefone → o Telegram manda o código
  r.post('/login/start', express.json(), wrap(async (req, res) => {
    const apiId = Number(req.body.apiId);
    const apiHash = String(req.body.apiHash || '').trim();
    const phone = String(req.body.phone || '').replace(/[^\d+]/g, '');
    if (!apiId || !/^[0-9a-f]{32}$/i.test(apiHash)) return res.status(400).json({ error: 'Confira o api_id (número) e o api_hash (32 letras/números).' });
    if (phone.length < 10) return res.status(400).json({ error: 'Coloque o telefone com DDI e DDD, ex.: +5511999998888.' });
    if (pendingLogin) pendingLogin.client.disconnect().catch(() => {});
    const client = await makeClient({ apiId, apiHash });
    const { phoneCodeHash } = await client.sendCode({ apiId, apiHash }, phone);
    pendingLogin = { client, apiId, apiHash, phone, phoneCodeHash };
    res.json({ ok: true });
  }));

  // 2) código (e a senha de 2 etapas, se tiver) → cria o canal privado
  r.post('/login/code', express.json(), wrap(async (req, res) => {
    if (!pendingLogin) return res.status(400).json({ error: 'Peça o código de novo.' });
    const { Api } = lib();
    const { client, apiId, apiHash, phone, phoneCodeHash } = pendingLogin;
    const code = String(req.body.code || '').replace(/\D/g, '');
    const password = String(req.body.password || '');
    let user;
    try {
      const r2 = await client.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode: code }));
      user = r2.user;
    } catch (err) {
      if (err.errorMessage !== 'SESSION_PASSWORD_NEEDED') throw err;
      if (!password) return res.status(428).json({ error: 'Essa conta tem verificação em duas etapas: digite a senha do Telegram.', needPassword: true });
      user = await client.signInWithPassword({ apiId, apiHash }, { password: async () => password, onError: (e) => { throw e; } });
    }
    const old = readConf();
    let channelId = old.channelId;
    let accessHash = old.accessHash;
    if (!channelId) {
      const created = await client.invoke(new Api.channels.CreateChannel({ title: 'Armazenamento Kenfeh', about: 'Arquivos guardados pelo kenfeh.shop. Não apague as mensagens daqui.', broadcast: true }));
      const ch = created.chats[0];
      channelId = ch.id.toString();
      accessHash = ch.accessHash.toString();
    }
    writeConf({ apiId, apiHash, session: client.session.save(), channelId, accessHash, account: user?.firstName || user?.username || phone.slice(0, 5) + '…' });
    pendingLogin = null;
    if (tg) tg.client.disconnect().catch(() => {});
    tg = null;
    client.disconnect().catch(() => {});
    res.json({ ok: true });
  }));

  r.get('/list', (_req, res) => {
    const files = db.prepare('SELECT * FROM storage_files ORDER BY folder, name COLLATE NOCASE').all().map(fileJson);
    res.json({ files, folders: folderList() });
  });

  r.post('/folders', express.json(), (req, res) => {
    const p = cleanFolder(req.body.path);
    if (!p) return res.status(400).json({ error: 'Nome de pasta inválido.' });
    db.prepare('INSERT OR IGNORE INTO storage_folders (path) VALUES (?)').run(p);
    res.json({ ok: true, path: p });
  });

  r.post('/upload/start', express.json(), wrap(async (req, res) => {
    await getTg();
    const name = cleanName(req.body.name) || 'arquivo';
    const folder = cleanFolder(req.body.folder);
    const size = Number(req.body.size);
    if (!Number.isSafeInteger(size) || size < 0) return res.status(400).json({ error: 'Tamanho inválido.' });
    const dup = db.prepare('SELECT id FROM storage_files WHERE folder = ? AND name = ? AND size = ?').get(folder, name, size);
    if (dup) return res.json({ skipped: true, id: dup.id });
    if (size === 0) {
      // o Telegram não aceita arquivo vazio: fica só na lista
      const info = db.prepare("INSERT INTO storage_files (folder, name, size, mime, parts) VALUES (?, ?, 0, ?, '[]')").run(folder, name, String(req.body.mime || 'application/octet-stream').slice(0, 120));
      return res.json({ skipped: false, finished: true, id: Number(info.lastInsertRowid) });
    }
    // envio que caiu no meio: as partes de ~2 GB que já chegaram no Telegram são reaproveitadas
    const key = `${folder}\u0000${name}\u0000${size}`;
    const partial = db.prepare('SELECT done FROM storage_partial WHERE key = ?').get(key);
    const done = partial ? JSON.parse(partial.done) : [];
    const totalChunks = Math.max(1, Math.ceil(size / CHUNK));
    const segCount = Math.ceil(totalChunks / SEG_CHUNKS);
    const uid = crypto.randomBytes(12).toString('hex');
    const up = { uid, key, name, folder, size, mime: String(req.body.mime || '').slice(0, 120) || 'application/octet-stream', totalChunks, segCount, done, segs: {}, received: new Set(), finished: null, touched: Date.now() };
    // pula as partes completas que já estão guardadas
    let startAt = 0;
    while (startAt < totalChunks && done[Math.floor(startAt / SEG_CHUNKS)]) startAt += SEG_CHUNKS;
    up.startAt = Math.min(startAt, totalChunks);
    uploads.set(uid, up);
    res.json({ uid, chunkSize: CHUNK, startAt: up.startAt, parallel: 3 });
  }));

  // fecha a parte (~2 GB) quando todos os pedaços dela chegaram, e o arquivo quando todas as partes fecharam
  async function maybeFinish(up, segIndex) {
    const seg = up.segs[segIndex];
    if (seg && !up.done[segIndex] && seg.got.size === seg.chunks && !seg.sending) {
      seg.sending = sendSegment(up, seg).then(
        (r) => {
          up.done[segIndex] = r;
          db.prepare('INSERT OR REPLACE INTO storage_partial (key, done, updated_at) VALUES (?, ?, unixepoch())').run(up.key, JSON.stringify(up.done));
        },
        (err) => {
          seg.sending = null;
          throw err;
        }
      );
    }
    if (seg?.sending) await seg.sending;
    if (!up.finished && Array.from({ length: up.segCount }, (_, i) => up.done[i]).every(Boolean)) {
      const info = db
        .prepare('INSERT INTO storage_files (folder, name, size, mime, parts) VALUES (?, ?, ?, ?, ?)')
        .run(up.folder, up.name, up.size, up.mime, JSON.stringify(up.done.slice(0, up.segCount)));
      db.prepare('DELETE FROM storage_partial WHERE key = ?').run(up.key);
      up.finished = Number(info.lastInsertRowid);
      setTimeout(() => uploads.delete(up.uid), 600e3).unref();
    }
    return up.finished;
  }

  // pedaços de 8 MB: podem chegar vários ao mesmo tempo e fora de ordem (o Telegram aceita as partes em qualquer ordem)
  r.post('/upload/:uid/:index', express.raw({ type: '*/*', limit: CHUNK + 1024 }), wrap(async (req, res) => {
    const up = uploads.get(req.params.uid);
    if (!up) return res.status(404).json({ error: 'Envio expirou, comece de novo.' });
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= up.totalChunks) return res.status(400).json({ error: 'Pedaço inválido.' });
    up.touched = Date.now();
    const segIndex = Math.floor(index / SEG_CHUNKS);
    if (up.done[segIndex] || up.received.has(index)) {
      const id = await maybeFinish(up, segIndex); // repetido (a resposta anterior se perdeu)
      return res.json({ ok: true, finished: Boolean(id), id });
    }
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const expected = Math.min(CHUNK, up.size - index * CHUNK);
    if (body.length !== expected) return res.status(400).json({ error: 'Pedaço com tamanho errado.' });
    await getTg();
    if (!up.segs[segIndex]) {
      const seg = newSegment(up, segIndex);
      seg.chunks = Math.min(SEG_CHUNKS, up.totalChunks - segIndex * SEG_CHUNKS);
      seg.got = new Set();
      up.segs[segIndex] = seg;
    }
    const seg = up.segs[segIndex];
    const firstPart = (index % SEG_CHUNKS) * 16;
    const jobs = [];
    for (let off = 0, k = 0; off < body.length; off += PART, k++) {
      const bytes = body.subarray(off, off + PART);
      const filePart = firstPart + k;
      jobs.push(
        tg.client.invoke(
          seg.big
            ? new tg.Api.upload.SaveBigFilePart({ fileId: seg.fileId, filePart, fileTotalParts: seg.totalParts, bytes })
            : new tg.Api.upload.SaveFilePart({ fileId: seg.fileId, filePart, bytes })
        )
      );
    }
    await Promise.all(jobs);
    seg.got.add(index);
    up.received.add(index);
    const id = await maybeFinish(up, segIndex);
    res.json({ ok: true, finished: Boolean(id), id });
  }));

  r.get('/files/:id/download', wrap(async (req, res) => {
    const row = db.prepare('SELECT * FROM storage_files WHERE id = ?').get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: 'Arquivo não encontrado.' });
    await streamFile(row, req, res);
  }));

  r.patch('/files/:id', express.json(), (req, res) => {
    const row = db.prepare('SELECT * FROM storage_files WHERE id = ?').get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: 'Arquivo não encontrado.' });
    const name = req.body.name !== undefined ? cleanName(req.body.name) || row.name : row.name;
    const folder = req.body.folder !== undefined ? cleanFolder(req.body.folder) : row.folder;
    db.prepare('UPDATE storage_files SET name = ?, folder = ? WHERE id = ?').run(name, folder, row.id);
    res.json({ ok: true });
  });

  r.delete('/files/:id', wrap(async (req, res) => {
    const row = db.prepare('SELECT * FROM storage_files WHERE id = ?').get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: 'Arquivo não encontrado.' });
    const ids = JSON.parse(row.parts).map((p) => p.msg);
    if (ids.length) {
      const t = await getTg();
      await t.client.invoke(new t.Api.channels.DeleteMessages({ channel: t.peer, id: ids }));
    }
    db.prepare('DELETE FROM storage_files WHERE id = ?').run(row.id);
    res.json({ ok: true });
  }));

  r.delete('/folders', express.json(), (req, res) => {
    const p = cleanFolder(req.body.path);
    const used = db.prepare("SELECT 1 FROM storage_files WHERE folder = ? OR folder LIKE ? || '/%' LIMIT 1").get(p, p);
    if (used) return res.status(400).json({ error: 'A pasta ainda tem arquivos. Apague ou mova eles antes.' });
    db.prepare("DELETE FROM storage_folders WHERE path = ? OR path LIKE ? || '/%'").run(p, p);
    res.json({ ok: true });
  });

  // envios abandonados (aba fechada no meio) somem depois de 1 hora
  setInterval(() => {
    for (const [uid, up] of uploads) if (Date.now() - up.touched > 3600e3) uploads.delete(uid);
  }, 600e3).unref();

  return r;
}

module.exports = { buildStorageRouter, CHUNK, SEG, readConf, __setTg: (x) => (tg = x) };
