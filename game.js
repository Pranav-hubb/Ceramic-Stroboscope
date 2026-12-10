(() => {
  "use strict";

  // ============================================================================
  // CONSTANTS & CONFIGURATION
  // ============================================================================
  const WORLD_W = 1280;
  const WORLD_H = 720;
  const STORAGE_KEY = "kilnGlazeStroboscope_save_v1";

  const GAME_STATES = {
    INTRO: "INTRO",
    MENU: "MENU",
    HOW_TO_PLAY: "HOW_TO_PLAY",
    LEVEL_SELECT: "LEVEL_SELECT",
    CREDITS: "CREDITS",
    PLAYING: "PLAYING",
    PAUSED: "PAUSED",
    LEVEL_COMPLETE: "LEVEL_COMPLETE",
    GAME_OVER: "GAME_OVER",
    VICTORY: "VICTORY"
  };

  // ============================================================================
  // MATH & GEOMETRY HELPERS
  // ============================================================================
  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function dist(x1, y1, x2, y2) {
    return Math.hypot(x2 - x1, y2 - y1);
  }

  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = clamp(t, 0, 1);
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return Math.hypot(px - projX, py - projY);
  }

  function circleIntersectsRect(cx, cy, r, rect) {
    const nearX = clamp(cx, rect.x, rect.x + rect.w);
    const nearY = clamp(cy, rect.y, rect.y + rect.h);
    const dx = cx - nearX;
    const dy = cy - nearY;
    return dx * dx + dy * dy < r * r;
  }

  function resolveCircleRect(entity, rect) {
    const nearX = clamp(entity.x, rect.x, rect.x + rect.w);
    const nearY = clamp(entity.y, rect.y, rect.y + rect.h);
    const dx = entity.x - nearX;
    const dy = entity.y - nearY;
    const dSq = dx * dx + dy * dy;
    if (dSq >= entity.radius * entity.radius) return false;

    if (dSq > 0.0001) {
      const d = Math.sqrt(dSq);
      const overlap = entity.radius - d;
      entity.x += (dx / d) * overlap;
      entity.y += (dy / d) * overlap;
    } else {
      // Center inside rect: push out through nearest edge
      const leftPen = entity.x - rect.x;
      const rightPen = rect.x + rect.w - entity.x;
      const topPen = entity.y - rect.y;
      const bottomPen = rect.y + rect.h - entity.y;
      const minPen = Math.min(leftPen, rightPen, topPen, bottomPen);
      if (minPen === leftPen) entity.x = rect.x - entity.radius;
      else if (minPen === rightPen) entity.x = rect.x + rect.w + entity.radius;
      else if (minPen === topPen) entity.y = rect.y - entity.radius;
      else entity.y = rect.y + rect.h + entity.radius;
    }
    return true;
  }

  function resolveCircleObstacle(entity, ox, oy, orad) {
    const dx = entity.x - ox;
    const dy = entity.y - oy;
    const minDist = entity.radius + orad;
    const d = Math.hypot(dx, dy);
    if (d < minDist) {
      if (d > 0.0001) {
        const push = minDist - d;
        entity.x += (dx / d) * push;
        entity.y += (dy / d) * push;
      } else {
        entity.x += minDist;
      }
      return true;
    }
    return false;
  }

  // Ray-AABB intersection returning smallest positive t along ray (x0 + t*dx, y0 + t*dy)
  function rayRectIntersect(x0, y0, dx, dy, rect, maxDist) {
    let tmin = 0;
    let tmax = maxDist;

    if (Math.abs(dx) < 1e-8) {
      if (x0 < rect.x || x0 > rect.x + rect.w) return null;
    } else {
      const invD = 1 / dx;
      let t1 = (rect.x - x0) * invD;
      let t2 = (rect.x + rect.w - x0) * invD;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }

    if (Math.abs(dy) < 1e-8) {
      if (y0 < rect.y || y0 > rect.y + rect.h) return null;
    } else {
      const invD = 1 / dy;
      let t1 = (rect.y - y0) * invD;
      let t2 = (rect.y + rect.h - y0) * invD;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }

    return tmin >= 0 && tmin <= maxDist ? tmin : null;
  }

  function rayCircleIntersect(x0, y0, dx, dy, cx, cy, r, maxDist) {
    const fx = x0 - cx;
    const fy = y0 - cy;
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - r * r;
    const disc = b * b - 4 * c;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    const t1 = (-b - sq) * 0.5;
    const t2 = (-b + sq) * 0.5;
    if (t1 >= 0 && t1 <= maxDist) return t1;
    if (t2 >= 0 && t2 <= maxDist) return t2;
    return null;
  }

  function formatTime(sec) {
    return `${sec.toFixed(1)}s`;
  }

  // ============================================================================
  // WEB AUDIO PROCEDURAL SOUND & MUSIC SYSTEM (Section 19)
  // ============================================================================
  const audioState = {
    ctx: null,
    soundEnabled: true,
    musicEnabled: true,
    musicNodes: null,
    musicTimer: null
  };

  function ensureAudioContext() {
    if (!audioState.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        try {
          audioState.ctx = new AudioCtx();
        } catch (_) {
          audioState.ctx = null;
        }
      }
    }
    if (audioState.ctx && audioState.ctx.state === "suspended") {
      audioState.ctx.resume().catch(() => {});
    }
    return audioState.ctx;
  }

  function playTone(freqStart, freqEnd, duration, type = "sine", gainVal = 0.14, delay = 0) {
    if (!audioState.soundEnabled) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playFlashSound() {
    playTone(960, 290, 0.14, "triangle", 0.16, 0);
    playTone(1720, 640, 0.09, "sine", 0.09, 0.01);
  }

  function playGearFreezeSound() {
    playTone(540, 1080, 0.18, "sine", 0.15, 0);
    playTone(1320, 880, 0.24, "triangle", 0.11, 0.06);
  }

  function playDamageSound() {
    playTone(170, 52, 0.28, "sawtooth", 0.18, 0);
    playTone(110, 45, 0.22, "square", 0.09, 0.02);
  }

  function playMechanismSound() {
    playTone(440, 660, 0.14, "triangle", 0.13, 0);
    playTone(660, 990, 0.2, "sine", 0.12, 0.09);
  }

  function playVictorySound() {
    const notes = [440, 554.37, 659.25, 880, 1108.73];
    notes.forEach((n, idx) => {
      playTone(n, n * 1.01, 0.34, "triangle", 0.12, idx * 0.085);
    });
  }

  function playGameOverSound() {
    const notes = [330, 277, 220, 146];
    notes.forEach((n, idx) => {
      playTone(n, n * 0.85, 0.3, "sawtooth", 0.11, idx * 0.12);
    });
  }

  function playMenuClickSound() {
    playTone(640, 820, 0.06, "sine", 0.08, 0);
  }

  function startAmbientMusic() {
    if (!audioState.musicEnabled) return;
    const ctx = ensureAudioContext();
    if (!ctx || audioState.musicNodes) return;

    try {
      const masterGain = ctx.createGain();
      masterGain.gain.value = 0.035;
      masterGain.connect(ctx.destination);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 260;
      filter.connect(masterGain);

      const drone1 = ctx.createOscillator();
      drone1.type = "sawtooth";
      drone1.frequency.value = 65.41; // C2 warm kiln hum
      drone1.connect(filter);

      const drone2 = ctx.createOscillator();
      drone2.type = "triangle";
      drone2.frequency.value = 98.0; // G2 fifth
      drone2.connect(filter);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.25;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 90;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);

      drone1.start();
      drone2.start();
      lfo.start();

      audioState.musicNodes = { masterGain, filter, drone1, drone2, lfo };
    } catch (_) {
      audioState.musicNodes = null;
    }
  }

  function stopAmbientMusic() {
    if (!audioState.musicNodes) return;
    const { drone1, drone2, lfo, masterGain } = audioState.musicNodes;
    try {
      drone1.stop();
      drone2.stop();
      lfo.stop();
      masterGain.disconnect();
    } catch (_) {}
    audioState.musicNodes = null;
  }

  function syncMusicState() {
    const shouldPlay =
      audioState.musicEnabled &&
      (game.state === GAME_STATES.PLAYING || game.state === GAME_STATES.MENU);
    if (shouldPlay) startAmbientMusic();
    else stopAmbientMusic();
  }

  // ============================================================================
  // PERSISTENCE (localStorage)
  // ============================================================================
  const defaultSave = () => ({
    unlockedLevel: 1,
    bestScore: 0,
    levelBestScores: {},
    levelBestTimes: {},
    soundEnabled: true,
    musicEnabled: true,
    introSeen: false
  });

  function loadSave() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultSave();
      const parsed = JSON.parse(raw);
      return {
        ...defaultSave(),
        ...parsed,
        levelBestScores: { ...(parsed.levelBestScores || {}) },
        levelBestTimes: { ...(parsed.levelBestTimes || {}) }
      };
    } catch (_) {
      return defaultSave();
    }
  }

  function writeSave(data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (_) {}
  }

  // ============================================================================
  // ENTITY CLASSES (Section 21)
  // ============================================================================
  class Particle {
    constructor(x, y, vx, vy, life, size, color, kind = "spark", gravity = 0) {
      this.x = x;
      this.y = y;
      this.vx = vx;
      this.vy = vy;
      this.life = life;
      this.maxLife = life;
      this.size = size;
      this.color = color;
      this.kind = kind;
      this.gravity = gravity;
    }

    update(dt) {
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.vy += this.gravity * dt;
      this.life -= dt;
      if (this.kind === "smoke") {
        this.size += 10 * dt;
      }
    }

    draw(ctx) {
      const alpha = clamp(this.life / this.maxLife, 0, 1);
      if (alpha <= 0) return;
      ctx.save();
      ctx.globalAlpha = this.kind === "smoke" ? alpha * 0.28 : alpha;
      ctx.fillStyle = this.color;

      if (this.kind === "crystal") {
        ctx.translate(this.x, this.y);
        ctx.rotate((1 - alpha) * 4);
        ctx.fillRect(-this.size * 0.5, -this.size * 0.5, this.size, this.size);
      } else {
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size * (this.kind === "smoke" ? 1 : 0.4 + 0.6 * alpha), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  class Player {
    constructor(x, y) {
      this.x = x;
      this.y = y;
      this.radius = 15;
      this.speed = 258;
      this.vx = 0;
      this.vy = 0;
      this.aimAngle = 0;
      this.walkCycle = 0;
      this.iFrames = 0;
      this.flashCooldown = 0;
      this.flashMaxCooldown = 0.42;
      this.trail = [];
      this.trailTimer = 0;
    }

    update(dt, input, walls, gears, hazards) {
      let mx = 0;
      let my = 0;
      if (input.keys["KeyW"] || input.keys["ArrowUp"]) my -= 1;
      if (input.keys["KeyS"] || input.keys["ArrowDown"]) my += 1;
      if (input.keys["KeyA"] || input.keys["ArrowLeft"]) mx -= 1;
      if (input.keys["KeyD"] || input.keys["ArrowRight"]) mx += 1;

      if (mx !== 0 || my !== 0) {
        const len = Math.hypot(mx, my);
        mx /= len;
        my /= len;
        this.vx = mx * this.speed;
        this.vy = my * this.speed;
        this.walkCycle += dt * 13;

        if (!input.hasMovedMouse) {
          this.aimAngle = Math.atan2(my, mx);
        }
      } else {
        this.vx = 0;
        this.vy = 0;
      }

      if (input.hasMovedMouse) {
        this.aimAngle = Math.atan2(input.mouseY - this.y, input.mouseX - this.x);
      }

      // Move + resolve collisions cleanly
      this.x += this.vx * dt;
      this.y += this.vy * dt;

      for (let pass = 0; pass < 2; pass++) {
        for (const w of walls) {
          resolveCircleRect(this, w);
        }
        for (const g of gears) {
          resolveCircleObstacle(this, g.x, g.y, g.hubRadius);
        }
        for (const h of hazards) {
          if (h.solid) {
            resolveCircleRect(this, h.getRect());
          }
        }
      }

      this.x = clamp(this.x, this.radius, WORLD_W - this.radius);
      this.y = clamp(this.y, this.radius, WORLD_H - this.radius);

      if (this.iFrames > 0) this.iFrames = Math.max(0, this.iFrames - dt);
      if (this.flashCooldown > 0) this.flashCooldown = Math.max(0, this.flashCooldown - dt);

      // Movement trail
      this.trailTimer += dt;
      if ((mx !== 0 || my !== 0) && this.trailTimer >= 0.035) {
        this.trailTimer = 0;
        this.trail.push({ x: this.x, y: this.y, life: 0.28, maxLife: 0.28 });
        if (this.trail.length > 12) this.trail.shift();
      }
      for (let i = this.trail.length - 1; i >= 0; i--) {
        this.trail[i].life -= dt;
        if (this.trail[i].life <= 0) this.trail.splice(i, 1);
      }
    }

    draw(ctx, time) {
      // Trail
      for (const tr of this.trail) {
        const a = clamp(tr.life / tr.maxLife, 0, 1);
        ctx.fillStyle = `rgba(94, 230, 255, ${a * 0.28})`;
        ctx.beginPath();
        ctx.arc(tr.x, tr.y, 7 * a + 2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Blink during iFrames
      if (this.iFrames > 0 && Math.floor(this.iFrames * 16) % 2 === 0) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        this._drawCharacter(ctx, time);
        ctx.restore();
      } else {
        this._drawCharacter(ctx, time);
      }
    }

    _drawCharacter(ctx, time) {
      const bob = (this.vx !== 0 || this.vy !== 0) ? Math.sin(this.walkCycle) * 2.2 : 0;

      ctx.save();
      ctx.translate(this.x, this.y);

      // Floor shadow
      ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
      ctx.beginPath();
      ctx.ellipse(0, 11, 14, 7, 0, 0, Math.PI * 2);
      ctx.fill();

      // Glowing aura ring
      const auraGrad = ctx.createRadialGradient(0, 0, 6, 0, 0, 24);
      auraGrad.addColorStop(0, "rgba(94, 230, 255, 0.35)");
      auraGrad.addColorStop(1, "rgba(94, 230, 255, 0)");
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(this.aimAngle);

      // Animated feet stride
      const stride = (this.vx !== 0 || this.vy !== 0) ? Math.sin(this.walkCycle) * 5.5 : 0;
      ctx.fillStyle = "#2b1d1b";
      ctx.beginPath();
      ctx.arc(stride, -8, 4.2, 0, Math.PI * 2);
      ctx.arc(-stride, 8, 4.2, 0, Math.PI * 2);
      ctx.fill();

      // Ceramic mantle / torso
      ctx.fillStyle = "#312321";
      ctx.strokeStyle = "#5ee6ff";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, bob * 0.3, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Glaze shoulder crest
      ctx.fillStyle = "#e8d5c4";
      ctx.beginPath();
      ctx.arc(-2, bob * 0.3, 8.2, 0, Math.PI * 2);
      ctx.fill();

      // Core visor / eyes facing aim
      ctx.fillStyle = "#ff914d";
      ctx.beginPath();
      ctx.arc(5, 0, 4.2, 0, Math.PI * 2);
      ctx.fill();

      // Held Shutter Disc in front of runner
      const discSpin = time * 4;
      ctx.save();
      ctx.translate(15, 0);
      ctx.fillStyle = "#162933";
      ctx.strokeStyle = this.flashCooldown <= 0 ? "#8ff0ff" : "#ffb347";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.rotate(discSpin);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(4, 0);
      ctx.moveTo(0, -4);
      ctx.lineTo(0, 4);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    }
  }

  class Gear {
    constructor(cfg) {
      this.id = cfg.id;
      this.label = cfg.label || `GEAR ${cfg.id}`;
      this.x = cfg.x;
      this.y = cfg.y;
      this.hubRadius = cfg.hubRadius || 38;
      this.teethCount = cfg.teethCount || 12;
      this.speed = cfg.speed || 2.8;
      this.freezeDuration = cfg.freezeDuration || 3.0;
      this.sweepZones = cfg.sweepZones || (cfg.sweepZone ? [cfg.sweepZone] : []);
      this.gapCheckpoint = cfg.gapCheckpoint || null;
      this.accentColor = cfg.accentColor || "#5ee6ff";

      this.angle = cfg.startAngle || 0;
      this.freezeTimer = 0;
      this.scoredCycle = false;
      this.gapScored = false;
      this.particleTimer = 0;
    }

    get isFrozen() {
      return this.freezeTimer > 0;
    }

    freeze() {
      this.freezeTimer = this.freezeDuration;
    }

    update(dt, particles) {
      if (this.freezeTimer > 0) {
        this.freezeTimer = Math.max(0, this.freezeTimer - dt);
        if (this.freezeTimer === 0) {
          this.scoredCycle = false;
        }
        // Subtle freeze crystal particles
        this.particleTimer += dt;
        if (this.particleTimer >= 0.08 && particles.length < 210) {
          this.particleTimer = 0;
          const a = Math.random() * Math.PI * 2;
          const r = this.hubRadius + 8 + Math.random() * 14;
          particles.push(
            new Particle(
              this.x + Math.cos(a) * r,
              this.y + Math.sin(a) * r,
              Math.cos(a) * 18,
              Math.sin(a) * 18 - 10,
              0.48,
              3.2,
              this.freezeTimer < 1.0 ? "#ffd166" : "#a6f4ff",
              "crystal"
            )
          );
        }
      } else {
        this.angle += this.speed * dt;
        // Occasional furnace sparks off spinning gear
        this.particleTimer += dt;
        if (this.particleTimer >= 0.14 && particles.length < 210) {
          this.particleTimer = 0;
          const a = Math.random() * Math.PI * 2;
          const r = this.hubRadius + 10;
          particles.push(
            new Particle(
              this.x + Math.cos(a) * r,
              this.y + Math.sin(a) * r,
              Math.cos(a + 1.2) * 55,
              Math.sin(a + 1.2) * 55,
              0.35,
              2.5,
              "#ff8c42",
              "spark"
            )
          );
        }
      }
    }

    drawSweepZones(ctx, time) {
      for (const z of this.sweepZones) {
        ctx.save();
        if (this.isFrozen) {
          // Safe frozen passage indicator
          const pulse = 0.2 + 0.08 * Math.sin(time * 5);
          ctx.fillStyle = `rgba(78, 227, 161, ${pulse})`;
          ctx.fillRect(z.x, z.y, z.w, z.h);

          ctx.strokeStyle = this.freezeTimer < 1.0
            ? (Math.floor(time * 10) % 2 === 0 ? "#ffb347" : "#5ee6ff")
            : "rgba(94, 230, 255, 0.72)";
          ctx.lineWidth = 2;
          ctx.setLineDash([7, 5]);
          ctx.strokeRect(z.x + 1, z.y + 1, z.w - 2, z.h - 2);
          ctx.setLineDash([]);

          ctx.fillStyle = this.freezeTimer < 1.0 ? "#ffd166" : "#b8fff0";
          ctx.font = "700 10px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("SAFE GAP", z.x + z.w * 0.5, z.y + z.h * 0.5);
        } else {
          // Active lethal furnace blade sweep across the passage
          const flicker = 0.34 + 0.14 * Math.sin(time * 22);
          ctx.fillStyle = `rgba(255, 78, 28, ${flicker * 0.45})`;
          ctx.fillRect(z.x, z.y, z.w, z.h);

          // Animated sweeping laser/blade arcs
          ctx.beginPath();
          ctx.rect(z.x, z.y, z.w, z.h);
          ctx.clip();

          const bladeCount = 4;
          for (let i = 0; i < bladeCount; i++) {
            const phase = ((time * Math.abs(this.speed) * 0.75 + i / bladeCount) % 1);
            if (z.w >= z.h) {
              const bx = z.x + phase * z.w;
              ctx.strokeStyle = "rgba(255, 195, 95, 0.9)";
              ctx.lineWidth = 4;
              ctx.beginPath();
              ctx.moveTo(bx, z.y);
              ctx.lineTo(bx - 18, z.y + z.h);
              ctx.stroke();
            } else {
              const by = z.y + phase * z.h;
              ctx.strokeStyle = "rgba(255, 195, 95, 0.9)";
              ctx.lineWidth = 4;
              ctx.beginPath();
              ctx.moveTo(z.x, by);
              ctx.lineTo(z.x + z.w, by - 18);
              ctx.stroke();
            }
          }

          ctx.strokeStyle = "rgba(255, 95, 45, 0.85)";
          ctx.lineWidth = 2;
          ctx.strokeRect(z.x + 1, z.y + 1, z.w - 2, z.h - 2);
        }
        ctx.restore();
      }
    }

    draw(ctx, time) {
      ctx.save();
      ctx.translate(this.x, this.y);

      const frozen = this.isFrozen;
      const warnLow = frozen && this.freezeTimer <= 1.0;

      // Outer glow
      const glowRadius = this.hubRadius + 24;
      const glow = ctx.createRadialGradient(0, 0, this.hubRadius * 0.4, 0, 0, glowRadius);
      if (frozen) {
        glow.addColorStop(0, warnLow ? "rgba(255, 190, 75, 0.45)" : "rgba(94, 230, 255, 0.5)");
        glow.addColorStop(1, "rgba(94, 230, 255, 0)");
      } else {
        glow.addColorStop(0, "rgba(255, 94, 34, 0.48)");
        glow.addColorStop(1, "rgba(255, 94, 34, 0)");
      }
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      // Shudder near expiry
      if (warnLow) {
        ctx.translate(Math.sin(time * 55) * 1.6, Math.cos(time * 47) * 1.6);
      }

      // Rotating gear body + teeth
      ctx.save();
      ctx.rotate(this.angle);

      const outerR = this.hubRadius + 10;
      const innerR = this.hubRadius - 3;
      const teeth = this.teethCount;

      ctx.beginPath();
      for (let i = 0; i < teeth; i++) {
        const a0 = (i / teeth) * Math.PI * 2;
        const a1 = ((i + 0.35) / teeth) * Math.PI * 2;
        const a2 = ((i + 0.55) / teeth) * Math.PI * 2;
        const a3 = ((i + 0.9) / teeth) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
        else ctx.lineTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
        ctx.lineTo(Math.cos(a1) * outerR, Math.sin(a1) * outerR);
        ctx.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
        ctx.lineTo(Math.cos(a3) * innerR, Math.sin(a3) * innerR);
      }
      ctx.closePath();

      const bodyGrad = ctx.createRadialGradient(0, 0, 4, 0, 0, outerR);
      if (frozen) {
        bodyGrad.addColorStop(0, "#d7fbff");
        bodyGrad.addColorStop(0.55, "#3bb6d9");
        bodyGrad.addColorStop(1, "#1e5166");
      } else {
        bodyGrad.addColorStop(0, "#ffcf70");
        bodyGrad.addColorStop(0.5, "#b84f22");
        bodyGrad.addColorStop(1, "#3b1b14");
      }
      ctx.fillStyle = bodyGrad;
      ctx.fill();

      ctx.strokeStyle = frozen ? "#c8f8ff" : "#ff8942";
      ctx.lineWidth = 2.2;
      ctx.stroke();

      // Spokes
      ctx.strokeStyle = frozen ? "#9beeff" : "#22120f";
      ctx.lineWidth = 4;
      for (let s = 0; s < 4; s++) {
        const sa = (s * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(sa) * (this.hubRadius - 8), Math.sin(sa) * (this.hubRadius - 8));
        ctx.stroke();
      }

      // Inner axle core
      ctx.fillStyle = frozen ? "#ffffff" : "#ff6b2b";
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Freeze countdown arc + text
      if (frozen) {
        const frac = clamp(this.freezeTimer / this.freezeDuration, 0, 1);
        ctx.strokeStyle = warnLow ? "#ffbe55" : "#9af4ff";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(0, 0, this.hubRadius + 15, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "rgba(8, 16, 22, 0.88)";
        ctx.lineWidth = 3;
        ctx.font = "800 13px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const txt = `${this.freezeTimer.toFixed(1)}s`;
        ctx.strokeText(txt, 0, -this.hubRadius - 22);
        ctx.fillText(txt, 0, -this.hubRadius - 22);
      }

      // Gear ID badge
      ctx.fillStyle = "rgba(15, 10, 12, 0.82)";
      ctx.fillRect(-13, this.hubRadius - 4, 26, 15);
      ctx.strokeStyle = frozen ? "#5ee6ff" : "#ff9a52";
      ctx.lineWidth = 1;
      ctx.strokeRect(-13, this.hubRadius - 4, 26, 15);
      ctx.fillStyle = frozen ? "#dffcff" : "#ffe1c4";
      ctx.font = "800 10px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(this.id, 0, this.hubRadius + 4);

      ctx.restore();
    }
  }

  class Stroboscope {
    constructor(cfg) {
      this.id = cfg.id;
      this.label = cfg.label || `NODE ${cfg.id}`;
      this.x = cfg.x;
      this.y = cfg.y;
      this.radius = 22;
      this.gearIds = cfg.gearIds || [];
      this.conduitPoints = cfg.conduitPoints || [];
      this.hitFlash = 0;
      this.pulsePhase = Math.random() * Math.PI * 2;
      this.targeted = false;
    }

    trigger(particles) {
      this.hitFlash = 0.65;
      for (let i = 0; i < 18 && particles.length < 210; i++) {
        const a = (i / 18) * Math.PI * 2 + Math.random() * 0.2;
        const spd = 70 + Math.random() * 140;
        particles.push(
          new Particle(
            this.x,
            this.y,
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            0.45 + Math.random() * 0.25,
            3.5,
            i % 2 === 0 ? "#8ff3ff" : "#ffffff",
            "spark"
          )
        );
      }
    }

    update(dt) {
      this.pulsePhase += dt * 3.5;
      if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt);
    }

    drawConduit(ctx, gearsMap, time) {
      for (const gid of this.gearIds) {
        const gear = gearsMap[gid];
        if (!gear) continue;
        const pts = this.conduitPoints.length >= 2
          ? this.conduitPoints
          : [{ x: this.x, y: this.y }, { x: gear.x, y: gear.y }];

        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        // Outer conduit channel
        ctx.strokeStyle = "rgba(18, 12, 12, 0.85)";
        ctx.lineWidth = 8;
        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();

        // Glowing wire core
        const activeColor = gear.isFrozen ? "#6af0ff" : "rgba(255, 130, 56, 0.55)";
        ctx.strokeStyle = activeColor;
        ctx.lineWidth = gear.isFrozen ? 3.5 : 2.2;
        ctx.setLineDash([10, 8]);
        ctx.lineDashOffset = -time * (gear.isFrozen ? 65 : 22);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    draw(ctx, time) {
      ctx.save();
      ctx.translate(this.x, this.y);

      const pulse = 0.5 + 0.5 * Math.sin(this.pulsePhase);
      const activeGlow = this.hitFlash > 0 ? 1 : 0.35 + pulse * 0.3;

      // Halo
      const halo = ctx.createRadialGradient(0, 0, 4, 0, 0, 34);
      halo.addColorStop(0, `rgba(94, 230, 255, ${activeGlow * 0.7})`);
      halo.addColorStop(1, "rgba(94, 230, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, 34, 0, Math.PI * 2);
      ctx.fill();

      // Pedestal octagon
      ctx.fillStyle = "#19262e";
      ctx.strokeStyle = this.targeted ? "#ffffff" : "#5ee6ff";
      ctx.lineWidth = this.targeted ? 3 : 2;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        const px = Math.cos(a) * this.radius;
        const py = Math.sin(a) * this.radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Rotating stroboscope lens blades
      ctx.save();
      ctx.rotate(time * 1.4);
      ctx.strokeStyle = "rgba(180, 248, 255, 0.7)";
      ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        ctx.beginPath();
        ctx.arc(0, 0, 12, -0.35, 0.35);
        ctx.stroke();
      }
      ctx.restore();

      // Core crystal
      ctx.fillStyle = this.hitFlash > 0 ? "#ffffff" : "#7eeeff";
      ctx.beginPath();
      ctx.arc(0, 0, 7 + pulse * 1.4, 0, Math.PI * 2);
      ctx.fill();

      // Target reticle bracket
      if (this.targeted) {
        const rot = time * 2.2;
        ctx.save();
        ctx.rotate(rot);
        ctx.strokeStyle = "#ffd166";
        ctx.lineWidth = 2.4;
        const r = this.radius + 7;
        for (let i = 0; i < 4; i++) {
          ctx.rotate(Math.PI / 2);
          ctx.beginPath();
          ctx.moveTo(r - 6, -r);
          ctx.lineTo(r, -r);
          ctx.lineTo(r, -r + 6);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Label
      ctx.fillStyle = "#d9faff";
      ctx.font = "800 10px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(this.label, 0, -this.radius - 10);

      ctx.restore();
    }
  }

  class ThermalCrack {
    constructor(cfg) {
      this.points = cfg.points;
      this.safeDuration = cfg.safeDuration ?? 2.0;
      this.warnDuration = cfg.warnDuration ?? 0.9;
      this.activeDuration = cfg.activeDuration ?? 1.6;
      this.phaseOffset = cfg.phaseOffset ?? 0;
      this.halfWidth = cfg.halfWidth ?? 9;
      this.alwaysActive = !!cfg.alwaysActive;

      this.timer = this.phaseOffset;
      this.state = "SAFE"; // SAFE | WARNING | ACTIVE
      this.particleTimer = 0;
    }

    get isActive() {
      return this.alwaysActive || this.state === "ACTIVE";
    }

    update(dt, particles) {
      if (this.alwaysActive) {
        this.state = "ACTIVE";
      } else {
        const cycle = this.safeDuration + this.warnDuration + this.activeDuration;
        this.timer = (this.timer + dt) % cycle;
        if (this.timer < this.safeDuration) this.state = "SAFE";
        else if (this.timer < this.safeDuration + this.warnDuration) this.state = "WARNING";
        else this.state = "ACTIVE";
      }

      if ((this.state === "WARNING" || this.state === "ACTIVE") && particles.length < 210) {
        this.particleTimer += dt;
        const rate = this.state === "ACTIVE" ? 0.07 : 0.16;
        if (this.particleTimer >= rate) {
          this.particleTimer = 0;
          const idx = Math.floor(Math.random() * (this.points.length - 1));
          const p1 = this.points[idx];
          const p2 = this.points[idx + 1];
          const t = Math.random();
          const px = lerp(p1.x, p2.x, t);
          const py = lerp(p1.y, p2.y, t);
          particles.push(
            new Particle(
              px,
              py,
              (Math.random() - 0.5) * 18,
              -22 - Math.random() * 25,
              0.42,
              this.state === "ACTIVE" ? 3.2 : 2.2,
              this.state === "ACTIVE" ? "#ffbe55" : "#ff6b2b",
              "spark"
            )
          );
        }
      }
    }

    collidesCircle(cx, cy, r) {
      if (!this.isActive) return false;
      const threshold = r + this.halfWidth;
      for (let i = 0; i < this.points.length - 1; i++) {
        const p1 = this.points[i];
        const p2 = this.points[i + 1];
        if (pointToSegmentDist(cx, cy, p1.x, p1.y, p2.x, p2.y) < threshold) {
          return true;
        }
      }
      return false;
    }

    draw(ctx, time) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const path = () => {
        ctx.beginPath();
        this.points.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      };

      // Dark floor fissure groove
      path();
      ctx.strokeStyle = "#160a08";
      ctx.lineWidth = this.state === "ACTIVE" ? 18 : 11;
      ctx.stroke();

      if (this.state === "SAFE") {
        path();
        ctx.strokeStyle = "rgba(180, 72, 32, 0.35)";
        ctx.lineWidth = 4;
        ctx.stroke();
      } else if (this.state === "WARNING") {
        const pulse = 0.5 + 0.5 * Math.sin(time * 18);
        path();
        ctx.strokeStyle = `rgba(255, 132, 42, ${0.45 + 0.4 * pulse})`;
        ctx.lineWidth = 7 + pulse * 3;
        ctx.stroke();
      } else {
        // Active expanding glowing molten crack
        const expand = 1 + 0.14 * Math.sin(time * 14);
        path();
        ctx.strokeStyle = "rgba(255, 76, 24, 0.52)";
        ctx.lineWidth = 22 * expand;
        ctx.stroke();

        path();
        ctx.strokeStyle = "#ff8533";
        ctx.lineWidth = 10 * expand;
        ctx.stroke();

        path();
        ctx.strokeStyle = "#fff1c2";
        ctx.lineWidth = 3.5;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  class MovingHazard {
    constructor(cfg) {
      this.x1 = cfg.x1;
      this.y1 = cfg.y1;
      this.x2 = cfg.x2;
      this.y2 = cfg.y2;
      this.speed = cfg.speed || 130;
      this.radius = cfg.radius || 16;
      this.kind = cfg.kind || "orb"; // 'orb' | 'slider'
      this.solid = this.kind === "slider";
      this.w = cfg.w || 34;
      this.h = cfg.h || 34;

      const total = Math.max(1, dist(this.x1, this.y1, this.x2, this.y2));
      this.t = cfg.startT || 0;
      this.dir = 1;
      this.rate = this.speed / total;
      this.x = lerp(this.x1, this.x2, this.t);
      this.y = lerp(this.y1, this.y2, this.t);
    }

    getRect() {
      return { x: this.x - this.w * 0.5, y: this.y - this.h * 0.5, w: this.w, h: this.h };
    }

    update(dt, particles) {
      this.t += this.dir * this.rate * dt;
      if (this.t >= 1) {
        this.t = 1;
        this.dir = -1;
      } else if (this.t <= 0) {
        this.t = 0;
        this.dir = 1;
      }
      this.x = lerp(this.x1, this.x2, this.t);
      this.y = lerp(this.y1, this.y2, this.t);

      if (Math.random() < dt * 16 && particles.length < 210) {
        particles.push(
          new Particle(
            this.x + (Math.random() - 0.5) * 12,
            this.y + (Math.random() - 0.5) * 12,
            (Math.random() - 0.5) * 24,
            -15 - Math.random() * 15,
            0.35,
            2.6,
            "#ff6b35",
            "spark"
          )
        );
      }
    }

    collidesPlayer(player) {
      if (this.kind === "slider") {
        return circleIntersectsRect(player.x, player.y, player.radius + 2, this.getRect());
      }
      return dist(player.x, player.y, this.x, this.y) < player.radius + this.radius - 2;
    }

    draw(ctx, time) {
      // Grooved rail track
      ctx.save();
      ctx.strokeStyle = "rgba(255, 130, 62, 0.25)";
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(this.x1, this.y1);
      ctx.lineTo(this.x2, this.y2);
      ctx.stroke();

      ctx.strokeStyle = "rgba(30, 18, 16, 0.9)";
      ctx.lineWidth = 2;
      ctx.stroke();

      if (this.kind === "slider") {
        const r = this.getRect();
        ctx.fillStyle = "#3f1c16";
        ctx.strokeStyle = "#ff7838";
        ctx.lineWidth = 2.5;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeRect(r.x, r.y, r.w, r.h);

        ctx.fillStyle = "#ffae52";
        ctx.beginPath();
        ctx.arc(this.x, this.y, 7, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const glow = ctx.createRadialGradient(this.x, this.y, 3, this.x, this.y, this.radius + 14);
        glow.addColorStop(0, "rgba(255, 224, 150, 0.95)");
        glow.addColorStop(0.45, "rgba(255, 86, 40, 0.72)");
        glow.addColorStop(1, "rgba(255, 60, 20, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.radius + 14, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.translate(this.x, this.y);
        ctx.rotate(time * 5);
        ctx.strokeStyle = "#ffd180";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, this.radius - 2, 0, Math.PI * 1.4);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
  }

  class Mechanism {
    constructor(cfg) {
      this.id = cfg.id;
      this.label = cfg.label || "KILN SEAL";
      this.x = cfg.x;
      this.y = cfg.y;
      this.radius = 20;
      this.activated = false;
      this.pulse = 0;
    }

    update(dt) {
      this.pulse += dt * 4;
    }

    draw(ctx, playerDist) {
      ctx.save();
      ctx.translate(this.x, this.y);

      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 32);
      glow.addColorStop(0, this.activated ? "rgba(78, 227, 161, 0.55)" : "rgba(255, 179, 71, 0.5)");
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 32, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = this.activated ? "#133027" : "#2e1e15";
      ctx.strokeStyle = this.activated ? "#4ee3a1" : "#ffb347";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = this.activated ? "#8effcb" : "#ffd27f";
      ctx.beginPath();
      ctx.arc(0, 0, 7 + Math.sin(this.pulse) * 1.5, 0, Math.PI * 2);
      ctx.fill();

      if (!this.activated && playerDist < 72) {
        ctx.fillStyle = "rgba(14, 11, 10, 0.9)";
        ctx.fillRect(-46, -42, 92, 18);
        ctx.strokeStyle = "#ffb347";
        ctx.lineWidth = 1;
        ctx.strokeRect(-46, -42, 92, 18);
        ctx.fillStyle = "#fff0d6";
        ctx.font = "800 10px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("[E] ACTIVATE", 0, -33);
      }
      ctx.restore();
    }
  }

  class ShadowHazard {
    constructor(startX, startY, delay = 3.0) {
      this.x = startX;
      this.y = startY;
      this.startX = startX;
      this.startY = startY;
      this.delay = delay;
      this.radius = 14;
      this.active = false;
      this.staggerTimer = 0;
      this.history = [{ t: 0, x: startX, y: startY }];
      this.cursor = 0;
      this.trail = [];
      this.particleTimer = 0;
      this.justActivated = false;
    }

    record(levelTime, px, py) {
      const last = this.history[this.history.length - 1];
      if (!last || levelTime - last.t >= 0.016) {
        this.history.push({ t: levelTime, x: px, y: py });
      }
    }

    update(dt, levelTime, particles) {
      this.justActivated = false;

      if (this.staggerTimer > 0) {
        this.staggerTimer = Math.max(0, this.staggerTimer - dt);
      }

      if (levelTime < this.delay) {
        this.active = false;
        return;
      }

      if (!this.active) {
        this.active = true;
        this.justActivated = true;
      }

      const targetTime = levelTime - this.delay;
      while (
        this.cursor + 1 < this.history.length &&
        this.history[this.cursor + 1].t <= targetTime
      ) {
        this.cursor++;
      }

      const p0 = this.history[this.cursor];
      const p1 = this.history[Math.min(this.cursor + 1, this.history.length - 1)];
      if (p0 && p1 && p1.t > p0.t) {
        const frac = clamp((targetTime - p0.t) / (p1.t - p0.t), 0, 1);
        this.x = lerp(p0.x, p1.x, frac);
        this.y = lerp(p0.y, p1.y, frac);
      } else if (p0) {
        this.x = p0.x;
        this.y = p0.y;
      }

      // Prune old history entries no longer needed
      if (this.cursor > 120) {
        this.history.splice(0, this.cursor - 1);
        this.cursor = 1;
      }

      // Smoky shadow particles
      this.particleTimer += dt;
      if (this.particleTimer >= 0.045 && particles.length < 210) {
        this.particleTimer = 0;
        particles.push(
          new Particle(
            this.x + (Math.random() - 0.5) * 14,
            this.y + (Math.random() - 0.5) * 14,
            (Math.random() - 0.5) * 20,
            -12 - Math.random() * 16,
            0.55,
            6,
            "rgba(96, 36, 138, 0.75)",
            "smoke"
          )
        );
      }

      this.trail.push({ x: this.x, y: this.y, life: 0.35 });
      if (this.trail.length > 14) this.trail.shift();
      for (let i = this.trail.length - 1; i >= 0; i--) {
        this.trail[i].life -= dt;
        if (this.trail[i].life <= 0) this.trail.splice(i, 1);
      }
    }

    draw(ctx, levelTime, time) {
      ctx.save();

      if (!this.active) {
        // Materializing shadow portal warning at start point
        const remain = Math.max(0, this.delay - levelTime);
        const pulse = 0.5 + 0.5 * Math.sin(time * 9);
        ctx.strokeStyle = `rgba(165, 94, 234, ${0.4 + pulse * 0.45})`;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(this.startX, this.startY, 20 + pulse * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = "#e0b3ff";
        ctx.font = "800 10px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`SHADOW ${remain.toFixed(1)}s`, this.startX, this.startY - 26);
        ctx.restore();
        return;
      }

      // Trail wisps
      for (const tr of this.trail) {
        const a = clamp(tr.life / 0.35, 0, 1);
        ctx.fillStyle = `rgba(88, 28, 132, ${a * 0.36})`;
        ctx.beginPath();
        ctx.arc(tr.x, tr.y, 12 * a + 3, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.translate(this.x, this.y);
      if (this.staggerTimer > 0) ctx.globalAlpha = 0.45;

      // Dark translucent purple/black shadow body
      const aura = ctx.createRadialGradient(0, 0, 4, 0, 0, 28);
      aura.addColorStop(0, "rgba(255, 45, 78, 0.35)");
      aura.addColorStop(0.55, "rgba(72, 18, 108, 0.65)");
      aura.addColorStop(1, "rgba(18, 6, 28, 0)");
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, 28, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "rgba(18, 8, 28, 0.88)";
      ctx.strokeStyle = "#b55ef8";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Glowing red eyes / core
      ctx.fillStyle = "#ff2e4c";
      ctx.shadowColor = "#ff2e4c";
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(-4.5, -2, 2.8, 0, Math.PI * 2);
      ctx.arc(4.5, -2, 2.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 5, 3.6 + Math.sin(time * 12) * 0.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  class Exit {
    constructor(x, y, locked = false) {
      this.x = x;
      this.y = y;
      this.radius = 28;
      this.locked = locked;
    }

    draw(ctx, time, sealsDone, sealsTotal) {
      ctx.save();
      ctx.translate(this.x, this.y);

      const glow = ctx.createRadialGradient(0, 0, 6, 0, 0, 46);
      if (this.locked) {
        glow.addColorStop(0, "rgba(255, 86, 48, 0.42)");
        glow.addColorStop(1, "rgba(255, 86, 48, 0)");
      } else {
        glow.addColorStop(0, "rgba(120, 248, 255, 0.68)");
        glow.addColorStop(0.55, "rgba(78, 227, 161, 0.32)");
        glow.addColorStop(1, "rgba(78, 227, 161, 0)");
      }
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 46, 0, Math.PI * 2);
      ctx.fill();

      // Outer stone portal ring
      ctx.fillStyle = this.locked ? "#2b1414" : "#112b33";
      ctx.strokeStyle = this.locked ? "#ff6b4a" : "#78f8ff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Rotating inner portal swirl
      ctx.save();
      ctx.rotate(time * (this.locked ? 0.6 : 2.6));
      ctx.strokeStyle = this.locked ? "rgba(255, 110, 64, 0.6)" : "#a8fff0";
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 3; i++) {
        ctx.rotate((Math.PI * 2) / 3);
        ctx.beginPath();
        ctx.arc(0, 0, 17, 0, 1.3);
        ctx.stroke();
      }
      ctx.restore();

      ctx.fillStyle = this.locked ? "#ffb299" : "#ffffff";
      ctx.font = "800 10px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (this.locked) {
        ctx.fillText(`LOCKED ${sealsDone}/${sealsTotal}`, 0, -this.radius - 11);
        ctx.fillText("LOCKED", 0, 0);
      } else {
        ctx.fillText("EXIT", 0, 0);
      }

      ctx.restore();
    }
  }

  class Level {
    constructor(cfg) {
      this.number = cfg.number;
      this.name = cfg.name;
      this.difficulty = cfg.difficulty;
      this.objectiveText = cfg.objectiveText;
      this.parTime = cfg.parTime || 30;
      this.parFlashes = cfg.parFlashes || 4;
      this.playerStart = { ...cfg.playerStart };
      this.walls = cfg.walls.map((w) => ({ ...w }));
      this.pillars = (cfg.pillars || []).map((p) => ({ ...p }));
      this.gears = cfg.gears.map((g) => new Gear(g));
      this.stroboscopes = cfg.stroboscopes.map((s) => new Stroboscope(s));
      this.cracks = (cfg.cracks || []).map((c) => new ThermalCrack(c));
      this.hazards = (cfg.hazards || []).map((h) => new MovingHazard(h));
      this.mechanisms = (cfg.mechanisms || []).map((m) => new Mechanism(m));
      this.hasShadow = !!cfg.hasShadow;
      this.shadowDelay = cfg.shadowDelay || 3.0;
      this.exit = new Exit(cfg.exit.x, cfg.exit.y, this.mechanisms.length > 0);
      this.decorPots = cfg.decorPots || [];
      this.furnaceVents = cfg.furnaceVents || [];
      this.tutorial = !!cfg.tutorial;
    }
  }

  // ============================================================================
  // LEVEL DEFINITIONS (5 UNIQUE HAND-CRAFTED LEVELS)
  // ============================================================================
  const LEVELS_DATA = [
    // --------------------------------------------------------------------------
    // LEVEL 1 — FIRST FLASH
    // --------------------------------------------------------------------------
    {
      number: 1,
      name: "First Flash",
      difficulty: "Easy",
      objectiveText: "FLASH NODE 01 & CROSS THE SAFE GAP",
      parTime: 18,
      parFlashes: 2,
      tutorial: true,
      hasShadow: false,
      playerStart: { x: 220, y: 375 },
      exit: { x: 1055, y: 375 },
      walls: [
        { x: 0, y: 0, w: 1280, h: 152 },
        { x: 0, y: 568, w: 1280, h: 152 },
        { x: 0, y: 152, w: 134, h: 416 },
        { x: 1146, y: 152, w: 134, h: 416 },
        // Center dividing barrier with wide safe gap (y: 316..436)
        { x: 610, y: 152, w: 60, h: 164 },
        { x: 610, y: 436, w: 60, h: 132 }
      ],
      gears: [
        {
          id: "01",
          label: "GEAR 01",
          x: 640,
          y: 296,
          hubRadius: 40,
          teethCount: 12,
          speed: 2.6,
          freezeDuration: 3.5,
          sweepZones: [{ x: 598, y: 316, w: 84, h: 120 }],
          gapCheckpoint: { x: 686, y: 316, w: 48, h: 120 }
        }
      ],
      stroboscopes: [
        {
          id: "01",
          label: "NODE 01",
          x: 405,
          y: 235,
          gearIds: ["01"],
          conduitPoints: [
            { x: 405, y: 235 },
            { x: 525, y: 235 },
            { x: 640, y: 296 }
          ]
        }
      ],
      cracks: [],
      hazards: [],
      mechanisms: [],
      decorPots: [
        { x: 168, y: 188, r: 16 },
        { x: 168, y: 530, r: 18 },
        { x: 1110, y: 188, r: 17 },
        { x: 1110, y: 530, r: 16 }
      ],
      furnaceVents: [
        { x: 260, y: 152, w: 90, h: 12 },
        { x: 920, y: 556, w: 90, h: 12 }
      ]
    },

    // --------------------------------------------------------------------------
    // LEVEL 2 — DOUBLE GLOW
    // --------------------------------------------------------------------------
    {
      number: 2,
      name: "Double Glow",
      difficulty: "Easy → Medium",
      objectiveText: "SEQUENCE BOTH NODES & DODGE CRUCIBLE ORBS",
      parTime: 26,
      parFlashes: 4,
      hasShadow: false,
      playerStart: { x: 150, y: 360 },
      exit: { x: 1130, y: 360 },
      walls: [
        { x: 0, y: 0, w: 1280, h: 108 },
        { x: 0, y: 612, w: 1280, h: 108 },
        { x: 0, y: 108, w: 78, h: 504 },
        { x: 1202, y: 108, w: 78, h: 504 },
        // Barrier 1 (gap y: 280..420)
        { x: 420, y: 108, w: 56, h: 172 },
        { x: 420, y: 420, w: 56, h: 192 },
        // Middle decorative stone pillars
        { x: 560, y: 175, w: 50, h: 82 },
        { x: 560, y: 455, w: 50, h: 82 },
        // Barrier 2 with two symmetrical safe gaps (upper 182..282, lower 438..538)
        { x: 804, y: 108, w: 56, h: 74 },
        { x: 804, y: 282, w: 56, h: 156 },
        { x: 804, y: 538, w: 56, h: 74 }
      ],
      gears: [
        {
          id: "01",
          label: "GEAR 01",
          x: 448,
          y: 274,
          hubRadius: 38,
          teethCount: 12,
          speed: 3.1,
          freezeDuration: 3.0,
          sweepZones: [{ x: 408, y: 280, w: 80, h: 140 }],
          gapCheckpoint: { x: 488, y: 280, w: 42, h: 140 }
        },
        {
          id: "02",
          label: "GEAR 02",
          x: 832,
          y: 360,
          hubRadius: 46,
          teethCount: 14,
          speed: -3.7,
          freezeDuration: 2.2,
          sweepZones: [
            { x: 792, y: 182, w: 80, h: 100 },
            { x: 792, y: 438, w: 80, h: 100 }
          ],
          gapCheckpoint: { x: 874, y: 180, w: 40, h: 360 }
        }
      ],
      stroboscopes: [
        {
          id: "01",
          label: "NODE 01",
          x: 265,
          y: 190,
          gearIds: ["01"],
          conduitPoints: [
            { x: 265, y: 190 },
            { x: 375, y: 190 },
            { x: 448, y: 274 }
          ]
        },
        {
          id: "02",
          label: "NODE 02",
          x: 720,
          y: 545,
          gearIds: ["02"],
          conduitPoints: [
            { x: 720, y: 545 },
            { x: 720, y: 360 },
            { x: 832, y: 360 }
          ]
        }
      ],
      cracks: [],
      hazards: [
        { x1: 655, y1: 148, x2: 655, y2: 572, speed: 155, radius: 16, startT: 0.25 },
        { x1: 955, y1: 230, x2: 955, y2: 490, speed: 145, radius: 15, startT: 0.7 }
      ],
      mechanisms: [],
      decorPots: [
        { x: 112, y: 145, r: 16 },
        { x: 112, y: 575, r: 17 },
        { x: 1165, y: 145, r: 17 },
        { x: 1165, y: 575, r: 16 }
      ],
      furnaceVents: [
        { x: 210, y: 108, w: 110, h: 12 },
        { x: 960, y: 600, w: 110, h: 12 }
      ]
    },

    // --------------------------------------------------------------------------
    // LEVEL 3 — SHADOW TRACE
    // --------------------------------------------------------------------------
    {
      number: 3,
      name: "Shadow Trace",
      difficulty: "Medium",
      objectiveText: "OUTRUN THE SHADOW TRACE & CROSS 3 GEARS",
      parTime: 34,
      parFlashes: 5,
      hasShadow: true,
      shadowDelay: 3.0,
      playerStart: { x: 145, y: 550 },
      exit: { x: 155, y: 155 },
      walls: [
        { x: 0, y: 0, w: 1280, h: 92 },
        { x: 0, y: 628, w: 1280, h: 92 },
        { x: 0, y: 92, w: 68, h: 536 },
        { x: 1212, y: 92, w: 68, h: 536 },
        // Central kiln core block separating top/bottom & sealing left shortcut
        { x: 68, y: 330, w: 202, h: 56 },
        { x: 270, y: 230, w: 680, h: 245 },
        // South Gate spur (gap y: 475..592)
        { x: 475, y: 592, w: 50, h: 36 },
        // East Gate spur (gap x: 950..1126)
        { x: 1126, y: 340, w: 86, h: 48 },
        // North Gate spur (gap y: 116..230)
        { x: 475, y: 92, w: 50, h: 24 }
      ],
      gears: [
        {
          id: "01",
          label: "GEAR 01",
          x: 500,
          y: 486,
          hubRadius: 34,
          teethCount: 12,
          speed: 3.2,
          freezeDuration: 2.8,
          sweepZones: [{ x: 462, y: 475, w: 76, h: 117 }],
          gapCheckpoint: { x: 540, y: 475, w: 42, h: 117 }
        },
        {
          id: "02",
          label: "GEAR 02",
          x: 974,
          y: 364,
          hubRadius: 36,
          teethCount: 12,
          speed: -3.5,
          freezeDuration: 2.5,
          sweepZones: [{ x: 950, y: 328, w: 176, h: 72 }],
          gapCheckpoint: { x: 950, y: 282, w: 176, h: 44 }
        },
        {
          id: "03",
          label: "GEAR 03",
          x: 500,
          y: 224,
          hubRadius: 34,
          teethCount: 14,
          speed: 3.8,
          freezeDuration: 2.3,
          sweepZones: [{ x: 462, y: 116, w: 76, h: 114 }],
          gapCheckpoint: { x: 416, y: 116, w: 44, h: 114 }
        }
      ],
      stroboscopes: [
        {
          id: "01",
          label: "NODE 01",
          x: 245,
          y: 525,
          gearIds: ["01"],
          conduitPoints: [
            { x: 245, y: 525 },
            { x: 380, y: 525 },
            { x: 500, y: 486 }
          ]
        },
        {
          id: "02",
          label: "NODE 02",
          x: 1030,
          y: 548,
          gearIds: ["02"],
          conduitPoints: [
            { x: 1030, y: 548 },
            { x: 974, y: 455 },
            { x: 974, y: 364 }
          ]
        },
        {
          id: "03",
          label: "NODE 03",
          x: 735,
          y: 162,
          gearIds: ["03"],
          conduitPoints: [
            { x: 735, y: 162 },
            { x: 590, y: 162 },
            { x: 500, y: 224 }
          ]
        }
      ],
      cracks: [
        {
          points: [{ x: 700, y: 500 }, { x: 750, y: 555 }, { x: 820, y: 595 }],
          safeDuration: 2.1,
          warnDuration: 0.9,
          activeDuration: 1.5,
          phaseOffset: 0
        },
        {
          points: [{ x: 985, y: 205 }, { x: 1085, y: 235 }, { x: 1175, y: 215 }],
          safeDuration: 2.0,
          warnDuration: 0.9,
          activeDuration: 1.6,
          phaseOffset: 1.8
        },
        {
          points: [{ x: 265, y: 115 }, { x: 315, y: 165 }, { x: 375, y: 205 }],
          safeDuration: 2.1,
          warnDuration: 0.9,
          activeDuration: 1.5,
          phaseOffset: 0.9
        }
      ],
      hazards: [],
      mechanisms: [],
      decorPots: [
        { x: 102, y: 425, r: 16 },
        { x: 1176, y: 585, r: 17 },
        { x: 1176, y: 126, r: 17 }
      ],
      furnaceVents: [
        { x: 350, y: 230, w: 120, h: 12 },
        { x: 760, y: 463, w: 120, h: 12 }
      ]
    },

    // --------------------------------------------------------------------------
    // LEVEL 4 — FURNACE CROSSING
    // --------------------------------------------------------------------------
    {
      number: 4,
      name: "Furnace Crossing",
      difficulty: "Medium → Hard",
      objectiveText: "SEQUENCE NODES A→D & UNLOCK THE FURNACE DOOR",
      parTime: 44,
      parFlashes: 7,
      hasShadow: true,
      shadowDelay: 3.0,
      playerStart: { x: 120, y: 165 },
      exit: { x: 705, y: 160 },
      walls: [
        { x: 0, y: 0, w: 1280, h: 86 },
        { x: 0, y: 634, w: 1280, h: 86 },
        { x: 0, y: 86, w: 58, h: 548 },
        { x: 1222, y: 86, w: 58, h: 548 },
        // Center Vertical Divider (Gap B at y: 441..565)
        { x: 610, y: 86, w: 40, h: 355 },
        { x: 610, y: 565, w: 40, h: 69 },
        // West Horizontal Divider (Gap A at x: 325..465)
        { x: 58, y: 365, w: 267, h: 42 },
        { x: 465, y: 365, w: 145, h: 42 },
        // East Horizontal Divider (Gap C at x: 950..1090)
        { x: 650, y: 355, w: 300, h: 42 },
        { x: 1090, y: 355, w: 132, h: 42 },
        // NE Final Door Barrier (Gap D at y: 130..250)
        { x: 820, y: 86, w: 40, h: 44 },
        { x: 820, y: 250, w: 40, h: 105 }
      ],
      gears: [
        {
          id: "A",
          label: "GEAR A",
          x: 348,
          y: 386,
          hubRadius: 34,
          teethCount: 12,
          speed: 3.4,
          freezeDuration: 2.6,
          sweepZones: [{ x: 325, y: 352, w: 140, h: 68 }],
          gapCheckpoint: { x: 325, y: 422, w: 140, h: 36 }
        },
        {
          id: "B",
          label: "GEAR B",
          x: 630,
          y: 465,
          hubRadius: 34,
          teethCount: 14,
          speed: -3.8,
          freezeDuration: 2.3,
          sweepZones: [{ x: 596, y: 441, w: 68, h: 124 }],
          gapCheckpoint: { x: 666, y: 441, w: 38, h: 124 }
        },
        {
          id: "C",
          label: "GEAR C",
          x: 974,
          y: 376,
          hubRadius: 34,
          teethCount: 14,
          speed: 4.1,
          freezeDuration: 2.1,
          sweepZones: [{ x: 950, y: 342, w: 140, h: 68 }],
          gapCheckpoint: { x: 950, y: 302, w: 140, h: 38 }
        },
        {
          id: "D",
          label: "GEAR D",
          x: 840,
          y: 230,
          hubRadius: 34,
          teethCount: 16,
          speed: -4.4,
          freezeDuration: 1.9,
          sweepZones: [{ x: 806, y: 130, w: 68, h: 120 }],
          gapCheckpoint: { x: 766, y: 130, w: 38, h: 120 }
        }
      ],
      stroboscopes: [
        {
          id: "A",
          label: "NODE A",
          x: 220,
          y: 145,
          gearIds: ["A"],
          conduitPoints: [
            { x: 220, y: 145 },
            { x: 348, y: 145 },
            { x: 348, y: 386 }
          ]
        },
        {
          id: "B",
          label: "NODE B",
          x: 420,
          y: 555,
          gearIds: ["B"],
          conduitPoints: [
            { x: 420, y: 555 },
            { x: 530, y: 555 },
            { x: 630, y: 465 }
          ]
        },
        {
          id: "C",
          label: "NODE C",
          x: 1045,
          y: 485,
          gearIds: ["C"],
          conduitPoints: [
            { x: 1045, y: 485 },
            { x: 974, y: 485 },
            { x: 974, y: 376 }
          ]
        },
        {
          id: "D",
          label: "NODE D",
          x: 1125,
          y: 165,
          gearIds: ["D"],
          conduitPoints: [
            { x: 1125, y: 165 },
            { x: 980, y: 165 },
            { x: 840, y: 230 }
          ]
        }
      ],
      cracks: [
        {
          points: [{ x: 225, y: 235 }, { x: 295, y: 270 }, { x: 370, y: 255 }],
          safeDuration: 2.0,
          warnDuration: 0.85,
          activeDuration: 1.5,
          phaseOffset: 0
        },
        {
          points: [{ x: 860, y: 455 }, { x: 940, y: 495 }, { x: 1025, y: 535 }],
          safeDuration: 1.8,
          warnDuration: 0.8,
          activeDuration: 1.6,
          phaseOffset: 1.1
        },
        {
          points: [{ x: 930, y: 120 }, { x: 990, y: 195 }, { x: 945, y: 275 }],
          safeDuration: 1.7,
          warnDuration: 0.8,
          activeDuration: 1.6,
          phaseOffset: 2.0
        }
      ],
      hazards: [
        { x1: 150, y1: 488, x2: 530, y2: 488, speed: 150, radius: 15, startT: 0.2 },
        { x1: 1050, y1: 125, x2: 1050, y2: 295, speed: 155, radius: 15, startT: 0.65 }
      ],
      mechanisms: [
        { id: "VALVE", label: "FURNACE VALVE", x: 1145, y: 545 }
      ],
      decorPots: [
        { x: 92, y: 325, r: 15 },
        { x: 92, y: 595, r: 16 },
        { x: 1185, y: 595, r: 16 }
      ],
      furnaceVents: [
        { x: 460, y: 86, w: 100, h: 12 },
        { x: 700, y: 622, w: 100, h: 12 }
      ]
    },

    // --------------------------------------------------------------------------
    // LEVEL 5 — THE MASTER KILN
    // --------------------------------------------------------------------------
    {
      number: 5,
      name: "The Master Kiln",
      difficulty: "Hard",
      objectiveText: "MASTER THE KILN: ACTIVATE ALL 3 SEALS",
      parTime: 62,
      parFlashes: 10,
      hasShadow: true,
      shadowDelay: 3.0,
      playerStart: { x: 118, y: 360 },
      exit: { x: 1155, y: 360 },
      walls: [
        { x: 0, y: 0, w: 1280, h: 84 },
        { x: 0, y: 636, w: 1280, h: 84 },
        { x: 0, y: 84, w: 56, h: 552 },
        { x: 1224, y: 84, w: 56, h: 552 },

        // West Entry Wall (North Entry Gap y: 132..252, South Entry Gap y: 468..588)
        { x: 310, y: 84, w: 40, h: 48 },
        { x: 310, y: 252, w: 40, h: 216 },
        { x: 310, y: 588, w: 40, h: 48 },

        // Upper Wing Floor (Connector to Core at x: 690..810)
        { x: 350, y: 265, w: 340, h: 32 },
        { x: 810, y: 265, w: 70, h: 32 },

        // Lower Wing Ceiling (Connector to Core at x: 405..515)
        { x: 350, y: 423, w: 55, h: 32 },
        { x: 515, y: 423, w: 365, h: 32 },

        // North Wing Divider (Gap 03 at y: 106..226)
        { x: 595, y: 84, w: 40, h: 22 },
        { x: 595, y: 226, w: 40, h: 39 },

        // South Wing Divider (Gap 04 at y: 494..614)
        { x: 595, y: 455, w: 40, h: 39 },
        { x: 595, y: 614, w: 40, h: 22 },

        // East Citadel Wall (Upper Gate y: 128..248, Lower Gate y: 472..592)
        { x: 880, y: 84, w: 40, h: 44 },
        { x: 880, y: 248, w: 40, h: 224 },
        { x: 880, y: 592, w: 40, h: 44 }
      ],
      gears: [
        {
          id: "01",
          label: "GEAR 01",
          x: 330,
          y: 232,
          hubRadius: 34,
          teethCount: 12,
          speed: 3.6,
          freezeDuration: 2.2,
          sweepZones: [{ x: 298, y: 132, w: 64, h: 120 }],
          gapCheckpoint: { x: 364, y: 132, w: 34, h: 120 }
        },
        {
          id: "02",
          label: "GEAR 02",
          x: 330,
          y: 488,
          hubRadius: 34,
          teethCount: 12,
          speed: -3.6,
          freezeDuration: 2.2,
          sweepZones: [{ x: 298, y: 468, w: 64, h: 120 }],
          gapCheckpoint: { x: 364, y: 468, w: 34, h: 120 }
        },
        {
          id: "03",
          label: "GEAR 03",
          x: 615,
          y: 204,
          hubRadius: 32,
          teethCount: 14,
          speed: 4.2,
          freezeDuration: 1.9,
          sweepZones: [{ x: 583, y: 106, w: 64, h: 120 }],
          gapCheckpoint: { x: 649, y: 106, w: 34, h: 120 }
        },
        {
          id: "04",
          label: "GEAR 04",
          x: 615,
          y: 516,
          hubRadius: 32,
          teethCount: 14,
          speed: -4.2,
          freezeDuration: 1.9,
          sweepZones: [{ x: 583, y: 494, w: 64, h: 120 }],
          gapCheckpoint: { x: 649, y: 494, w: 34, h: 120 }
        },
        {
          id: "05",
          label: "GEAR 05",
          x: 900,
          y: 224,
          hubRadius: 32,
          teethCount: 16,
          speed: 4.6,
          freezeDuration: 1.8,
          sweepZones: [{ x: 868, y: 128, w: 64, h: 120 }],
          gapCheckpoint: { x: 934, y: 128, w: 34, h: 120 }
        },
        {
          id: "06",
          label: "GEAR 06",
          x: 900,
          y: 496,
          hubRadius: 32,
          teethCount: 16,
          speed: -4.6,
          freezeDuration: 1.8,
          sweepZones: [{ x: 868, y: 472, w: 64, h: 120 }],
          gapCheckpoint: { x: 934, y: 472, w: 34, h: 120 }
        }
      ],
      stroboscopes: [
        {
          id: "01",
          label: "NODE 01",
          x: 185,
          y: 165,
          gearIds: ["01"],
          conduitPoints: [{ x: 185, y: 165 }, { x: 330, y: 232 }]
        },
        {
          id: "02",
          label: "NODE 02",
          x: 185,
          y: 555,
          gearIds: ["02"],
          conduitPoints: [{ x: 185, y: 555 }, { x: 330, y: 488 }]
        },
        {
          id: "03",
          label: "NODE 03",
          x: 475,
          y: 175,
          gearIds: ["03"],
          conduitPoints: [{ x: 475, y: 175 }, { x: 615, y: 204 }]
        },
        {
          id: "04",
          label: "NODE 04",
          x: 475,
          y: 545,
          gearIds: ["04"],
          conduitPoints: [{ x: 475, y: 545 }, { x: 615, y: 516 }]
        },
        {
          id: "05",
          label: "NODE 05",
          x: 785,
          y: 225,
          gearIds: ["05"],
          conduitPoints: [{ x: 785, y: 225 }, { x: 900, y: 224 }]
        },
        {
          id: "06",
          label: "NODE 06",
          x: 785,
          y: 495,
          gearIds: ["06"],
          conduitPoints: [{ x: 785, y: 495 }, { x: 900, y: 496 }]
        }
      ],
      cracks: [
        {
          points: [{ x: 160, y: 245 }, { x: 230, y: 285 }, { x: 215, y: 360 }],
          safeDuration: 1.8,
          warnDuration: 0.75,
          activeDuration: 1.6,
          phaseOffset: 0
        },
        {
          points: [{ x: 410, y: 315 }, { x: 480, y: 360 }, { x: 410, y: 400 }],
          safeDuration: 1.7,
          warnDuration: 0.75,
          activeDuration: 1.6,
          phaseOffset: 0.9
        },
        {
          points: [{ x: 725, y: 320 }, { x: 790, y: 360 }, { x: 725, y: 400 }],
          safeDuration: 1.7,
          warnDuration: 0.75,
          activeDuration: 1.6,
          phaseOffset: 1.9
        },
        {
          points: [{ x: 965, y: 245 }, { x: 1030, y: 285 }, { x: 1085, y: 245 }],
          safeDuration: 1.6,
          warnDuration: 0.75,
          activeDuration: 1.7,
          phaseOffset: 0.5
        },
        {
          points: [{ x: 965, y: 475 }, { x: 1030, y: 435 }, { x: 1085, y: 475 }],
          safeDuration: 1.6,
          warnDuration: 0.75,
          activeDuration: 1.7,
          phaseOffset: 1.4
        }
      ],
      hazards: [
        { x1: 525, y1: 318, x2: 525, y2: 402, speed: 125, radius: 15, kind: "slider", w: 32, h: 32, startT: 0.3 },
        { x1: 1015, y1: 125, x2: 1015, y2: 330, speed: 165, radius: 15, startT: 0.2 },
        { x1: 1075, y1: 390, x2: 1075, y2: 595, speed: 165, radius: 15, startT: 0.75 }
      ],
      mechanisms: [
        { id: "S1", label: "NORTH SEAL", x: 770, y: 145 },
        { id: "S2", label: "CORE SEAL", x: 615, y: 360 },
        { id: "S3", label: "SOUTH SEAL", x: 770, y: 575 }
      ],
      decorPots: [
        { x: 90, y: 120, r: 15 },
        { x: 90, y: 600, r: 15 },
        { x: 1185, y: 120, r: 16 },
        { x: 1185, y: 600, r: 16 }
      ],
      furnaceVents: [
        { x: 430, y: 84, w: 100, h: 12 },
        { x: 430, y: 624, w: 100, h: 12 },
        { x: 1010, y: 84, w: 100, h: 12 }
      ]
    }
  ];

  // ============================================================================
  // CENTRAL GAME STATE & DOM REFS
  // ============================================================================
  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");

  const bgCanvas = document.createElement("canvas");
  bgCanvas.width = WORLD_W;
  bgCanvas.height = WORLD_H;
  const bgCtx = bgCanvas.getContext("2d");

  const dom = {
    hud: document.getElementById("hud"),
    hudLevelLabel: document.getElementById("hud-level-label"),
    hudLevelName: document.getElementById("hud-level-name"),
    hudObjective: document.getElementById("hud-objective"),
    hudScore: document.getElementById("hud-score"),
    hudTime: document.getElementById("hud-time"),
    hudHearts: document.getElementById("hud-hearts"),
    hudTarget: document.getElementById("hud-target"),
    hudFlashStatus: document.getElementById("hud-flash-status"),
    hudFlashBar: document.getElementById("hud-flash-bar"),
    hudGearStatus: document.getElementById("hud-gear-status"),
    hudShadowBadge: document.getElementById("hud-shadow-badge"),
    hudBanner: document.getElementById("hud-banner"),
    hudBannerText: document.getElementById("hud-banner-text"),
    hudTutorial: document.getElementById("hud-tutorial"),
    hudTutorialText: document.getElementById("hud-tutorial-text"),

    screens: {
      INTRO: document.getElementById("screen-intro"),
      MENU: document.getElementById("screen-menu"),
      HOW_TO_PLAY: document.getElementById("screen-how-to-play"),
      LEVEL_SELECT: document.getElementById("screen-level-select"),
      CREDITS: document.getElementById("screen-credits"),
      PAUSED: document.getElementById("screen-pause"),
      LEVEL_COMPLETE: document.getElementById("screen-level-complete"),
      GAME_OVER: document.getElementById("screen-game-over"),
      VICTORY: document.getElementById("screen-victory")
    },

    menuBestScore: document.getElementById("menu-best-score"),
    btnMenuSound: document.getElementById("btn-menu-sound"),
    btnMenuMusic: document.getElementById("btn-menu-music"),
    btnPauseSound: document.getElementById("btn-pause-sound"),
    btnPauseMusic: document.getElementById("btn-pause-music"),
    levelGrid: document.getElementById("level-grid"),

    lcTime: document.getElementById("lc-time"),
    lcScore: document.getElementById("lc-score"),
    lcFlashes: document.getElementById("lc-flashes"),
    lcDamage: document.getElementById("lc-damage"),
    lcBonusNote: document.getElementById("lc-bonus-note"),

    vicScore: document.getElementById("vic-score"),
    vicTime: document.getElementById("vic-time"),
    vicBest: document.getElementById("vic-best")
  };

  const game = {
    state: GAME_STATES.MENU,
    save: loadSave(),
    currentLevelIndex: 0,
    level: null,
    player: null,
    shadow: null,
    score: 0,
    runTotalScore: 0,
    runTotalTime: 0,
    runScoresByLevel: {},
    runTimesByLevel: {},
    health: 3,
    maxHealth: 3,
    levelTime: 0,
    flashesUsed: 0,
    damageTaken: 0,
    globalTime: 0,
    particles: [],
    ambientParticles: [],
    activeBeams: [],
    shockwaves: [],
    screenShake: 0,
    screenFlashAlpha: 0,
    bannerTimer: 0,
    bannerWarning: false,
    tutorialStep: 0,
    currentTargetNode: null,
    victoryAnimTimer: 0,
    lastFrameTime: 0,
    dpr: 1,
    hudCache: {}
  };

  const input = {
    keys: {},
    mouseX: WORLD_W * 0.5,
    mouseY: WORLD_H * 0.5,
    hasMovedMouse: false
  };

  // ============================================================================
  // BACKGROUND PRE-RENDERING & LAYERED ARTWORK
  // ============================================================================
  function renderStaticChamber(level) {
    // Base kiln floor
    const floorGrad = bgCtx.createRadialGradient(
      WORLD_W * 0.5,
      WORLD_H * 0.5,
      80,
      WORLD_W * 0.5,
      WORLD_H * 0.5,
      780
    );
    floorGrad.addColorStop(0, "#241918");
    floorGrad.addColorStop(0.65, "#191111");
    floorGrad.addColorStop(1, "#0f0a0b");
    bgCtx.fillStyle = floorGrad;
    bgCtx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Ceramic glazed tiles grid
    const tileSize = 48;
    for (let x = 0; x < WORLD_W; x += tileSize) {
      for (let y = 0; y < WORLD_H; y += tileSize) {
        const shade = ((x / tileSize + y / tileSize) % 2 === 0) ? 0.035 : 0.015;
        bgCtx.fillStyle = `rgba(255, 196, 150, ${shade})`;
        bgCtx.fillRect(x + 1, y + 1, tileSize - 2, tileSize - 2);
        bgCtx.strokeStyle = "rgba(10, 6, 6, 0.55)";
        bgCtx.lineWidth = 1;
        bgCtx.strokeRect(x, y, tileSize, tileSize);
      }
    }

    // Subtle decorative floor mandala / kiln rings
    bgCtx.save();
    bgCtx.strokeStyle = "rgba(255, 130, 58, 0.08)";
    bgCtx.lineWidth = 2;
    bgCtx.beginPath();
    bgCtx.arc(WORLD_W * 0.5, WORLD_H * 0.5, 180, 0, Math.PI * 2);
    bgCtx.stroke();
    bgCtx.beginPath();
    bgCtx.arc(WORLD_W * 0.5, WORLD_H * 0.5, 290, 0, Math.PI * 2);
    bgCtx.stroke();
    bgCtx.restore();

    // Furnace wall vents glow
    for (const v of level.furnaceVents) {
      const vg = bgCtx.createLinearGradient(v.x, v.y, v.x, v.y + v.h + 40);
      vg.addColorStop(0, "rgba(255, 102, 34, 0.55)");
      vg.addColorStop(1, "rgba(255, 102, 34, 0)");
      bgCtx.fillStyle = vg;
      bgCtx.fillRect(v.x - 16, v.y - 12, v.w + 32, v.h + 52);

      bgCtx.fillStyle = "#ff7832";
      bgCtx.fillRect(v.x, v.y, v.w, v.h);
      bgCtx.fillStyle = "#2b130e";
      for (let gx = v.x + 8; gx < v.x + v.w - 4; gx += 12) {
        bgCtx.fillRect(gx, v.y, 4, v.h);
      }
    }

    // Stone & ceramic brick walls
    for (const w of level.walls) {
      // Drop shadow cast onto chamber floor
      bgCtx.fillStyle = "rgba(0, 0, 0, 0.45)";
      bgCtx.fillRect(w.x + 6, w.y + 6, w.w, w.h);

      // Wall base
      const wg = bgCtx.createLinearGradient(w.x, w.y, w.x, w.y + w.h);
      wg.addColorStop(0, "#2f2220");
      wg.addColorStop(0.5, "#231918");
      wg.addColorStop(1, "#181111");
      bgCtx.fillStyle = wg;
      bgCtx.fillRect(w.x, w.y, w.w, w.h);

      // Ceramic brick pattern clipped inside wall
      bgCtx.save();
      bgCtx.beginPath();
      bgCtx.rect(w.x, w.y, w.w, w.h);
      bgCtx.clip();

      const bw = 36;
      const bh = 18;
      bgCtx.strokeStyle = "rgba(255, 150, 92, 0.11)";
      bgCtx.lineWidth = 1;
      for (let row = 0; row * bh < w.h + bh; row++) {
        const py = w.y + row * bh;
        const offset = (row % 2) * (bw * 0.5);
        for (let bx = w.x - offset; bx < w.x + w.w + bw; bx += bw) {
          bgCtx.strokeRect(bx, py, bw, bh);
        }
      }
      bgCtx.restore();

      // Beveled edge highlight
      bgCtx.strokeStyle = "rgba(255, 162, 96, 0.28)";
      bgCtx.lineWidth = 1.5;
      bgCtx.strokeRect(w.x + 0.75, w.y + 0.75, w.w - 1.5, w.h - 1.5);
    }

    // Decorative ceramic pottery silhouettes & vessels
    for (const pot of level.decorPots) {
      bgCtx.save();
      bgCtx.translate(pot.x, pot.y);

      bgCtx.fillStyle = "rgba(0, 0, 0, 0.5)";
      bgCtx.beginPath();
      bgCtx.ellipse(3, 5, pot.r, pot.r * 0.75, 0, 0, Math.PI * 2);
      bgCtx.fill();

      const pg = bgCtx.createRadialGradient(-4, -4, 2, 0, 0, pot.r);
      pg.addColorStop(0, "#d9824c");
      pg.addColorStop(0.55, "#7d3d22");
      pg.addColorStop(1, "#30160f");
      bgCtx.fillStyle = pg;
      bgCtx.strokeStyle = "rgba(94, 230, 255, 0.35)";
      bgCtx.lineWidth = 1.5;
      bgCtx.beginPath();
      bgCtx.arc(0, 0, pot.r, 0, Math.PI * 2);
      bgCtx.fill();
      bgCtx.stroke();

      // Glaze rim opening
      bgCtx.fillStyle = "#190c0a";
      bgCtx.beginPath();
      bgCtx.arc(0, 0, pot.r * 0.42, 0, Math.PI * 2);
      bgCtx.fill();

      bgCtx.restore();
    }

    // Decorative kiln machinery pipes & pressure gauges along chamber perimeter
    const pipeYTop = 76;
    const pipeYBot = WORLD_H - 76;
    bgCtx.save();
    bgCtx.strokeStyle = "#4d3228";
    bgCtx.lineWidth = 6;
    bgCtx.beginPath();
    bgCtx.moveTo(46, pipeYTop);
    bgCtx.lineTo(WORLD_W - 46, pipeYTop);
    bgCtx.moveTo(46, pipeYBot);
    bgCtx.lineTo(WORLD_W - 46, pipeYBot);
    bgCtx.stroke();

    bgCtx.strokeStyle = "rgba(255, 174, 110, 0.28)";
    bgCtx.lineWidth = 1.5;
    bgCtx.beginPath();
    bgCtx.moveTo(46, pipeYTop - 2);
    bgCtx.lineTo(WORLD_W - 46, pipeYTop - 2);
    bgCtx.stroke();

    // Decorative pressure dial gauges on upper/lower flanks
    const gaugeXs = [210, 640, 1070];
    for (const gx of gaugeXs) {
      for (const gy of [pipeYTop, pipeYBot]) {
        bgCtx.fillStyle = "#221614";
        bgCtx.strokeStyle = "#9c623d";
        bgCtx.lineWidth = 2;
        bgCtx.beginPath();
        bgCtx.arc(gx, gy, 9, 0, Math.PI * 2);
        bgCtx.fill();
        bgCtx.stroke();

        bgCtx.fillStyle = "rgba(94, 230, 255, 0.55)";
        bgCtx.beginPath();
        bgCtx.arc(gx, gy, 3.2, 0, Math.PI * 2);
        bgCtx.fill();
      }
    }
    bgCtx.restore();
  }

  // ============================================================================
  // CORE GAME FUNCTIONS (Section 21)
  // ============================================================================
  function initGame() {
    audioState.soundEnabled = game.save.soundEnabled;
    audioState.musicEnabled = game.save.musicEnabled;

    initAmbientParticles();
    setupUIListeners();
    handleResize();
    window.addEventListener("resize", handleResize);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    canvas.addEventListener("mousemove", onMouseMove);
    canvas.addEventListener("mousedown", onMouseDown);

    syncAudioButtons();
    refreshMenuStats();
    setGameState(GAME_STATES.MENU);

    game.lastFrameTime = performance.now();
    requestAnimationFrame(gameLoop);
  }

  function initAmbientParticles() {
    game.ambientParticles = [];
    for (let i = 0; i < 42; i++) {
      game.ambientParticles.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        vx: (Math.random() - 0.5) * 18,
        vy: -15 - Math.random() * 28,
        size: 1.5 + Math.random() * 2.5,
        alpha: 0.25 + Math.random() * 0.55,
        color: i % 5 === 0 ? "#7eeeff" : "#ff8e3c"
      });
    }
  }

  function handleResize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    game.dpr = dpr;
    canvas.width = WORLD_W * dpr;
    canvas.height = WORLD_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Keep pointer mapping accurate even when bounding box changes
    if (rect.width === 0) return;
  }

  function setGameState(nextState) {
    game.state = nextState;

    // Hide all overlays
    Object.values(dom.screens).forEach((el) => el.classList.add("hidden"));

    if (nextState === GAME_STATES.PLAYING) {
      dom.hud.classList.remove("hidden");
      dom.hud.setAttribute("aria-hidden", "false");
    } else if (nextState === GAME_STATES.PAUSED) {
      dom.hud.classList.remove("hidden");
      dom.screens.PAUSED.classList.remove("hidden");
    } else {
      dom.hud.classList.add("hidden");
      dom.hud.setAttribute("aria-hidden", "true");
      if (dom.screens[nextState]) {
        dom.screens[nextState].classList.remove("hidden");
      }
    }

    if (nextState === GAME_STATES.MENU) {
      refreshMenuStats();
    } else if (nextState === GAME_STATES.LEVEL_SELECT) {
      renderLevelSelect();
    }

    syncMusicState();
  }

  function refreshMenuStats() {
    dom.menuBestScore.textContent = String(game.save.bestScore || 0);
  }

  function renderLevelSelect() {
    dom.levelGrid.innerHTML = "";
    LEVELS_DATA.forEach((lvl, idx) => {
      const num = lvl.number;
      const unlocked = num <= (game.save.unlockedLevel || 1);
      const bestScore = game.save.levelBestScores[num] || 0;
      const bestTime = game.save.levelBestTimes[num];

      const card = document.createElement("button");
      card.className = `level-card${unlocked ? "" : " locked"}`;
      card.disabled = !unlocked;
      card.innerHTML = `
        <div>
          <div class="level-num">CHAMBER 0${num}</div>
          <div class="level-name">${lvl.name.toUpperCase()}</div>
          <div class="level-diff">${lvl.difficulty}</div>
        </div>
        <div class="level-meta">
          ${
            unlocked
              ? `BEST SCORE: <strong>${bestScore}</strong><br/>BEST TIME: <strong>${
                  bestTime != null ? formatTime(bestTime) : "--"
                }</strong>`
              : "LOCKED"
          }
        </div>
      `;
      if (unlocked) {
        card.addEventListener("click", () => {
          playMenuClickSound();
          if (num === 1) {
            game.runTotalScore = 0;
            game.runTotalTime = 0;
            game.runScoresByLevel = {};
            game.runTimesByLevel = {};
          }
          loadLevel(idx);
          setGameState(GAME_STATES.PLAYING);
        });
      }
      dom.levelGrid.appendChild(card);
    });
  }

  function loadLevel(index) {
    game.currentLevelIndex = clamp(index, 0, LEVELS_DATA.length - 1);
    const cfg = LEVELS_DATA[game.currentLevelIndex];
    game.level = new Level(cfg);
    game.player = new Player(cfg.playerStart.x, cfg.playerStart.y);
    game.shadow = game.level.hasShadow
      ? new ShadowHazard(cfg.playerStart.x, cfg.playerStart.y, cfg.shadowDelay)
      : null;

    game.health = game.maxHealth;
    game.score = 0;
    game.levelTime = 0;
    game.flashesUsed = 0;
    game.damageTaken = 0;
    game.particles = [];
    game.activeBeams = [];
    game.shockwaves = [];
    game.screenShake = 0;
    game.screenFlashAlpha = 0;
    game.bannerTimer = 0;
    game.tutorialStep = 0;
    game.currentTargetNode = null;
    game.hudCache = {};

    // Point initial aim slightly toward first stroboscope so keyboard players see aim cleanly
    if (game.level.stroboscopes.length > 0 && !input.hasMovedMouse) {
      const s0 = game.level.stroboscopes[0];
      game.player.aimAngle = Math.atan2(s0.y - game.player.y, s0.x - game.player.x);
    }

    renderStaticChamber(game.level);
    hideBanner();
    updateTutorialUI();
    updateHUD(true);
  }

  function resetLevel() {
    loadLevel(game.currentLevelIndex);
  }

  function restartLevel() {
    playMenuClickSound();
    resetLevel();
    setGameState(GAME_STATES.PLAYING);
  }

  function showBanner(text, isWarning = false, duration = 2.0) {
    dom.hudBannerText.textContent = text;
    dom.hudBanner.classList.toggle("warning", isWarning);
    dom.hudBanner.classList.remove("hidden");
    game.bannerTimer = duration;
    game.bannerWarning = isWarning;
  }

  function hideBanner() {
    dom.hudBanner.classList.add("hidden");
    game.bannerTimer = 0;
  }

  function updateTutorialUI() {
    if (!game.level || !game.level.tutorial) {
      dom.hudTutorial.classList.add("hidden");
      return;
    }
    dom.hudTutorial.classList.remove("hidden");
    const messages = [
      "FLASH THE NODE  →  FREEZE THE GEAR",
      "GEAR FROZEN!  →  CROSS THE SAFE GAP",
      "REACH THE EXIT"
    ];
    dom.hudTutorialText.textContent = messages[clamp(game.tutorialStep, 0, messages.length - 1)];
  }

  // ============================================================================
  // INPUT HANDLING
  // ============================================================================
  function setupUIListeners() {
    document.getElementById("btn-play").addEventListener("click", () => {
      ensureAudioContext();
      playMenuClickSound();
      game.runTotalScore = 0;
      game.runTotalTime = 0;
      game.runScoresByLevel = {};
      game.runTimesByLevel = {};
      if (!game.save.introSeen) {
        setGameState(GAME_STATES.INTRO);
      } else {
        loadLevel(0);
        setGameState(GAME_STATES.PLAYING);
      }
    });

    document.getElementById("btn-skip-intro").addEventListener("click", finishIntro);
    dom.screens.INTRO.addEventListener("click", (e) => {
      if (e.target.id !== "btn-skip-intro") finishIntro();
    });

    document.getElementById("btn-level-select").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.LEVEL_SELECT);
    });

    document.getElementById("btn-how-to-play").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.HOW_TO_PLAY);
    });

    document.getElementById("btn-credits").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.CREDITS);
    });

    document.getElementById("btn-htp-back").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });

    document.getElementById("btn-ls-back").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });

    document.getElementById("btn-credits-back").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });

    document.getElementById("btn-reset-save").addEventListener("click", () => {
      playMenuClickSound();
      game.save = defaultSave();
      game.save.soundEnabled = audioState.soundEnabled;
      game.save.musicEnabled = audioState.musicEnabled;
      writeSave(game.save);
      refreshMenuStats();
      setGameState(GAME_STATES.MENU);
    });

    // Pause buttons
    document.getElementById("btn-resume").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.PLAYING);
    });
    document.getElementById("btn-pause-restart").addEventListener("click", restartLevel);
    document.getElementById("btn-pause-menu").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });

    // Sound / Music toggles
    const toggleSound = () => {
      audioState.soundEnabled = !audioState.soundEnabled;
      game.save.soundEnabled = audioState.soundEnabled;
      writeSave(game.save);
      syncAudioButtons();
      if (audioState.soundEnabled) playMenuClickSound();
    };
    const toggleMusic = () => {
      audioState.musicEnabled = !audioState.musicEnabled;
      game.save.musicEnabled = audioState.musicEnabled;
      writeSave(game.save);
      syncAudioButtons();
      syncMusicState();
    };
    dom.btnMenuSound.addEventListener("click", toggleSound);
    dom.btnPauseSound.addEventListener("click", toggleSound);
    dom.btnMenuMusic.addEventListener("click", toggleMusic);
    dom.btnPauseMusic.addEventListener("click", toggleMusic);

    // Level complete buttons
    document.getElementById("btn-next-level").addEventListener("click", () => {
      playMenuClickSound();
      if (game.currentLevelIndex + 1 < LEVELS_DATA.length) {
        loadLevel(game.currentLevelIndex + 1);
        setGameState(GAME_STATES.PLAYING);
      } else {
        setGameState(GAME_STATES.VICTORY);
      }
    });
    document.getElementById("btn-lc-replay").addEventListener("click", restartLevel);
    document.getElementById("btn-lc-menu").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });

    // Game over buttons
    document.getElementById("btn-retry").addEventListener("click", restartLevel);
    document.getElementById("btn-go-level-select").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.LEVEL_SELECT);
    });
    document.getElementById("btn-go-menu").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });

    // Victory buttons
    document.getElementById("btn-play-again").addEventListener("click", () => {
      playMenuClickSound();
      game.runTotalScore = 0;
      game.runTotalTime = 0;
      game.runScoresByLevel = {};
      game.runTimesByLevel = {};
      loadLevel(0);
      setGameState(GAME_STATES.PLAYING);
    });
    document.getElementById("btn-vic-level-select").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.LEVEL_SELECT);
    });
    document.getElementById("btn-vic-menu").addEventListener("click", () => {
      playMenuClickSound();
      setGameState(GAME_STATES.MENU);
    });
  }

  function syncAudioButtons() {
    const sTxt = `SOUND: ${audioState.soundEnabled ? "ON" : "OFF"}`;
    const mTxt = `MUSIC: ${audioState.musicEnabled ? "ON" : "OFF"}`;
    dom.btnMenuSound.textContent = sTxt;
    dom.btnPauseSound.textContent = sTxt;
    dom.btnMenuMusic.textContent = mTxt;
    dom.btnPauseMusic.textContent = mTxt;
    dom.btnMenuSound.classList.toggle("off", !audioState.soundEnabled);
    dom.btnPauseSound.classList.toggle("off", !audioState.soundEnabled);
    dom.btnMenuMusic.classList.toggle("off", !audioState.musicEnabled);
    dom.btnPauseMusic.classList.toggle("off", !audioState.musicEnabled);
  }

  function finishIntro() {
    if (game.state !== GAME_STATES.INTRO) return;
    game.save.introSeen = true;
    writeSave(game.save);
    loadLevel(0);
    setGameState(GAME_STATES.PLAYING);
  }

  function onKeyDown(e) {
    if (game.state === GAME_STATES.INTRO) {
      e.preventDefault();
      finishIntro();
      return;
    }

    input.keys[e.code] = true;

    if (e.code === "Escape") {
      if (game.state === GAME_STATES.PLAYING) {
        setGameState(GAME_STATES.PAUSED);
      } else if (game.state === GAME_STATES.PAUSED) {
        setGameState(GAME_STATES.PLAYING);
      } else if (
        game.state === GAME_STATES.HOW_TO_PLAY ||
        game.state === GAME_STATES.LEVEL_SELECT ||
        game.state === GAME_STATES.CREDITS
      ) {
        setGameState(GAME_STATES.MENU);
      }
      return;
    }

    if (e.code === "KeyR") {
      if (
        game.state === GAME_STATES.PLAYING ||
        game.state === GAME_STATES.PAUSED ||
        game.state === GAME_STATES.GAME_OVER
      ) {
        restartLevel();
      }
      return;
    }

    if (game.state !== GAME_STATES.PLAYING) return;

    if (e.code === "Space") {
      e.preventDefault();
      fireFlash();
    } else if (e.code === "KeyE") {
      e.preventDefault();
      interactMechanism();
    }
  }

  function onKeyUp(e) {
    input.keys[e.code] = false;
  }

  function onMouseMove(e) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    input.mouseX = ((e.clientX - rect.left) / rect.width) * WORLD_W;
    input.mouseY = ((e.clientY - rect.top) / rect.height) * WORLD_H;
    input.hasMovedMouse = true;
  }

  function onMouseDown(e) {
    if (e.button !== 0) return;
    ensureAudioContext();
    onMouseMove(e);
    if (game.state === GAME_STATES.PLAYING) {
      fireFlash();
    }
  }

  // ============================================================================
  // STROBOSCOPE RAYCASTING, FLASHING & MECHANISMS
  // ============================================================================
  function castFlashRay(maxDist = 900) {
    const px = game.player.x;
    const py = game.player.y;
    let angle = game.player.aimAngle;

    // Gentle magnetic snap when mouse hovers close to a visible stroboscope
    if (input.hasMovedMouse) {
      for (const node of game.level.stroboscopes) {
        if (dist(input.mouseX, input.mouseY, node.x, node.y) <= node.radius + 18) {
          angle = Math.atan2(node.y - py, node.x - px);
          break;
        }
      }
    }

    const dx = Math.cos(angle);
    const dy = Math.sin(angle);

    let closestWallDist = maxDist;
    for (const w of game.level.walls) {
      const hitT = rayRectIntersect(px, py, dx, dy, w, closestWallDist);
      if (hitT !== null && hitT < closestWallDist) {
        closestWallDist = hitT;
      }
    }

    let hitNode = null;
    let hitNodeDist = closestWallDist;
    for (const node of game.level.stroboscopes) {
      // Generous +8px beam radius for crisp action responsiveness
      const t = rayCircleIntersect(px, py, dx, dy, node.x, node.y, node.radius + 8, closestWallDist);
      if (t !== null && t < hitNodeDist) {
        hitNodeDist = t;
        hitNode = node;
      }
    }

    const endX = hitNode ? hitNode.x : px + dx * closestWallDist;
    const endY = hitNode ? hitNode.y : py + dy * closestWallDist;

    return { angle, dx, dy, endX, endY, hitNode, hitDist: hitNode ? hitNodeDist : closestWallDist };
  }

  function fireFlash() {
    if (!game.player || !game.level) return;
    if (game.player.flashCooldown > 0) return;

    game.player.flashCooldown = game.player.flashMaxCooldown;
    game.flashesUsed++;
    playFlashSound();

    const ray = castFlashRay();
    const startX = game.player.x + Math.cos(ray.angle) * 15;
    const startY = game.player.y + Math.sin(ray.angle) * 15;

    game.activeBeams.push({
      x1: startX,
      y1: startY,
      x2: ray.endX,
      y2: ray.endY,
      life: 0.24,
      maxLife: 0.24,
      hit: !!ray.hitNode
    });

    game.shockwaves.push({
      x: startX,
      y: startY,
      r: 8,
      maxR: 72,
      life: 0.25,
      maxLife: 0.25,
      color: "#8ef4ff"
    });

    game.screenFlashAlpha = ray.hitNode ? 0.22 : 0.08;

    // Beam impact particles
    for (let i = 0; i < 10 && game.particles.length < 210; i++) {
      const a = ray.angle + Math.PI + (Math.random() - 0.5) * 1.6;
      const spd = 60 + Math.random() * 110;
      game.particles.push(
        new Particle(
          ray.endX,
          ray.endY,
          Math.cos(a) * spd,
          Math.sin(a) * spd,
          0.32,
          2.8,
          ray.hitNode ? "#a6f6ff" : "#ffb347",
          "spark"
        )
      );
    }

    if (ray.hitNode) {
      ray.hitNode.trigger(game.particles);
      game.shockwaves.push({
        x: ray.hitNode.x,
        y: ray.hitNode.y,
        r: 16,
        maxR: 130,
        life: 0.42,
        maxLife: 0.42,
        color: "#ffffff"
      });

      for (const gid of ray.hitNode.gearIds) {
        freezeGear(gid);
      }
    }
  }

  function freezeGear(gearId) {
    const gear = game.level.gears.find((g) => g.id === gearId);
    if (!gear) return;

    const wasFrozen = gear.isFrozen;
    gear.freeze();
    playGearFreezeSound();

    if (!gear.scoredCycle) {
      gear.scoredCycle = true;
      game.score += 100;
    }

    if (!wasFrozen) {
      showBanner(`GEAR FROZEN! (${gear.freezeDuration.toFixed(1)}s)`, false, 1.8);
    } else {
      showBanner(`FREEZE RESET: ${gear.freezeDuration.toFixed(1)}s`, false, 1.4);
    }

    if (game.level.tutorial && game.tutorialStep < 1) {
      game.tutorialStep = 1;
      updateTutorialUI();
    }
  }

  function interactMechanism() {
    if (!game.level || !game.player) return;

    // Activate nearby unactivated kiln mechanism seals
    for (const mech of game.level.mechanisms) {
      if (!mech.activated && dist(game.player.x, game.player.y, mech.x, mech.y) <= 72) {
        mech.activated = true;
        game.score += 200;
        playMechanismSound();

        for (let i = 0; i < 16 && game.particles.length < 210; i++) {
          const a = (i / 16) * Math.PI * 2;
          game.particles.push(
            new Particle(mech.x, mech.y, Math.cos(a) * 110, Math.sin(a) * 110, 0.5, 3.5, "#4ee3a1", "spark")
          );
        }

        const done = game.level.mechanisms.filter((m) => m.activated).length;
        const total = game.level.mechanisms.length;
        if (done === total) {
          game.level.exit.locked = false;
          playGearFreezeSound();
          showBanner("FINAL EXIT UNLOCKED!", false, 2.5);
        } else {
          showBanner(`${mech.label} ACTIVATED (${done}/${total})`, false, 2.0);
        }
        return;
      }
    }

    // Also allow E near a stroboscope node for convenient close-range pulse
    for (const node of game.level.stroboscopes) {
      if (dist(game.player.x, game.player.y, node.x, node.y) <= 74) {
        game.player.aimAngle = Math.atan2(node.y - game.player.y, node.x - game.player.x);
        fireFlash();
        return;
      }
    }
  }

  // ============================================================================
  // DAMAGE, COLLISIONS & WIN / LOSS FLOW
  // ============================================================================
  function damagePlayer(sourceX, sourceY, reasonText) {
    if (game.player.iFrames > 0 || game.state !== GAME_STATES.PLAYING) return;

    game.health = Math.max(0, game.health - 1);
    game.damageTaken++;
    game.player.iFrames = 1.25;
    game.screenShake = 11;
    playDamageSound();

    // Gentle knockback away from danger
    const dx = game.player.x - sourceX;
    const dy = game.player.y - sourceY;
    const d = Math.hypot(dx, dy) || 1;
    game.player.x += (dx / d) * 24;
    game.player.y += (dy / d) * 24;
    for (const w of game.level.walls) resolveCircleRect(game.player, w);

    for (let i = 0; i < 16 && game.particles.length < 210; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 65 + Math.random() * 130;
      game.particles.push(
        new Particle(game.player.x, game.player.y, Math.cos(a) * spd, Math.sin(a) * spd, 0.45, 3.4, "#ff4d5a", "spark")
      );
    }

    showBanner(reasonText, true, 1.5);

    if (game.health <= 0) {
      gameOver();
    }
  }

  function checkCollisions() {
    const p = game.player;
    const lvl = game.level;

    // 1. Gears & Sweep Zones + Safe Gap Score Checkpoints
    for (const g of lvl.gears) {
      if (!g.isFrozen) {
        // Active gear hub rim contact
        if (dist(p.x, p.y, g.x, g.y) <= p.radius + g.hubRadius + 4) {
          damagePlayer(g.x, g.y, "STRUCK BY SPINNING GEAR!");
        }
        // Active blade sweep across passage
        for (const z of g.sweepZones) {
          if (circleIntersectsRect(p.x, p.y, p.radius - 2, z)) {
            damagePlayer(z.x + z.w * 0.5, z.y + z.h * 0.5, "GEAR SWEEP HIT!");
          }
        }
      } else if (g.gapCheckpoint && !g.gapScored) {
        if (circleIntersectsRect(p.x, p.y, p.radius, g.gapCheckpoint)) {
          g.gapScored = true;
          game.score += 150;
          if (lvl.tutorial && game.tutorialStep < 2) {
            game.tutorialStep = 2;
            updateTutorialUI();
          }
        }
      }
    }

    // 2. Thermal Cracks
    for (const c of lvl.cracks) {
      if (c.collidesCircle(p.x, p.y, p.radius - 3)) {
        const mid = c.points[Math.floor(c.points.length * 0.5)];
        damagePlayer(mid.x, mid.y, "SCORCHED BY THERMAL CRACK!");
        break;
      }
    }

    // 3. Moving Hazards
    for (const h of lvl.hazards) {
      if (h.collidesPlayer(p)) {
        damagePlayer(h.x, h.y, "HIT BY CRUCIBLE HAZARD!");
        break;
      }
    }

    // 4. Trailing Shadow Hazard
    if (game.shadow && game.shadow.active && game.shadow.staggerTimer <= 0) {
      if (dist(p.x, p.y, game.shadow.x, game.shadow.y) < p.radius + game.shadow.radius - 2) {
        game.shadow.staggerTimer = 1.5;
        damagePlayer(game.shadow.x, game.shadow.y, "CAUGHT BY SHADOW TRACE!");
      }
    }
  }

  function checkWinCondition() {
    const lvl = game.level;
    const p = game.player;
    if (lvl.exit.locked) return;

    if (dist(p.x, p.y, lvl.exit.x, lvl.exit.y) <= p.radius + lvl.exit.radius - 4) {
      completeLevel();
    }
  }

  function completeLevel() {
    const lvl = game.level;
    const num = lvl.number;

    // Calculate bonuses
    const baseBonus = 500 * num;
    const timeBonus = Math.max(0, Math.round((lvl.parTime - game.levelTime) * 16));
    const flashBonus = Math.max(0, (lvl.parFlashes - game.flashesUsed) * 45);
    const noDamageBonus = game.damageTaken === 0 ? 300 : 0;
    const levelFinalScore = game.score + baseBonus + timeBonus + flashBonus + noDamageBonus;

    game.score = levelFinalScore;
    game.runScoresByLevel[num] = Math.max(game.runScoresByLevel[num] || 0, levelFinalScore);
    game.runTimesByLevel[num] = game.levelTime;
    game.runTotalScore = Object.values(game.runScoresByLevel).reduce((a, b) => a + b, 0);
    game.runTotalTime = Object.values(game.runTimesByLevel).reduce((a, b) => a + b, 0);

    // Persist progress & best scores
    if (num >= game.save.unlockedLevel && num < LEVELS_DATA.length) {
      game.save.unlockedLevel = num + 1;
    }
    const prevBest = game.save.levelBestScores[num] || 0;
    if (levelFinalScore > prevBest) {
      game.save.levelBestScores[num] = levelFinalScore;
    }
    const prevTime = game.save.levelBestTimes[num];
    if (prevTime == null || game.levelTime < prevTime) {
      game.save.levelBestTimes[num] = Number(game.levelTime.toFixed(1));
    }
    if (game.runTotalScore > (game.save.bestScore || 0)) {
      game.save.bestScore = game.runTotalScore;
    }
    writeSave(game.save);

    playVictorySound();

    if (num === LEVELS_DATA.length) {
      // Final Victory celebration after Level 5!
      spawnVictoryCelebration();
      dom.vicScore.textContent = String(game.runTotalScore);
      dom.vicTime.textContent = formatTime(game.runTotalTime);
      dom.vicBest.textContent = String(game.save.bestScore);
      setGameState(GAME_STATES.VICTORY);
    } else {
      dom.lcTime.textContent = formatTime(game.levelTime);
      dom.lcScore.textContent = String(levelFinalScore);
      dom.lcFlashes.textContent = String(game.flashesUsed);
      dom.lcDamage.textContent = String(game.damageTaken);

      const notes = [];
      if (noDamageBonus > 0) notes.push(`NO DAMAGE +${noDamageBonus}`);
      if (timeBonus > 0) notes.push(`SPEED +${timeBonus}`);
      if (flashBonus > 0) notes.push(`EFFICIENCY +${flashBonus}`);
      dom.lcBonusNote.textContent = notes.join("  •  ");

      setGameState(GAME_STATES.LEVEL_COMPLETE);
    }
  }

  function gameOver() {
    playGameOverSound();
    setGameState(GAME_STATES.GAME_OVER);
  }

  function spawnVictoryCelebration() {
    for (let i = 0; i < 80 && game.particles.length < 220; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 60 + Math.random() * 220;
      const colors = ["#78f8ff", "#ffb347", "#4ee3a1", "#ffffff"];
      game.particles.push(
        new Particle(
          WORLD_W * 0.5,
          WORLD_H * 0.48,
          Math.cos(a) * spd,
          Math.sin(a) * spd - 40,
          1.4 + Math.random() * 1.1,
          4 + Math.random() * 3,
          colors[i % colors.length],
          "crystal",
          80
        )
      );
    }
  }

  // ============================================================================
  // UPDATE LOOP
  // ============================================================================
  function handleInput(dt) {
    if (!game.player || !game.level) return;
    game.player.update(dt, input, game.level.walls, game.level.gears, game.level.hazards);
  }

  function updateParticles(dt) {
    // Subtle smoke wisps rising from furnace vents during gameplay
    if (game.state === GAME_STATES.PLAYING && game.level && game.particles.length < 190) {
      for (const v of game.level.furnaceVents) {
        if (Math.random() < dt * 2.2) {
          game.particles.push(
            new Particle(
              v.x + Math.random() * v.w,
              v.y + v.h * 0.5,
              (Math.random() - 0.5) * 14,
              -18 - Math.random() * 14,
              0.9,
              4.5,
              "rgba(180, 125, 100, 0.45)",
              "smoke"
            )
          );
        }
      }
    }

    for (let i = game.particles.length - 1; i >= 0; i--) {
      game.particles[i].update(dt);
      if (game.particles[i].life <= 0) {
        game.particles.splice(i, 1);
      }
    }

    for (const ap of game.ambientParticles) {
      ap.x += ap.vx * dt;
      ap.y += ap.vy * dt;
      if (ap.y < -10) {
        ap.y = WORLD_H + 10;
        ap.x = Math.random() * WORLD_W;
      }
      if (ap.x < -10) ap.x = WORLD_W + 10;
      if (ap.x > WORLD_W + 10) ap.x = -10;
    }
  }

  function updateShadow(dt) {
    if (!game.shadow) return;
    game.shadow.record(game.levelTime, game.player.x, game.player.y);
    game.shadow.update(dt, game.levelTime, game.particles);
    if (game.shadow.justActivated) {
      showBanner("WARNING: SHADOW TRACE DETECTED", true, 2.2);
    }
  }

  function update(dt) {
    game.globalTime += dt;

    if (game.state === GAME_STATES.PAUSED) {
      return; // Freeze simulation & animations completely while paused
    }

    if (game.state === GAME_STATES.VICTORY) {
      game.victoryAnimTimer += dt;
      if (game.victoryAnimTimer >= 0.35) {
        game.victoryAnimTimer = 0;
        spawnVictoryCelebration();
      }
      updateParticles(dt);
      return;
    }

    if (game.state !== GAME_STATES.PLAYING) {
      updateParticles(dt);
      return;
    }

    game.levelTime += dt;

    // Handle player input & movement
    handleInput(dt);

    for (const g of game.level.gears) g.update(dt, game.particles);
    for (const s of game.level.stroboscopes) {
      s.targeted = false;
      s.update(dt);
    }
    for (const c of game.level.cracks) c.update(dt, game.particles);
    for (const h of game.level.hazards) h.update(dt, game.particles);
    for (const m of game.level.mechanisms) m.update(dt);

    // Real-time aim targeting preview
    const previewRay = castFlashRay();
    game.currentTargetNode = previewRay.hitNode;
    if (previewRay.hitNode) {
      previewRay.hitNode.targeted = true;
    }

    // Update flash beams & shockwaves
    for (let i = game.activeBeams.length - 1; i >= 0; i--) {
      game.activeBeams[i].life -= dt;
      if (game.activeBeams[i].life <= 0) game.activeBeams.splice(i, 1);
    }
    for (let i = game.shockwaves.length - 1; i >= 0; i--) {
      const sw = game.shockwaves[i];
      sw.life -= dt;
      sw.r = lerp(sw.r, sw.maxR, Math.min(1, dt * 11));
      if (sw.life <= 0) game.shockwaves.splice(i, 1);
    }

    if (game.screenShake > 0) game.screenShake = Math.max(0, game.screenShake - dt * 28);
    if (game.screenFlashAlpha > 0) game.screenFlashAlpha = Math.max(0, game.screenFlashAlpha - dt * 1.4);

    if (game.bannerTimer > 0) {
      game.bannerTimer -= dt;
      if (game.bannerTimer <= 0) hideBanner();
    }

    updateShadow(dt);
    updateParticles(dt);
    checkCollisions();
    checkWinCondition();
    updateHUD(false);
  }

  // ============================================================================
  // HUD SYNCHRONIZATION (Throttled / Diff-checked DOM updates for 60 FPS)
  // ============================================================================
  function setCachedText(key, el, text) {
    if (game.hudCache[key] !== text) {
      game.hudCache[key] = text;
      el.textContent = text;
    }
  }

  function updateHUD(force) {
    if (!game.level || !game.player) return;
    if (force) game.hudCache = {};

    const lvl = game.level;
    setCachedText("lvl", dom.hudLevelLabel, `LEVEL ${lvl.number} / ${LEVELS_DATA.length}`);
    setCachedText("name", dom.hudLevelName, lvl.name.toUpperCase());

    let obj = lvl.objectiveText;
    if (lvl.mechanisms.length > 0) {
      const done = lvl.mechanisms.filter((m) => m.activated).length;
      if (done === lvl.mechanisms.length) {
        obj = lvl.number === 5
          ? "MASTER THE KILN — ENTER THE FINAL EXIT!"
          : "FURNACE DOOR UNLOCKED — REACH EXIT!";
      } else if (lvl.number === 4) {
        obj = `ACTIVATE FURNACE VALVE (${done}/1) & CROSS A→D`;
      } else {
        obj = `MASTER THE KILN — SEALS (${done}/${lvl.mechanisms.length})`;
      }
    }
    setCachedText("obj", dom.hudObjective, obj);
    setCachedText("score", dom.hudScore, String(game.score));
    setCachedText("time", dom.hudTime, formatTime(game.levelTime));

    const heartsStr = Array.from({ length: game.maxHealth }, (_, i) =>
      i < game.health ? "❤" : "♡"
    ).join(" ");
    setCachedText("hearts", dom.hudHearts, heartsStr);

    const targetLabel = game.currentTargetNode ? game.currentTargetNode.label : "AIM AT NODE";
    setCachedText("target", dom.hudTarget, targetLabel);

    const ready = game.player.flashCooldown <= 0;
    const pct = ready
      ? 100
      : Math.round((1 - game.player.flashCooldown / game.player.flashMaxCooldown) * 100);
    setCachedText("flashTxt", dom.hudFlashStatus, ready ? "FLASH READY" : "FLASH COOLDOWN");
    dom.hudFlashStatus.classList.toggle("cooldown", !ready);
    dom.hudFlashBar.style.width = `${pct}%`;

    // Determine primary gear status to show (targeted node's gear, or any frozen gear)
    let displayGear = null;
    if (game.currentTargetNode && game.currentTargetNode.gearIds.length > 0) {
      displayGear = lvl.gears.find((g) => g.id === game.currentTargetNode.gearIds[0]);
    }
    if (!displayGear || !displayGear.isFrozen) {
      const frozenGear = lvl.gears.find((g) => g.isFrozen);
      if (frozenGear) displayGear = frozenGear;
      else if (!displayGear) displayGear = lvl.gears[0];
    }

    if (displayGear && displayGear.isFrozen) {
      setCachedText("gear", dom.hudGearStatus, `FROZEN ${displayGear.freezeTimer.toFixed(1)}s`);
      dom.hudGearStatus.classList.add("frozen");
    } else {
      setCachedText("gear", dom.hudGearStatus, "SPINNING");
      dom.hudGearStatus.classList.remove("frozen");
    }

    if (game.shadow && game.shadow.active) {
      dom.hudShadowBadge.classList.remove("hidden");
    } else {
      dom.hudShadowBadge.classList.add("hidden");
    }
  }

  // ============================================================================
  // RENDERING PIPELINE
  // ============================================================================
  function drawMenuScene(ctx) {
    // Rich animated kiln background behind menus / intro / victory
    const grad = ctx.createRadialGradient(WORLD_W * 0.5, WORLD_H * 0.52, 60, WORLD_W * 0.5, WORLD_H * 0.52, 760);
    grad.addColorStop(0, "#2d1814");
    grad.addColorStop(0.6, "#170e0f");
    grad.addColorStop(1, "#090607");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Subtle tile grid
    ctx.strokeStyle = "rgba(255, 160, 100, 0.04)";
    ctx.lineWidth = 1;
    for (let x = 0; x < WORLD_W; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, WORLD_H);
      ctx.stroke();
    }
    for (let y = 0; y < WORLD_H; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(WORLD_W, y);
      ctx.stroke();
    }

    // Large ambient decorative rotating gear silhouettes
    const drawBgGear = (gx, gy, r, teeth, spd, cyan) => {
      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate(game.globalTime * spd);
      ctx.strokeStyle = cyan ? "rgba(94, 230, 255, 0.14)" : "rgba(255, 118, 52, 0.14)";
      ctx.fillStyle = cyan ? "rgba(94, 230, 255, 0.03)" : "rgba(255, 118, 52, 0.03)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < teeth; i++) {
        const a0 = (i / teeth) * Math.PI * 2;
        const a1 = ((i + 0.35) / teeth) * Math.PI * 2;
        const a2 = ((i + 0.55) / teeth) * Math.PI * 2;
        const a3 = ((i + 0.9) / teeth) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a0) * r, Math.sin(a0) * r);
        else ctx.lineTo(Math.cos(a0) * r, Math.sin(a0) * r);
        ctx.lineTo(Math.cos(a1) * (r + 18), Math.sin(a1) * (r + 18));
        ctx.lineTo(Math.cos(a2) * (r + 18), Math.sin(a2) * (r + 18));
        ctx.lineTo(Math.cos(a3) * r, Math.sin(a3) * r);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };

    drawBgGear(190, 195, 130, 14, 0.28, false);
    drawBgGear(1090, 520, 155, 16, -0.22, true);
    drawBgGear(1060, 160, 90, 12, 0.38, false);
    drawBgGear(220, 560, 100, 12, -0.34, true);

    // Ambient embers
    for (const ap of game.ambientParticles) {
      ctx.save();
      ctx.globalAlpha = ap.alpha;
      ctx.fillStyle = ap.color;
      ctx.beginPath();
      ctx.arc(ap.x, ap.y, ap.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const p of game.particles) {
      p.draw(ctx);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, WORLD_W, WORLD_H);

    if (
      game.state !== GAME_STATES.PLAYING &&
      game.state !== GAME_STATES.PAUSED &&
      game.state !== GAME_STATES.LEVEL_COMPLETE &&
      game.state !== GAME_STATES.GAME_OVER
    ) {
      drawMenuScene(ctx);
      return;
    }

    if (!game.level || !game.player) return;

    ctx.save();
    if (game.screenShake > 0.1) {
      const sx = (Math.random() - 0.5) * game.screenShake;
      const sy = (Math.random() - 0.5) * game.screenShake;
      ctx.translate(sx, sy);
    }

    // 1. Pre-rendered layered chamber floor, masonry, furnace glow & pottery
    ctx.drawImage(bgCanvas, 0, 0);

    // 2. Subtle heat shimmer wave overlays
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const wy = 190 + i * 165 + Math.sin(game.globalTime * 1.6 + i) * 18;
      const grad = ctx.createLinearGradient(0, wy - 24, 0, wy + 24);
      grad.addColorStop(0, "rgba(255, 110, 44, 0)");
      grad.addColorStop(0.5, "rgba(255, 110, 44, 0.032)");
      grad.addColorStop(1, "rgba(255, 110, 44, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, wy - 24, WORLD_W, 48);
    }
    ctx.restore();

    // 3. Conduits connecting stroboscopes to gears
    const gearsMap = {};
    for (const g of game.level.gears) gearsMap[g.id] = g;
    for (const s of game.level.stroboscopes) {
      s.drawConduit(ctx, gearsMap, game.levelTime);
    }

    // 4. Thermal cracks
    for (const c of game.level.cracks) {
      c.draw(ctx, game.levelTime);
    }

    // 5. Gear safe gap / sweep passage zones
    for (const g of game.level.gears) {
      g.drawSweepZones(ctx, game.levelTime);
    }

    // 6. Exit & Mechanisms
    const sealsDone = game.level.mechanisms.filter((m) => m.activated).length;
    game.level.exit.draw(ctx, game.levelTime, sealsDone, game.level.mechanisms.length);
    for (const m of game.level.mechanisms) {
      m.draw(ctx, dist(game.player.x, game.player.y, m.x, m.y));
    }

    // 7. Subtle aim sightline from shutter disc
    const aimPreview = castFlashRay();
    ctx.save();
    ctx.strokeStyle = aimPreview.hitNode
      ? "rgba(130, 246, 255, 0.42)"
      : "rgba(255, 195, 130, 0.16)";
    ctx.lineWidth = aimPreview.hitNode ? 2 : 1.3;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(game.player.x, game.player.y);
    ctx.lineTo(aimPreview.endX, aimPreview.endY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // 8. Stroboscopes, Gears, Moving Hazards
    for (const s of game.level.stroboscopes) s.draw(ctx, game.levelTime);
    for (const g of game.level.gears) g.draw(ctx, game.levelTime);
    for (const h of game.level.hazards) h.draw(ctx, game.levelTime);

    // 9. Trailing Shadow Hazard
    if (game.shadow) {
      game.shadow.draw(ctx, game.levelTime, game.globalTime);
    }

    // 10. Player
    game.player.draw(ctx, game.levelTime);

    // 11. Active Stroboscope Flash Beams & Shockwaves
    for (const sw of game.shockwaves) {
      const a = clamp(sw.life / sw.maxLife, 0, 1);
      ctx.save();
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = a * 0.72;
      ctx.lineWidth = 3 * a + 1;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const b of game.activeBeams) {
      const a = clamp(b.life / b.maxLife, 0, 1);
      ctx.save();
      ctx.lineCap = "round";
      ctx.globalAlpha = a;

      ctx.strokeStyle = b.hit ? "rgba(94, 230, 255, 0.55)" : "rgba(255, 180, 90, 0.4)";
      ctx.lineWidth = 14 * a;
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();

      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4.5 * a;
      ctx.stroke();
      ctx.restore();
    }

    // 12. Particles & ambient embers
    for (const ap of game.ambientParticles) {
      ctx.save();
      ctx.globalAlpha = ap.alpha * 0.45;
      ctx.fillStyle = ap.color;
      ctx.beginPath();
      ctx.arc(ap.x, ap.y, ap.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    for (const pt of game.particles) {
      pt.draw(ctx);
    }

    // 13. Warm edge vignette & flash screen overlay
    const vig = ctx.createRadialGradient(
      WORLD_W * 0.5,
      WORLD_H * 0.5,
      360,
      WORLD_W * 0.5,
      WORLD_H * 0.5,
      780
    );
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, "rgba(6,3,4,0.48)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    if (game.screenFlashAlpha > 0.005) {
      ctx.fillStyle = `rgba(170, 245, 255, ${game.screenFlashAlpha})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }

    ctx.restore();
  }

  function gameLoop(now) {
    const dt = Math.min((now - game.lastFrameTime) / 1000, 0.05);
    game.lastFrameTime = now;

    update(dt);
    draw();

    requestAnimationFrame(gameLoop);
  }

  // Expose debug/inspection hook cleanly without polluting gameplay
  window.KilnGame = {
    getState: () => game.state,
    getLevelNumber: () => (game.level ? game.level.number : 0),
    getHealth: () => game.health,
    getScore: () => game.score,
    getPlayer: () => game.player,
    getShadow: () => game.shadow
  };

  // Boot the game
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initGame);
  } else {
    initGame();
  }
})();
