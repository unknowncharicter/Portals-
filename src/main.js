import * as THREE from 'three';
import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow/latin-700.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import { thumbs, makeGunThumbs, makeMapThumbs } from './ui/thumbs.js';
import { World } from './game/World.js';
import { PortalSystem } from './game/Portals.js';
import { Effects } from './game/Effects.js';
import { Viewmodel } from './game/Viewmodel.js';
import { Match, MODES, DIFFICULTIES, matchDifficulty, TEAM_COLORS, FFA_COLORS, BOT_NAMES, playerLoadout, botLoadout } from './game/Match.js';
import { buildGunsmith } from './ui/gunsmith.js';
import { ic, coin } from './ui/icons.js';
import { charPic } from './ui/pics.js';
// Fill in the icons written as <i data-ic="name"> in the page.
for (const el of document.querySelectorAll('[data-ic]')) el.outerHTML = ic(el.dataset.ic);
import { Room } from './net/Room.js';
import { submitScore, fetchBoard, myTag } from './leaderboard.js';
import { buildCharacterMesh, SHIRTS, PANTS, SKINS, HATS, FACES, BACKS, BODIES, EMOTES, cleanName, randomLook } from './game/Look.js';
import { Hud } from './ui/Hud.js';
import { Input } from './input.js';
import { TouchControls, isTouchDevice } from './touch.js';
import { Gamepads } from './gamepad.js';
import { MAPS, MAP_IDS, PROPS } from './game/maps.js';
import { Sfx, setVolume, setMusicVolume, setMuted, Music } from './audio.js';
import { SDK, initSDK, setAdAudioHooks } from './sdk.js';
import { loadModels, gunModel, mapModel, applySkin } from './game/Models.js';
import { WEAPONS, PRIMARIES, SECONDARIES } from './game/Weapons.js';
import { loadSave, writeSave, UPGRADES, COLORS, upgradeCost, lvl, setCloud, SAVE_KEY } from './save.js';
import { levelInfo, GUN_SKINS, KILL_FX, owns, dailyReward, claimDailyReward, dailyChallenges, applyMatch, applyRanked, rankInfo, weeklyChallenges, weeklySkin, daysLeftInWeek, tomorrowReward, nextLevelUnlock, GIFT_DAYS } from './progress.js';

const $ = (id) => document.getElementById(id);
const canvas = $('game');

// ---------- Renderer & shared objects ----------
// Ask for a stencil buffer too: without one, some Windows graphics drivers hand out a
// 16-bit depth buffer, and then walls and boxes flicker through each other. With it they
// give the normal 24-bit depth buffer. If depth is still low, use a logarithmic depth buffer.
const GL_OPTS = { antialias: true, depth: true, stencil: true, powerPreference: 'high-performance' };
function depthBits() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2', GL_OPTS) || c.getContext('webgl', GL_OPTS);
    if (!gl) return 24;
    const bits = gl.getParameter(gl.DEPTH_BITS);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return bits || 24;
  } catch (e) { return 24; }
}
const PARAMS = new URLSearchParams(location.search);
const LOW_DEPTH = PARAMS.has('logdepth') || depthBits() < 24;
const renderer = new THREE.WebGLRenderer({ canvas, ...GL_OPTS, logarithmicDepthBuffer: LOW_DEPTH });

// ?debug shows graphics info (useful if something looks wrong on a computer).
if (PARAMS.has('debug')) {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99;background:rgba(0,0,0,.7);color:#0f0;font:12px monospace;padding:6px 8px;border-radius:6px;pointer-events:none;white-space:pre';
  document.body.appendChild(box);
  let frames = 0, last = performance.now(), fps = 0;
  (function tick() {
    frames++;
    const now = performance.now();
    if (now - last > 500) { fps = Math.round(frames * 1000 / (now - last)); frames = 0; last = now; }
    box.textContent = `GPU: ${gpu}\nDepth bits: ${gl.getParameter(gl.DEPTH_BITS)}  Stencil bits: ${gl.getParameter(gl.STENCIL_BITS)}\nLog depth: ${LOW_DEPTH}  FPS: ${fps}`;
    requestAnimationFrame(tick);
  })();
}

let touchMode = isTouchDevice();
document.body.classList.toggle('touch', touchMode);
// Phones: render at a lower resolution so it stays smooth.
renderer.setPixelRatio(Math.min(window.devicePixelRatio, touchMode ? 1 : 1.5));
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
// Near plane 8 cm (not 3 cm): ~3x more depth precision, so surfaces don't flicker through each other.
const camera = new THREE.PerspectiveCamera(75, 1, 0.08, 300);
camera.layers.set(0);
camera.layers.enable(3);

const world = new World(scene);
const portals = new PortalSystem(scene, world, renderer);
const effects = new Effects(scene);
const viewmodel = new Viewmodel();
const hud = new Hud();
const input = new Input(canvas);
portals.lowQuality = touchMode;
const touch = new TouchControls(input, { onPause: () => pause() });
// Xbox / PlayStation controllers.
const pads = new Gamepads(input);
pads.onUse = () => { if (touchMode) setTouchMode(false); };
pads.onPause = () => {
  if (state === 'playing') pause();
  else if (state === 'paused') resume();
  else if (state === 'results') $('btn-continue').onclick();
  else if (state === 'lobby' && !$('intro').classList.contains('hidden')) $('intro-skip').onclick();
  else if (state === 'lobby') $('btn-start-top').click();
  else if (state === 'menu') $('btn-play').click();
};
pads.onConfirm = () => {
  if (state === 'paused') resume();
  else if (state === 'results') $('btn-continue').onclick();
  else if (state === 'menu') $('btn-play').click();
};
let padHp = null;

let save = loadSave();
// Sparks used to be the free default: players who never bought it go back to no effect.
if (save.killFx && save.killFx !== 'none' && !owns(save, KILL_FX.find(k => k.id === save.killFx) || {})) save.killFx = 'none';
let match = null;
let state = 'menu'; // menu | lobby | playing | paused | results

// ---------- Settings ----------
// Settings. type: range (slider), toggle (on/off), choice (buttons), color (swatches).
// lobbyOnly: not shown in the pause menu (keeps it short).
const SETTINGS = [
  { group: 'Controls' },
  { id: 'sens',    label: 'Mouse speed', min: 0.2, max: 3, step: 0.05, fmt: v => v.toFixed(2) },
  { id: 'adsSens', label: 'Aim speed', min: 0.3, max: 1.5, step: 0.05, fmt: v => Math.round(v * 100) + '%', hint: 'Mouse speed while aiming' },
  { id: 'invertY', label: 'Invert look Y', type: 'toggle' },
  { id: 'aimAssist', label: 'Aim help', type: 'toggle', hint: 'Touch screens and controllers: the aim sticks a little to enemies' },
  { id: 'autoFire', label: 'Auto-fire (touch)', type: 'toggle', hint: 'Phones and tablets: shoots by itself when the crosshair is on an enemy' },
  { id: 'padSens', label: 'Controller look', min: 0.3, max: 2.5, step: 0.05, fmt: v => v.toFixed(2), hint: 'Look speed with an Xbox / PlayStation controller' },
  { group: 'View' },
  { id: 'fov',     label: 'Field of view', min: 60, max: 110, step: 1, fmt: v => String(v) },
  { id: 'shake',   label: 'Head bob & shake', type: 'toggle' },
  { id: 'dmgNumbers', label: 'Damage numbers', type: 'toggle' },
  { id: 'showFps', label: 'Show FPS', type: 'toggle' },
  { id: 'fpsLimit', label: 'FPS limit', type: 'choice', options: [[30, '30'], [60, '60'], [120, '120'], [144, '144'], [240, '240'], [0, 'Max']], hint: 'Highest frames per second. Browsers never go above your screen\'s refresh rate (often 60 Hz)' },
  { id: 'quality', label: 'Graphics', type: 'choice', options: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], hint: 'Lower = smoother on slow computers' },
  { group: 'Crosshair', lobbyOnly: true },
  { id: 'crosshair', label: 'Style', type: 'choice', lobbyOnly: true, options: [['classic', '✚'], ['dot', '•'], ['crossdot', '✛•'], ['circle', '◯'], ['tee', '┬']] },
  { id: 'chColor', label: 'Colour', type: 'color', lobbyOnly: true, options: ['#ffffff', '#52ff6a', '#ffe14d', '#3ee8ff', '#ff5ad1', '#ff4040'] },
  { id: 'chSize',  label: 'Size', min: 0.6, max: 2, step: 0.1, lobbyOnly: true, fmt: v => Math.round(v * 100) + '%' },
  { group: 'Sound' },
  { id: 'volume',  label: 'Sound', min: 0, max: 1, step: 0.05, fmt: v => Math.round(v * 100) + '%' },
  { id: 'music',   label: 'Music', min: 0, max: 1, step: 0.05, fmt: v => Math.round(v * 100) + '%' },
];

// Keys you can change (named by their default key; the game always asks for the default).
const KEY_ACTIONS = [
  ['KeyW', 'Move forward'], ['KeyS', 'Move back'], ['KeyA', 'Move left'], ['KeyD', 'Move right'],
  ['Space', 'Jump'], ['KeyC', 'Crouch / slide'], ['ShiftLeft', 'Dash'], ['KeyE', 'Portal'], ['KeyQ', 'Cancel portal'],
  ['KeyR', 'Reload'], ['KeyG', 'Grenade'], ['KeyF', 'Heal'], ['Digit1', 'Primary gun'], ['Digit2', 'Secondary gun'],
  ['KeyB', 'Dance'], ['KeyZ', 'Sight zoom'],
];
const keyName = (code) => code.replace(/^Key/, '').replace(/^Digit/, '').replace('ShiftLeft', 'Left Shift').replace('ShiftRight', 'Right Shift')
  .replace('ControlLeft', 'Left Ctrl').replace('ControlRight', 'Right Ctrl').replace('AltLeft', 'Left Alt').replace('AltRight', 'Right Alt')
  .replace('Space', 'Space').replace('ArrowUp', '↑').replace('ArrowDown', '↓').replace('ArrowLeft', '←').replace('ArrowRight', '→');

let fpsEl = null, fpsFrames = 0, fpsLast = performance.now();
function applySettings() {
  const st = save.settings;
  input.sensitivity = 0.0022 * st.sens;
  input.adsSens = st.adsSens ?? 1;
  input.invertY = !!st.invertY;
  input.setBinds(st.keys || {});
  setVolume(st.volume);
  setMusicVolume(st.music ?? 0.5);
  camera.fov = st.fov;
  if (match) { match.baseFov = st.fov; if (match.scoped) camera.fov = match.player.weapon.def.zoom; }
  camera.updateProjectionMatrix();
  // Graphics: how many pixels we draw.
  const dpr = window.devicePixelRatio || 1;
  if (st.quality !== lastQuality) { lastQuality = st.quality; autoScale = 1; }
  const ratio = (st.quality === 'low' ? Math.min(dpr, 1) * 0.6 : st.quality === 'high' ? Math.min(dpr, 2) : Math.min(dpr, touchMode ? 0.85 : 1.5)) * autoScale;
  if (Math.abs(renderer.getPixelRatio() - ratio) > 0.01) { renderer.setPixelRatio(ratio); resize(); }
  // Crosshair look.
  const ch = $('crosshair');
  ch.className = ch.className.replace(/\bch-\w+/g, '').trim();
  ch.classList.add('ch-' + (st.crosshair || 'classic'));
  ch.style.setProperty('--ch-color', st.chColor || '#ffffff');
  ch.style.setProperty('--ch-size', st.chSize ?? 1);
  // FPS counter.
  if (st.showFps && !fpsEl) { fpsEl = document.createElement('div'); fpsEl.id = 'fps'; document.body.appendChild(fpsEl); }
  if (fpsEl) fpsEl.classList.toggle('hidden', !st.showFps);
}
// Slow device: if a match runs under ~40 FPS for a few seconds, draw fewer pixels (down to half).
let autoScale = 1, lastQuality = null, slowT = 0, perfFrames = 0, perfLast = performance.now();
function watchPerf() {
  perfFrames++;
  const now = performance.now();
  if (now - perfLast < 1000) return;
  const fps = perfFrames * 1000 / (now - perfLast);
  perfFrames = 0; perfLast = now;
  if (state !== 'playing' || document.hidden || save.settings.quality === 'high') { slowT = 0; return; }
  const limit = save.settings.fpsLimit || 0;
  slowT = fps < Math.min(40, limit ? limit * 0.8 : 40) ? slowT + 1 : 0;
  if (slowT >= 3 && autoScale > 0.55) { autoScale = Math.max(0.5, autoScale - 0.15); slowT = 0; applySettings(); }
}

function countFps() {
  watchPerf();
  if (!fpsEl || !save.settings.showFps) return;
  fpsFrames++;
  const now = performance.now();
  if (now - fpsLast > 500) { fpsEl.textContent = Math.round(fpsFrames * 1000 / (now - fpsLast)) + ' FPS'; fpsFrames = 0; fpsLast = now; }
}

function buildSettings() {
  const st = save.settings;
  const changed = () => { applySettings(); writeSave(save); };
  for (const box of document.querySelectorAll('[data-settings]')) {
    const inLobby = !!box.closest('#lobby');
    box.innerHTML = '';
    for (const def of SETTINGS) {
      if (def.lobbyOnly && !inLobby) continue;
      if (def.group) { const h = document.createElement('div'); h.className = 'set-group'; h.textContent = def.group; box.appendChild(h); continue; }
      const row = document.createElement('label');
      row.className = 'set-row';
      if (def.hint) row.title = def.hint;
      const name = document.createElement('span'); name.textContent = def.label; row.appendChild(name);
      const v = st[def.id];
      if (!def.type) {
        row.insertAdjacentHTML('beforeend', `<input type="range" min="${def.min}" max="${def.max}" step="${def.step}" value="${v}"><b>${def.fmt(v)}</b>`);
        const inp = row.querySelector('input'), out = row.querySelector('b');
        inp.oninput = () => { st[def.id] = Number(inp.value); out.textContent = def.fmt(Number(inp.value)); changed(); };
      } else if (def.type === 'toggle') {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'toggle' + (v ? ' on' : '');
        b.innerHTML = '<i></i>';
        b.onclick = (e) => { e.preventDefault(); st[def.id] = !st[def.id]; b.classList.toggle('on', st[def.id]); Sfx.click(); changed(); };
        row.appendChild(b);
      } else if (def.type === 'choice') {
        const seg = document.createElement('div'); seg.className = 'seg set-seg';
        for (const [val, text] of def.options) {
          const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
          if (val === v) b.classList.add('sel');
          b.onclick = (e) => { e.preventDefault(); st[def.id] = val; Sfx.click(); changed(); buildSettings(); };
          seg.appendChild(b);
        }
        row.appendChild(seg);
      } else if (def.type === 'color') {
        const sw = document.createElement('div'); sw.className = 'swatches set-sw';
        for (const c of def.options) {
          const b = document.createElement('button'); b.type = 'button'; b.style.background = c;
          if (c === v) b.classList.add('sel');
          b.onclick = (e) => { e.preventDefault(); st[def.id] = c; Sfx.click(); changed(); buildSettings(); };
          sw.appendChild(b);
        }
        row.appendChild(sw);
      }
      box.appendChild(row);
    }
    // Crosshair preview + key rebinding (lobby only).
    if (inLobby) {
      const prev = document.createElement('div'); prev.className = 'ch-preview';
      const c = $('crosshair').cloneNode(true); c.removeAttribute('id'); c.classList.add('crosshair-demo');
      prev.appendChild(c); box.appendChild(prev);
      buildKeybinds(box);
    }
  }
}

let rebinding = null; // action waiting for a key
function buildKeybinds(box) {
  const st = save.settings;
  st.keys ||= {};
  const h = document.createElement('div'); h.className = 'set-group'; h.textContent = 'Keys'; box.appendChild(h);
  const grid = document.createElement('div'); grid.className = 'keybinds';
  for (const [action, label] of KEY_ACTIONS) {
    const row = document.createElement('div'); row.className = 'keyrow';
    const cur = st.keys[action] || action;
    row.innerHTML = '<span></span><button type="button"></button>';
    row.querySelector('span').textContent = label;
    const b = row.querySelector('button');
    b.textContent = rebinding === action ? 'Press a key…' : keyName(cur);
    if (rebinding === action) b.classList.add('wait');
    if (cur !== action) b.classList.add('changed');
    b.onclick = () => { Sfx.click(); rebinding = rebinding === action ? null : action; buildSettings(); };
    grid.appendChild(row);
  }
  box.appendChild(grid);
  const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'keyreset'; reset.textContent = 'Reset keys';
  reset.onclick = () => { st.keys = {}; rebinding = null; Sfx.click(); applySettings(); writeSave(save); buildSettings(); };
  box.appendChild(reset);
}
// While waiting for a key: take the next key press (Escape cancels). A key already used by
// another action swaps with it.
addEventListener('keydown', (e) => {
  if (!rebinding) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.code !== 'Escape') {
    const st = save.settings, keys = st.keys ||= {};
    const action = rebinding;
    const old = keys[action] || action;
    for (const [a] of KEY_ACTIONS) if (a !== action && (keys[a] || a) === e.code) keys[a] = old; // swap
    keys[action] = e.code;
    for (const [a] of KEY_ACTIONS) if (keys[a] === a) delete keys[a];
    applySettings(); writeSave(save);
  }
  rebinding = null;
  buildSettings();
}, true);

// ---------- Character preview (lobby) ----------
const previewCanvas = $('preview');
const previewRenderer = new THREE.WebGLRenderer({ canvas: previewCanvas, antialias: true, alpha: true });
previewRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
previewRenderer.outputColorSpace = THREE.SRGBColorSpace;
const previewScene = new THREE.Scene();
previewScene.add(new THREE.HemisphereLight('#ffffff', '#445', 2.2));
const pl = new THREE.DirectionalLight('#ffffff', 1.8); pl.position.set(2, 3, 3); previewScene.add(pl);
const rim = new THREE.DirectionalLight('#9fc8ff', 2.2); rim.position.set(-2, 2.5, -3); previewScene.add(rim); // backlight so dark guns still read
const previewCam = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
previewCam.position.set(0, 0.25, 5.4);
previewCam.lookAt(0, 0.05, 0);
let previewChar = null, previewParts = null;
// Drag the character to spin it.
const previewDrag = { active: false, x: 0, yaw: Math.PI, last: 0 };
previewCanvas.style.pointerEvents = 'auto';
previewCanvas.style.cursor = 'grab';
previewCanvas.addEventListener('pointerdown', (e) => { previewDrag.active = true; previewDrag.x = e.clientX; previewCanvas.setPointerCapture?.(e.pointerId); });
previewCanvas.addEventListener('pointermove', (e) => {
  if (!previewDrag.active) return;
  previewDrag.yaw += (e.clientX - previewDrag.x) * 0.012; previewDrag.x = e.clientX; previewDrag.last = performance.now();
});
const endDrag = () => { previewDrag.active = false; previewDrag.last = performance.now(); };
previewCanvas.addEventListener('pointerup', endDrag);
previewCanvas.addEventListener('pointercancel', endDrag);
const previewState = { vel: new THREE.Vector3(), yaw: 0, pitch: 0, grounded: true, crouched: false, sliding: false };

function rebuildPreview() {
  const keepYaw = previewChar ? previewChar.rotation.y : Math.PI; // start facing the camera
  if (previewChar) previewScene.remove(previewChar);
  const parts = buildCharacterMesh(save.look, { visor: save.color, tag: false });
  const gun = gunModel(save.loadout.primary, (save.gunMods || {})[save.loadout.primary]);
  if (gun) { applySkin(gun, GUN_SKINS.find(s => s.id === save.gunSkin) || null, save.color); parts.gunHolder.add(gun); }
  previewChar = parts.group;
  previewChar.rotation.y = keepYaw;
  previewParts = parts;
  previewScene.add(previewChar);
}

let previewDance = null;
function renderPreview(dt) {
  if (!previewChar) return;
  const w = previewCanvas.clientWidth, h = previewCanvas.clientHeight;
  if (!w || !h) return;
  if (previewCanvas.width !== Math.floor(w * previewRenderer.getPixelRatio())) {
    previewRenderer.setSize(w, h, false);
    previewCam.aspect = w / h;
    previewCam.updateProjectionMatrix();
  }
  if (!previewDrag.active && performance.now() - previewDrag.last > 1500) previewChar.rotation.y += dt * 0.6;
  else previewChar.rotation.y = previewDrag.yaw;
  previewDrag.yaw = previewChar.rotation.y;
  if (previewParts.body && previewDance && performance.now() < previewDance.until) {
    // Just picked an emote: show it for a few seconds.
    previewDance.t += dt;
    previewChar.updateMatrixWorld(true);
    previewParts.gunHolder.visible = !previewDance.clip;
    if (previewDance.clip && previewParts.body.actions[previewDance.clip]) previewParts.body.dance(dt, previewDance.clip);
    else { previewParts.body.emote(dt, previewDance.t, 0); previewParts.body.handIn(previewChar, previewParts.gunHolder.position); }
  } else if (previewParts.body) {
    if (previewDance) { previewDance = null; previewParts.body.reset(); previewParts.gunHolder.visible = true; }
    previewChar.updateMatrixWorld(true);
    previewParts.body.update(dt, previewState);
    previewParts.body.handIn(previewChar, previewParts.gunHolder.position);
  }
  previewRenderer.render(previewScene, previewCam);
}

function buildCharacterPanel() {
  const L = save.look;
  const nameInput = $('name-input');
  nameInput.value = L.name;
  nameInput.onchange = () => { L.name = cleanName(nameInput.value); nameInput.value = L.name; save.nameSet = true; writeSave(save); };
  nameInput.onkeydown = (e) => e.stopPropagation();

  for (const [key, list] of [['shirt', SHIRTS], ['pants', PANTS], ['skin', SKINS]]) {
    const box = $('sw-' + key);
    box.innerHTML = '';
    for (const c of list) {
      const b = document.createElement('button');
      b.style.background = c;
      if (L[key] === c) b.classList.add('sel');
      b.onclick = () => { L[key] = c; writeSave(save); buildLobby(); };
      box.appendChild(b);
    }
  }

  // Accessory shops: hats, face and back. Free items are always owned.
  const slots = [
    ['bodies', 'model', BODIES],
    ['hats', 'hat', HATS],
    ['faces', 'face', FACES],
    ['backs', 'back', BACKS],
    ['emotes', 'emote', EMOTES],
  ];
  for (const [elId, key, list] of slots) {
    const grid = $(elId);
    grid.innerHTML = '';
    for (const item of list) {
      const owned = !item.price || save.owned.includes(item.id);
      const equipped = (L[key] || list[0].id) === item.id;
      const b = document.createElement('button');
      b.className = 'acc' + (equipped ? ' sel' : '') + (owned ? '' : ' locked');
      // A picture of your character with this item on (dances get an icon).
      const view = key === 'model' ? 'body' : key === 'back' ? 'back' : 'head';
      const empty = /^(none|no)/.test(item.id);
      const pic = key === 'emote' || empty ? null : charPic({ ...L, [key]: item.id }, view);
      const art = pic ? `<img class="ath" alt="" src="${pic}">` : `<span class="ai">${ic(key === 'emote' ? 'dance' : 'none')}</span>`;
      b.innerHTML = `${art}<span class="an">${item.name}</span><span class="ap">${equipped ? 'Equipped' : owned ? 'Equip' : coin(item.price)}</span>`;
      if (!owned && save.coins < item.price) b.classList.add('poor');
      b.onclick = () => {
        if (!owned) {
          if (save.coins < item.price) { Sfx.portalDeny(); return; }
          save.coins -= item.price;
          save.owned.push(item.id);
          Sfx.coin();
        } else Sfx.click();
        L[key] = item.id;
        writeSave(save);
        buildLobby();
        if (key === 'emote') previewDance = { clip: item.id === 'cheer' ? null : 'emote_' + item.id, until: performance.now() + 6000, t: 0 };
      };
      grid.appendChild(b);
    }
  }
  rebuildPreview();
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  viewmodel.setAspect(w / h);
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  portals.setSize(size.x, size.y);
}
addEventListener('resize', resize);
resize();

// ---------- Screens ----------
function showScreen(id) {
  for (const s of ['menu', 'lobby', 'pause', 'results']) $(s).classList.toggle('hidden', s !== id);
  hud.show(id === null);
  document.body.classList.toggle('playing', id === null);
  touch.show(touchMode && id === null);
  if (id !== null) $('lockprompt').classList.add('hidden');
}

function buildLobby() {
  $('coin-count').textContent = save.coins;

  const up = $('upgrades');
  up.innerHTML = '';
  for (const u of UPGRADES) {
    const L = lvl(save, u.id);
    const row = document.createElement('div');
    row.className = 'upg';
    const pips = Array.from({ length: u.max }, (_, i) => `<i class="${i < L ? 'on' : ''}"></i>`).join('');
    const maxed = L >= u.max;
    const cost = upgradeCost(L);
    row.innerHTML = `<div class="name">${u.name}<br><small style="opacity:.6">${u.desc}</small></div><div class="lvl">${pips}</div>`;
    const b = document.createElement('button');
    b.innerHTML = maxed ? 'MAX' : coin(cost);
    b.disabled = maxed || save.coins < cost;
    b.onclick = () => {
      save.coins -= cost;
      save.upgrades[u.id] = L + 1;
      writeSave(save);
      Sfx.portalPlace();
      buildLobby();
    };
    row.appendChild(b);
    up.appendChild(row);
  }

  const cols = $('colors');
  cols.innerHTML = '';
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.style.background = c;
    if (c === save.color) b.classList.add('sel');
    b.onclick = () => { save.color = c; writeSave(save); buildLobby(); };
    cols.appendChild(b);
  }

  // Loadout: gun cards with pictures.
  const lo = $('loadout');
  lo.innerHTML = '';
  for (const [slot, list] of [['primary', PRIMARIES], ['secondary', SECONDARIES]]) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const id of list) {
      const b = card(WEAPONS[id].name, save.loadout[slot] === id, () => { save.loadout[slot] = id; writeSave(save); rebuildPreview(); buildLobby(); });
      if (thumbs.guns[id]) { const img = document.createElement('img'); img.src = thumbs.guns[id]; img.alt = ''; b.prepend(img); }
      else b.prepend(icon('gun'));
      row.appendChild(b);
    }
    lo.appendChild(row);
  }

  // Maps: picture cards.
  const mapsEl = $('maps');
  mapsEl.innerHTML = '';
  for (const id of [...MAP_IDS, 'random']) {
    const b = card(id === 'random' ? 'Random' : MAPS[id].name, id === (save.map || 'arena'), () => {
      save.map = id; writeSave(save);
      if (id !== 'random') world.load(id);
      buildLobby();
    });
    const t = document.createElement('div');
    t.className = 'thumb';
    if (id === 'random') { t.style.background = 'var(--panel-3)'; t.textContent = ''; b.appendChild(icon('random')); }
    else t.style.background = thumbs.maps[id] ? `url(${thumbs.maps[id]}) center / cover` : MAPS[id].theme.sky;
    b.prepend(t);
    mapsEl.appendChild(b);
  }

  // Difficulty: segmented control.
  const diff = $('difficulty');
  diff.innerHTML = '';
  for (const [id, d] of Object.entries({ ranked: { label: 'Ranked' }, ...DIFFICULTIES })) {
    const b = document.createElement('button');
    b.textContent = d.label;
    if (id === 'ranked') b.title = 'Bots match your rank. Win to climb, lose to drop.';
    if (id === (save.difficulty || 'normal')) b.classList.add('sel');
    b.onclick = () => { save.difficulty = id; writeSave(save); Sfx.click(); buildLobby(); };
    diff.appendChild(b);
  }

  buildCharacterPanel();
  buildGunsmith({ save, writeSave, thumbs, Sfx, skin: GUN_SKINS.find(s => s.id === save.gunSkin) || null, onChange: () => { rebuildPreview(); buildLobby(); } });
  buildTabs();
  buildLevel();
  buildShop();
  buildDaily();
  buildOnline();
  buildStats();

  // Modes: icon cards.
  if (!MODES[save.mode] || MODES[save.mode].hidden) save.mode = '1v1';
  const MODE_ICONS = { dm: 'ffa', '1v1': 'duel', '2v2': 'team', ffa: 'ffa', koth: 'koth', ctf: 'ctf', gungame: 'gungame', portalonly: 'portal' };
  const modes = $('modes');
  modes.innerHTML = '';
  for (const [id, m] of Object.entries(MODES)) {
    if (m.hidden) continue;
    const b = card(m.label, id === save.mode, () => { save.mode = id; writeSave(save); buildLobby(); });
    b.prepend(icon(MODE_ICONS[id] || 'play'));
    b.title = m.desc || '';
    modes.appendChild(b);
  }

  // Hero (left column) text.
  $('hero-name').textContent = save.look.name;
  $('hero-sub').textContent = `${WEAPONS[save.loadout.primary].name} · ${WEAPONS[save.loadout.secondary].name}`;
  const mapName = save.map === 'random' ? 'Random map' : (MAPS[save.map] || MAPS.arena).name;
  $('hero-mode').textContent = `${MODES[save.mode].label} · ${mapName} · ${save.difficulty === 'ranked' ? `Ranked · ${rankInfo(save.rating).name}` : matchDifficulty(save).label + ' bots'}`;
  $('mode-desc').textContent = (MODES[save.mode] || MODES['1v1']).desc || '';
  $('btn-tutorial').classList.toggle('new', !save.tutorialDone);
}

function card(label, selected, onClick) {
  const b = document.createElement('button');
  b.className = 'card' + (selected ? ' sel' : '');
  const l = document.createElement('div'); l.className = 'lbl'; l.textContent = label;
  b.appendChild(l);
  b.onclick = () => { Sfx.click(); onClick(); };
  return b;
}
function icon(name) { const i = document.createElement('div'); i.className = 'ico'; i.innerHTML = ic(name); return i; }

// ---------- Lobby tabs ----------
let currentTab = 'play';
try { currentTab = localStorage.getItem('portal-duel-tab') || 'play'; } catch (e) { /* ignore */ }
function buildTabs() {
  for (const b of document.querySelectorAll('#tabs button')) {
    b.classList.toggle('sel', b.dataset.tab === currentTab);
    b.title = b.textContent.replace(/[^\p{L}\s]/gu, '').trim(); // name on hover (small screens show icons only)
    b.onclick = () => {
      currentTab = b.dataset.tab;
      try { localStorage.setItem('portal-duel-tab', currentTab); } catch (e) { /* ignore */ }
      Sfx.click();
      buildLobby();
    };
  }
  for (const s of document.querySelectorAll('.tab-body > section')) s.classList.toggle('active', s.dataset.tab === currentTab);
}

function buildLevel() {
  const li = levelInfo(save.xp || 0);
  $('lvl-num').textContent = li.level;
  $('xp-fill').style.width = (100 * li.into / li.need) + '%';
  $('xp-text').textContent = `Level ${li.level} · ${li.into} / ${li.need} XP`;
  const rk = rankInfo(save.rating);
  $('rank-icon').textContent = rk.name[0];
  $('rank-icon').style.background = rk.color;
  $('rank-text').textContent = `${rk.name} · ${rk.rp} RP`;
  $('rank-fill').style.width = (100 * rk.into) + '%';
  $('rank-fill').style.background = rk.color;
  $('daily-dot').classList.toggle('hidden', !dailyReward(save).canClaim);
}

// ---------- Shop ----------
function shopItem(item, equipped, swatch, onEquip) {
  const d = document.createElement('div');
  d.className = 'item' + (equipped ? ' sel' : '');
  const lvl = levelInfo(save.xp || 0).level;
  const have = owns(save, item);
  d.innerHTML = `<div class="swatch" style="background:${swatch}"></div><div>${item.name}</div>`;
  const b = document.createElement('button');
  if (equipped) { b.textContent = 'Equipped'; b.disabled = true; }
  else if (have) { b.textContent = 'Equip'; b.onclick = () => { onEquip(); writeSave(save); Sfx.click(); buildLobby(); }; }
  else if (item.level) { b.innerHTML = `${ic('lock')} Level ${item.level}`; b.disabled = true; }
  else if (item.weekly) { b.innerHTML = `${ic('trophy')} Weekly reward`; b.disabled = true; }
  else {
    b.innerHTML = coin(item.price);
    b.disabled = save.coins < item.price;
    b.onclick = () => { save.coins -= item.price; save.owned.push(item.id); onEquip(); writeSave(save); Sfx.coin(); buildLobby(); };
  }
  d.appendChild(b);
  return d;
}

function buildShop() {
  const skins = $('shop-skins'); skins.innerHTML = '';
  for (const s of GUN_SKINS) {
    const sw = s.color === 'rainbow' ? 'linear-gradient(90deg,#f44,#fd4,#4f6,#4cf,#a6f)' : s.color === 'portal' ? save.color : (s.color || '#3a3d48');
    skins.appendChild(shopItem(s, (save.gunSkin || 'default') === s.id, sw, () => { save.gunSkin = s.id; }));
  }
  const fx = $('shop-fx'); fx.innerHTML = '';
  const fxSwatch = { none: 'repeating-linear-gradient(45deg,#2a2f36 0 6px,#1b1f24 6px 12px)', sparks: '#ff7040', confetti: 'linear-gradient(90deg,#f44,#fd4,#4f6,#4cf)', pixels: save.color, ghost: '#dde', vortex: `radial-gradient(${save.color}, #000)` };
  for (const k of KILL_FX) fx.appendChild(shopItem(k, (save.killFx || 'none') === k.id, fxSwatch[k.id], () => { save.killFx = k.id; }));
}

// ---------- Daily ----------
function buildDaily() {
  const info = dailyReward(save);
  const box = $('daily-reward');
  const days = info.rewards.map((r, i) => {
    const day = i + 1;
    const cls = day < info.day || (!info.canClaim && day === info.day) ? 'done' : day === info.day ? 'today' : '';
    return `<div class="${cls}">Day ${day}<b>${coin(r)}</b>${GIFT_DAYS.includes(day) ? '<small>+ gun skin</small>' : ''}</div>`;
  }).join('');
  box.innerHTML = `<div class="daily-days">${days}</div>`;
  const b = document.createElement('button');
  b.className = 'big';
  b.style.marginTop = '10px';
  b.innerHTML = info.canClaim ? `Claim ${coin(info.amount)}` : 'Come back tomorrow!';
  b.disabled = !info.canClaim;
  b.onclick = () => { const got = claimDailyReward(save); if (got) { writeSave(save); Sfx.coin(); if (got.item) showGift(got.item); buildLobby(); } };
  box.appendChild(b);

  const ch = $('challenges'); ch.innerHTML = '';
  for (const c of dailyChallenges(save)) {
    const d = document.createElement('div');
    d.className = 'challenge' + (c.done ? ' done' : '');
    d.innerHTML = `<div class="t">${c.done ? ic('check') + ' ' : ''}${c.text}<div class="bar"><i style="width:${100 * c.progress / c.target}%"></i></div></div><small>${c.progress}/${c.target}</small><span class="rw">${coin(c.reward)}</span>`;
    ch.appendChild(d);
  }
  // Weekly: bigger challenges, and an exclusive gun skin for finishing all three.
  const wk = weeklyChallenges(save), skin = weeklySkin(wk.week), left = daysLeftInWeek();
  const wEl = $('weekly'); wEl.innerHTML = '';
  for (const c of wk.list) {
    const d = document.createElement('div');
    d.className = 'challenge' + (c.done ? ' done' : '');
    d.innerHTML = `<div class="t">${c.done ? ic('check') + ' ' : ''}${c.text}<div class="bar"><i style="width:${100 * c.progress / c.target}%"></i></div></div><small>${c.progress}/${c.target}</small><span class="rw">${coin(c.reward)}</span>`;
    wEl.appendChild(d);
  }
  const r = document.createElement('div');
  r.className = 'weekly-reward' + (wk.claimed ? ' got' : '');
  r.innerHTML = `<span class="swatch" style="background:${skin.color}"></span><div><b>${wk.claimed ? 'Unlocked: ' : 'Finish all 3: '}${skin.name} gun skin</b><small>${wk.claimed ? 'Equip it in the Shop.' : `Exclusive — only this week · ${left} day${left > 1 ? 's' : ''} left`}</small></div>`;
  wEl.appendChild(r);
  writeSave(save);
}

// ---------- Stats ----------
function buildStats() {
  const s = { matches: 0, wins: 0, kills: 0, deaths: 0, portalKills: 0, headshots: 0, shots: 0, hits: 0, grenadeKills: 0, rounds: 0, ...(save.stats || {}) };
  const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '–';
  const rows = [
    ['Level', levelInfo(save.xp || 0).level], ['Matches', s.matches], ['Wins', s.wins], ['Win rate', pct(s.wins, s.matches)],
    ['Kills', s.kills], ['Deaths', s.deaths], ['K/D', s.deaths ? (s.kills / s.deaths).toFixed(2) : s.kills],
    ['Portal kills', s.portalKills], ['Headshot kills', s.headshots], ['Grenade kills', s.grenadeKills],
    ['Accuracy', pct(s.hits, s.shots)], ['Rounds won', s.rounds],
  ];
  $('stats').innerHTML = rows.map(([k, v]) => `<div><b>${v}</b><small>${k}</small></div>`).join('');
  if (currentTab === 'stats') buildLeaderboard();
}

// ---------- Leaderboard ----------
let lbKey = 'rp';
async function buildLeaderboard(force = false) {
  for (const b of document.querySelectorAll('#lb-seg button')) {
    b.classList.toggle('sel', b.dataset.k === lbKey);
    b.onclick = () => { lbKey = b.dataset.k; Sfx.click(); buildLeaderboard(); };
  }
  const el = $('leaderboard');
  const data = await fetchBoard(force);
  if (!data) { el.innerHTML = '<p class="hint left">The global leaderboard is coming soon.</p>'; return; }
  const list = data[lbKey] || [], me = myTag(save);
  if (!list.length) { el.innerHTML = '<p class="hint left">No scores yet — play a match to be first!</p>'; return; }
  el.innerHTML = list.slice(0, 20).map((e, i) => {
    const v = lbKey === 'rp' ? `${e.rp} RP` : `${e.kills} kills`;
    return `<div class="${e.tag === me ? 'me' : ''}"><span class="n">${i + 1}</span><span class="who">${escapeHtml(e.name)}${e.tag === me ? ' (you)' : ''}</span><b>${v}</b></div>`;
  }).join('');
  const mine = list.findIndex(e => e.tag === me);
  if (mine >= 20) el.innerHTML += `<div class="me"><span class="n">${mine + 1}</span><span class="who">${escapeHtml(save.look.name)} (you)</span><b>${lbKey === 'rp' ? save.rating : (save.stats || {}).kills}</b></div>`;
}

// Sound is off while an ad plays, and whenever CrazyGames' mute setting is on (it wins over ours).
let adPlaying = false;
const applyMute = () => setMuted(adPlaying || SDK.muteAudio);
setAdAudioHooks(() => { adPlaying = true; applyMute(); input.enabled = false; }, () => { adPlaying = false; applyMute(); if (state === 'playing') input.enabled = true; });

// Daily reward popup: once per visit, when today's reward hasn't been claimed (not on the very first visit).
let dailyShown = false;
function offerDaily() {
  if (dailyShown || state !== 'lobby' || !((save.stats || {}).matches)) return;
  const info = dailyReward(save);
  if (!info.canClaim) return;
  dailyShown = true;
  const gift = GIFT_DAYS.includes(info.day);
  $('daily-pop-text').innerHTML = `Day ${info.day} of your streak: ${coin(info.amount)}${gift ? ' <b>+ a free gun skin</b>' : ''}`;
  $('daily-pop').classList.remove('hidden');
}
$('daily-pop-claim').onclick = () => {
  $('daily-pop').classList.add('hidden');
  const got = claimDailyReward(save);
  if (!got) return;
  writeSave(save); Sfx.coin();
  if (got.item) showGift(got.item);
  buildLobby();
};
function showGift(item) {
  hud.toast(`New gun skin: ${item.name}! Equip it in the Shop.`, '#ffb21e');
  $('gift-pop-text').textContent = `You got the ${item.name} gun skin. Equip it in the Shop.`;
  $('gift-pop').classList.remove('hidden');
}
$('gift-pop-ok').onclick = () => $('gift-pop').classList.add('hidden');

function goLobby() {
  clearAgain();
  Music.play('menu');
  state = 'lobby';
  input.enabled = false;
  if (MAPS[save.map]) world.load(save.map);
  buildSettings();
  input.unlock();
  buildLobby();
  showScreen('lobby');
  setTimeout(offerDaily, 400);
}

// opts: { map, online: { room, roster } } for online matches; first: the very first match (easy bots + tips).
let lastStart = null;
function startMatch(modeId = save.mode, opts = {}) {
  if (match) match.dispose();
  hud.clear();
  clearAgain();
  lastStart = opts.online ? null : { modeId, opts: { map: opts.map } };
  let mapId = opts.map || (save.map === 'random' ? MAP_IDS[Math.floor(Math.random() * MAP_IDS.length)] : (MAPS[save.map] ? save.map : 'arena'));
  if (modeId === 'tutorial' || opts.first) mapId = 'arena';
  world.load(mapId);
  const s = opts.first ? { ...save, difficulty: 'easy' } : save; // (Match only reads the save)
  match = new Match({ scene, renderer, camera, world, portals, effects, viewmodel, input, hud }, modeId, s, onMatchEnd, opts.online || null);
  if (opts.first) { match.firstMatch = true; match.startTips(); }
  Music.play('battle');
  state = 'playing';
  input.enabled = true;
  input.reset();
  showScreen(null);
  if (!touchMode) input.lock();
  SDK.gameplayStart();
}

function onMatchEnd(res) {
  if (res.aborted) {
    // Online match ended early (host left / connection lost).
    if (match) { match.dispose(); match = null; }
    leaveRoom();
    currentTab = 'online';
    goLobby();
    onlineStatus(res.reason || 'Connection lost.', true);
    return;
  }
  const online = !!(match && match.online);
  if (res.tutorial) {
    const first = !save.tutorialDone;
    save.tutorialDone = true;
    if (first) { save.coins += 100; save.xp = (save.xp || 0) + 50; }
    writeSave(save);
    SDK.gameplayStop();
    state = 'results';
    input.enabled = false;
    input.unlock();
    $('results-title').textContent = 'TUTORIAL COMPLETE!';
    $('results-title').style.color = '#7cf';
    $('results-detail').innerHTML = first ? `<div>${coin('+100')} coins · ${ic('star')} <b>+50</b> XP</div><div>Now try a real match!</div>` : '<div>Nice! Now try a real match.</div>';
    lastStart = { modeId: save.mode, opts: {} };
    showScreen('results');
    showAgain(false);
    Sfx.win();
    return;
  }
  save.coins += res.coins;
  const prog = applyMatch(save, res);
  const ranked = !online && save.difficulty === 'ranked' && !(match && match.firstMatch) ? applyRanked(save, res) : null;
  writeSave(save);
  submitScore(save).then(() => fetchBoard(true)); // global leaderboard (quietly does nothing if it isn't set up)
  SDK.gameplayStop();
  if (res.won) SDK.happyTime();
  state = 'results';
  input.enabled = false;
  input.unlock();
  $('results-title').textContent = res.won ? 'VICTORY!' : 'DEFEAT';
  $('results-title').style.color = res.won ? '#7f7' : '#f77';
  const e = res.earned, li = levelInfo(save.xp);
  let html = `<div>Kills <b>${e.kills}</b> · Portal kills <b>${e.portalKills}</b> · Headshots <b>${e.headshots}</b> · Rounds won <b>${e.rounds}</b></div>`;
  html += `<div>${coin('+' + res.coins)} coins · ${ic('star')} <b>+${prog.xp}</b> XP</div>`;
  html += `<div class="xpbar"><i style="width:${100 * li.into / li.need}%"></i></div><small>Level ${li.level} · ${li.into} / ${li.need} XP</small>`;
  if (ranked) {
    const r = ranked.rank;
    html += `<div class="rp ${ranked.delta >= 0 ? 'up' : 'down'}"><b style="color:${r.color}">${r.name}</b> · ${ranked.after} RP <b>${ranked.delta >= 0 ? '+' : ''}${ranked.delta}</b></div>`;
    html += `<div class="xpbar rpbar"><i style="width:${100 * r.into}%;background:${r.color}"></i></div>`;
    if (ranked.rankUp) html += `<div class="lvlup">RANK UP! ${r.name}</div>`;
    if (ranked.rankDown) html += `<div class="ch">Dropped to ${r.name}</div>`;
  }
  for (const l of prog.levelUps) html += `<div class="lvlup">LEVEL UP! Level ${l.level} · ${coin('+' + l.coins)}</div>`;
  for (const c of prog.weeklyDone || []) html += `<div class="ch">${ic('trophy')} Weekly challenge done: ${c.text} · ${coin('+' + c.reward)}</div>`;
  if (prog.weeklySkin) html += `<div class="lvlup">EXCLUSIVE UNLOCKED: ${prog.weeklySkin.name} gun skin!</div>`;
  for (const c of prog.challengesDone) html += `<div class="ch">${ic('check')} Challenge done: ${c.text} · ${coin('+' + c.reward)}</div>`;
  // What's next: the next unlock, and tomorrow's daily reward (reasons to keep playing / come back).
  const nx = nextLevelUnlock(save);
  if (nx) html += `<div class="next">${ic('star')} Level ${nx.level} unlocks <b>${nx.name}</b> · ${li.need - li.into} XP to level ${li.level + 1}</div>`;
  const tm = tomorrowReward(save), daily = dailyReward(save);
  html += daily.canClaim ? `<div class="next">${ic('coin')} Your daily reward is waiting in the lobby!</div>`
    : `<div class="next">${ic('daily')} Come back tomorrow: day ${tm.day} reward ${coin(tm.coins)}${tm.gift ? ' <b>+ a free gun skin</b>' : ''}</div>`;
  $('results-detail').innerHTML = html;
  if (prog.levelUps.length) setTimeout(() => Sfx.levelUp(), 600);
  showScreen('results');
  $('results').classList.toggle('over-outro', !!(match && match.state === 'outro'));
  offerReward(online ? 0 : res.coins);
  showAgain(!online);
  // Public room host: carry on by itself (other players are waiting for the next match).
  if (online && room && room.isHost && room.isPublic) setTimeout(() => { if (state === 'results') $('btn-continue').onclick(); }, 9000);
}

function pause() {
  if (state !== 'playing') return;
  state = 'paused';
  input.enabled = false;
  buildSettings();
  input.reset();
  showScreen('pause');
  SDK.gameplayStop();
}

function resume() {
  state = 'playing';
  input.enabled = true;
  showScreen(null);
  if (!touchMode) input.lock();
  SDK.gameplayStart();
}

document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement && state === 'playing' && !touchMode && !pads.active) pause();
});
// Clicking the game while playing re-grabs the mouse (e.g. after a failed lock).
canvas.addEventListener('click', () => { if (!touchMode && state === 'playing' && !input.locked) input.lock(); });
$('lockprompt').addEventListener('click', () => { Sfx.unlock(); if (state === 'playing') input.lock(); });
// If the mouse somehow gets grabbed while a menu is open, give it back.
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement && state !== 'playing') input.unlock(); });

// Switch between mouse and touch controls based on what the player actually uses.
function setTouchMode(on) {
  if (on === touchMode) return;
  touchMode = on;
  document.body.classList.toggle('touch', on);
  touch.show(on && state === 'playing');
  if (on) input.unlock();
}
addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') setTouchMode(true);
  else if (e.pointerType === 'mouse' && touchMode) {
    setTouchMode(false);
    if (state === 'playing') input.lock();
  }
}, true);

$('btn-play').onclick = () => {
  Sfx.unlock();
  if (touchMode && !SDK.onCrazyGames) {
    // Full screen + landscape where the browser allows it (CrazyGames has its own full screen).
    const el = document.documentElement;
    try { (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el)?.catch?.(() => {}); } catch (e) { /* ignore */ }
    try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (e) { /* ignore */ }
  }
  goLobby();
};
// First visit: show "New to Portal Duel?" straight away (tutorial or match: one click to play).
// First visit: straight into an easy Deathmatch with tips (no menus first). The tutorial is offered later.
let firstStarted = false;
async function startFirstIfNew() {
  if (firstStarted || save.tutorialDone || save.tutorialOffered || ((save.stats || {}).matches) || state !== 'lobby') return false;
  firstStarted = true;
  save.tutorialOffered = true; save.mode = 'dm'; writeSave(save);
  await models;
  if (state !== 'lobby') return false;
  startMatch('dm', { first: true });
  return true;
}
function offerTutorialIfNew() {
  if (save.tutorialDone || save.tutorialOffered || ((save.stats || {}).matches) || state !== 'lobby') return false;
  save.tutorialOffered = true; writeSave(save);
  if (touchMode) $('intro').querySelector('.intro-steps div').innerHTML = `<b>${ic('portal')}</b><span>tap PORTAL to aim one<br>(tap again to place it)</span>`;
  $('intro').classList.remove('hidden');
  return true;
}
$('btn-start').onclick = async () => {
  Sfx.unlock();
  if (offerTutorialIfNew()) return;
  const b = $('btn-start');
  b.disabled = true; b.textContent = 'LOADING...';
  await models;
  b.disabled = false; b.textContent = 'START MATCH';
  startMatch();
};
$('btn-start-top').onclick = () => $('btn-start').onclick();
$('intro-tut').onclick = async () => { $('intro').classList.add('hidden'); Sfx.unlock(); await models; startMatch('tutorial'); };
$('intro-skip').onclick = () => { $('intro').classList.add('hidden'); $('btn-start').onclick(); };
$('btn-tutorial').onclick = async () => { Sfx.unlock(); await models; startMatch('tutorial'); };
$('btn-resume').onclick = resume;
$('btn-quit').onclick = () => {
  const wasOnline = !!(match && match.online);
  if (match) { match.dispose(); match = null; }
  if (wasOnline) { leaveRoom(); currentTab = 'online'; }
  goLobby();
};
// Optional rewarded video after a match: double the coins you just earned. Only when an ad
// can actually play (CrazyGames, no ad blocker); one per match; then no extra ad on CONTINUE.
let rewardCoins = 0, rewardWatched = false;
async function offerReward(coins) {
  rewardCoins = coins; rewardWatched = false;
  const b = $('btn-reward');
  b.classList.add('hidden');
  if (coins <= 0 || !(await SDK.canRewarded())) return;
  if (state !== 'results') return;
  b.querySelector('span').textContent = `Watch a video: +${coins} coins`;
  b.disabled = false;
  b.classList.remove('hidden');
}
$('btn-reward').onclick = async () => {
  clearAgain();
  const b = $('btn-reward');
  b.disabled = true; $('btn-continue').disabled = true;
  const ok = await SDK.rewardedAd();
  $('btn-continue').disabled = false;
  b.classList.add('hidden');
  if (ok && rewardCoins > 0) {
    save.coins += rewardCoins; writeSave(save); Sfx.coin();
    rewardWatched = true;
    $('results-detail').insertAdjacentHTML('beforeend', `<div class="lvlup">${coin('+' + rewardCoins)} bonus coins!</div>`);
  }
};

// PLAY AGAIN: the same match again straight away (after the between-matches ad).
// It starts by itself after a short countdown unless you pick something else.
let againT = null;
function clearAgain() { if (againT) { clearInterval(againT); againT = null; } }
function showAgain(on) {
  clearAgain();
  const b = $('btn-again');
  b.classList.toggle('hidden', !on || !lastStart);
  $('btn-continue').textContent = on && lastStart ? 'LOBBY' : 'CONTINUE';
  if (!on || !lastStart) return;
  b.disabled = false;
  if (lastStart.modeId === 'tutorial') lastStart = { modeId: save.mode, opts: {} };
  let n = 15;
  const label = () => { b.innerHTML = `${ic('play')} PLAY AGAIN <small>${n}</small>`; };
  label();
  againT = setInterval(() => {
    if (state !== 'results' || adPlaying) return;
    if (--n <= 0) { clearAgain(); b.onclick(); } else label();
  }, 1000);
}
$('btn-again').onclick = async () => {
  clearAgain();
  if (state !== 'results' || !lastStart) return;
  const b = $('btn-again'); b.disabled = true;
  $('btn-reward').classList.add('hidden');
  if (match) { match.dispose(); match = null; }
  if (!rewardWatched) await SDK.midgameAd();
  rewardWatched = false;
  b.disabled = false;
  startMatch(lastStart.modeId, lastStart.opts);
};

$('btn-continue').onclick = async () => {
  clearAgain();
  $('btn-reward').classList.add('hidden');
  const wasOnline = !!(match && match.online);
  if (match) { match.dispose(); match = null; }
  if (wasOnline && room) {
    // Back to the room (no ad, friends are waiting).
    if (room.isHost) { room.started = false; room.sendLobby(); }
    currentTab = 'online';
    goLobby();
    scheduleAutoStart();
    return;
  }
  if (!rewardWatched) await SDK.midgameAd(); // (never two ads in one break)
  rewardWatched = false;
  goLobby();
};

// ---------- Online rooms ----------
let room = null;
const ONLINE_MODES = Object.entries(MODES).filter(([, m]) => !m.hidden).map(([id]) => id);
const slotsFor = (modeId) => { const M = MODES[modeId]; return M.ffa ? M.count : M.teams.flat().length; };
const me = () => ({ name: save.look.name, look: save.look, color: save.color, loadout: playerLoadout(save), gunSkin: save.gunSkin });

function onlineStatus(text, err = false) {
  const el = $('on-status');
  el.textContent = text || '';
  el.classList.toggle('err', err);
}

// Closing or leaving the page: say goodbye right away, so the others don't wait for a timeout.
addEventListener('pagehide', () => { try { if (room) room.leave(); } catch (e) { /* ignore */ } });

function leaveRoom() {
  clearTimeout(autoStartT);
  if (room) { room.leave(); SDK.leftRoom(); }
  room = null;
}
// Keep CrazyGames up to date about our private room (its Invite / Join buttons use this).
function syncRoomToSDK() {
  if (!room || !room.code || room.isPublic || room.code.startsWith('Q')) return;
  SDK.updateRoom(room.code, room.players.length < 6);
}

function bindRoom(r) {
  r.on('players', () => { syncRoomToSDK(); if (state === 'lobby') buildOnline(); });
  r.on('message', (msg) => { if (msg.t === 'start' && !r.isHost) startOnline(msg); });
  r.on('closed', (why) => {
    if (match && match.online) return; // the match shows it
    leaveRoom();
    onlineStatus(why, true);
    if (state === 'lobby') buildOnline();
  });
  r.on('error', (why) => onlineStatus(why, true));
  // Host: someone joined while a match is on. They take over a bot straight away.
  r.on('joined', (id) => {
    if (!r.isHost || !match || !match.online || match.state === 'outro' || match.state === 'done') return;
    const p = r.players.find(q => q.id === id);
    if (!p || !match.lateJoin(p)) return; // no free spot: they wait for the next match
    r.sendTo(id, { t: 'start', mode: match.modeId, map: world.mapId, roster: match.online.roster, snap: match.snapshot() });
  });
}

// Who plays on which team. Players alternate teams; bots fill the empty spots.
function makeRoster(modeId, players) {
  const M = MODES[modeId];
  const slots = M.ffa
    ? Array.from({ length: M.count }, (_, i) => ({ team: i, bodyColor: FFA_COLORS[i] }))
    : M.teams.flatMap((members, team) => members.map(() => ({ team, bodyColor: TEAM_COLORS[team] })));
  const free = [...slots], roster = [];
  // Players who picked a team go there first (if it has room); the rest fill the smaller team.
  const order = [...players.filter(p => p.team === 0 || p.team === 1), ...players.filter(p => p.team !== 0 && p.team !== 1)];
  const count = [0, 0];
  order.forEach((p) => {
    let k = 0;
    if (!M.ffa) {
      const want = p.team === 0 || p.team === 1 ? p.team : (count[0] <= count[1] ? 0 : 1);
      k = free.findIndex(s => s.team === want);
      if (k < 0) k = free.findIndex(s => s.team === 1 - want);
    }
    if (k < 0) k = 0;
    const slot = free.splice(k, 1)[0];
    if (!M.ffa) count[slot.team]++;
    roster.push({ ...slot, owner: p.id, bot: false, name: p.name, look: p.look, color: p.color, loadout: p.loadout, gunSkin: p.gunSkin });
  });
  const diff = matchDifficulty(save);
  const used = new Set(players.map(p => p.color));
  const botColors = COLORS.filter(c => !used.has(c));
  free.forEach((slot, i) => {
    const name = BOT_NAMES[i % BOT_NAMES.length] + ' (bot)';
    roster.push({ ...slot, owner: 'h', bot: true, name, look: randomLook(name), color: botColors[i % botColors.length] || COLORS[i % COLORS.length],
      loadout: botLoadout(diff), gunSkin: null });
  });
  roster.forEach((e, i) => { e.id = i; });
  return roster;
}

async function startOnline(msg) {
  await models;
  clearTimeout(autoStartT);
  startMatch(msg.mode, { map: msg.map, online: { room, roster: msg.roster } });
  if (msg.snap) match.applySnapshot(msg.snap); // joined a match already going
}

// Host: start a match for everyone in the room.
async function hostStart() {
  if (!room || !room.isHost) return;
  await models;
  if (!room || room.players.length > slotsFor(room.mode)) return;
  const map = room.map === 'random' ? MAP_IDS[Math.floor(Math.random() * MAP_IDS.length)] : (MAPS[room.map] ? room.map : 'arena');
  const msg = { t: 'start', mode: room.mode, map, roster: makeRoster(room.mode, room.players) };
  room.started = true;
  room.broadcast(msg);
  startOnline(msg);
}

// ---------- Quick match ----------
// Public rooms have fixed codes per mode (e.g. QF1..QF8 for free for all). Try to join each in
// turn; the first free code becomes your own public room, and other players drop into it.
const QUICK_MODES = { ffa: 'F', '2v2': 'T', koth: 'K', ctf: 'C', gungame: 'G' };
const QUICK_ROOMS = 8;
let autoStartT = null, searching = false;

async function quickMatch(mode) {
  if (searching) return;
  searching = true;
  leaveRoom();
  $('btn-quick').disabled = true;
  try {
    for (let n = 1; n <= QUICK_ROOMS; n++) {
      const code = 'Q' + QUICK_MODES[mode] + n;
      onlineStatus(`Looking for a match… (${n}/${QUICK_ROOMS})`);
      const r = new Room();
      bindRoom(r);
      try {
        await r.join(code, me(), 7000);
        room = r;
        onlineStatus('Joined! Getting you into the match…');
        buildOnline();
        return;
      } catch (e) {
        r.leave();
        if (e.code === 'network') throw e;
        if (e.code !== 'not-found') continue; // full or not answering: try the next one
      }
      // Nobody is using this code: open it as a public room and start playing (bots fill in).
      const h = new Room();
      bindRoom(h);
      try {
        await h.host(me(), 0, code);
        h.isPublic = true;
        h.setSettings(mode, 'random');
        room = h;
        buildOnline();
        onlineStatus('No one around yet — you are playing bots. Players who join take over a bot.');
        await hostStart();
        return;
      } catch (e) {
        h.leave();
        if (e.code === 'taken') { n--; continue; } // someone opened it a moment ago: join it instead
        throw e;
      }
    }
    onlineStatus('All public rooms are full. Try another mode or create a room.', true);
  } catch (e) {
    leaveRoom();
    onlineStatus(e.message, true);
  } finally {
    searching = false;
    $('btn-quick').disabled = false;
  }
}

// Public rooms keep going on their own: the next match starts a few seconds after the last.
function scheduleAutoStart() {
  clearTimeout(autoStartT);
  if (!room || !room.isHost || !room.isPublic) return;
  let n = 5;
  const tick = () => {
    if (!room || !room.isPublic || state !== 'lobby') return;
    if (n <= 0) { hostStart(); return; }
    onlineStatus(`Next match in ${n}…`);
    n--;
    autoStartT = setTimeout(tick, 1000);
  };
  tick();
}

function buildOnline() {
  const inRoom = !!(room && room.myId);
  $('on-start').classList.toggle('hidden', inRoom);
  $('on-room').classList.toggle('hidden', !inRoom);
  if (!inRoom) return;
  $('room-code').textContent = room.code;
  const mode = MODES[room.mode] || MODES['2v2'];
  const roster = makeRoster(room.mode, room.players.slice(0, slotsFor(room.mode)));
  const canPick = !mode.ffa && !room.isPublic && !room.code.startsWith('Q');
  const card = (r, p) => {
    const team = !r ? 'waiting (too many for this mode)' : mode.ffa ? 'free for all' : r.team === 0 ? 'Blue team' : 'Red team';
    const name = p ? `${escapeHtml(p.name)}${p.id === room.myId ? ' (you)' : ''}${p.id === 'h' ? ' (host)' : ''}` : 'Bot';
    // The host can move anyone by clicking them.
    const move = canPick && p && room.isHost && r ? ` data-move="${p.id}" title="Click to move to the other team"` : '';
    return `<div style="--c:${r ? r.bodyColor : '#888'}"${move}>${name}<small>${team}</small></div>`;
  };
  if (canPick) {
    // Two columns, one per team, with a button to join each.
    const col = (t) => `<div class="team-col t${t}"><div class="team-head">${t === 0 ? 'Blue team' : 'Red team'}`
      + `<button data-team="${t}"${(roster.find(r => r.owner === room.myId && !r.bot) || {}).team === t ? ' disabled' : ''}>Join</button></div>`
      + roster.filter(r => r.team === t).map(r => card(r, r.bot ? null : room.players.find(p => p.id === r.owner))).join('') + '</div>';
    const waiting = room.players.filter(p => !roster.some(r => r.owner === p.id && !r.bot));
    $('room-players').innerHTML = `<div class="team-cols">${col(0)}${col(1)}</div>` + waiting.map(p => card(null, p)).join('');
    for (const b of $('room-players').querySelectorAll('[data-team]')) b.onclick = () => { Sfx.click(); room.pickTeam(+b.dataset.team); };
    for (const d of $('room-players').querySelectorAll('[data-move]')) d.onclick = () => {
      const r = roster.find(x => x.owner === d.dataset.move && !x.bot);
      Sfx.click(); room.setTeam(d.dataset.move, r ? 1 - r.team : 0);
    };
  } else {
    $('room-players').innerHTML = room.players.map(p => card(roster.find(r => r.owner === p.id && !r.bot), p)).join('')
      + roster.filter(r => r.bot).map(r => card(r, null)).join('');
  }
  const set = $('room-settings');
  const mapName = room.map === 'random' ? 'Random' : (MAPS[room.map] || MAPS.arena).name;
  if (room.isHost) {
    set.innerHTML = `<select id="room-mode">${ONLINE_MODES.map(id => `<option value="${id}"${id === room.mode ? ' selected' : ''}>${MODES[id].label} (${slotsFor(id)} players)</option>`).join('')}</select>`
      + `<select id="room-map">${[...MAP_IDS, 'random'].map(id => `<option value="${id}"${id === room.map ? ' selected' : ''}>${id === 'random' ? 'Random map' : MAPS[id].name}</option>`).join('')}</select>`;
    $('room-mode').onchange = (e) => { room.setSettings(e.target.value, room.map); buildOnline(); };
    $('room-map').onchange = (e) => { room.setSettings(room.mode, e.target.value); buildOnline(); };
    const tooMany = room.players.length > slotsFor(room.mode);
    $('btn-room-start').classList.remove('hidden');
    $('btn-room-start').disabled = tooMany;
    if (!room.isPublic) onlineStatus(tooMany ? `Too many players for ${mode.label}. Pick a bigger mode.` : room.players.length < 2 ? 'Waiting for friends to join… (or start now with bots)' : 'Ready!');
  } else {
    set.innerHTML = `<div class="hint left">${mode.label} · ${mapName} — the host picks the mode and map.</div>`;
    $('btn-room-start').classList.add('hidden');
    onlineStatus(room.code.startsWith('Q') ? 'Public room — the next match starts soon…' : 'Waiting for the host to start…');
  }
}

const escapeHtml = (t) => String(t).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

$('btn-create').onclick = async () => {
  Sfx.click();
  leaveRoom();
  room = new Room();
  bindRoom(room);
  onlineStatus('Creating room…');
  $('btn-create').disabled = true;
  try {
    await room.host(me());
    room.setSettings(ONLINE_MODES.includes(save.mode) ? save.mode : '2v2', save.map || 'arena');
    syncRoomToSDK();
    buildOnline();
  } catch (e) { leaveRoom(); onlineStatus(e.message, true); }
  $('btn-create').disabled = false;
};
$('btn-join').onclick = async () => {
  Sfx.click();
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length < 5) { onlineStatus('Enter the 5-letter room code.', true); return; }
  leaveRoom();
  room = new Room();
  bindRoom(room);
  onlineStatus('Joining…');
  $('btn-join').disabled = true;
  try { await room.join(code, me()); syncRoomToSDK(); buildOnline(); }
  catch (e) { leaveRoom(); onlineStatus(e.message, true); }
  $('btn-join').disabled = false;
};
$('join-code').onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') $('btn-join').onclick(); };
$('btn-copy').onclick = () => {
  // On CrazyGames: a link that opens the game straight into this room. Elsewhere: the code.
  const link = room && SDK.inviteLink(room.code);
  navigator.clipboard?.writeText(link || (room ? room.code : '')).then(() => onlineStatus(link ? 'Invite link copied! Send it to your friends.' : 'Code copied! Send it to your friends.')).catch(() => {});
};
$('btn-leave').onclick = () => { Sfx.click(); leaveRoom(); onlineStatus(''); buildOnline(); };
$('btn-room-start').onclick = () => { Sfx.unlock(); hostStart(); };
$('btn-quick').onclick = () => { Sfx.unlock(); quickMatch($('quick-mode').value); };

// ---------- Loop ----------
const clock = new THREE.Clock();
const menuCam = { t: 0 };

let lastFrame = 0;
function frame(now = performance.now()) {
  requestAnimationFrame(frame);
  // FPS limit (Settings): skip this screen refresh if the last frame was too recent.
  // Carry over the leftover time so e.g. 120 on a 144 Hz screen gives ~120, not 72.
  const limit = save.settings.fpsLimit || 0;
  if (limit) {
    if (now < lastFrame - 1) return;               // lastFrame = when the next frame is due
    lastFrame = Math.max(lastFrame + 1000 / limit, now);
  }
  const dt = Math.min(clock.getDelta(), 1 / 30);
  pads.lookSpeed = save.settings.padSens ?? 1;
  input.assist = (touchMode || pads.active) && save.settings.aimAssist !== false;
  input.autoFire = touchMode && input.assist && save.settings.autoFire !== false;
  pads.poll(dt, state === 'playing' && input.enabled);
  // Controller rumble when you get hit.
  if (match && match.player && state === 'playing') {
    const hp = match.player.hp;
    if (padHp !== null && hp < padHp - 1) pads.rumble(Math.min(1, (padHp - hp) / 40), 0.4, 140);
    padHp = hp;
  } else padHp = null;

  if (match && (state === 'playing' || (state === 'paused' && match.online) || (state === 'results' && match.state === 'outro'))) {
    match.update(dt);
    if (touchMode) touch.update(match);
  }
  // Mouse players: if the game doesn't have the mouse yet, ask for a click.
  // Only while actually playing (the match may have just ended during update()).
  $('lockprompt').classList.toggle('hidden', state !== 'playing' || touchMode || input.locked || pads.active || match?.state === 'outro');

  if (match && (state === 'playing' || state === 'paused' || state === 'results')) {
    match.render();
  } else {
    if (state === 'lobby') renderPreview(dt);
    // Slow fly-around of the map behind the menus.
    menuCam.t += dt * 0.08;
    const v = world.map.view;
    camera.position.set(Math.cos(menuCam.t) * v.r, v.h, Math.sin(menuCam.t) * v.r * (v.e ?? 0.65)); // e: how round the circle is
    camera.lookAt(0, 1, 0);
    camera.updateMatrixWorld();
    renderer.render(scene, camera);
  }
  countFps();
  input.endFrame();
}

const models = loadModels();
// Hide the loading screen once characters and guns are ready (or failed: the menu still works).
models.finally(() => { if (window.__bootDone) window.__bootDone(); });
models.then(() => {
  makeGunThumbs(gunModel, [...PRIMARIES, ...SECONDARIES]);
  if (state === 'lobby') { rebuildPreview(); buildLobby(); }
});
// Map pictures: rendered once, shortly after start (uses the main renderer).
// Maps made from a 3D model wait for it first.
Promise.all([...MAP_IDS.filter(id => MAPS[id].model).map(id => mapModel(MAPS[id].model.file)), ...Object.values(PROPS).map(f => mapModel(f))]).then(() => setTimeout(() => {
  try { makeMapThumbs(renderer, world, scene, MAPS, MAP_IDS); } catch (e) { console.warn('map thumbnails failed', e); }
  if (state === 'lobby') buildLobby();
}, 300));
applySettings();
buildSettings();
// Straight to the lobby (one click from playing): no separate title screen.
goLobby();
frame();
// The SDK loads in the background.
initSDK().then(async () => {
  SDK.loadingStart(); SDK.loadingStop();
  // Sound: CrazyGames' mute setting always wins (and can change while playing).
  if (window.__bootSound) window.__bootSound(!SDK.muteAudio);
  applyMute(); SDK.onSettings(() => applyMute());
  // Phones / tablets: CrazyGames tells us the device type.
  const dev = SDK.deviceType;
  if (dev) setTouchMode(dev !== 'desktop');
  // Cloud save on the player's CrazyGames account (falls back to this browser's save).
  const store = SDK.data;
  if (store) {
    try {
      const raw = store.getItem(SAVE_KEY);
      if (raw) { save = loadSave(raw); writeSave(save); }
      else store.setItem(SAVE_KEY, JSON.stringify(save)); // first time: move this browser's progress up
      setCloud(store);
    } catch (e) { /* data module off: keep the local save */ }
  }
  // CrazyGames account: use its username (unless you picked your own) and show its picture.
  const user = await SDK.getUser();
  if (user) {
    // (a name other than the default counts as your own choice)
    if (!save.nameSet && (!save.look.name || save.look.name === 'Player') && user.username) { save.look.name = cleanName(user.username); writeSave(save); }
    if (user.profilePictureUrl) { $('hero-avatar').src = user.profilePictureUrl; $('hero-avatar').classList.remove('hidden'); }
  }
  SDK.onAuth(() => location.reload()); // logged in / out on CrazyGames: start again with that account
  applySettings();
  if (state === 'lobby') { rebuildPreview(); buildLobby(); setTimeout(offerDaily, 400); }
  // Opened from a friend's invite: join their room. "Instant multiplayer": open a room for friends.
  SDK.onJoinRoom((code) => joinFromInvite(code));
  const invited = SDK.inviteRoom;
  if (invited) joinFromInvite(String(invited));
  else if (SDK.instantMultiplayer) { currentTab = 'online'; buildLobby(); $('btn-create').onclick(); }
  else startFirstIfNew();
});
if (!window.CrazyGames) startFirstIfNew();

function joinFromInvite(code) {
  if (state !== 'lobby') return;
  currentTab = 'online';
  buildLobby();
  $('join-code').value = code;
  $('btn-join').onclick();
}

// Debug handle (handy for testing in the browser console).
window.__game = { get match() { return match; }, portals, world, camera, renderer, WEAPONS, get preview() { return previewParts; } };
