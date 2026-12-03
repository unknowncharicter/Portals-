import * as THREE from 'three';
import { Sfx } from '../audio.js';

// Step-by-step tutorial on the Arena map with a target dummy.
// Each step: text (desktop / touch) and a check that passes when the player has done it.
export class Tutorial {
  constructor(match) {
    this.m = match;
    this.flags = { teleported: false, grenade: false, portalHit: false, hits: 0, healed: false };
    this.stepIndex = 0;
    this.stepT = 0;
    this.start = null;
    this.el = document.getElementById('tutorial');
    this.el.classList.remove('hidden');
    this.touch = document.body.classList.contains('touch');
    const t = (desk, touch) => (this.touch ? touch : desk);

    this.steps = [
      { text: t('Move the mouse to look around', 'Drag on the right side to look around'), check: () => this.yawMoved > 1.2 },
      { text: t('Move with W A S D', 'Move with the joystick (left thumb)'), check: () => this.moved > 6 },
      { text: t('Press SPACE to jump', 'Tap JUMP'), check: () => this.jumped },
      { text: t('Press SHIFT to dash', 'Tap DASH'), check: () => this.dashed },
      { text: t('Run and press C to slide', 'Run and tap SLIDE'), check: () => this.slid },
      { text: t('Press E to show a portal outline', 'Tap PORTAL to show a portal outline'), check: () => this.m.ghostMode },
      { text: t('Aim at a wall or the floor and press E again to place it', 'Aim at a wall or the floor and tap PLACE'), check: () => this.portalCount() >= 1 },
      { text: t('Place a second portal somewhere else (E, then E)', 'Place a second portal somewhere else'), check: () => this.portalCount() >= 2 },
      { text: 'Walk into one of your portals', check: () => this.flags.teleported },
      { text: 'Shoot INTO the portal in front of you. The bullet comes out the other one and hits the target!', setup: () => this.setupPortalShot(), check: () => this.flags.portalHit },
      { text: t('Throw a grenade with G', 'Tap the grenade button to throw a grenade'), check: () => this.flags.grenade },
      { text: t('Ouch, you\'re hurt! Press F to heal', 'Ouch, you\'re hurt! Tap the green + button to heal'), heal: true, setup: () => this.setupHeal(), check: () => this.flags.healed },
      { text: 'You\'re ready! Win matches to earn coins, level up and unlock skins.', check: () => this.stepT > 3.5, final: true },
    ];
    this.render();
  }

  portalCount() { return this.m.portals.ownerCount(this.m.player); }

  setupPortalShot() {
    const m = this.m, p = m.player, V = THREE.Vector3;
    m.portals.removeOwner(p);
    p.pos.set(4, 0.92, 12.6); p.vel.set(0, 0, 0); p.yaw = Math.PI; p.pitch = 0;
    p.portalCd = 0;
    const a = m.portals.poseFromHit(m.world.raycast(new V(4, 1.5, 12.6), new V(0, 0, 1), 50), new V(0, 0, 1));
    m.placePortal(p, a); p.portalCd = 0;
    const b = m.portals.poseFromHit(m.world.raycast(new V(4, 1.3, 9), new V(1, 0, 0), 50), new V(1, 0, 0)); // same height as A, so a straight shot hits the chest
    m.placePortal(p, b);
    this.placeDummy(new V(6.2, 0, 9), -Math.PI / 2);
  }

  // Take some health away (with the usual hit flash) so there's something to heal.
  setupHeal() {
    const p = this.m.player;
    p.hp = Math.min(p.hp, Math.round(p.maxHp * 0.4));
    p.healCd = 0;
    p.hurtAt = performance.now();
    this.m.shake = Math.min(1, (this.m.shake || 0) + 0.6);
    if (this.m.hud.hurt) this.m.hud.hurt();
    Sfx.hurt?.();
  }

  placeDummy(at, yaw) {
    const d = this.m.chars.find(c => c.isBot);
    d.spawn(at, yaw);
    d.animate(0);
  }

  // Called by Match for every hit on the dummy.
  onHit(info) {
    this.flags.hits++;
    if (info.portal) this.flags.portalHit = true;
  }

  update(dt) {
    const p = this.m.player;
    if (!this.start) { this.start = p.pos.clone(); this.lastYaw = p.yaw; this.yawMoved = 0; this.moved = 0; }
    this.yawMoved += Math.abs(p.yaw - this.lastYaw); this.lastYaw = p.yaw;
    this.moved += Math.hypot(p.vel.x, p.vel.z) * dt;
    if (p.jumped) this.jumped = true;
    if (p.dashed) this.dashed = true;
    if (p.slid) this.slid = true;
    // Keep everyone topped up: nobody can lose in the tutorial (except during the heal step,
    // where you're left hurt until you heal yourself).
    if (!this.steps[this.stepIndex].heal) p.hp = p.maxHp;
    p.grenades = Math.max(p.grenades, 1);
    for (const c of this.m.chars) if (c.isBot) { c.hp = c.maxHp; c.vel.set(0, 0, 0); }

    this.stepT += dt;
    const step = this.steps[this.stepIndex];
    if (step.check()) {
      if (step.final) return this.m.finishTutorial();
      this.stepIndex++;
      this.stepT = 0;
      Sfx.coin();
      const next = this.steps[this.stepIndex];
      if (next.setup) next.setup();
      this.render();
    }
  }

  render() {
    const step = this.steps[this.stepIndex];
    const n = this.steps.length - 1;
    this.el.innerHTML = `<small>TUTORIAL · ${Math.min(this.stepIndex + 1, n)} / ${n}</small><div>${step.text}</div>`;
  }

  dispose() { this.el.classList.add('hidden'); }
}

// First match ever: a few short tips while you play (no stopping, no target dummy).
export class Tips {
  constructor(match) {
    this.m = match;
    this.el = document.getElementById('tutorial');
    this.el.classList.remove('hidden');
    this.el.classList.add('tips');
    const touch = document.body.classList.contains('touch');
    const t = (desk, tch) => (touch ? tch : desk);
    const portals = () => this.m.portals.ownerCount(this.m.player);
    this.list = [
      { text: t('<b>WASD</b> move · <b>mouse</b> aim · <b>click</b> shoot', 'Left thumb moves · right thumb aims · tap <b>FIRE</b>'), done: () => this.m.earned.shots > 0 && this.t > 4, max: 10 },
      { text: t('Press <b>E</b> to aim a portal, <b>E</b> again to place it', 'Tap <b>PORTAL</b>, then tap <b>PLACE</b>'), done: () => portals() >= 1, max: 16 },
      { text: t('Place a second portal: then walk or shoot through it!', 'Place a second portal: then walk or shoot through it!'), done: () => portals() >= 2, max: 16 },
      { text: 'Portal kills give extra coins. First to <b>10 kills</b> wins!', done: () => this.t > 6, max: 6 },
    ];
    this.i = 0; this.t = 0;
    this.render();
  }

  update(dt) {
    if (this.i >= this.list.length) return;
    this.t += dt;
    const tip = this.list[this.i];
    if (tip.done() || this.t > tip.max) {
      if (tip.done()) Sfx.coin();
      this.i++; this.t = 0;
      if (this.i >= this.list.length) { this.dispose(); return; }
      this.render();
    }
  }

  render() { this.el.innerHTML = `<small>TIP ${this.i + 1} / ${this.list.length}</small><div>${this.list[this.i].text}</div>`; }

  dispose() { this.el.classList.add('hidden'); this.el.classList.remove('tips'); }
}
