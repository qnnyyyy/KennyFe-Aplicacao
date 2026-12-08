// Modo inalador (só na conta do dono do site): barulho de nebulizador gerado na hora (sem arquivo),
// o aparelho tremendo e um timer. Quando o tempo acaba, o som some devagar, a tremedeira para e a
// tela volta a poder apagar sozinha (uma página não consegue desligar o celular).
import { el, store, save, toast, bgInterval, clearBgInterval } from './ui.js';

const FADE = 8; // segundos finais: o som vai sumindo para não acordar ninguém
const PRESETS = [[15, '15 min'], [30, '30 min'], [60, '1 h'], [120, '2 h'], [180, '3 h']];

let root = null;
let session = null;

const CSS = `
.inh { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 16px; background: #000; color: #c9cfe3; overflow-y: auto; }
.inh-box { width: min(360px, 100%); display: flex; flex-direction: column; align-items: center; gap: 16px; text-align: center; margin: auto; }
.inh h3 { margin: 0; font-size: 20px; }
.inh-row { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; align-items: center; }
.inh input[type=number] { width: 72px; padding: 10px; text-align: center; font-size: 20px; border-radius: 12px; border: 1px solid #2a3050; background: #0e1120; color: inherit; }
.inh input[type=range] { width: 200px; }
.inh-device { font-size: 84px; line-height: 1; opacity: .7; }
.inh-device.shake { animation: inh-shake .09s linear infinite; }
.inh-clock { font-size: 34px; font-variant-numeric: tabular-nums; opacity: .6; }
.inh small { opacity: .55; }
@keyframes inh-shake { 0% { transform: translate(0, 0); } 25% { transform: translate(-3px, 1px) rotate(-1.5deg); } 50% { transform: translate(2px, -2px); } 75% { transform: translate(3px, 1px) rotate(1.5deg); } 100% { transform: translate(0, 0); } }
`;

// ar saindo (ruído filtrado) + motor do compressor, os dois "batendo" juntos como num nebulizador
function createSound(ctx, volume) {
  const noise = ctx.createBufferSource();
  const buf = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  noise.buffer = buf;
  noise.loop = true;

  const vol = ctx.createGain();
  vol.gain.value = volume;
  const fade = ctx.createGain();
  fade.gain.setValueAtTime(0, ctx.currentTime);
  fade.gain.linearRampToValueAtTime(1, ctx.currentTime + 1.2);
  vol.connect(fade).connect(ctx.createDynamicsCompressor()).connect(ctx.destination);

  const filtered = (source, type, freq, q, gain, out = vol) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    source.connect(f).connect(g).connect(out);
    return g;
  };
  filtered(noise, 'bandpass', 4200, 0.8, 0.5); // névoa saindo
  const tube = filtered(noise, 'bandpass', 850, 1.2, 0.55); // ar no tubo

  const motor = ctx.createGain();
  motor.gain.value = 0.2;
  motor.connect(vol);
  const oscs = [['sawtooth', 60, 0.7], ['square', 120, 0.4], ['sawtooth', 242, 0.2]].map(([type, freq, gain]) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    filtered(o, 'lowpass', 900, 0.7, gain, motor);
    return o;
  });
  // o "trrrr": o volume bate umas 29 vezes por segundo
  const lfo = ctx.createOscillator();
  lfo.type = 'triangle';
  lfo.frequency.value = 29;
  for (const [target, amount] of [[motor.gain, 0.09], [tube.gain, 0.22]]) {
    const depth = ctx.createGain();
    depth.gain.value = amount;
    lfo.connect(depth).connect(target);
  }
  for (const node of [noise, lfo, ...oscs]) node.start();
  return { vol, fade };
}

function clock(sec) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(sec / 3600))}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`;
}

function show(...children) {
  root.replaceChildren(el('div', { class: 'inh-box' }, ...children));
}

function close() {
  stop();
  root?.remove();
  root = null;
}

function stop() {
  const s = session;
  if (!s) return;
  session = null;
  clearBgInterval(s.timer);
  navigator.vibrate?.(0);
  s.wake?.release().catch(() => {});
  s.ctx.close().catch(() => {});
  document.removeEventListener('visibilitychange', s.onVisible);
}

// mantém a tela ligada (quase preta) enquanto toca: com ela apagada o celular não treme
async function keepAwake(s) {
  try {
    const wake = await navigator.wakeLock?.request('screen');
    if (session === s) s.wake = wake;
    else wake?.release();
  } catch {}
}

function start(opts) {
  stop();
  const ctx = new AudioContext();
  ctx.resume().catch(() => {});
  const sound = createSound(ctx, opts.vol);
  const s = (session = { ctx, sound, end: Date.now() + opts.min * 60e3, fading: false });

  const time = el('div', { class: 'inh-clock' }, clock(opts.min * 60));
  show(
    el('div', { class: `inh-device ${opts.shake ? 'shake' : ''}` }, '💨'),
    time,
    el('div', { class: 'inh-row' }, '🔈', el('input', { type: 'range', min: 0, max: 100, value: Math.round(opts.vol * 100), oninput: (e) => { sound.vol.gain.value = e.target.value / 100; save('inhaler', { ...opts, vol: e.target.value / 100 }); } }), '🔊'),
    el('button', { class: 'btn btn-ghost', onclick: close }, 'Desligar'),
    el('small', {}, 'Deixe no carregador e não bloqueie a tela. Quando o tempo acabar, ela apaga sozinha.')
  );

  const tick = () => {
    if (session !== s) return;
    const left = Math.ceil((s.end - Date.now()) / 1000);
    if (left <= 0) return finish();
    time.textContent = clock(left);
    if (opts.shake) navigator.vibrate?.(1100);
    if (left <= FADE && !s.fading) {
      s.fading = true;
      sound.fade.gain.setValueAtTime(1, ctx.currentTime);
      sound.fade.gain.linearRampToValueAtTime(0, ctx.currentTime + left);
    }
  };
  s.timer = bgInterval(tick, 1000);
  s.onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    ctx.resume().catch(() => {});
    keepAwake(s);
    tick();
  };
  document.addEventListener('visibilitychange', s.onVisible);
  if (opts.shake) navigator.vibrate?.(1100);
  keepAwake(s);
}

function finish() {
  stop();
  show(el('div', { class: 'inh-device' }, '😴'), el('small', {}, 'Acabou o tempo. Boa noite!'), el('button', { class: 'btn btn-ghost', onclick: close }, 'Fechar'));
}

export function openInhaler() {
  if (root) return;
  if (!document.getElementById('inh-css')) document.head.append(el('style', { id: 'inh-css' }, CSS));
  const last = store('inhaler', { min: 180, vol: 0.7, shake: true });
  const hours = el('input', { type: 'number', min: 0, max: 12, inputmode: 'numeric', value: Math.floor(last.min / 60) });
  const mins = el('input', { type: 'number', min: 0, max: 59, inputmode: 'numeric', value: last.min % 60 });
  const shake = el('input', { type: 'checkbox', checked: last.shake });
  const pick = (m) => {
    hours.value = Math.floor(m / 60);
    mins.value = m % 60;
  };
  const go = () => {
    const min = Math.min(12 * 60, Math.max(0, Math.round((Number(hours.value) || 0) * 60 + (Number(mins.value) || 0))));
    if (!min) return toast('Coloque um tempo maior que zero.', 'error');
    const opts = { min, vol: last.vol, shake: shake.checked };
    save('inhaler', opts);
    start(opts);
  };
  root = el('div', { class: 'inh' });
  show(
    el('h3', {}, '💨 Modo inalador'),
    el('div', { class: 'inh-row' }, PRESETS.map(([m, label]) => el('button', { class: 'btn btn-ghost btn-sm', onclick: () => pick(m) }, label))),
    el('div', { class: 'inh-row' }, hours, 'h', mins, 'min'),
    // o iPhone não deixa página nenhuma vibrar o aparelho (navigator.vibrate nem existe lá)
    typeof navigator.vibrate === 'function'
      ? el('label', { class: 'inh-row' }, shake, 'Tremer junto')
      : el('small', {}, '📵 Este aparelho não deixa sites fazerem o celular tremer (no iPhone é sempre assim). Vai ter o som e a tremida na tela.'),
    el('div', { class: 'inh-row' },
      el('button', { class: 'btn btn-ghost', onclick: close }, 'Cancelar'),
      el('button', { class: 'btn btn-primary', onclick: go }, 'Ligar'))
  );
  document.body.append(root);
}
