/**
 * @file entities.js
 * @description CORE CREEPER — шаг 4. Боевая подсистема CK.Entities:
 *
 *   - Снаряды: arrow, fireball, chain_lightning, boomerang, ender_pearl,
 *     enemy_bolt, crystal_charge, lava_blob (owner: 'player' | 'enemy').
 *   - 8 видов врагов с уникальным ИИ и попиксельным рендером:
 *     slime, creeper (пасхалка названия!), hive_larva, chitin_crawler,
 *     enderman_wisp, crystal_ghost, obsidian_golem, lava_imp.
 *   - Умный спавнер: не спавнит на освещённой факелами базе, вне экрана,
 *     в темноте, по кольцам, с учётом лимитов и сложности.
 *   - 3 многофазных босса: Глурч (3 прыжка + волны + призыв),
 *     Пожиратель (15-сегментный червь, туннель r=70, тараны),
 *     Малугаз (телепорты, веера фаерболов, руны, орбитальные сферы).
 *   - Контракт с player.js: damageInArc, damageInLine, spawnProjectile,
 *     summonBoss, isBossActive, getActiveBoss, getBestiary,
 *     serialize, deserialize.
 *
 * КАДР (main.js шаг 5): Particles.update -> Player.update ->
 *   Entities.update(rawDt) -> World.updateTick(Time.lastScaledDt) -> ...
 * РЕНДЕР: World -> Entities.render -> Player.render -> Fishing ->
 *   Particles -> Lighting.
 * Координаты сущностей — ПИКСЕЛИ мира. Зависимости: шаги 1–3.
 */
window.CK = window.CK || {};

(function defineEntitiesModule() {
  'use strict';

  var DATA = window.CK.DATA;
  var World = window.CK.World;
  var Events = window.CK.Events;
  var Time = window.CK.Time;
  var GFX = window.CK.GFX;
  var Particles = window.CK.Particles;
  var Lighting = window.CK.Lighting;
  var Audio = window.CK.Audio;
  var Player = window.CK.Player;
  var Input = window.CK.Input;
  var Camera = window.CK.Camera;

  /* ====================================================================== */
  /* КОНСТАНТЫ                                                              */
  /* ====================================================================== */

  /** @const {number} Пикселей на тайл. */
  var TILE = 16;

  /** @const {number} Радиус попадания по игроку, px. */
  var PLAYER_HIT_RADIUS = 9;

  /** @const {number} Лимит обычных врагов. */
  var MAX_ENEMIES = 10;

  /** @const {number} Лимит снарядов. */
  var MAX_PROJECTILES = 120;

  /** @const {number} Лимит опасных зон. */
  var MAX_HAZARDS = 40;

  /** @const {number} Лимит слизевых следов. */
  var MAX_SLIME_TRAILS = 40;

  /** @const {number} Интервал попыток спавна, секунд. */
  var SPAWN_CHECK_INTERVAL = 5;

  /** @const {number} Кандидатов на одну попытку спавна. */
  var SPAWN_BATCH = 8;

  /** @const {number} Минимальная дистанция спавна от игрока, тайлов. */
  var SPAWN_MIN_DIST = 13;

  /** @const {number} Максимальная дистанция спавна от игрока, тайлов. */
  var SPAWN_MAX_DIST = 21;

  /** @const {number} Дистанция исчезновения далёких врагов, тайлов. */
  var DESPAWN_DIST = 34;

  /** @const {number} Порог освещённости: выше — спавн запрещён. */
  var SPAWN_LIGHT_MAX = 0.32;

  /** @const {number} Радиус защиты факелов/ламп, тайлов. */
  var TORCH_GUARD_RADIUS = 7;

  /** @const {number} Радиус защиты построек базы, тайлов. */
  var BASE_GUARD_RADIUS = 8;

  /** @const {number} Время белой вспышки при получении урона, секунд. */
  var HIT_FLASH_SECONDS = 0.12;

  /** @const {number} Дистанция срыва фитиля крипера, тайлов. */
  var CREEPER_DEFUSE_DIST = 3.2;

  /** @const {number} Дистанция начала фитиля крипера, тайлов. */
  var CREEPER_FUSE_DIST = 2.2;

  /** @const {number} Длительность фитиля крипера, секунд. */
  var CREEPER_FUSE_SECONDS = 1.4;

  /** @const {number} Радиус взрыва крипера, тайлов. */
  var CREEPER_BLAST_RADIUS = 2;

  /** @const {number} Максимальная прочность стен, которые берёт крипер. */
  var CREEPER_BLAST_HARDNESS = 60;

  /** @const {number} Радиус туннеля Пожирателя, тайлов. */
  var DEVOURER_RADIUS_TILES = 70;

  /** @const {number} Число сегментов Пожирателя. */
  var DEVOURER_SEGMENTS = 15;

  /** @const {number} Расстояние между сегментами, px. */
  var DEVOURER_SEGMENT_SPACING = 10;

  /** @const {number} Время жизни слизевого следа, секунд. */
  var SLIME_TRAIL_SECONDS = 20;

  /** @const {number} Радиус подбора трофейных душ, px. */
  var SOUL_PICKUP_RADIUS = 14;

  /** @const {number} Множитель урона по сегментам червя (не голова). */
  var DEVOURER_SEGMENT_DAMAGE_MULT = 0.5;

  /** @const {number} Затухание урона цепной молнии на прыжок. */
  var CHAIN_DAMAGE_FALLOFF = 0.7;

  /** @const {number} Максимум прыжков цепной молнии. */
  var CHAIN_MAX_JUMPS = 3;

  /** @const {number} Радиус поиска цели цепной молнии, px. */
  var CHAIN_JUMP_RADIUS = 64;

  /* ====================================================================== */
  /* УТИЛИТЫ                                                                */
  /* ====================================================================== */

  /**
   * Ограничение значения диапазоном.
   * @param {number} value Значение.
   * @param {number} min Минимум.
   * @param {number} max Максимум.
   * @returns {number} Ограниченное значение.
   */
  function clamp(value, min, max) {
    if (value < min) {
      return min;
    }
    if (value > max) {
      return max;
    }
    return value;
  }

  /**
   * Линейная интерполяция.
   * @param {number} a Начало.
   * @param {number} b Конец.
   * @param {number} t Доля.
   * @returns {number} Результат.
   */
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  /**
   * Расстояние между точками.
   * @param {number} ax X1.
   * @param {number} ay Y1.
   * @param {number} bx X2.
   * @param {number} by Y2.
   * @returns {number} Расстояние.
   */
  function distance(ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /**
   * Нормализованный вектор к цели (защита от нуля).
   * @param {number} ax Откуда X.
   * @param {number} ay Откуда Y.
   * @param {number} bx Куда X.
   * @param {number} by Куда Y.
   * @returns {{x:number,y:number}} Единичный вектор.
   */
  function directionTo(ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    var length = Math.sqrt(dx * dx + dy * dy);
    if (length < 0.0001) {
      return { x: 1, y: 0 };
    }
    return { x: dx / length, y: dy / length };
  }

  /**
   * Кратчайшая разница углов.
   * @param {number} a Угол 1.
   * @param {number} b Угол 2.
   * @returns {number} Разница в [-PI, PI].
   */
  function angleDifference(a, b) {
    var diff = a - b;
    while (diff > Math.PI) {
      diff -= Math.PI * 2;
    }
    while (diff < -Math.PI) {
      diff += Math.PI * 2;
    }
    return diff;
  }

  /**
   * Случайное целое в диапазоне включительно.
   * @param {number} min Минимум.
   * @param {number} max Максимум.
   * @returns {number} Целое.
   */
  function randomInt(min, max) {
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  /**
   * Блокирует ли объект мира движение наземных существ.
   * @param {Object|null} obj Объект.
   * @returns {boolean} Блокирует.
   */
  function isObjectBlocking(obj) {
    if (!obj) {
      return false;
    }
    return obj.type === 'chest' || obj.type === 'station' || obj.type === 'furnace' ||
           obj.type === 'drill' || obj.type === 'manipulator' || obj.type === 'root' ||
           (obj.type === 'decor' && obj.pick === 'scarecrow');
  }

  /**
   * Свободна ли точка для наземного врага.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @returns {boolean} Свободна.
   */
  function isFreeForGround(px, py) {
    var tx = Math.floor(px / TILE);
    var ty = Math.floor(py / TILE);
    if (!World.isWalkable(tx, ty)) {
      return false;
    }
    return !isObjectBlocking(World.getObject(tx, ty));
  }

  /**
   * Свободна ли точка для летающего существа (вода/пропасть можно).
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @returns {boolean} Свободна.
   */
  function isFreeForFlying(px, py) {
    var tx = Math.floor(px / TILE);
    var ty = Math.floor(py / TILE);
    var def = World.getTileDef(tx, ty);
    if (def.solid && def.breakable) {
      return false;
    }
    if (def.solid && !def.breakable && tx >= 0 && ty >= 0 &&
        tx < World.SIZE && ty < World.SIZE) {
      var tileId = World.getTile(tx, ty);
      if (tileId.indexOf('boulder_') === 0 || tileId === 'core' ||
          tileId.indexOf('statue_') === 0 || tileId === 'fence' ||
          tileId === 'wood_wall' || tileId === 'stone_wall') {
        return false;
      }
    }
    return !isObjectBlocking(World.getObject(tx, ty));
  }

  /**
   * Двигает существо с коллизией по осям.
   * @param {Object} enemy Враг.
   * @param {number} moveX Смещение X.
   * @param {number} moveY Смещение Y.
   */
  function moveWithCollision(enemy, moveX, moveY) {
    var free = enemy.flying ? isFreeForFlying : isFreeForGround;
    var nextX = enemy.x + moveX;
    if (free(nextX, enemy.y)) {
      enemy.x = nextX;
    }
    var nextY = enemy.y + moveY;
    if (free(enemy.x, nextY)) {
      enemy.y = nextY;
    }
  }

  /* ====================================================================== */
  /* EXTRA_ITEMS: ДУШИ БОССОВ (DATA заморожен — локальное расширение)        */
  /* ====================================================================== */

  /**
   * Трофейные предметы вне DATA.ITEMS. UI (шаг 5) читает через getItemDef.
   * @const {Object.<string, Object>}
   */
  var EXTRA_ITEMS = {
    soul_glurch: {
      name: 'Душа Глурча',
      sprite: 'ancient_core',
      palette: 'slime',
      kind: 'special',
      stack: 99,
      desc: 'Липкая душа Короля Слизней. Трофей первой победы.',
    },
    soul_devourer: {
      name: 'Душа Пожирателя',
      sprite: 'ancient_core',
      palette: 'scarlet',
      kind: 'special',
      stack: 99,
      desc: 'Душа Червя Глубин. Всё ещё вибрирует от таранов.',
    },
    soul_malugaz: {
      name: 'Душа Малугаза',
      sprite: 'ancient_core',
      palette: 'gold',
      kind: 'special',
      stack: 99,
      desc: 'Душа Жреца Забытых Руин. Шепчет на мёртвом языке.',
    },
  };

  /**
   * Определение предмета: сначала DATA, затем расширения.
   * @param {string} itemId Предмет.
   * @returns {Object|null} Определение.
   */
  function getItemDef(itemId) {
    if (DATA.ITEMS[itemId]) {
      return DATA.ITEMS[itemId];
    }
    if (EXTRA_ITEMS[itemId]) {
      return EXTRA_ITEMS[itemId];
    }
    return null;
  }

  /* ====================================================================== */
  /* СОСТОЯНИЕ ПОДСИСТЕМЫ                                                   */
  /* ====================================================================== */

  /**
   * Подсистема сущностей.
   * @namespace
   */
  var Entities = {
    enemies: [],
    projectiles: [],
    hazards: [],
    slimeTrails: [],
    boss: null,
    serial: 1,
    spawnTimer: 0,
    trophies: [],
    kills: {},
    discovered: {},
    playerKnockback: { vx: 0, vy: 0, time: 0 },
    enabled: true,
    gameWon: false,
    stats: { totalKills: 0, creepersDefused: 0, creepersKilledArmed: 0, bossAttempts: 0 },
  };
  window.CK.Entities = Entities;

  /**
   * Полный сброс при новом мире.
   */
  function resetAll() {
    for (var i = 0; i < Entities.enemies.length; i++) {
      Lighting.removeTemporaryLight('ent_' + Entities.enemies[i].serial);
    }
    Entities.enemies.length = 0;
    Entities.projectiles.length = 0;
    Entities.hazards.length = 0;
    Entities.slimeTrails.length = 0;
    Entities.boss = null;
    Entities.trophies.length = 0;
    Entities.kills = {};
    Entities.discovered = {};
    Entities.spawnTimer = 0;
    Entities.playerKnockback.time = 0;
    Entities.gameWon = false;
    Entities.stats = { totalKills: 0, creepersDefused: 0, creepersKilledArmed: 0, bossAttempts: 0 };
    Audio.setCombat(false);
  }

  /* ====================================================================== */
  /* ОПАСНЫЕ ЗОНЫ (ОГОНЬ, РУНЫ)                                             */
  /* ====================================================================== */

  /**
   * Создаёт опасную зону.
   * @param {Object} config {type,x,y,radius,dps,ttl,telegraph}.
   */
  function spawnHazard(config) {
    if (Entities.hazards.length >= MAX_HAZARDS) {
      Entities.hazards.shift();
    }
    Entities.hazards.push({
      type: config.type || 'fire',
      x: config.x,
      y: config.y,
      radius: config.radius || 12,
      dps: config.dps || 8,
      ttl: config.ttl || 3,
      telegraph: config.telegraph || 0,
      tickTimer: 0,
      seed: Math.random() * 100,
    });
  }

  /**
   * Тик зон: телеграф, урон игроку, эмберы.
   * @param {number} dt Шаг.
   */
  function updateHazards(dt) {
    for (var i = Entities.hazards.length - 1; i >= 0; i--) {
      var hazard = Entities.hazards[i];
      if (hazard.telegraph > 0) {
        hazard.telegraph -= dt;
        continue;
      }
      hazard.ttl -= dt;
      if (hazard.ttl <= 0) {
        Entities.hazards.splice(i, 1);
        continue;
      }
      hazard.tickTimer += dt;
      if (hazard.tickTimer >= 0.5) {
        hazard.tickTimer = 0;
        if (distance(Player.x, Player.y, hazard.x, hazard.y) <= hazard.radius + PLAYER_HIT_RADIUS) {
          Player.takeDamage(Math.max(1, Math.round(hazard.dps * 0.5)), hazard.x, hazard.y);
        }
        Particles.spawn({
          kind: 'ember',
          x: hazard.x + (Math.random() - 0.5) * hazard.radius * 1.6,
          y: hazard.y + (Math.random() - 0.5) * hazard.radius,
          z: 1, vz: 16 + Math.random() * 18,
          life: 0.5, size: 1.4,
          r: 255, g: hazard.type === 'rune_fire' ? 200 : 140, b: 50,
          glow: true,
        });
      }
    }
  }

  /**
   * Рендер опасных зон (телеграфы и активный огонь).
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderHazards(ctx, camX, camY) {
    for (var i = 0; i < Entities.hazards.length; i++) {
      var hazard = Entities.hazards[i];
      var px = hazard.x - camX;
      var py = hazard.y - camY;
      if (hazard.telegraph > 0) {
        var pulse = 0.3 + 0.3 * Math.abs(Math.sin(Time.gameTime * 10));
        ctx.strokeStyle = 'rgba(255,90,60,' + pulse.toFixed(3) + ')';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(px, py, hazard.radius, hazard.radius * 0.6, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = '8px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(255,160,90,' + pulse.toFixed(3) + ')';
        ctx.fillText('!', px, py + 2);
      } else {
        var flicker = 0.16 + 0.08 * Math.sin(Time.gameTime * 9 + hazard.seed);
        ctx.fillStyle = hazard.type === 'rune_fire'
          ? 'rgba(255,190,60,' + flicker.toFixed(3) + ')'
          : 'rgba(255,110,40,' + flicker.toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(px, py, hazard.radius, hazard.radius * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /* ====================================================================== */
  /* ОТБРАСЫВАНИЕ ИГРОКА                                                    */
  /* ====================================================================== */

  /**
   * Отбрасывает игрока от точки взрыва/удара.
   * @param {number} fromX Пиксель X источника.
   * @param {number} fromY Пиксель Y источника.
   * @param {number} force Сила, px/s.
   */
  function knockbackPlayer(fromX, fromY, force) {
    var dir = directionTo(fromX, fromY, Player.x, Player.y);
    Entities.playerKnockback.vx = dir.x * force;
    Entities.playerKnockback.vy = dir.y * force;
    Entities.playerKnockback.time = 0.22;
  }

  /**
   * Применяет затухающее отбрасывание с коллизией игрока.
   * @param {number} dt Шаг.
   */
  function updatePlayerKnockback(dt) {
    var kb = Entities.playerKnockback;
    if (kb.time <= 0) {
      return;
    }
    kb.time -= dt;
    var nextX = Player.x + kb.vx * dt;
    if (Player.isPositionFree(nextX, Player.y)) {
      Player.x = nextX;
    }
    var nextY = Player.y + kb.vy * dt;
    if (Player.isPositionFree(Player.x, nextY)) {
      Player.y = nextY;
    }
    kb.vx *= Math.max(0, 1 - 6 * dt);
    kb.vy *= Math.max(0, 1 - 6 * dt);
  }

  /* ====================================================================== */
  /* СНАРЯДЫ                                                                */
  /* ====================================================================== */

  /**
   * Публичный спавн снаряда (контракт с player.js и будущим оружием).
   * @param {Object} config {kind,owner,x,y,vx,vy,damage,crit,life,z,vz,
   *                         gravity,homing,radius,color,light}.
   * @returns {Object|null} Снаряд.
   */
  Entities.spawnProjectile = function (config) {
    if (!config || this.projectiles.length >= MAX_PROJECTILES) {
      return null;
    }
    var projectile = {
      serial: this.serial++,
      kind: config.kind || 'arrow',
      owner: config.owner || 'enemy',
      x: config.x,
      y: config.y,
      z: config.z || 0,
      vx: config.vx || 0,
      vy: config.vy || 0,
      vz: config.vz || 0,
      gravity: config.gravity || 0,
      damage: config.damage || 5,
      crit: !!config.crit,
      life: config.life || 3,
      homing: config.homing || 0,
      radius: config.radius || 3,
      color: config.color || [255, 255, 255],
      light: config.light || 0,
      returning: false,
      chainJumps: 0,
      hitSerials: {},
      spin: 0,
      trailTimer: 0,
    };
    this.projectiles.push(projectile);
    return projectile;
  };

  /**
   * Ищет ближайшего врага для цепной молнии, исключая уже поражённых.
   * @param {number} x От X.
   * @param {number} y От Y.
   * @param {Object} hitMap Карта исключений по serial.
   * @returns {Object|null} Враг.
   */
  function findChainTarget(x, y, hitMap) {
    var best = null;
    var bestDist = CHAIN_JUMP_RADIUS;
    for (var i = 0; i < Entities.enemies.length; i++) {
      var enemy = Entities.enemies[i];
      if (hitMap[enemy.serial]) {
        continue;
      }
      var dist = distance(x, y, enemy.x, enemy.y - enemy.z);
      if (dist < bestDist) {
        bestDist = dist;
        best = enemy;
      }
    }
    return best;
  }

  /**
   * Рисует зигзаг молнии частицами-искрами между точками.
   * @param {number} x1 От X.
   * @param {number} y1 От Y.
   * @param {number} x2 До X.
   * @param {number} y2 До Y.
   */
  function spawnLightningArc(x1, y1, x2, y2) {
    var segments = 6;
    for (var i = 0; i <= segments; i++) {
      var t = i / segments;
      var px = lerp(x1, x2, t) + (Math.random() - 0.5) * 8;
      var py = lerp(y1, y2, t) + (Math.random() - 0.5) * 8;
      Particles.spawn({
        kind: 'spark',
        x: px, y: py, z: 4,
        vx: (Math.random() - 0.5) * 30,
        vy: (Math.random() - 0.5) * 30,
        vz: 20, gravity: 100,
        life: 0.2, size: 1.5,
        r: 150, g: 220, b: 255, glow: true,
      });
    }
  }

  /**
   * Обрабатывает попадание снаряда во врага.
   * @param {Object} projectile Снаряд.
   * @param {Object} enemy Враг.
   * @returns {boolean} Поглощён ли снаряд.
   */
  function projectileHitEnemy(projectile, enemy) {
    if (projectile.hitSerials[enemy.serial]) {
      return false;
    }
    projectile.hitSerials[enemy.serial] = true;
    damageEnemy(enemy, projectile.damage, projectile.crit, projectile.owner === 'player',
      projectile.x, projectile.y);
    if (projectile.kind === 'chain_lightning') {
      var current = enemy;
      var damage = projectile.damage;
      for (var jump = 0; jump < CHAIN_MAX_JUMPS; jump++) {
        var next = findChainTarget(current.x, current.y - current.z, projectile.hitSerials);
        if (!next) {
          break;
        }
        spawnLightningArc(current.x, current.y - current.z, next.x, next.y - next.z);
        damage *= CHAIN_DAMAGE_FALLOFF;
        projectile.hitSerials[next.serial] = true;
        damageEnemy(next, Math.round(damage), false, true, current.x, current.y);
        current = next;
      }
      Audio.play('crystal_chime');
      return true;
    }
    if (projectile.kind === 'boomerang') {
      return false;
    }
    if (projectile.kind === 'fireball') {
      Particles.shockwave(projectile.x, projectile.y - projectile.z, 20, projectile.color);
      spawnHazard({
        type: 'fire', x: projectile.x, y: projectile.y,
        radius: 11, dps: 6, ttl: 2,
      });
      Audio.playAt('lava_bubble', Math.floor(projectile.x / TILE), Math.floor(projectile.y / TILE));
    }
    return true;
  }

  /**
   * Обрабатывает попадание снаряда в игрока.
   * @param {Object} projectile Снаряд.
   * @returns {boolean} Поглощён ли снаряд.
   */
  function projectileHitPlayer(projectile) {
    Player.takeDamage(projectile.damage, projectile.x, projectile.y);
    if (projectile.kind === 'fireball' || projectile.kind === 'lava_blob') {
      spawnHazard({
        type: 'fire', x: projectile.x, y: projectile.y,
        radius: 11, dps: 6, ttl: 2,
      });
      Particles.shockwave(projectile.x, projectile.y, 18, [255, 150, 60]);
    }
    if (projectile.kind === 'crystal_charge') {
      Particles.shockwave(projectile.x, projectile.y, 14, [130, 230, 255]);
    }
    return true;
  }

  /**
   * Приземление дугообразного снаряда (lava_blob / ender_pearl).
   * @param {Object} projectile Снаряд.
   */
  function resolveProjectileLanding(projectile) {
    if (projectile.kind === 'lava_blob') {
      spawnHazard({
        type: 'fire', x: projectile.x, y: projectile.y,
        radius: 12, dps: 7, ttl: 3,
      });
      Particles.shockwave(projectile.x, projectile.y, 16, [255, 140, 50]);
      Audio.playAt('lava_bubble', Math.floor(projectile.x / TILE), Math.floor(projectile.y / TILE));
      return;
    }
    if (projectile.kind === 'ender_pearl' && projectile.owner === 'player') {
      var tx = Math.floor(projectile.x / TILE);
      var ty = Math.floor(projectile.y / TILE);
      if (World.isWalkable(tx, ty) && !isObjectBlocking(World.getObject(tx, ty))) {
        Particles.enderTeleportAtTiles(Math.floor(Player.x / TILE), Math.floor(Player.y / TILE), tx, ty);
        Audio.play('ender_teleport');
        Player.x = tx * TILE + TILE / 2;
        Player.y = ty * TILE + TILE / 2;
        Camera.snapTo(Player.x, Player.y);
        Lighting.markExplored(tx, ty, 8);
      } else {
        Particles.enderTeleportAtTiles(tx, ty, tx, ty);
        Player.toast('Жемчуг разбился о преграду.', 'warn');
      }
      return;
    }
    Particles.hitSparksAtTile(Math.floor(projectile.x / TILE), Math.floor(projectile.y / TILE), true);
  }

  /**
   * Тик всех снарядов.
   * @param {number} dt Шаг.
   */
  function updateProjectiles(dt) {
    for (var i = Entities.projectiles.length - 1; i >= 0; i--) {
      var projectile = Entities.projectiles[i];
      projectile.life -= dt;
      if (projectile.life <= 0) {
        Entities.projectiles.splice(i, 1);
        continue;
      }
      if (projectile.kind === 'boomerang') {
        updateBoomerang(projectile, dt);
      } else {
        updateStraightProjectile(projectile, dt);
      }
      if (projectile.removed) {
        Entities.projectiles.splice(i, 1);
        continue;
      }
      projectile.trailTimer += dt;
      if (projectile.trailTimer >= 0.05 && projectile.light > 0) {
        projectile.trailTimer = 0;
        spawnProjectileTrail(projectile);
      }
      if (projectile.light > 0) {
        Lighting.addTemporaryLight('proj_' + projectile.serial,
          projectile.x / TILE, projectile.y / TILE, 2.5,
          [projectile.color[0] / 255, projectile.color[1] / 255, projectile.color[2] / 255],
          0.25, 0);
      }
    }
  }

  /**
   * Прямолинейный (или дугообразный) полёт с проверками столкновений.
   * @param {Object} projectile Снаряд.
   * @param {number} dt Шаг.
   */
  function updateStraightProjectile(projectile, dt) {
    if (projectile.homing > 0 && projectile.owner === 'enemy') {
      var dir = directionTo(projectile.x, projectile.y, Player.x, Player.y - 6);
      var speed = Math.sqrt(projectile.vx * projectile.vx + projectile.vy * projectile.vy);
      projectile.vx = lerp(projectile.vx, dir.x * speed, clamp(projectile.homing * dt, 0, 1));
      projectile.vy = lerp(projectile.vy, dir.y * speed, clamp(projectile.homing * dt, 0, 1));
    }
    if (projectile.gravity > 0) {
      projectile.vz -= projectile.gravity * dt;
      projectile.z += projectile.vz * dt;
      if (projectile.z <= 0) {
        resolveProjectileLanding(projectile);
        Lighting.removeTemporaryLight('proj_' + projectile.serial);
        projectile.removed = true;
        return;
      }
    }
    projectile.x += projectile.vx * dt;
    projectile.y += projectile.vy * dt;
    var tx = Math.floor(projectile.x / TILE);
    var ty = Math.floor(projectile.y / TILE);
    var tileDef = World.getTileDef(tx, ty);
    if (tileDef.solid && projectile.z < 10) {
      Particles.hitSparksAtTile(tx, ty, true);
      Lighting.removeTemporaryLight('proj_' + projectile.serial);
      projectile.removed = true;
      return;
    }
    if (projectile.owner === 'player') {
      for (var e = 0; e < Entities.enemies.length; e++) {
        var enemy = Entities.enemies[e];
        if (distance(projectile.x, projectile.y - projectile.z, enemy.x, enemy.y - enemy.z - 5) <
            projectile.radius + enemy.hitRadius) {
          if (projectileHitEnemy(projectile, enemy)) {
            Lighting.removeTemporaryLight('proj_' + projectile.serial);
            projectile.removed = true;
            return;
          }
        }
      }
      if (Entities.boss && bossProjectileCheck(projectile)) {
        Lighting.removeTemporaryLight('proj_' + projectile.serial);
        projectile.removed = true;
        return;
      }
    } else {
      if (distance(projectile.x, projectile.y - projectile.z, Player.x, Player.y - 6) <
          projectile.radius + PLAYER_HIT_RADIUS) {
        projectileHitPlayer(projectile);
        Lighting.removeTemporaryLight('proj_' + projectile.serial);
        projectile.removed = true;
      }
    }
  }

  /**
   * Бумеранг: вылет, возврат к владельцу, многократные попадания.
   * @param {Object} projectile Снаряд.
   * @param {number} dt Шаг.
   */
  function updateBoomerang(projectile, dt) {
    projectile.spin += dt * 14;
    if (!projectile.returning && projectile.life < 2.4) {
      projectile.returning = true;
      projectile.hitSerials = {};
    }
    if (projectile.returning) {
      var dir = directionTo(projectile.x, projectile.y, Player.x, Player.y - 6);
      var speed = 190;
      projectile.vx = dir.x * speed;
      projectile.vy = dir.y * speed;
      if (distance(projectile.x, projectile.y, Player.x, Player.y - 6) < 10) {
        Audio.play('pickup');
        projectile.removed = true;
        return;
      }
    }
    projectile.x += projectile.vx * dt;
    projectile.y += projectile.vy * dt;
    for (var e = 0; e < Entities.enemies.length; e++) {
      var enemy = Entities.enemies[e];
      if (distance(projectile.x, projectile.y, enemy.x, enemy.y - enemy.z - 5) <
          projectile.radius + enemy.hitRadius) {
        projectileHitEnemy(projectile, enemy);
      }
    }
    if (Entities.boss) {
      bossProjectileCheck(projectile);
    }
  }

  /**
   * Частица-хвост светящегося снаряда.
   * @param {Object} projectile Снаряд.
   */
  function spawnProjectileTrail(projectile) {
    Particles.spawn({
      kind: 'glow',
      x: projectile.x, y: projectile.y - projectile.z,
      size: 2.5, life: 0.25,
      r: projectile.color[0], g: projectile.color[1], b: projectile.color[2],
      glow: true,
    });
  }

  /**
   * Рендер снарядов.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderProjectiles(ctx, camX, camY) {
    for (var i = 0; i < Entities.projectiles.length; i++) {
      var projectile = Entities.projectiles[i];
      var px = Math.round(projectile.x - camX);
      var py = Math.round(projectile.y - projectile.z - camY);
      if (projectile.kind === 'arrow') {
        var angle = Math.atan2(projectile.vy, projectile.vx);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(angle);
        ctx.fillStyle = '#8a5a2b';
        ctx.fillRect(-5, -1, 8, 2);
        ctx.fillStyle = '#c8cdd4';
        ctx.fillRect(3, -1, 3, 2);
        ctx.fillStyle = '#e8e0d0';
        ctx.fillRect(-6, -2, 2, 4);
        ctx.restore();
      } else if (projectile.kind === 'boomerang') {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(projectile.spin);
        ctx.fillStyle = '#c98f4e';
        ctx.fillRect(-5, -1, 10, 2);
        ctx.fillRect(-1, -5, 2, 10);
        ctx.restore();
      } else if (projectile.kind === 'ender_pearl') {
        ctx.drawImage(GFX.getSprite('ender_pearl'), px - 4, py - 4, 8, 8);
      } else {
        var color = 'rgb(' + projectile.color[0] + ',' + projectile.color[1] + ',' + projectile.color[2] + ')';
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(px, py, projectile.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.beginPath();
        ctx.arc(px - 1, py - 1, Math.max(1, projectile.radius * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /* ====================================================================== */
  /* ОПРЕДЕЛЕНИЯ ВРАГОВ                                                     */
  /* ====================================================================== */

  /**
   * Таблица 8 видов врагов.
   * @const {Object.<string, Object>}
   */
  var ENEMY_DEFS = {
    slime: {
      name: 'Пещерный слизень', ringMin: 1, ringMax: 1,
      hp: 18, damage: 6, speed: 60, armor: 0, xp: 4,
      hitRadius: 7, flying: false, aggroRange: 7, attackRange: 0.9,
      attackCooldown: 1.0, light: null,
      loot: [
        { id: 'slime', min: 1, max: 2, chance: 1 },
        { id: 'glowberry', min: 1, max: 1, chance: 0.15 },
      ],
      desc: 'Прыгает с приседанием и оставляет собираемую слизь.',
    },
    creeper: {
      name: 'Крипер', ringMin: 1, ringMax: 2,
      hp: 24, damage: 34, speed: 55, armor: 0, xp: 10,
      hitRadius: 7, flying: false, aggroRange: 8, attackRange: CREEPER_FUSE_DIST,
      attackCooldown: 0, light: null,
      loot: [
        { id: 'creeper_gunpowder', min: 2, max: 3, chance: 1 },
        { id: 'music_disc', min: 1, max: 1, chance: 0.12 },
        { id: 'ancient_crystal', min: 1, max: 1, chance: 0.30 },
      ],
      desc: 'Шшшш... 1.4 секунды — и БУМ. Убей раньше — получишь порох и редкости.',
    },
    hive_larva: {
      name: 'Личинка улья', ringMin: 2, ringMax: 2,
      hp: 14, damage: 7, speed: 78, armor: 0, xp: 5,
      hitRadius: 6, flying: false, aggroRange: 7, attackRange: 0.8,
      attackCooldown: 0.8, light: null,
      loot: [
        { id: 'chitin', min: 1, max: 1, chance: 0.8 },
        { id: 'honeycomb', min: 1, max: 1, chance: 0.25 },
      ],
      desc: 'Быстрая личинка с рывковым укусом.',
    },
    chitin_crawler: {
      name: 'Хитиновый ползун', ringMin: 2, ringMax: 3,
      hp: 40, damage: 10, speed: 38, armor: 4, xp: 9,
      hitRadius: 8, flying: false, aggroRange: 7, attackRange: 1.0,
      attackCooldown: 1.4, light: null,
      loot: [
        { id: 'chitin', min: 1, max: 2, chance: 1 },
        { id: 'iron_ore', min: 1, max: 1, chance: 0.15 },
      ],
      desc: 'Бронированный жук. Периодически прячется в панцирь.',
    },
    enderman_wisp: {
      name: 'Странник Глубин', ringMin: 2, ringMax: 3,
      hp: 30, damage: 12, speed: 62, armor: 0, xp: 14,
      hitRadius: 7, flying: false, aggroRange: 9, attackRange: 1.1,
      attackCooldown: 1.1, light: [0.55, 0.35, 0.9, 2.4],
      loot: [
        { id: 'ender_pearl', min: 1, max: 1, chance: 1 },
        { id: 'ender_dust', min: 1, max: 2, chance: 0.4 },
      ],
      desc: 'Не смотри на него. Телепортируется за спину и роняет жемчуг.',
    },
    crystal_ghost: {
      name: 'Кристальный призрак', ringMin: 3, ringMax: 3,
      hp: 26, damage: 9, speed: 46, armor: 0, xp: 12,
      hitRadius: 7, flying: true, aggroRange: 9, attackRange: 7,
      attackCooldown: 2.2, light: [0.5, 0.9, 1.0, 3],
      loot: [
        { id: 'ancient_crystal', min: 1, max: 1, chance: 0.9 },
        { id: 'crystal_shard', min: 1, max: 2, chance: 0.8 },
      ],
      desc: 'Парит над водой и бездной, стреляет кристальными зарядами.',
    },
    obsidian_golem: {
      name: 'Обсидиановый голем', ringMin: 3, ringMax: 3,
      hp: 90, damage: 24, speed: 24, armor: 6, xp: 22,
      hitRadius: 10, flying: false, aggroRange: 7, attackRange: 2.0,
      attackCooldown: 2.6, light: null,
      loot: [
        { id: 'obsidian_shard', min: 2, max: 4, chance: 1 },
        { id: 'obsidian', min: 1, max: 1, chance: 0.3 },
        { id: 'iron_ore', min: 1, max: 2, chance: 0.4 },
      ],
      desc: 'Тяжёлый танк с ударом по области. Берегись красного круга.',
    },
    lava_imp: {
      name: 'Лавовый бес', ringMin: 3, ringMax: 3,
      hp: 22, damage: 8, speed: 70, armor: 0, xp: 11,
      hitRadius: 6, flying: false, aggroRange: 9, attackRange: 8,
      attackCooldown: 1.8, light: [1.0, 0.55, 0.2, 2.6],
      loot: [
        { id: 'coal', min: 1, max: 2, chance: 0.9 },
        { id: 'pepper', min: 1, max: 1, chance: 0.2 },
        { id: 'obsidian_shard', min: 1, max: 1, chance: 0.1 },
      ],
      desc: 'Скачет у лавы и бросает горящие сгустки по дуге.',
    },
  };

  /** @const {Object.<number, Object[]>} Веса спавна по кольцам. */
  var RING_SPAWN_WEIGHTS = {
    1: [
      { type: 'slime', weight: 60 },
      { type: 'creeper', weight: 40 },
    ],
    2: [
      { type: 'creeper', weight: 28 },
      { type: 'hive_larva', weight: 34 },
      { type: 'chitin_crawler', weight: 22 },
      { type: 'enderman_wisp', weight: 16 },
    ],
    3: [
      { type: 'chitin_crawler', weight: 18 },
      { type: 'enderman_wisp', weight: 14 },
      { type: 'crystal_ghost', weight: 24 },
      { type: 'obsidian_golem', weight: 16 },
      { type: 'lava_imp', weight: 28 },
    ],
  };

  /* ====================================================================== */
  /* ЯДРО ВРАГОВ: СПАВН, УРОН, СМЕРТЬ, ЛУТ                                   */
  /* ====================================================================== */

  /**
   * Создаёт врага указанного типа в точке.
   * @param {string} type Тип из ENEMY_DEFS.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @returns {Object|null} Враг.
   */
  function spawnEnemy(type, px, py) {
    var def = ENEMY_DEFS[type];
    if (!def || Entities.enemies.length >= MAX_ENEMIES) {
      return null;
    }
    var totalLevels = 0;
    var skillIds = Object.keys(Player.skills);
    for (var s = 0; s < skillIds.length; s++) {
      totalLevels += Player.skills[skillIds[s]].level;
    }
    var hpScale = clamp(1 + totalLevels * 0.008, 1, 1.6);
    var enemy = {
      serial: Entities.serial++,
      type: type,
      x: px,
      y: py,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      hp: Math.round(def.hp * hpScale),
      maxHp: Math.round(def.hp * hpScale),
      state: 'idle',
      stateTimer: 0.5 + Math.random(),
      facing: Math.random() < 0.5 ? -1 : 1,
      animPhase: Math.random() * 10,
      attackTimer: 0,
      flashTimer: 0,
      aggro: false,
      lastHitByPlayer: false,
      flying: def.flying,
      hitRadius: def.hitRadius,
      spawnX: px,
      spawnY: py,
      wanderDirX: 0,
      wanderDirY: 0,
      fuseTimer: 0,
      fuseSoundPlayed: false,
      inflate: 0,
      teleportCooldown: 0,
      hoverTimer: 0,
      guardTimer: 0,
      data: {},
    };
    Entities.enemies.push(enemy);
    if (!Entities.discovered[type]) {
      Entities.discovered[type] = true;
      Events.emit('bestiaryDiscovered', { type: type, name: def.name });
    }
    return enemy;
  }

  /**
   * Урон врагу с бронёй, вспышкой, отбросом и агрессией.
   * @param {Object} enemy Враг.
   * @param {number} amount Урон.
   * @param {boolean} crit Крит.
   * @param {boolean} byPlayer От игрока.
   * @param {number} fromX Источник X.
   * @param {number} fromY Источник Y.
   */
  function damageEnemy(enemy, amount, crit, byPlayer, fromX, fromY) {
    if (enemy.hp <= 0) {
      return;
    }
    var def = ENEMY_DEFS[enemy.type];
    var armor = def.armor;
    if (enemy.type === 'chitin_crawler' && enemy.state === 'guard') {
      armor += 6;
    }
    var final = Math.max(1, Math.round(amount - armor));
    enemy.hp -= final;
    enemy.flashTimer = HIT_FLASH_SECONDS;
    enemy.aggro = true;
    enemy.lastHitByPlayer = byPlayer || enemy.lastHitByPlayer;
    Particles.addDamageNumber(enemy.x, enemy.y - enemy.z - 14, final, crit);
    var dir = directionTo(fromX, fromY, enemy.x, enemy.y);
    enemy.vx += dir.x * 90;
    enemy.vy += dir.y * 90;
    if (enemy.type === 'enderman_wisp' && enemy.teleportCooldown <= 0 && Math.random() < 0.4) {
      wispTeleportBehindPlayer(enemy);
    }
    if (enemy.hp <= 0) {
      killEnemy(enemy);
    }
  }

  /**
   * Смерть врага: лут, XP, статистика, эффекты.
   * @param {Object} enemy Враг.
   */
  function killEnemy(enemy) {
    var def = ENEMY_DEFS[enemy.type];
    var index = Entities.enemies.indexOf(enemy);
    if (index >= 0) {
      Entities.enemies.splice(index, 1);
    }
    Lighting.removeTemporaryLight('ent_' + enemy.serial);
    Entities.kills[enemy.type] = (Entities.kills[enemy.type] || 0) + 1;
    Entities.stats.totalKills += 1;
    if (enemy.type === 'creeper') {
      if (enemy.fuseTimer > 0) {
        Entities.stats.creepersKilledArmed += 1;
        Player.toast('Крипер обезврежен за секунду до... фух.', 'egg');
      }
    }
    if (enemy.lastHitByPlayer) {
      Player.addXp('melee', def.xp);
      Particles.addXpText(enemy.x, enemy.y - 20, def.xp, 'Бой');
    }
    dropLoot(def.loot, enemy.x, enemy.y);
    Audio.playAt('enemy_die', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    if (enemy.type === 'slime') {
      Audio.playAt('slime_bounce', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
    Particles.smokePuff(enemy.x, enemy.y - 6, 4);
    for (var i = 0; i < 6; i++) {
      Particles.spawn({
        kind: 'shard',
        x: enemy.x, y: enemy.y - 4, z: 5,
        vx: (Math.random() - 0.5) * 90,
        vy: (Math.random() - 0.5) * 50,
        vz: 80 + Math.random() * 80,
        gravity: 400, bounce: 0.4, friction: 0.7,
        life: 0.7, size: 2,
        r: 120, g: 200, b: 120,
      });
    }
    Events.emit('enemyKilled', { type: enemy.type, x: enemy.x, y: enemy.y });
  }

  /**
   * Раскладывает лут ground-объектами через Player.dropGround.
   * @param {Array} lootTable Таблица {id,min,max,chance}.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function dropLoot(lootTable, px, py) {
    var tx = Math.floor(px / TILE);
    var ty = Math.floor(py / TILE);
    for (var i = 0; i < lootTable.length; i++) {
      var entry = lootTable[i];
      if (Math.random() >= entry.chance) {
        continue;
      }
      var count = randomInt(entry.min, entry.max);
      if (count <= 0) {
        continue;
      }
      if (EXTRA_ITEMS[entry.id]) {
        dropExtraItem(entry.id, count, tx, ty);
      } else {
        Player.dropGround(entry.id, count, tx, ty);
      }
    }
  }

  /**
   * Роняет трофейный предмет (душу) ground-объектом.
   * @param {string} itemId Трофей.
   * @param {number} count Количество.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  function dropExtraItem(itemId, count, tx, ty) {
    for (var radius = 0; radius <= 3; radius++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dx = -radius; dx <= radius; dx++) {
          var nx = tx + dx;
          var ny = ty + dy;
          if (World.isWalkable(nx, ny) && !World.getObject(nx, ny)) {
            World.placeObject(nx, ny, { type: 'ground', item: { id: itemId, count: count }, extra: true });
            return;
          }
        }
      }
    }
  }

  /**
   * Автоподбор трофейных душ (Player.addItem их не знает).
   */
  function updateTrophyPickup() {
    var ptx = Math.floor(Player.x / TILE);
    var pty = Math.floor(Player.y / TILE);
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var obj = World.getObject(ptx + dx, pty + dy);
        if (!obj || obj.type !== 'ground' || !EXTRA_ITEMS[obj.item.id]) {
          continue;
        }
        var center = { x: (ptx + dx) * TILE + 8, y: (pty + dy) * TILE + 8 };
        if (distance(Player.x, Player.y, center.x, center.y) > SOUL_PICKUP_RADIUS) {
          continue;
        }
        World.removeObject(ptx + dx, pty + dy);
        Entities.trophies.push({ id: obj.item.id, count: obj.item.count });
        var def = EXTRA_ITEMS[obj.item.id];
        Player.toast('ПОЛУЧЕНО: ' + def.name + '!', 'achievement');
        Audio.play('achievement');
        Particles.levelUpColumn(center.x, center.y);
        Particles.addLootLabel(center.x, center.y - 14, def.name, obj.item.count);
        Events.emit('soulCollected', { id: obj.item.id });
      }
    }
  }

  /**
   * Список трофеев для UI.
   * @returns {Array} [{id,count,def}].
   */
  Entities.getTrophies = function () {
    var result = [];
    for (var i = 0; i < this.trophies.length; i++) {
      result.push({
        id: this.trophies[i].id,
        count: this.trophies[i].count,
        def: EXTRA_ITEMS[this.trophies[i].id],
      });
    }
    return result;
  };

  /**
   * Определение предмета с учётом расширений (для UI шага 5).
   * @param {string} itemId Предмет.
   * @returns {Object|null} Определение.
   */
  Entities.getItemDef = function (itemId) {
    return getItemDef(itemId);
  };

  /* ====================================================================== */
  /* ОБЩИЙ ИИ: БЛУЖДАНИЕ, ПРЕСЛЕДОВАНИЕ, КОНТАКТ                             */
  /* ====================================================================== */

  /**
   * Дистанция до игрока в тайлах.
   * @param {Object} enemy Враг.
   * @returns {number} Тайлы.
   */
  function playerDistTiles(enemy) {
    return distance(enemy.x, enemy.y, Player.x, Player.y) / TILE;
  }

  /**
   * Блуждание вокруг точки спавна.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   * @param {number} speed Скорость.
   */
  function wanderBehavior(enemy, dt, speed) {
    enemy.stateTimer -= dt;
    if (enemy.stateTimer <= 0) {
      enemy.stateTimer = 1 + Math.random() * 2;
      var angle = Math.random() * Math.PI * 2;
      enemy.wanderDirX = Math.cos(angle);
      enemy.wanderDirY = Math.sin(angle);
      if (Math.random() < 0.35) {
        enemy.wanderDirX = 0;
        enemy.wanderDirY = 0;
      }
    }
    var leash = distance(enemy.x, enemy.y, enemy.spawnX, enemy.spawnY);
    if (leash > 10 * TILE) {
      var home = directionTo(enemy.x, enemy.y, enemy.spawnX, enemy.spawnY);
      enemy.wanderDirX = home.x;
      enemy.wanderDirY = home.y;
    }
    moveWithCollision(enemy, enemy.wanderDirX * speed * 0.4 * dt, enemy.wanderDirY * speed * 0.4 * dt);
    if (enemy.wanderDirX !== 0) {
      enemy.facing = enemy.wanderDirX > 0 ? 1 : -1;
    }
  }

  /**
   * Преследование игрока.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   * @param {number} speed Скорость.
   */
  function chasePlayer(enemy, dt, speed) {
    var dir = directionTo(enemy.x, enemy.y, Player.x, Player.y);
    moveWithCollision(enemy, dir.x * speed * dt, dir.y * speed * dt);
    enemy.facing = dir.x > 0 ? 1 : -1;
    enemy.animPhase += dt * 8;
  }

  /**
   * Контактная атака с кулдауном.
   * @param {Object} enemy Враг.
   * @param {number} damage Урон.
   * @param {number} cooldown Кулдаун.
   */
  function tryContactAttack(enemy, damage, cooldown) {
    if (enemy.attackTimer > 0) {
      return;
    }
    if (playerDistTiles(enemy) <= ENEMY_DEFS[enemy.type].attackRange + 0.3) {
      enemy.attackTimer = cooldown;
      Player.takeDamage(damage, enemy.x, enemy.y);
      Audio.playAt('sword_hit', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
  }

  /**
   * Затухание инерционного отброса врага.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function applyEnemyKnockVelocity(enemy, dt) {
    if (Math.abs(enemy.vx) > 1 || Math.abs(enemy.vy) > 1) {
      moveWithCollision(enemy, enemy.vx * dt, enemy.vy * dt);
      enemy.vx *= Math.max(0, 1 - 8 * dt);
      enemy.vy *= Math.max(0, 1 - 8 * dt);
    }
  }

  /* ====================================================================== */
  /* ИИ 1: ПЕЩЕРНЫЙ СЛИЗЕНЬ                                                 */
  /* ====================================================================== */

  /**
   * Слизень: присед -> прыжок -> приземление со слизевым следом.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateSlime(enemy, dt) {
    var def = ENEMY_DEFS.slime;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    if (!enemy.aggro && playerDistTiles(enemy) <= def.aggroRange) {
      enemy.aggro = true;
    }
    if (enemy.state === 'idle') {
      if (enemy.aggro) {
        enemy.state = 'crouch';
        enemy.stateTimer = 0.45;
      } else {
        wanderBehavior(enemy, dt, def.speed);
      }
      return;
    }
    if (enemy.state === 'crouch') {
      enemy.stateTimer -= dt;
      if (enemy.stateTimer <= 0) {
        var target = enemy.aggro ? { x: Player.x, y: Player.y } : {
          x: enemy.x + enemy.wanderDirX * 40, y: enemy.y + enemy.wanderDirY * 40,
        };
        var dir = directionTo(enemy.x, enemy.y, target.x, target.y);
        enemy.vx = dir.x * def.speed * 2.2;
        enemy.vy = dir.y * def.speed * 2.2;
        enemy.vz = 130;
        enemy.state = 'leap';
        Audio.playAt('slime_bounce', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
      }
      return;
    }
    if (enemy.state === 'leap') {
      enemy.vz -= 420 * dt;
      enemy.z += enemy.vz * dt;
      moveWithCollision(enemy, enemy.vx * dt, enemy.vy * dt);
      if (enemy.z <= 0) {
        enemy.z = 0;
        enemy.state = 'land';
        enemy.stateTimer = 0.35;
        leaveSlimeTrail(enemy);
        tryContactAttack(enemy, def.damage, def.attackCooldown);
        Particles.smokePuff(enemy.x, enemy.y + 3, 2);
      }
      return;
    }
    if (enemy.state === 'land') {
      enemy.stateTimer -= dt;
      tryContactAttack(enemy, def.damage, def.attackCooldown);
      if (enemy.stateTimer <= 0) {
        enemy.state = 'idle';
        enemy.stateTimer = 0.3 + Math.random() * 0.6;
        if (playerDistTiles(enemy) > def.aggroRange + 4) {
          enemy.aggro = false;
        }
      }
    }
  }

  /**
   * Слизевый след: собираемый decor-объект с таймером жизни.
   * @param {Object} enemy Слизень.
   */
  function leaveSlimeTrail(enemy) {
    if (Entities.slimeTrails.length >= MAX_SLIME_TRAILS) {
      var oldest = Entities.slimeTrails.shift();
      var oldObj = World.getObject(oldest.tx, oldest.ty);
      if (oldObj && oldObj.trail) {
        World.removeObject(oldest.tx, oldest.ty);
      }
    }
    var tx = Math.floor(enemy.x / TILE);
    var ty = Math.floor(enemy.y / TILE);
    if (World.isWalkable(tx, ty) && !World.getObject(tx, ty)) {
      World.placeObject(tx, ty, { type: 'decor', sprite: 'slime', pick: 'slime', trail: true });
      Entities.slimeTrails.push({ tx: tx, ty: ty, ttl: SLIME_TRAIL_SECONDS });
    }
  }

  /**
   * Тик времени жизни слизевых следов.
   * @param {number} dt Шаг.
   */
  function updateSlimeTrails(dt) {
    for (var i = Entities.slimeTrails.length - 1; i >= 0; i--) {
      var trail = Entities.slimeTrails[i];
      trail.ttl -= dt;
      if (trail.ttl <= 0) {
        var obj = World.getObject(trail.tx, trail.ty);
        if (obj && obj.trail) {
          World.removeObject(trail.tx, trail.ty);
        }
        Entities.slimeTrails.splice(i, 1);
      }
    }
  }

  /* ====================================================================== */
  /* ИИ 2: КРИПЕР (ПАСХАЛКА НАЗВАНИЯ)                                        */
  /* ====================================================================== */

  /**
   * Крипер: подкрадывание, фитиль 1.4с с шипением, взрыв или сдувание.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateCreeper(enemy, dt) {
    var def = ENEMY_DEFS.creeper;
    var dist = playerDistTiles(enemy);
    if (Player.wearingCreeperHead()) {
      enemy.aggro = false;
      enemy.fuseTimer = 0;
      enemy.inflate = Math.max(0, enemy.inflate - dt * 2);
      wanderBehavior(enemy, dt, def.speed);
      return;
    }
    if (enemy.fuseTimer > 0) {
      enemy.fuseTimer -= dt;
      enemy.inflate = clamp(1 - enemy.fuseTimer / CREEPER_FUSE_SECONDS, 0, 1);
      if (dist > CREEPER_DEFUSE_DIST) {
        enemy.fuseTimer = 0;
        enemy.inflate = 0;
        enemy.fuseSoundPlayed = false;
        Entities.stats.creepersDefused += 1;
        Particles.addFloatingText('фух...', enemy.x, enemy.y - 22, {
          r: 160, g: 220, b: 160, fontSize: 8,
        });
        return;
      }
      if (enemy.fuseTimer <= 0) {
        creeperExplode(enemy);
        return;
      }
      return;
    }
    enemy.inflate = Math.max(0, enemy.inflate - dt * 2);
    if (!enemy.aggro && dist <= def.aggroRange) {
      enemy.aggro = true;
    }
    if (enemy.aggro) {
      if (dist <= CREEPER_FUSE_DIST) {
        enemy.fuseTimer = CREEPER_FUSE_SECONDS;
        enemy.fuseSoundPlayed = true;
        Audio.playCreeperFuse({ gain: clamp(1.2 - dist * 0.1, 0.4, 1) });
        Particles.addFloatingText(DATA.EASTER_EGGS.creeperHiss, enemy.x, enemy.y - 24, {
          r: 200, g: 255, b: 200, fontSize: 9,
        });
        return;
      }
      chasePlayer(enemy, dt, def.speed);
      if (dist > def.aggroRange + 5) {
        enemy.aggro = false;
      }
    } else {
      wanderBehavior(enemy, dt, def.speed);
    }
  }

  /**
   * Взрыв крипера: слабые стены, растения, урон+отброс игрока, событие.
   * @param {Object} enemy Крипер.
   */
  function creeperExplode(enemy) {
    var index = Entities.enemies.indexOf(enemy);
    if (index >= 0) {
      Entities.enemies.splice(index, 1);
    }
    Lighting.removeTemporaryLight('ent_' + enemy.serial);
    var cx = Math.floor(enemy.x / TILE);
    var cy = Math.floor(enemy.y / TILE);
    for (var dy = -CREEPER_BLAST_RADIUS; dy <= CREEPER_BLAST_RADIUS; dy++) {
      for (var dx = -CREEPER_BLAST_RADIUS; dx <= CREEPER_BLAST_RADIUS; dx++) {
        if (dx * dx + dy * dy > CREEPER_BLAST_RADIUS * CREEPER_BLAST_RADIUS + 1) {
          continue;
        }
        var tx = cx + dx;
        var ty = cy + dy;
        var tileDef = World.getTileDef(tx, ty);
        if (tileDef.breakable && tileDef.solid && !tileDef.blastProof &&
            tileDef.hardness <= CREEPER_BLAST_HARDNESS) {
          World.setTile(tx, ty, World.ringOf(tx, ty) >= 2 ? 'stone_floor' : 'dirt');
          Particles.burstTileDebrisAtTile(tx, ty, World.getTile(tx, ty));
        }
        var obj = World.getObject(tx, ty);
        if (obj && (obj.type === 'root' || obj.type === 'crop')) {
          World.removeObject(tx, ty);
        }
      }
    }
    knockbackPlayer(enemy.x, enemy.y, 300);
    Entities.kills.creeper = (Entities.kills.creeper || 0) + 1;
    Events.emit('explosion', { x: cx, y: cy, radius: CREEPER_BLAST_RADIUS });
    Events.emit('creeperExploded', { x: enemy.x, y: enemy.y });
  }

  /* ====================================================================== */
  /* ИИ 3: ЛИЧИНКА УЛЬЯ                                                     */
  /* ====================================================================== */

  /**
   * Личинка: рыскание зигзагом и рывковый укус.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateLarva(enemy, dt) {
    var def = ENEMY_DEFS.hive_larva;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    var dist = playerDistTiles(enemy);
    if (!enemy.aggro && dist <= def.aggroRange) {
      enemy.aggro = true;
      Audio.playAt('hive_buzz', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
    if (enemy.state === 'lunge') {
      enemy.stateTimer -= dt;
      moveWithCollision(enemy, enemy.vx * dt, enemy.vy * dt);
      tryContactAttack(enemy, def.damage, def.attackCooldown);
      if (enemy.stateTimer <= 0) {
        enemy.state = 'idle';
        enemy.stateTimer = 0.4 + Math.random() * 0.5;
      }
      return;
    }
    if (enemy.aggro) {
      if (dist <= 3 && enemy.attackTimer <= 0) {
        var dir = directionTo(enemy.x, enemy.y, Player.x, Player.y);
        enemy.vx = dir.x * 170;
        enemy.vy = dir.y * 170;
        enemy.state = 'lunge';
        enemy.stateTimer = 0.28;
        return;
      }
      var chase = directionTo(enemy.x, enemy.y, Player.x, Player.y);
      var zig = Math.sin(Time.gameTime * 6 + enemy.serial) * 0.6;
      var perpX = -chase.y * zig;
      var perpY = chase.x * zig;
      moveWithCollision(enemy,
        (chase.x + perpX) * def.speed * dt,
        (chase.y + perpY) * def.speed * dt);
      enemy.facing = chase.x > 0 ? 1 : -1;
      enemy.animPhase += dt * 14;
      tryContactAttack(enemy, def.damage, def.attackCooldown);
      if (dist > def.aggroRange + 4) {
        enemy.aggro = false;
      }
    } else {
      wanderBehavior(enemy, dt, def.speed);
    }
  }

  /* ====================================================================== */
  /* ИИ 4: ХИТИНОВЫЙ ПОЛЗУН                                                 */
  /* ====================================================================== */

  /**
   * Ползун: медленное преследование, чередование панциря.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateCrawler(enemy, dt) {
    var def = ENEMY_DEFS.chitin_crawler;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    enemy.guardTimer -= dt;
    var dist = playerDistTiles(enemy);
    if (!enemy.aggro && dist <= def.aggroRange) {
      enemy.aggro = true;
    }
    if (enemy.state === 'guard') {
      if (enemy.guardTimer <= 0) {
        enemy.state = 'idle';
      }
      tryContactAttack(enemy, def.damage, def.attackCooldown);
      return;
    }
    if (enemy.aggro) {
      if (enemy.guardTimer <= -4 && Math.random() < 0.01) {
        enemy.state = 'guard';
        enemy.guardTimer = 1.6;
        Particles.addFloatingText('панцирь!', enemy.x, enemy.y - 18, {
          r: 180, g: 170, b: 220, fontSize: 8,
        });
        return;
      }
      chasePlayer(enemy, dt, def.speed);
      tryContactAttack(enemy, def.damage, def.attackCooldown);
      if (dist > def.aggroRange + 4) {
        enemy.aggro = false;
      }
    } else {
      wanderBehavior(enemy, dt, def.speed);
    }
  }

  /* ====================================================================== */
  /* ИИ 5: СТРАННИК ГЛУБИН (ЭНДЕРМЕН)                                        */
  /* ====================================================================== */

  /**
   * Телепорт Странника за спину игрока со спиральным поиском точки.
   * @param {Object} enemy Странник.
   */
  function wispTeleportBehindPlayer(enemy) {
    var behindX = Player.x - Math.cos(Player.aimAngle) * 26;
    var behindY = Player.y - Math.sin(Player.aimAngle) * 26;
    var fromTx = Math.floor(enemy.x / TILE);
    var fromTy = Math.floor(enemy.y / TILE);
    for (var radius = 0; radius <= 3; radius++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dx = -radius; dx <= radius; dx++) {
          var px = behindX + dx * TILE;
          var py = behindY + dy * TILE;
          if (isFreeForGround(px, py)) {
            Particles.enderTeleportAtTiles(fromTx, fromTy, Math.floor(px / TILE), Math.floor(py / TILE));
            Audio.playAt('ender_teleport', fromTx, fromTy);
            enemy.x = px;
            enemy.y = py;
            enemy.teleportCooldown = 1.2;
            enemy.aggro = true;
            return;
          }
        }
      }
    }
  }

  /**
   * Странник: пассивен, провоцируется уроном или наведением курсора.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateWisp(enemy, dt) {
    var def = ENEMY_DEFS.enderman_wisp;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    enemy.teleportCooldown = Math.max(0, enemy.teleportCooldown - dt);
    var cursorDist = distance(Input.mouse.worldX, Input.mouse.worldY, enemy.x, enemy.y - 10);
    if (!enemy.aggro && cursorDist < 12) {
      enemy.hoverTimer += dt;
      if (enemy.hoverTimer > 0.15) {
        enemy.aggro = true;
        Particles.addFloatingText('НЕ СМОТРИ.', enemy.x, enemy.y - 28, {
          r: 200, g: 140, b: 255, fontSize: 8,
        });
        Audio.playAt('ender_teleport', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
        if (enemy.teleportCooldown <= 0) {
          wispTeleportBehindPlayer(enemy);
        }
      }
    } else {
      enemy.hoverTimer = 0;
    }
    if (Math.random() < dt * 3) {
      Particles.spawn({
        kind: 'ender',
        x: enemy.x, y: enemy.y - 8,
        anchorX: enemy.x, anchorY: enemy.y - 10,
        orbitRadius: 5 + Math.random() * 6,
        orbitAngle: Math.random() * 6.28,
        spin: 3, vz: -6,
        life: 0.7, size: 1.3,
        r: 180, g: 110, b: 255, glow: true,
      });
    }
    if (enemy.aggro) {
      var dist = playerDistTiles(enemy);
      if (enemy.teleportCooldown <= 0 && Math.random() < dt * 0.35) {
        wispTeleportBehindPlayer(enemy);
        return;
      }
      chasePlayer(enemy, dt, def.speed);
      tryContactAttack(enemy, def.damage, def.attackCooldown);
      if (dist > 16) {
        enemy.aggro = false;
      }
    } else {
      wanderBehavior(enemy, dt, def.speed * 0.5);
    }
  }

  /* ====================================================================== */
  /* ИИ 6: КРИСТАЛЬНЫЙ ПРИЗРАК                                              */
  /* ====================================================================== */

  /**
   * Призрак: парит, держит дистанцию, стреляет зарядами.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateGhost(enemy, dt) {
    var def = ENEMY_DEFS.crystal_ghost;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    enemy.animPhase += dt * 2;
    enemy.z = 10 + Math.sin(enemy.animPhase) * 3;
    var dist = playerDistTiles(enemy);
    if (!enemy.aggro && dist <= def.aggroRange) {
      enemy.aggro = true;
      Audio.playAt('crystal_chime', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
    if (!enemy.aggro) {
      wanderBehavior(enemy, dt, def.speed * 0.5);
      return;
    }
    var dir = directionTo(enemy.x, enemy.y, Player.x, Player.y);
    var desired = 6 * TILE;
    var current = distance(enemy.x, enemy.y, Player.x, Player.y);
    var moveSign = current > desired + 8 ? 1 : (current < desired - 8 ? -1 : 0);
    var strafe = Math.sin(Time.gameTime * 1.4 + enemy.serial) * 0.7;
    moveWithCollision(enemy,
      (dir.x * moveSign + -dir.y * strafe) * def.speed * dt,
      (dir.y * moveSign + dir.x * strafe) * def.speed * dt);
    enemy.facing = dir.x > 0 ? 1 : -1;
    if (enemy.attackTimer <= 0 && dist <= def.attackRange + 1) {
      enemy.attackTimer = def.attackCooldown;
      var shotDir = directionTo(enemy.x, enemy.y - enemy.z, Player.x, Player.y - 6);
      Entities.spawnProjectile({
        kind: 'crystal_charge', owner: 'enemy',
        x: enemy.x, y: enemy.y - enemy.z,
        vx: shotDir.x * 95, vy: shotDir.y * 95,
        damage: def.damage, life: 3.5, homing: 0.9,
        radius: 3, color: [130, 230, 255], light: 0.6,
      });
      Audio.playAt('crystal_chime', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
    if (dist > def.aggroRange + 6) {
      enemy.aggro = false;
    }
  }

  /* ====================================================================== */
  /* ИИ 7: ОБСИДИАНОВЫЙ ГОЛЕМ                                               */
  /* ====================================================================== */

  /**
   * Голем: медленный танк с телеграфируемым ударом по области.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateGolem(enemy, dt) {
    var def = ENEMY_DEFS.obsidian_golem;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    var dist = playerDistTiles(enemy);
    if (!enemy.aggro && dist <= def.aggroRange) {
      enemy.aggro = true;
      Audio.playAt('boss_roar', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
    if (enemy.state === 'slam_windup') {
      enemy.stateTimer -= dt;
      if (enemy.stateTimer <= 0) {
        enemy.state = 'idle';
        Particles.shockwave(enemy.x, enemy.y, 2.4 * TILE, [150, 100, 220]);
        Particles.addScreenShake(8, 0.3);
        Audio.playAt('explosion', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
        if (playerDistTiles(enemy) <= 2.4) {
          Player.takeDamage(def.damage, enemy.x, enemy.y);
          knockbackPlayer(enemy.x, enemy.y, 220);
        }
        for (var i = 0; i < 8; i++) {
          Particles.spawn({
            kind: 'shard',
            x: enemy.x, y: enemy.y, z: 4,
            vx: (Math.random() - 0.5) * 140,
            vy: (Math.random() - 0.5) * 70,
            vz: 100 + Math.random() * 90,
            gravity: 420, bounce: 0.4, friction: 0.7,
            life: 0.8, size: 2.5,
            r: 60, g: 45, b: 85,
          });
        }
      }
      return;
    }
    if (enemy.aggro) {
      if (dist <= def.attackRange && enemy.attackTimer <= 0) {
        enemy.state = 'slam_windup';
        enemy.stateTimer = 0.7;
        enemy.attackTimer = def.attackCooldown;
        enemy.data.slamX = enemy.x;
        enemy.data.slamY = enemy.y;
        return;
      }
      chasePlayer(enemy, dt, def.speed);
      if (dist > def.aggroRange + 4) {
        enemy.aggro = false;
      }
    } else {
      wanderBehavior(enemy, dt, def.speed);
    }
  }

  /* ====================================================================== */
  /* ИИ 8: ЛАВОВЫЙ БЕС                                                      */
  /* ====================================================================== */

  /**
   * Бес: скачки у лавы и огненные сгустки по дуге.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateImp(enemy, dt) {
    var def = ENEMY_DEFS.lava_imp;
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);
    var dist = playerDistTiles(enemy);
    if (!enemy.aggro && dist <= def.aggroRange) {
      enemy.aggro = true;
      Audio.playAt('lava_bubble', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
    }
    if (enemy.z > 0 || enemy.vz > 0) {
      enemy.vz -= 380 * dt;
      enemy.z += enemy.vz * dt;
      moveWithCollision(enemy, enemy.vx * dt, enemy.vy * dt);
      if (enemy.z <= 0) {
        enemy.z = 0;
        enemy.vx = 0;
        enemy.vy = 0;
      }
    } else if (enemy.aggro) {
      enemy.stateTimer -= dt;
      if (enemy.stateTimer <= 0) {
        enemy.stateTimer = 0.5 + Math.random() * 0.5;
        var dir = directionTo(enemy.x, enemy.y, Player.x, Player.y);
        var hopSign = dist > 5 ? 1 : (dist < 3.5 ? -1 : 0);
        var side = Math.random() < 0.5 ? 1 : -1;
        enemy.vx = (dir.x * hopSign + -dir.y * side * 0.6) * def.speed * 1.6;
        enemy.vy = (dir.y * hopSign + dir.x * side * 0.6) * def.speed * 1.6;
        enemy.vz = 110;
        enemy.facing = dir.x > 0 ? 1 : -1;
      }
      if (enemy.attackTimer <= 0 && dist <= def.attackRange && dist >= 2) {
        enemy.attackTimer = def.attackCooldown;
        throwLavaBlob(enemy, def.damage);
      }
      if (dist > def.aggroRange + 5) {
        enemy.aggro = false;
      }
    } else {
      wanderBehavior(enemy, dt, def.speed * 0.5);
    }
    if (Math.random() < dt * 4) {
      Particles.spawn({
        kind: 'ember',
        x: enemy.x, y: enemy.y - 4, z: enemy.z + 3,
        vx: (Math.random() - 0.5) * 10, vz: 14,
        life: 0.4, size: 1.2,
        r: 255, g: 150, b: 50, glow: true,
      });
    }
  }

  /**
   * Бросок лавового сгустка по дуге с упреждением.
   * @param {Object} enemy Бес.
   * @param {number} damage Урон.
   */
  function throwLavaBlob(enemy, damage) {
    var flight = clamp(distance(enemy.x, enemy.y, Player.x, Player.y) / 130, 0.4, 1.0);
    var dir = directionTo(enemy.x, enemy.y, Player.x, Player.y);
    var dist = distance(enemy.x, enemy.y, Player.x, Player.y);
    Entities.spawnProjectile({
      kind: 'lava_blob', owner: 'enemy',
      x: enemy.x, y: enemy.y - 8, z: 8,
      vx: dir.x * dist / flight, vy: dir.y * dist / flight,
      vz: 320 * flight * 0.5, gravity: 320,
      damage: damage, life: flight + 0.5,
      radius: 4, color: [255, 140, 50], light: 0.8,
    });
    Audio.playAt('bomb_whistle', Math.floor(enemy.x / TILE), Math.floor(enemy.y / TILE));
  }

  /* ====================================================================== */
  /* ДИСПЕТЧЕР ИИ И ОБЩИЙ ТИК ВРАГОВ                                         */
  /* ====================================================================== */

  /**
   * Диспетчер ИИ по типу.
   * @param {Object} enemy Враг.
   * @param {number} dt Шаг.
   */
  function updateEnemyAI(enemy, dt) {
    if (enemy.type === 'slime') {
      updateSlime(enemy, dt);
    } else if (enemy.type === 'creeper') {
      updateCreeper(enemy, dt);
    } else if (enemy.type === 'hive_larva') {
      updateLarva(enemy, dt);
    } else if (enemy.type === 'chitin_crawler') {
      updateCrawler(enemy, dt);
    } else if (enemy.type === 'enderman_wisp') {
      updateWisp(enemy, dt);
    } else if (enemy.type === 'crystal_ghost') {
      updateGhost(enemy, dt);
    } else if (enemy.type === 'obsidian_golem') {
      updateGolem(enemy, dt);
    } else if (enemy.type === 'lava_imp') {
      updateImp(enemy, dt);
    }
  }

  /**
   * Общий тик врагов: ИИ, инерция, вспышки, свет, деспавн.
   * @param {number} dt Шаг.
   */
  function updateEnemies(dt) {
    for (var i = Entities.enemies.length - 1; i >= 0; i--) {
      var enemy = Entities.enemies[i];
      enemy.flashTimer = Math.max(0, enemy.flashTimer - dt);
      updateEnemyAI(enemy, dt);
      applyEnemyKnockVelocity(enemy, dt);
      var def = ENEMY_DEFS[enemy.type];
      if (def.light) {
        Lighting.addTemporaryLight('ent_' + enemy.serial,
          enemy.x / TILE, enemy.y / TILE, def.light[3],
          [def.light[0], def.light[1], def.light[2]], 0.3, 5);
      }
      if (playerDistTiles(enemy) > DESPAWN_DIST) {
        Lighting.removeTemporaryLight('ent_' + enemy.serial);
        Entities.enemies.splice(i, 1);
      }
    }
  }

  /* ====================================================================== */
  /* РЕНДЕР ВРАГОВ: 8 УНИКАЛЬНЫХ ПИКСЕЛЬНЫХ ТЕЛ                              */
  /* ====================================================================== */

  /**
   * Тень существа с учётом высоты.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y (земля).
   * @param {number} z Высота.
   * @param {number} size Размер.
   */
  function drawEntityShadow(ctx, px, py, z, size) {
    var alpha = 0.25 * clamp(1 - z / 40, 0.2, 1);
    ctx.fillStyle = 'rgba(0,0,0,' + alpha.toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(px, py + 4, size, size * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * Полоска HP над раненым врагом.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   */
  function drawEnemyHpBar(ctx, enemy, px, py) {
    if (enemy.hp >= enemy.maxHp) {
      return;
    }
    ctx.fillStyle = 'rgba(7,8,12,0.8)';
    ctx.fillRect(px - 7, py - 22, 14, 3);
    ctx.fillStyle = '#e03a4e';
    ctx.fillRect(px - 6, py - 21, Math.max(1, Math.round(12 * enemy.hp / enemy.maxHp)), 1);
  }

  /**
   * Белая вспышка урона поверх тела.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   * @param {number} w Ширина.
   * @param {number} h Высота.
   */
  function drawHitFlash(ctx, enemy, px, py, w, h) {
    if (enemy.flashTimer <= 0) {
      return;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = 'rgba(255,255,255,' + (enemy.flashTimer / HIT_FLASH_SECONDS * 0.7).toFixed(3) + ')';
    ctx.fillRect(px - w / 2, py - h, w, h);
    ctx.restore();
  }

  /**
   * Рендер слизня: присед/растяжение в прыжке.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderSlime(ctx, enemy, px, py) {
    var scaleX = 1;
    var scaleY = 1;
    if (enemy.state === 'crouch') {
      scaleX = 1.25;
      scaleY = 0.7;
    } else if (enemy.state === 'leap') {
      scaleX = 0.85;
      scaleY = 1.2;
    }
    var w = 14 * scaleX;
    var h = 12 * scaleY;
    ctx.drawImage(GFX.getSprite('slime'), px - w / 2, py - h - enemy.z, w, h);
    drawHitFlash(ctx, enemy, px, py - enemy.z, w, h);
  }

  /**
   * Рендер крипера: четыре лапы, морда, раздувание и белое мигание.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderCreeper(ctx, enemy, px, py) {
    var scale = 1 + enemy.inflate * 0.35;
    var blink = enemy.fuseTimer > 0 && Math.floor(Time.gameTime * 10) % 2 === 0;
    var bodyMain = blink ? '#e8f5e8' : '#4caf50';
    var bodyDark = blink ? '#c8dcc8' : '#2e7d32';
    var legPhase = Math.sin(enemy.animPhase) * 2;
    ctx.fillStyle = bodyDark;
    ctx.fillRect(px - 5 * scale, py - 3 + legPhase, 3, 4);
    ctx.fillRect(px + 2 * scale, py - 3 - legPhase, 3, 4);
    ctx.fillRect(px - 5 * scale, py - 3 - legPhase, 3, 4);
    ctx.fillRect(px + 2 * scale, py - 3 + legPhase, 3, 4);
    ctx.fillStyle = bodyMain;
    ctx.fillRect(px - 4 * scale, py - 10 * scale, 8 * scale, 8 * scale);
    ctx.drawImage(GFX.getSprite('creeper_head'), px - 5 * scale, py - 18 * scale, 10 * scale, 10 * scale);
    if (blink) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(px - 6 * scale, py - 19 * scale, 12 * scale, 19 * scale);
      ctx.restore();
    }
    drawHitFlash(ctx, enemy, px, py, 12 * scale, 19 * scale);
  }

  /**
   * Рендер личинки: сегментированное червячное тело.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderLarva(ctx, enemy, px, py) {
    var wiggle = Math.sin(enemy.animPhase) * 1.5;
    ctx.fillStyle = '#e8e0d0';
    ctx.fillRect(px - 6, py - 6 + wiggle * 0.4, 4, 5);
    ctx.fillStyle = '#f5f0e5';
    ctx.fillRect(px - 2, py - 7 - wiggle * 0.4, 4, 6);
    ctx.fillStyle = '#e8b84a';
    ctx.fillRect(px + 2 * enemy.facing, py - 8 + wiggle * 0.3, 5, 6);
    ctx.fillStyle = '#7a5514';
    ctx.fillRect(px + (enemy.facing > 0 ? 5 : -4), py - 7, 2, 2);
    ctx.fillStyle = '#b8862e';
    ctx.fillRect(px + (enemy.facing > 0 ? 6 : -6), py - 4, 2, 1);
    drawHitFlash(ctx, enemy, px, py, 14, 8);
  }

  /**
   * Рендер ползуна: панцирь, лапки, режим защиты.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderCrawler(ctx, enemy, px, py) {
    var legPhase = Math.sin(enemy.animPhase) * 2;
    ctx.fillStyle = '#3a2a4a';
    for (var leg = 0; leg < 3; leg++) {
      var lx = px - 6 + leg * 5;
      ctx.fillRect(lx, py - 2 + (leg % 2 === 0 ? legPhase : -legPhase), 2, 4);
    }
    var squish = enemy.state === 'guard' ? 0.75 : 1;
    ctx.drawImage(GFX.getSprite('chitin'), px - 8, py - 12 * squish, 16, 12 * squish);
    ctx.fillStyle = '#ffe066';
    ctx.fillRect(px + (enemy.facing > 0 ? 5 : -7), py - 8 * squish, 2, 2);
    if (enemy.state === 'guard') {
      ctx.strokeStyle = 'rgba(154,122,170,0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py - 6, 10, 0, Math.PI * 2);
      ctx.stroke();
    }
    drawHitFlash(ctx, enemy, px, py, 16, 12);
  }

  /**
   * Рендер Странника: высокий силуэт, фиолетовые глаза, длинные руки.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderWisp(ctx, enemy, px, py) {
    var sway = Math.sin(Time.gameTime * 2 + enemy.serial) * 1;
    ctx.fillStyle = '#0a0a12';
    ctx.fillRect(px - 2, py - 12, 2, 12);
    ctx.fillRect(px + 1, py - 12, 2, 12);
    ctx.fillRect(px - 3 + sway * 0.3, py - 22, 7, 11);
    ctx.fillRect(px - 5 + sway, py - 20, 2, 12);
    ctx.fillRect(px + 4 + sway, py - 20, 2, 12);
    ctx.fillRect(px - 3 + sway * 0.5, py - 28, 7, 7);
    var eyeGlow = enemy.aggro ? '#e04fff' : '#9a7fd9';
    ctx.fillStyle = eyeGlow;
    ctx.fillRect(px - 2 + sway * 0.5, py - 26, 2, 2);
    ctx.fillRect(px + 2 + sway * 0.5, py - 26, 2, 2);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = enemy.aggro ? 'rgba(224,79,255,0.35)' : 'rgba(154,127,217,0.2)';
    ctx.fillRect(px - 4 + sway * 0.5, py - 28, 10, 5);
    ctx.restore();
    drawHitFlash(ctx, enemy, px, py, 10, 28);
  }

  /**
   * Рендер призрака: полупрозрачный парящий кристалл.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderGhost(ctx, enemy, px, py) {
    ctx.save();
    ctx.globalAlpha = 0.8 + Math.sin(enemy.animPhase * 2) * 0.15;
    ctx.drawImage(GFX.getSprite('diamond', 'glow'), px - 8, py - 16 - enemy.z, 16, 16);
    ctx.restore();
    ctx.fillStyle = '#0a3a4a';
    ctx.fillRect(px - 3, py - 10 - enemy.z, 2, 2);
    ctx.fillRect(px + 1, py - 10 - enemy.z, 2, 2);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = 'rgba(127,231,255,0.2)';
    ctx.beginPath();
    ctx.arc(px, py - 8 - enemy.z, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    drawHitFlash(ctx, enemy, px, py - enemy.z, 16, 16);
  }

  /**
   * Рендер голема: обсидиановые блоки со светящимися трещинами.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderGolem(ctx, enemy, px, py) {
    var raise = enemy.state === 'slam_windup' ? (0.7 - enemy.stateTimer) * 8 : 0;
    ctx.fillStyle = '#1a0a2a';
    ctx.fillRect(px - 7, py - 5, 5, 6);
    ctx.fillRect(px + 2, py - 5, 5, 6);
    ctx.fillStyle = '#2a1a3a';
    ctx.fillRect(px - 8, py - 16, 16, 12);
    ctx.fillStyle = '#3a2a4a';
    ctx.fillRect(px - 11, py - 15 - raise, 4, 9);
    ctx.fillRect(px + 7, py - 15 - raise, 4, 9);
    ctx.fillStyle = '#2a1a3a';
    ctx.fillRect(px - 5, py - 21, 10, 6);
    ctx.fillStyle = '#7a6a8a';
    ctx.fillRect(px - 6, py - 13, 2, 4);
    ctx.fillRect(px + 3, py - 10, 3, 2);
    ctx.fillStyle = '#e04fff';
    ctx.fillRect(px - 3, py - 19, 2, 2);
    ctx.fillRect(px + 2, py - 19, 2, 2);
    ctx.fillStyle = '#9a7fd9';
    ctx.fillRect(px - 1, py - 11, 2, 3);
    if (enemy.state === 'slam_windup') {
      var pulse = 0.25 + 0.25 * Math.abs(Math.sin(Time.gameTime * 12));
      ctx.strokeStyle = 'rgba(255,80,80,' + pulse.toFixed(3) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(px, py + 2, 2.4 * TILE, 1.4 * TILE, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    drawHitFlash(ctx, enemy, px, py, 22, 22);
  }

  /**
   * Рендер беса: красное тельце с рожками и хвостом.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderImp(ctx, enemy, px, py) {
    var bodyY = py - enemy.z;
    ctx.fillStyle = '#a83214';
    ctx.fillRect(px - 4, bodyY - 8, 8, 7);
    ctx.fillStyle = '#e05a1e';
    ctx.fillRect(px - 3, bodyY - 12, 6, 5);
    ctx.fillStyle = '#ffc04a';
    ctx.fillRect(px - 4, bodyY - 14, 2, 3);
    ctx.fillRect(px + 2, bodyY - 14, 2, 3);
    ctx.fillStyle = '#ffe066';
    ctx.fillRect(px - 2 + (enemy.facing > 0 ? 1 : 0), bodyY - 11, 2, 2);
    ctx.fillRect(px + 1 + (enemy.facing > 0 ? 1 : 0), bodyY - 11, 2, 2);
    ctx.strokeStyle = '#a83214';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px - 4 * enemy.facing, bodyY - 3);
    ctx.quadraticCurveTo(px - 8 * enemy.facing, bodyY - 6 + Math.sin(Time.gameTime * 6) * 2,
      px - 10 * enemy.facing, bodyY - 2);
    ctx.stroke();
    ctx.fillStyle = '#7a2a10';
    ctx.fillRect(px - 3, bodyY - 1, 2, 2);
    ctx.fillRect(px + 1, bodyY - 1, 2, 2);
    drawHitFlash(ctx, enemy, px, bodyY, 10, 14);
  }

  /**
   * Диспетчер рендера тела по типу.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} enemy Враг.
   * @param {number} px X.
   * @param {number} py Y.
   */
  function renderEnemyBody(ctx, enemy, px, py) {
    if (enemy.type === 'slime') {
      renderSlime(ctx, enemy, px, py);
    } else if (enemy.type === 'creeper') {
      renderCreeper(ctx, enemy, px, py);
    } else if (enemy.type === 'hive_larva') {
      renderLarva(ctx, enemy, px, py);
    } else if (enemy.type === 'chitin_crawler') {
      renderCrawler(ctx, enemy, px, py);
    } else if (enemy.type === 'enderman_wisp') {
      renderWisp(ctx, enemy, px, py);
    } else if (enemy.type === 'crystal_ghost') {
      renderGhost(ctx, enemy, px, py);
    } else if (enemy.type === 'obsidian_golem') {
      renderGolem(ctx, enemy, px, py);
    } else if (enemy.type === 'lava_imp') {
      renderImp(ctx, enemy, px, py);
    }
  }

  /**
   * Рендер всех врагов с тенями и HP.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderEnemies(ctx, camX, camY) {
    for (var i = 0; i < Entities.enemies.length; i++) {
      var enemy = Entities.enemies[i];
      var px = Math.round(enemy.x - camX);
      var py = Math.round(enemy.y - camY);
      if (px < -40 || px > Camera.viewW + 40 || py < -48 || py > Camera.viewH + 40) {
        continue;
      }
      drawEntityShadow(ctx, px, py, enemy.z, enemy.hitRadius);
      renderEnemyBody(ctx, enemy, px, py);
      drawEnemyHpBar(ctx, enemy, px, py - enemy.z);
    }
  }

  /* ====================================================================== */
  /* УМНЫЙ СПАВНЕР                                                          */
  /* ====================================================================== */

  /**
   * Есть ли рядом факел/лампа (защита освещённой базы).
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {boolean} Защищено светом.
   */
  function isTorchGuarded(tx, ty) {
    for (var dy = -TORCH_GUARD_RADIUS; dy <= TORCH_GUARD_RADIUS; dy++) {
      for (var dx = -TORCH_GUARD_RADIUS; dx <= TORCH_GUARD_RADIUS; dx++) {
        var obj = World.getObject(tx + dx, ty + dy);
        if (obj && (obj.type === 'torch' || obj.type === 'lamp')) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Есть ли рядом постройки базы (сундуки, станки, машины).
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {boolean} Территория базы.
   */
  function isBaseTerritory(tx, ty) {
    for (var dy = -BASE_GUARD_RADIUS; dy <= BASE_GUARD_RADIUS; dy++) {
      for (var dx = -BASE_GUARD_RADIUS; dx <= BASE_GUARD_RADIUS; dx++) {
        var obj = World.getObject(tx + dx, ty + dy);
        if (!obj) {
          continue;
        }
        if (obj.type === 'chest' || obj.type === 'station' || obj.type === 'furnace' ||
            obj.type === 'drill' || obj.type === 'conveyor' || obj.type === 'manipulator') {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Есть ли лава рядом (условие беса).
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {boolean} Лава рядом.
   */
  function isLavaNearby(tx, ty) {
    for (var dy = -6; dy <= 6; dy += 2) {
      for (var dx = -6; dx <= 6; dx += 2) {
        if (World.getTile(tx + dx, ty + dy) === 'lava') {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Полная проверка кандидата спавна.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @param {string} type Тип врага.
   * @returns {boolean} Годится.
   */
  function isValidSpawnSpot(tx, ty, type) {
    var def = ENEMY_DEFS[type];
    if (tx < 2 || ty < 2 || tx >= World.SIZE - 2 || ty >= World.SIZE - 2) {
      return false;
    }
    var ring = World.ringOf(tx, ty);
    if (ring <= 0 || ring < def.ringMin || ring > def.ringMax) {
      return false;
    }
    if (distance(tx, ty, World.SIZE / 2, World.SIZE / 2) < 16) {
      return false;
    }
    if (!def.flying && !World.isWalkable(tx, ty)) {
      return false;
    }
    if (World.getObject(tx, ty)) {
      return false;
    }
    var viewTx = Camera.x / TILE;
    var viewTy = Camera.y / TILE;
    var viewTw = Camera.viewW / TILE;
    var viewTh = Camera.viewH / TILE;
    if (tx >= viewTx - 2 && tx <= viewTx + viewTw + 2 &&
        ty >= viewTy - 2 && ty <= viewTy + viewTh + 2) {
      return false;
    }
    var dist = distance(tx, ty, Player.x / TILE, Player.y / TILE);
    if (dist < SPAWN_MIN_DIST || dist > SPAWN_MAX_DIST) {
      return false;
    }
    if (Lighting.lightLevelAt(tx, ty) > SPAWN_LIGHT_MAX) {
      return false;
    }
    if (isTorchGuarded(tx, ty) || isBaseTerritory(tx, ty)) {
      return false;
    }
    if (type === 'lava_imp' && !isLavaNearby(tx, ty)) {
      return false;
    }
    return true;
  }

  /**
   * Взвешенный выбор типа врага для кольца.
   * @param {number} ring Кольцо.
   * @returns {string|null} Тип.
   */
  function pickSpawnType(ring) {
    var weights = RING_SPAWN_WEIGHTS[ring];
    if (!weights) {
      return null;
    }
    var total = 0;
    var i;
    for (i = 0; i < weights.length; i++) {
      total += weights[i].weight;
    }
    var roll = Math.random() * total;
    for (i = 0; i < weights.length; i++) {
      roll -= weights[i].weight;
      if (roll <= 0) {
        return weights[i].type;
      }
    }
    return weights[0].type;
  }

  /**
   * Тик директора спавна.
   * @param {number} dt Шаг.
   */
  function updateSpawnDirector(dt) {
    if (Entities.gameWon || !Player.ready) {
      return;
    }
    Entities.spawnTimer += dt;
    var interval = Entities.boss ? SPAWN_CHECK_INTERVAL * 2.5 : SPAWN_CHECK_INTERVAL;
    if (Entities.spawnTimer < interval) {
      return;
    }
    Entities.spawnTimer = 0;
    if (Entities.enemies.length >= MAX_ENEMIES) {
      return;
    }
    for (var attempt = 0; attempt < SPAWN_BATCH; attempt++) {
      var angle = Math.random() * Math.PI * 2;
      var dist = SPAWN_MIN_DIST + Math.random() * (SPAWN_MAX_DIST - SPAWN_MIN_DIST);
      var tx = Math.floor(Player.x / TILE + Math.cos(angle) * dist);
      var ty = Math.floor(Player.y / TILE + Math.sin(angle) * dist);
      var ring = World.ringOf(tx, ty);
      var type = pickSpawnType(ring);
      if (!type) {
        continue;
      }
      if (!isValidSpawnSpot(tx, ty, type)) {
        continue;
      }
      spawnEnemy(type, tx * TILE + 8, ty * TILE + 8);
      return;
    }
  }

  /* ====================================================================== */
  /* БОССЫ: ОПРЕДЕЛЕНИЯ И ОБЩЕЕ ЯДРО                                         */
  /* ====================================================================== */

  /**
   * Определения трёх боссов.
   * @const {Object.<string, Object>}
   */
  var BOSS_DEFS = {
    glurch: {
      name: 'Глурч, Король Слизней',
      hp: 320,
      phases: [
        { threshold: 1.0, name: 'Прыжки короля' },
        { threshold: 0.66, name: 'Слизневый призыв' },
        { threshold: 0.33, name: 'Ярость короны' },
      ],
      loot: [
        { id: 'soul_glurch', min: 1, max: 1, chance: 1 },
        { id: 'slime', min: 4, max: 6, chance: 1 },
        { id: 'golden_apple', min: 1, max: 1, chance: 1 },
        { id: 'ancient_gemstone', min: 1, max: 1, chance: 1 },
        { id: 'glowberry', min: 3, max: 5, chance: 1 },
      ],
      statKey: 'slimeBossKilled',
      intro: 'ГЛУРЧ пробудился! Корона липнет к полу...',
    },
    devourer: {
      name: 'Пожиратель, Червь Глубин',
      hp: 300,
      phases: [
        { threshold: 1.0, name: 'Кольцевой patrol' },
        { threshold: 0.6, name: 'Двойной таран' },
        { threshold: 0.3, name: 'Смертоносные сегменты' },
      ],
      loot: [
        { id: 'soul_devourer', min: 1, max: 1, chance: 1 },
        { id: 'chitin', min: 4, max: 6, chance: 1 },
        { id: 'scarlet_bar', min: 1, max: 2, chance: 1 },
        { id: 'ancient_gemstone', min: 1, max: 1, chance: 1 },
        { id: 'drill_bit', min: 1, max: 1, chance: 0.5 },
      ],
      statKey: 'devourerBossKilled',
      intro: 'ПОЖИРАТЕЛЬ рыщет по туннелю r=70. Земля дрожит.',
    },
    malugaz: {
      name: 'Малугаз, Жрец Забытых Руин',
      hp: 280,
      phases: [
        { threshold: 1.0, name: 'Веера пламени' },
        { threshold: 0.5, name: 'Орбитальные сферы' },
        { threshold: 0.25, name: 'Гнев забытых' },
      ],
      loot: [
        { id: 'soul_malugaz', min: 1, max: 1, chance: 1 },
        { id: 'scarlet_bar', min: 1, max: 2, chance: 1 },
        { id: 'ancient_crystal', min: 3, max: 4, chance: 1 },
        { id: 'golden_apple', min: 1, max: 1, chance: 1 },
        { id: 'crystal_lens', min: 1, max: 1, chance: 0.5 },
      ],
      statKey: 'hiveBossKilled',
      intro: 'МАЛУГАЗ шепчет: «Руины помнят твоё имя...»',
    },
  };

  /**
   * Текущая фаза босса по доле HP.
   * @param {Object} boss Босс.
   * @returns {number} Индекс фазы 0..2.
   */
  function bossPhaseIndex(boss) {
    var def = BOSS_DEFS[boss.id];
    var ratio = boss.hp / boss.maxHp;
    var phase = 0;
    for (var i = 0; i < def.phases.length; i++) {
      if (ratio <= def.phases[i].threshold) {
        phase = i;
      }
    }
    return phase;
  }

  /**
   * Проверяет смену фазы с роаром и событием.
   * @param {Object} boss Босс.
   */
  function checkBossPhase(boss) {
    var next = bossPhaseIndex(boss);
    if (next !== boss.phase) {
      boss.phase = next;
      Audio.play('boss_roar');
      Particles.addScreenShake(7, 0.4);
      Particles.shockwave(boss.x, boss.y, 60, [255, 120, 80]);
      Player.toast(BOSS_DEFS[boss.id].name + ': ' + BOSS_DEFS[boss.id].phases[next].name + '!', 'warn');
      Events.emit('bossPhaseChanged', { id: boss.id, phase: next });
      onBossPhaseEntered(boss, next);
    }
  }

  /**
   * Хук входа в фазу (призывы/сферы).
   * @param {Object} boss Босс.
   * @param {number} phase Фаза.
   */
  function onBossPhaseEntered(boss, phase) {
    if (boss.id === 'glurch' && phase >= 1) {
      summonSlimeMinions(boss, 2);
    }
    if (boss.id === 'malugaz' && phase >= 1 && boss.orbs.length === 0) {
      createMalugazOrbs(boss, 4);
    }
    if (boss.id === 'malugaz' && phase >= 2) {
      createMalugazOrbs(boss, 6);
    }
    if (boss.id === 'devourer' && phase >= 1) {
      boss.chargeCooldown = Math.min(boss.chargeCooldown, 2);
    }
  }

  /**
   * Урон боссу (общий вход для дуг/линий/снарядов).
   * @param {Object} boss Босс.
   * @param {number} amount Урон.
   * @param {boolean} crit Крит.
   * @param {number} hitX Точка X.
   * @param {number} hitY Точка Y.
   * @param {number} mult Множитель (сегменты червя).
   */
  function damageBoss(boss, amount, crit, hitX, hitY, mult) {
    var final = Math.max(1, Math.round(amount * mult));
    if (boss.id === 'glurch' && boss.state === 'rest') {
      final = Math.round(final * 1.5);
    }
    boss.hp -= final;
    boss.flashTimer = HIT_FLASH_SECONDS;
    Particles.addDamageNumber(hitX, hitY - 18, final, crit);
    if (boss.hp <= 0) {
      defeatBoss(boss);
    } else {
      checkBossPhase(boss);
    }
  }

  /**
   * Победа над боссом: душа, лут, статистика, музыка.
   * @param {Object} boss Босс.
   */
  function defeatBoss(boss) {
    var def = BOSS_DEFS[boss.id];
    World.stats[def.statKey] = 1;
    dropLoot(def.loot, boss.x, boss.y);
    Particles.explosionAtTile(Math.floor(boss.x / TILE), Math.floor(boss.y / TILE), 2);
    Particles.levelUpColumn(boss.x, boss.y - 10);
    Particles.addScreenShake(10, 0.6);
    Particles.hitStop(0.1);
    Audio.play('boss_roar');
    Audio.play('achievement');
    Audio.setCombat(false);
    Player.toast('ПОБЕДА: ' + def.name + '!', 'achievement');
    Player.addXp('melee', 60);
    Player.addXp('vitality', 30);
    Entities.kills[boss.id] = (Entities.kills[boss.id] || 0) + 1;
    Entities.boss = null;
    Lighting.removeTemporaryLight('boss_main');
    Player.checkAchievementsSoon();
    Events.emit('bossDefeated', { id: boss.id, name: def.name });
  }

  /**
   * Деспавн босса (смерть игрока/уход далеко).
   * @param {string} reason Причина.
   */
  function despawnBoss(reason) {
    if (!Entities.boss) {
      return;
    }
    var name = BOSS_DEFS[Entities.boss.id].name;
    Entities.boss = null;
    Lighting.removeTemporaryLight('boss_main');
    Audio.setCombat(false);
    Player.toast(name + ' ушёл в глубины... (' + reason + ')', 'info');
    Events.emit('bossDespawned', { reason: reason });
  }

  /**
   * Публичный призыв босса. Алиасы: slime->glurch, hive->malugaz.
   * @param {string} bossId Идентификатор.
   * @param {number} tileX Тайл X статуи.
   * @param {number} tileY Тайл Y статуи.
   * @returns {boolean} Успех.
   */
  Entities.summonBoss = function (bossId, tileX, tileY) {
    var alias = { slime: 'glurch', hive: 'malugaz', glurch: 'glurch', devourer: 'devourer', malugaz: 'malugaz' };
    var id = alias[bossId];
    if (!id || this.boss) {
      if (this.boss) {
        Player.toast('Другой босс уже пробуждён!', 'warn');
      }
      return false;
    }
    var spot = findBossSpawnSpot(tileX, tileY);
    if (!spot) {
      Player.toast('Боссу негде материализоваться.', 'warn');
      return false;
    }
    this.stats.bossAttempts += 1;
    if (id === 'glurch') {
      this.boss = createGlurch(spot.x, spot.y);
    } else if (id === 'devourer') {
      this.boss = createDevourer();
    } else {
      this.boss = createMalugaz(spot.x, spot.y);
    }
    this.discovered[id] = true;
    Audio.play('boss_roar');
    Audio.setCombat(true);
    Particles.addScreenShake(9, 0.5);
    Particles.shockwave(this.boss.x, this.boss.y, 70, [255, 140, 90]);
    Player.toast(BOSS_DEFS[id].intro, 'warn');
    Events.emit('bossSpawned', { id: id, name: BOSS_DEFS[id].name });
    return true;
  };

  /**
   * Ищет свободную точку рядом со статуей для тела босса.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {{x:number,y:number}|null} Пиксельная точка.
   */
  function findBossSpawnSpot(tx, ty) {
    for (var radius = 1; radius <= 4; radius++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dx = -radius; dx <= radius; dx++) {
          var px = (tx + dx) * TILE + 8;
          var py = (ty + dy) * TILE + 8;
          if (isFreeForGround(px, py)) {
            return { x: px, y: py };
          }
        }
      }
    }
    return null;
  }

  /**
   * Активен ли босс.
   * @returns {boolean} Активен.
   */
  Entities.isBossActive = function () {
    return this.boss !== null;
  };

  /**
   * Данные активного босса для UI-полосы.
   * @returns {Object|null} {id,name,hp,maxHp,phase,phaseName,phaseCount}.
   */
  Entities.getActiveBoss = function () {
    if (!this.boss) {
      return null;
    }
    var def = BOSS_DEFS[this.boss.id];
    return {
      id: this.boss.id,
      name: def.name,
      hp: Math.max(0, this.boss.hp),
      maxHp: this.boss.maxHp,
      phase: this.boss.phase,
      phaseName: def.phases[this.boss.phase].name,
      phaseCount: def.phases.length,
    };
  };

  /* ====================================================================== */
  /* БОСС 1: ГЛУРЧ, КОРОЛЬ СЛИЗНЕЙ                                           */
  /* ====================================================================== */

  /**
   * Фабрика Глурча.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @returns {Object} Босс.
   */
  function createGlurch(px, py) {
    return {
      id: 'glurch',
      x: px, y: py, z: 0,
      hp: BOSS_DEFS.glurch.hp, maxHp: BOSS_DEFS.glurch.hp,
      phase: 0, state: 'intro', stateTimer: 0.9,
      comboIndex: 0, comboTarget: 3,
      targetX: px, targetY: py,
      leapFromX: px, leapFromY: py,
      facing: 1, animPhase: 0, flashTimer: 0,
      hitRadius: 15,
      orbs: [],
    };
  }

  /**
   * Призыв слизней-миньонов Глурча.
   * @param {Object} boss Босс.
   * @param {number} count Количество.
   */
  function summonSlimeMinions(boss, count) {
    for (var i = 0; i < count; i++) {
      var angle = Math.random() * Math.PI * 2;
      var px = boss.x + Math.cos(angle) * 30;
      var py = boss.y + Math.sin(angle) * 30;
      if (isFreeForGround(px, py)) {
        var minion = spawnEnemy('slime', px, py);
        if (minion) {
          minion.aggro = true;
          Particles.smokePuff(px, py, 3);
        }
      }
    }
    Audio.play('slime_bounce');
  }

  /**
   * ИИ Глурча: серия прыжков с красным телеграфом, волны, призывы.
   * @param {Object} boss Босс.
   * @param {number} dt Шаг.
   */
  function updateGlurch(boss, dt) {
    boss.animPhase += dt * 3;
    boss.flashTimer = Math.max(0, boss.flashTimer - dt);
    var enraged = boss.phase >= 2;
    boss.comboTarget = enraged ? 4 : 3;
    if (boss.state === 'intro') {
      boss.stateTimer -= dt;
      if (boss.stateTimer <= 0) {
        boss.state = 'aim';
        boss.stateTimer = 0.55;
        lockGlurchTarget(boss);
      }
      return;
    }
    if (boss.state === 'aim') {
      boss.stateTimer -= dt;
      if (boss.stateTimer <= 0) {
        boss.state = 'leap';
        boss.stateTimer = enraged ? 0.45 : 0.55;
        boss.leapFromX = boss.x;
        boss.leapFromY = boss.y;
        Audio.play('slime_bounce');
      }
      return;
    }
    if (boss.state === 'leap') {
      boss.stateTimer -= dt;
      var duration = enraged ? 0.45 : 0.55;
      var t = clamp(1 - boss.stateTimer / duration, 0, 1);
      boss.x = lerp(boss.leapFromX, boss.targetX, t);
      boss.y = lerp(boss.leapFromY, boss.targetY, t);
      boss.z = Math.sin(t * Math.PI) * 34;
      if (boss.stateTimer <= 0) {
        boss.z = 0;
        glurchLanding(boss, enraged);
        boss.comboIndex += 1;
        if (boss.comboIndex >= boss.comboTarget) {
          boss.comboIndex = 0;
          boss.state = 'rest';
          boss.stateTimer = enraged ? 1.0 : 1.5;
        } else {
          boss.state = 'aim';
          boss.stateTimer = enraged ? 0.4 : 0.55;
          lockGlurchTarget(boss);
        }
      }
      return;
    }
    if (boss.state === 'rest') {
      boss.stateTimer -= dt;
      if (distance(boss.x, boss.y, Player.x, Player.y) < 20) {
        if (!boss.restHitTimer || boss.restHitTimer <= 0) {
          Player.takeDamage(8, boss.x, boss.y);
          boss.restHitTimer = 1.2;
        }
      }
      boss.restHitTimer = Math.max(0, (boss.restHitTimer || 0) - dt);
      if (boss.stateTimer <= 0) {
        boss.state = 'aim';
        boss.stateTimer = 0.55;
        lockGlurchTarget(boss);
      }
    }
  }

  /**
   * Фиксирует цель прыжка с упреждением движения игрока.
   * @param {Object} boss Босс.
   */
  function lockGlurchTarget(boss) {
    var lead = 14;
    var tx = Player.x + Math.cos(Player.aimAngle) * 0 + (Math.random() - 0.5) * lead;
    var ty = Player.y + (Math.random() - 0.5) * lead;
    var dir = directionTo(boss.x, boss.y, tx, ty);
    var dist = Math.min(distance(boss.x, boss.y, tx, ty), 6 * TILE);
    var targetX = boss.x + dir.x * dist;
    var targetY = boss.y + dir.y * dist;
    if (!isFreeForGround(targetX, targetY)) {
      targetX = boss.x + dir.x * dist * 0.5;
      targetY = boss.y + dir.y * dist * 0.5;
    }
    boss.targetX = targetX;
    boss.targetY = targetY;
  }

  /**
   * Приземление Глурча: ударная волна, тряска, призывы, залпы ярости.
   * @param {Object} boss Босс.
   * @param {boolean} enraged Фаза ярости.
   */
  function glurchLanding(boss, enraged) {
    Particles.shockwave(boss.x, boss.y, 2.6 * TILE, [120, 230, 120]);
    Particles.addScreenShake(8, 0.3);
    Audio.playAt('explosion', Math.floor(boss.x / TILE), Math.floor(boss.y / TILE));
    if (distance(boss.x, boss.y, Player.x, Player.y) <= 2.6 * TILE) {
      Player.takeDamage(18, boss.x, boss.y);
      knockbackPlayer(boss.x, boss.y, 240);
    }
    leaveSlimeTrail({ x: boss.x, y: boss.y });
    if (boss.phase >= 1 && boss.comboIndex === 2) {
      summonSlimeMinions(boss, enraged ? 3 : 2);
    }
    if (enraged) {
      for (var i = 0; i < 8; i++) {
        var angle = (Math.PI * 2 * i) / 8;
        Entities.spawnProjectile({
          kind: 'enemy_bolt', owner: 'enemy',
          x: boss.x, y: boss.y - 8,
          vx: Math.cos(angle) * 85, vy: Math.sin(angle) * 85,
          damage: 8, life: 2.2, radius: 3,
          color: [120, 230, 120], light: 0.5,
        });
      }
    }
  }

  /**
   * Рендер Глурча: гигантский слизень с короной и телеграфом.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} boss Босс.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderGlurch(ctx, boss, camX, camY) {
    if (boss.state === 'aim' || boss.state === 'leap') {
      var tpx = boss.targetX - camX;
      var tpy = boss.targetY - camY;
      var pulse = 0.25 + 0.25 * Math.abs(Math.sin(Time.gameTime * 8));
      ctx.fillStyle = 'rgba(255,60,60,' + (pulse * 0.4).toFixed(3) + ')';
      ctx.beginPath();
      ctx.ellipse(tpx, tpy, 2.6 * TILE, 1.6 * TILE, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,80,80,' + pulse.toFixed(3) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(tpx, tpy, 2.6 * TILE, 1.6 * TILE, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    var px = Math.round(boss.x - camX);
    var py = Math.round(boss.y - camY);
    drawEntityShadow(ctx, px, py, boss.z, 16);
    var squash = boss.state === 'rest' ? 0.85 : (boss.state === 'aim' ? 0.75 : 1);
    var w = 34 * (2 - squash);
    var h = 28 * squash;
    ctx.drawImage(GFX.getSprite('slime'), px - w / 2, py - h - boss.z, w, h);
    ctx.drawImage(GFX.getSprite('slime_crown'), px - 10, py - h - boss.z - 8, 20, 20);
    if (boss.flashTimer > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(255,255,255,' + (boss.flashTimer / HIT_FLASH_SECONDS * 0.6).toFixed(3) + ')';
      ctx.fillRect(px - w / 2, py - h - boss.z, w, h);
      ctx.restore();
    }
    if (boss.state === 'rest') {
      ctx.font = '8px "Courier New", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffe066';
      ctx.fillText('уязвим!', px, py - h - boss.z - 14);
    }
  }

  /* ====================================================================== */
  /* БОСС 2: ПОЖИРАТЕЛЬ, ЧЕРВЬ ГЛУБИН (15 СЕГМЕНТОВ, r=70)                   */
  /* ====================================================================== */

  /**
   * Фабрика Пожирателя: голова на кольце r=70 ближе к игроку.
   * @returns {Object} Босс.
   */
  function createDevourer() {
    var centerPx = World.SIZE / 2 * TILE;
    var playerAngle = Math.atan2(Player.y - centerPx, Player.x - centerPx);
    var radiusPx = DEVOURER_RADIUS_TILES * TILE;
    var headX = centerPx + Math.cos(playerAngle) * radiusPx;
    var headY = centerPx + Math.sin(playerAngle) * radiusPx;
    var segments = [];
    for (var i = 0; i < DEVOURER_SEGMENTS; i++) {
      var segAngle = playerAngle - (i + 1) * (DEVOURER_SEGMENT_SPACING / radiusPx);
      segments.push({
        x: centerPx + Math.cos(segAngle) * radiusPx,
        y: centerPx + Math.sin(segAngle) * radiusPx,
        angle: segAngle + Math.PI / 2,
        hitTimer: 0,
      });
    }
    return {
      id: 'devourer',
      x: headX, y: headY, z: 0,
      hp: BOSS_DEFS.devourer.hp, maxHp: BOSS_DEFS.devourer.hp,
      phase: 0, state: 'patrol', stateTimer: 0,
      pathAngle: playerAngle,
      segments: segments,
      chargeDirX: 0, chargeDirY: 0,
      chargeCooldown: 5,
      chainedCharge: false,
      facing: 1, animPhase: 0, flashTimer: 0,
      hitRadius: 12,
      orbs: [],
    };
  }

  /**
   * Прорубает слабый блок на пути червя (не обсидиан/валуны/Ядро).
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function devourerCarve(px, py) {
    var tx = Math.floor(px / TILE);
    var ty = Math.floor(py / TILE);
    var def = World.getTileDef(tx, ty);
    if (def.breakable && def.solid && !def.blastProof) {
      var oldId = World.getTile(tx, ty);
      World.setTile(tx, ty, 'stone_floor');
      Particles.burstTileDebrisAtTile(tx, ty, oldId);
      Audio.playAt('dig_stone', tx, ty);
    }
  }

  /**
   * ИИ Пожирателя: патруль по кольцу, тараны, цепные тараны в фазе 3.
   * @param {Object} boss Босс.
   * @param {number} dt Шаг.
   */
  function updateDevourer(boss, dt) {
    boss.animPhase += dt * 6;
    boss.flashTimer = Math.max(0, boss.flashTimer - dt);
    boss.chargeCooldown -= dt;
    var centerPx = World.SIZE / 2 * TILE;
    var radiusPx = DEVOURER_RADIUS_TILES * TILE;
    var speedMult = boss.phase >= 1 ? 1.3 : 1;
    if (boss.state === 'patrol') {
      boss.pathAngle += (0.22 * speedMult) * dt;
      boss.x = centerPx + Math.cos(boss.pathAngle) * radiusPx;
      boss.y = centerPx + Math.sin(boss.pathAngle) * radiusPx;
      devourerCarve(boss.x, boss.y);
      var playerDistToRing = Math.abs(distance(Player.x, Player.y, centerPx, centerPx) - radiusPx);
      if (boss.chargeCooldown <= 0 && playerDistToRing < 12 * TILE) {
        boss.state = 'telegraph';
        boss.stateTimer = 0.6;
        var dir = directionTo(boss.x, boss.y, Player.x, Player.y);
        boss.chargeDirX = dir.x;
        boss.chargeDirY = dir.y;
        Audio.play('boss_roar');
      }
    } else if (boss.state === 'telegraph') {
      boss.stateTimer -= dt;
      if (boss.stateTimer <= 0) {
        boss.state = 'charge';
        boss.stateTimer = 1.1;
        Audio.play('bomb_whistle');
      }
    } else if (boss.state === 'charge') {
      boss.stateTimer -= dt;
      var chargeSpeed = 225 * speedMult;
      boss.x += boss.chargeDirX * chargeSpeed * dt;
      boss.y += boss.chargeDirY * chargeSpeed * dt;
      devourerCarve(boss.x, boss.y);
      devourerCarve(boss.x + boss.chargeDirX * 8, boss.y + boss.chargeDirY * 8);
      if (distance(boss.x, boss.y, Player.x, Player.y) < 16) {
        Player.takeDamage(22, boss.x, boss.y);
        knockbackPlayer(boss.x, boss.y, 300);
        boss.state = 'recover';
        boss.stateTimer = 0.8;
      }
      if (boss.stateTimer <= 0) {
        boss.state = 'recover';
        boss.stateTimer = 0.8;
        if (boss.phase >= 1) {
          spawnEnemy('hive_larva', boss.x + 14, boss.y);
          spawnEnemy('hive_larva', boss.x - 14, boss.y);
        }
      }
    } else if (boss.state === 'recover') {
      boss.stateTimer -= dt;
      if (boss.stateTimer <= 0) {
        if (boss.phase >= 2 && !boss.chainedCharge) {
          boss.chainedCharge = true;
          boss.state = 'telegraph';
          boss.stateTimer = 0.4;
          var chainDir = directionTo(boss.x, boss.y, Player.x, Player.y);
          boss.chargeDirX = chainDir.x;
          boss.chargeDirY = chainDir.y;
        } else {
          boss.chainedCharge = false;
          boss.state = 'return';
        }
      }
    } else if (boss.state === 'return') {
      var targetAngle = Math.atan2(boss.y - centerPx, boss.x - centerPx);
      var ringX = centerPx + Math.cos(targetAngle) * radiusPx;
      var ringY = centerPx + Math.sin(targetAngle) * radiusPx;
      var back = directionTo(boss.x, boss.y, ringX, ringY);
      boss.x += back.x * 150 * dt;
      boss.y += back.y * 150 * dt;
      devourerCarve(boss.x, boss.y);
      if (distance(boss.x, boss.y, ringX, ringY) < 12) {
        boss.pathAngle = targetAngle;
        boss.state = 'patrol';
        boss.chargeCooldown = boss.phase >= 1 ? 4 : 6;
      }
    }
    updateDevourerSegments(boss, dt);
    devourerSegmentContact(boss, dt);
  }

  /**
   * Сегменты следуют за головой с дистанционным ограничением.
   * @param {Object} boss Босс.
   * @param {number} dt Шаг.
   */
  function updateDevourerSegments(boss, dt) {
    var prevX = boss.x;
    var prevY = boss.y;
    for (var i = 0; i < boss.segments.length; i++) {
      var segment = boss.segments[i];
      var dir = directionTo(segment.x, segment.y, prevX, prevY);
      var dist = distance(segment.x, segment.y, prevX, prevY);
      if (dist > DEVOURER_SEGMENT_SPACING) {
        var pull = dist - DEVOURER_SEGMENT_SPACING;
        segment.x += dir.x * pull;
        segment.y += dir.y * pull;
      }
      segment.angle = Math.atan2(prevY - segment.y, prevX - segment.x);
      segment.hitTimer = Math.max(0, segment.hitTimer - dt);
      prevX = segment.x;
      prevY = segment.y;
    }
  }

  /**
   * Контактный урон сегментов (только фаза 3) и головы.
   * @param {Object} boss Босс.
   * @param {number} dt Шаг.
   */
  function devourerSegmentContact(boss, dt) {
    if (boss.phase < 2) {
      return;
    }
    for (var i = 0; i < boss.segments.length; i++) {
      var segment = boss.segments[i];
      if (segment.hitTimer > 0) {
        continue;
      }
      if (distance(segment.x, segment.y, Player.x, Player.y) < 12) {
        segment.hitTimer = 0.9;
        Player.takeDamage(8, segment.x, segment.y);
      }
    }
  }

  /**
   * Рендер Пожирателя: сегменты-хитин, голова с мандибулами, телеграф.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} boss Босс.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderDevourer(ctx, boss, camX, camY) {
    if (boss.state === 'telegraph') {
      var pulse = 0.3 + 0.3 * Math.abs(Math.sin(Time.gameTime * 12));
      ctx.strokeStyle = 'rgba(255,80,60,' + pulse.toFixed(3) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(boss.x - camX, boss.y - camY);
      ctx.lineTo(boss.x + boss.chargeDirX * 160 - camX, boss.y + boss.chargeDirY * 160 - camY);
      ctx.stroke();
    }
    for (var i = boss.segments.length - 1; i >= 0; i--) {
      var segment = boss.segments[i];
      var sx = Math.round(segment.x - camX);
      var sy = Math.round(segment.y - camY);
      if (sx < -30 || sx > Camera.viewW + 30 || sy < -30 || sy > Camera.viewH + 30) {
        continue;
      }
      var size = 13 - i * 0.45;
      var wobble = Math.sin(boss.animPhase + i * 0.7) * 1.2;
      ctx.fillStyle = i % 2 === 0 ? '#5a3a6a' : '#3a2a4a';
      ctx.beginPath();
      ctx.arc(sx, sy + wobble, size, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#7a5a8a';
      ctx.fillRect(sx - 2, sy + wobble - size + 2, 4, 3);
      if (boss.phase >= 2) {
        ctx.fillStyle = 'rgba(224,79,255,0.5)';
        ctx.fillRect(sx - 1, sy + wobble - 1, 2, 2);
      }
    }
    var hx = Math.round(boss.x - camX);
    var hy = Math.round(boss.y - camY);
    var headAngle = boss.segments.length > 0
      ? Math.atan2(boss.y - boss.segments[0].y, boss.x - boss.segments[0].x)
      : 0;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(headAngle);
    ctx.fillStyle = '#5a3a6a';
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3a2a4a';
    var mandible = Math.sin(boss.animPhase * 2) * 3;
    ctx.fillRect(8, -8 - mandible, 10, 4);
    ctx.fillRect(8, 4 + mandible, 10, 4);
    ctx.fillStyle = '#ff6a7a';
    ctx.fillRect(4, -6, 3, 3);
    ctx.fillRect(4, 3, 3, 3);
    ctx.restore();
    if (boss.flashTimer > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(255,255,255,' + (boss.flashTimer / HIT_FLASH_SECONDS * 0.5).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(hx, hy, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /* ====================================================================== */
  /* БОСС 3: МАЛУГАЗ, ЖРЕЦ ЗАБЫТЫХ РУИН                                      */
  /* ====================================================================== */

  /**
   * Фабрика Малугаза.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @returns {Object} Босс.
   */
  function createMalugaz(px, py) {
    return {
      id: 'malugaz',
      x: px, y: py, z: 6,
      hp: BOSS_DEFS.malugaz.hp, maxHp: BOSS_DEFS.malugaz.hp,
      phase: 0, state: 'idle', stateTimer: 1.2,
      anchorX: px, anchorY: py,
      teleportTimer: 3.5,
      runeTimer: 4,
      volleyTimer: 2,
      orbAngle: 0,
      orbs: [],
      facing: 1, animPhase: 0, flashTimer: 0,
      hitRadius: 11,
    };
  }

  /**
   * Создаёт орбитальные огненные сферы.
   * @param {Object} boss Босс.
   * @param {number} count Количество.
   */
  function createMalugazOrbs(boss, count) {
    boss.orbs.length = 0;
    for (var i = 0; i < count; i++) {
      boss.orbs.push({
        angle: (Math.PI * 2 * i) / count,
        hitTimer: 0,
      });
    }
    Audio.play('lava_bubble');
  }

  /**
   * Телепорт Малугаза по храму (в радиусе якоря).
   * @param {Object} boss Босс.
   */
  function malugazTeleport(boss) {
    for (var attempt = 0; attempt < 24; attempt++) {
      var angle = Math.random() * Math.PI * 2;
      var dist = (2 + Math.random() * 5) * TILE;
      var px = boss.anchorX + Math.cos(angle) * dist;
      var py = boss.anchorY + Math.sin(angle) * dist;
      if (isFreeForGround(px, py)) {
        var fromTx = Math.floor(boss.x / TILE);
        var fromTy = Math.floor(boss.y / TILE);
        Particles.ancientRuneAtTile(fromTx, fromTy);
        Particles.smokePuff(boss.x, boss.y - 8, 5);
        boss.x = px;
        boss.y = py;
        Particles.ancientRuneAtTile(Math.floor(px / TILE), Math.floor(py / TILE));
        Particles.shockwave(px, py, 26, [255, 190, 80]);
        Audio.playAt('crystal_chime', Math.floor(px / TILE), Math.floor(py / TILE));
        return;
      }
    }
  }

  /**
   * Веерный залп фаерболов.
   * @param {Object} boss Босс.
   */
  function malugazVolley(boss) {
    var count = boss.phase >= 2 ? 9 : (boss.phase >= 1 ? 7 : 5);
    var spread = 0.7;
    var baseDir = directionTo(boss.x, boss.y, Player.x, Player.y - 6);
    var baseAngle = Math.atan2(baseDir.y, baseDir.x);
    for (var i = 0; i < count; i++) {
      var t = count === 1 ? 0 : (i / (count - 1)) - 0.5;
      var angle = baseAngle + t * spread;
      Entities.spawnProjectile({
        kind: 'fireball', owner: 'enemy',
        x: boss.x, y: boss.y - 12,
        vx: Math.cos(angle) * 105, vy: Math.sin(angle) * 105,
        damage: 11, life: 3,
        homing: boss.phase >= 2 ? 0.5 : 0,
        radius: 4, color: [255, 160, 60], light: 0.9,
      });
    }
    Audio.playAt('bomb_whistle', Math.floor(boss.x / TILE), Math.floor(boss.y / TILE));
  }

  /**
   * Огненные руны под ногами игрока с телеграфом.
   * @param {Object} boss Босс.
   */
  function malugazRunes(boss) {
    var count = boss.phase >= 2 ? 5 : 3;
    for (var i = 0; i < count; i++) {
      var offsetX = i === 0 ? 0 : (Math.random() - 0.5) * 3 * TILE;
      var offsetY = i === 0 ? 0 : (Math.random() - 0.5) * 3 * TILE;
      spawnHazard({
        type: 'rune_fire',
        x: Player.x + offsetX,
        y: Player.y + offsetY,
        radius: 13, dps: 10, ttl: 2.5, telegraph: 0.8,
      });
      Particles.ancientRuneAtTile(
        Math.floor((Player.x + offsetX) / TILE),
        Math.floor((Player.y + offsetY) / TILE));
    }
    Audio.play('rune_hum');
  }

  /**
   * ИИ Малугаза: телепорты, веера, руны, орбитальные сферы.
   * @param {Object} boss Босс.
   * @param {number} dt Шаг.
   */
  function updateMalugaz(boss, dt) {
    boss.animPhase += dt * 2.5;
    boss.flashTimer = Math.max(0, boss.flashTimer - dt);
    boss.z = 6 + Math.sin(boss.animPhase) * 3;
    boss.facing = Player.x > boss.x ? 1 : -1;
    boss.teleportTimer -= dt;
    boss.volleyTimer -= dt;
    boss.runeTimer -= dt;
    var teleportInterval = boss.phase >= 1 ? 2.5 : 3.5;
    if (boss.teleportTimer <= 0) {
      boss.teleportTimer = teleportInterval;
      malugazTeleport(boss);
    }
    if (boss.volleyTimer <= 0) {
      boss.volleyTimer = boss.phase >= 2 ? 1.8 : 2.4;
      malugazVolley(boss);
    }
    if (boss.runeTimer <= 0) {
      boss.runeTimer = boss.phase >= 2 ? 4 : 5;
      malugazRunes(boss);
    }
    if (boss.orbs.length > 0) {
      var orbSpeed = boss.phase >= 2 ? 2.1 : 1.5;
      boss.orbAngle += orbSpeed * dt;
      var orbitRadius = 2.5 * TILE;
      for (var i = 0; i < boss.orbs.length; i++) {
        var orb = boss.orbs[i];
        orb.hitTimer = Math.max(0, orb.hitTimer - dt);
        var orbX = boss.x + Math.cos(boss.orbAngle + orb.angle) * orbitRadius;
        var orbY = boss.y + Math.sin(boss.orbAngle + orb.angle) * orbitRadius;
        if (orb.hitTimer <= 0 && distance(orbX, orbY, Player.x, Player.y - 6) < 11) {
          orb.hitTimer = 0.8;
          Player.takeDamage(12, orbX, orbY);
          knockbackPlayer(orbX, orbY, 160);
        }
        if (Math.random() < dt * 6) {
          Particles.spawn({
            kind: 'ember',
            x: orbX, y: orbY, z: 8,
            vx: (Math.random() - 0.5) * 12, vz: 10,
            life: 0.4, size: 1.3,
            r: 255, g: 170, b: 60, glow: true,
          });
        }
      }
      Lighting.addTemporaryLight('boss_main', boss.x / TILE, boss.y / TILE, 6,
        [1.0, 0.7, 0.3], 0.3, 6);
    } else {
      Lighting.addTemporaryLight('boss_main', boss.x / TILE, boss.y / TILE, 4.5,
        [1.0, 0.8, 0.4], 0.3, 4);
    }
    if (distance(boss.x, boss.y, Player.x, Player.y) > 20 * TILE) {
      despawnBoss('слишком далеко');
    }
  }

  /**
   * Рендер Малугаза: жрец в рясе с посохом и сферы.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} boss Босс.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderMalugaz(ctx, boss, camX, camY) {
    var px = Math.round(boss.x - camX);
    var py = Math.round(boss.y - camY - boss.z);
    drawEntityShadow(ctx, px, Math.round(boss.y - camY), boss.z, 10);
    ctx.fillStyle = '#1a2238';
    ctx.fillRect(px - 6, py - 14, 12, 14);
    ctx.fillStyle = '#2a3550';
    ctx.fillRect(px - 7, py - 4, 14, 4);
    ctx.fillStyle = '#c99a1e';
    ctx.fillRect(px - 6, py - 6, 12, 1);
    ctx.fillRect(px - 1, py - 14, 2, 14);
    ctx.fillStyle = '#e8e0d0';
    ctx.fillRect(px - 4, py - 20, 8, 7);
    ctx.fillStyle = '#0a0a12';
    ctx.fillRect(px - 3, py - 18, 2, 2);
    ctx.fillRect(px + 1, py - 18, 2, 2);
    ctx.fillStyle = '#ff8a2a';
    ctx.fillRect(px - 3, py - 18, 1, 1);
    ctx.fillRect(px + 2, py - 18, 1, 1);
    ctx.fillStyle = '#5a3a1a';
    ctx.fillRect(px + 7 * boss.facing, py - 22, 2, 20);
    var flame = Math.sin(Time.gameTime * 10) * 1.5;
    ctx.fillStyle = '#ffc04a';
    ctx.fillRect(px + 7 * boss.facing - 1, py - 26 + flame, 4, 4);
    ctx.fillStyle = '#ff8a2a';
    ctx.fillRect(px + 7 * boss.facing, py - 28 + flame, 2, 3);
    if (boss.flashTimer > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(255,255,255,' + (boss.flashTimer / HIT_FLASH_SECONDS * 0.6).toFixed(3) + ')';
      ctx.fillRect(px - 8, py - 22, 16, 24);
      ctx.restore();
    }
    if (boss.orbs.length > 0) {
      var orbitRadius = 2.5 * TILE;
      for (var i = 0; i < boss.orbs.length; i++) {
        var orb = boss.orbs[i];
        var orbX = boss.x + Math.cos(boss.orbAngle + orb.angle) * orbitRadius - camX;
        var orbY = boss.y + Math.sin(boss.orbAngle + orb.angle) * orbitRadius - camY - 8;
        ctx.fillStyle = '#ff8a2a';
        ctx.beginPath();
        ctx.arc(orbX, orbY, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffe066';
        ctx.beginPath();
        ctx.arc(orbX - 1, orbY - 1, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /* ====================================================================== */
  /* ОБЩИЙ ТИК И РЕНДЕР БОССА                                               */
  /* ====================================================================== */

  /**
   * Тик активного босса.
   * @param {number} dt Шаг.
   */
  function updateBoss(dt) {
    var boss = Entities.boss;
    if (!boss) {
      return;
    }
    if (boss.id === 'glurch') {
      updateGlurch(boss, dt);
      Lighting.addTemporaryLight('boss_main', boss.x / TILE, boss.y / TILE, 4,
        [0.5, 0.9, 0.5], 0.3, 3);
      if (distance(boss.x, boss.y, Player.x, Player.y) > 22 * TILE) {
        despawnBoss('слишком далеко');
      }
    } else if (boss.id === 'devourer') {
      updateDevourer(boss, dt);
      Lighting.addTemporaryLight('boss_main', boss.x / TILE, boss.y / TILE, 5,
        [0.8, 0.4, 0.9], 0.3, 5);
    } else if (boss.id === 'malugaz') {
      updateMalugaz(boss, dt);
    }
  }

  /**
   * Рендер активного босса.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderBoss(ctx, camX, camY) {
    var boss = Entities.boss;
    if (!boss) {
      return;
    }
    if (boss.id === 'glurch') {
      renderGlurch(ctx, boss, camX, camY);
    } else if (boss.id === 'devourer') {
      renderDevourer(ctx, boss, camX, camY);
    } else if (boss.id === 'malugaz') {
      renderMalugaz(ctx, boss, camX, camY);
    }
  }

  /**
   * Попадание снаряда игрока по боссу (все сегменты червя).
   * @param {Object} projectile Снаряд.
   * @returns {boolean} Поглощён ли снаряд.
   */
  function bossProjectileCheck(projectile) {
    var boss = Entities.boss;
    if (!boss) {
      return false;
    }
    if (boss.id === 'devourer') {
      if (distance(projectile.x, projectile.y - projectile.z, boss.x, boss.y) <
          projectile.radius + boss.hitRadius) {
        damageBoss(boss, projectile.damage, projectile.crit, boss.x, boss.y, 1);
        return projectile.kind !== 'boomerang';
      }
      for (var i = 0; i < boss.segments.length; i++) {
        var segment = boss.segments[i];
        if (distance(projectile.x, projectile.y - projectile.z, segment.x, segment.y) <
            projectile.radius + 11) {
          damageBoss(boss, projectile.damage, projectile.crit, segment.x, segment.y,
            DEVOURER_SEGMENT_DAMAGE_MULT);
          return projectile.kind !== 'boomerang';
        }
      }
      return false;
    }
    if (distance(projectile.x, projectile.y - projectile.z, boss.x, boss.y - boss.z - 8) <
        projectile.radius + boss.hitRadius) {
      damageBoss(boss, projectile.damage, projectile.crit, boss.x, boss.y - boss.z, 1);
      return projectile.kind !== 'boomerang';
    }
    return false;
  }

  /* ====================================================================== */
  /* БОЕВОЙ КОНТРАКТ С PLAYER.JS                                            */
  /* ====================================================================== */

  /**
   * Урон по дуге ближнего боя (вызывается Player.performMeleeSwing).
   * @param {number} originX Пиксель X игрока.
   * @param {number} originY Пиксель Y игрока.
   * @param {number} angle Угол замаха.
   * @param {number} rangePx Дальность, px.
   * @param {number} arcRadians Полуугол дуги.
   * @param {number} damage Урон.
   * @param {boolean} crit Крит.
   * @returns {number} Число поражённых целей.
   */
  Entities.damageInArc = function (originX, originY, angle, rangePx, arcRadians, damage, crit) {
    var hits = 0;
    for (var i = Entities.enemies.length - 1; i >= 0; i--) {
      var enemy = Entities.enemies[i];
      var dist = distance(originX, originY, enemy.x, enemy.y - enemy.z);
      if (dist > rangePx + enemy.hitRadius) {
        continue;
      }
      var toEnemy = Math.atan2(enemy.y - enemy.z - originY, enemy.x - originX);
      if (Math.abs(angleDifference(toEnemy, angle)) > arcRadians) {
        continue;
      }
      damageEnemy(enemy, damage, crit, true, originX, originY);
      hits += 1;
    }
    var boss = this.boss;
    if (boss) {
      var bossHit = false;
      var bossMult = 1;
      var hitX = boss.x;
      var hitY = boss.y;
      if (boss.id === 'devourer') {
        if (distance(originX, originY, boss.x, boss.y) <= rangePx + boss.hitRadius) {
          bossHit = true;
        } else {
          for (var s = 0; s < boss.segments.length; s++) {
            var segment = boss.segments[s];
            if (distance(originX, originY, segment.x, segment.y) <= rangePx + 11) {
              bossHit = true;
              bossMult = DEVOURER_SEGMENT_DAMAGE_MULT;
              hitX = segment.x;
              hitY = segment.y;
              break;
            }
          }
        }
      } else if (distance(originX, originY, boss.x, boss.y - boss.z) <= rangePx + boss.hitRadius) {
        bossHit = true;
      }
      if (bossHit) {
        var toBoss = Math.atan2(hitY - originY, hitX - originX);
        if (Math.abs(angleDifference(toBoss, angle)) <= arcRadians) {
          damageBoss(boss, damage, crit, hitX, hitY, bossMult);
          hits += 1;
        }
      }
    }
    return hits;
  };

  /**
   * Урон по линии (контракт: пробивающие атаки, копья).
   * @param {number} originX Начало X.
   * @param {number} originY Начало Y.
   * @param {number} angle Направление.
   * @param {number} lengthPx Длина.
   * @param {number} widthPx Полуширина.
   * @param {number} damage Урон.
   * @param {boolean} crit Крит.
   * @returns {number} Число поражённых целей.
   */
  Entities.damageInLine = function (originX, originY, angle, lengthPx, widthPx, damage, crit) {
    var dirX = Math.cos(angle);
    var dirY = Math.sin(angle);
    var hits = 0;
    for (var i = Entities.enemies.length - 1; i >= 0; i--) {
      var enemy = Entities.enemies[i];
      var relX = enemy.x - originX;
      var relY = (enemy.y - enemy.z) - originY;
      var along = relX * dirX + relY * dirY;
      if (along < 0 || along > lengthPx) {
        continue;
      }
      var perp = Math.abs(relX * -dirY + relY * dirX);
      if (perp > widthPx + enemy.hitRadius) {
        continue;
      }
      damageEnemy(enemy, damage, crit, true, originX, originY);
      hits += 1;
    }
    var boss = this.boss;
    if (boss) {
      var bRelX = boss.x - originX;
      var bRelY = boss.y - originY;
      var bAlong = bRelX * dirX + bRelY * dirY;
      var bPerp = Math.abs(bRelX * -dirY + bRelY * dirX);
      if (bAlong >= 0 && bAlong <= lengthPx && bPerp <= widthPx + boss.hitRadius) {
        damageBoss(boss, damage, crit, boss.x, boss.y, 1);
        hits += 1;
      }
    }
    return hits;
  };

  /* ====================================================================== */
  /* БЕСТИАРИЙ                                                              */
  /* ====================================================================== */

  /**
   * Бестиарий: 8 мобов + 3 босса, открытия и счётчики убийств.
   * @returns {Array} Записи для UI.
   */
  Entities.getBestiary = function () {
    var entries = [];
    var types = Object.keys(ENEMY_DEFS);
    for (var i = 0; i < types.length; i++) {
      var type = types[i];
      var def = ENEMY_DEFS[type];
      entries.push({
        id: type,
        name: def.name,
        desc: def.desc,
        ring: def.ringMin === def.ringMax ? ('Кольцо ' + def.ringMin) :
          ('Кольца ' + def.ringMin + '–' + def.ringMax),
        boss: false,
        discovered: !!this.discovered[type],
        kills: this.kills[type] || 0,
        hp: def.hp,
        damage: def.damage,
      });
    }
    var bossIds = Object.keys(BOSS_DEFS);
    for (var b = 0; b < bossIds.length; b++) {
      var bossId = bossIds[b];
      var bossDef = BOSS_DEFS[bossId];
      entries.push({
        id: bossId,
        name: bossDef.name,
        desc: bossDef.intro,
        ring: 'Босс',
        boss: true,
        discovered: !!this.discovered[bossId],
        kills: this.kills[bossId] || 0,
        hp: bossDef.hp,
        damage: 0,
      });
    }
    return entries;
  };

  /* ====================================================================== */
  /* СЕРИАЛИЗАЦИЯ                                                           */
  /* ====================================================================== */

  /**
   * Снимок подсистемы для сейва.
   * @returns {Object} Сериализуемое состояние.
   */
  Entities.serialize = function () {
    var enemies = [];
    for (var i = 0; i < this.enemies.length; i++) {
      var enemy = this.enemies[i];
      enemies.push({
        type: enemy.type, x: enemy.x, y: enemy.y, z: enemy.z,
        hp: enemy.hp, maxHp: enemy.maxHp, aggro: enemy.aggro,
        spawnX: enemy.spawnX, spawnY: enemy.spawnY,
        fuseTimer: enemy.fuseTimer, state: enemy.state,
      });
    }
    var projectiles = [];
    for (var p = 0; p < this.projectiles.length; p++) {
      var proj = this.projectiles[p];
      projectiles.push({
        kind: proj.kind, owner: proj.owner, x: proj.x, y: proj.y, z: proj.z,
        vx: proj.vx, vy: proj.vy, vz: proj.vz, gravity: proj.gravity,
        damage: proj.damage, life: proj.life, homing: proj.homing,
        radius: proj.radius, color: proj.color, light: proj.light,
      });
    }
    var bossSnapshot = null;
    if (this.boss) {
      bossSnapshot = {
        id: this.boss.id, x: this.boss.x, y: this.boss.y, z: this.boss.z,
        hp: this.boss.hp, maxHp: this.boss.maxHp, phase: this.boss.phase,
        state: this.boss.state, stateTimer: this.boss.stateTimer,
        comboIndex: this.boss.comboIndex || 0,
        targetX: this.boss.targetX || 0, targetY: this.boss.targetY || 0,
        pathAngle: this.boss.pathAngle || 0,
        chargeCooldown: this.boss.chargeCooldown || 5,
        anchorX: this.boss.anchorX || this.boss.x,
        anchorY: this.boss.anchorY || this.boss.y,
        teleportTimer: this.boss.teleportTimer || 3,
        runeTimer: this.boss.runeTimer || 4,
        volleyTimer: this.boss.volleyTimer || 2,
        orbAngle: this.boss.orbAngle || 0,
        orbCount: this.boss.orbs.length,
        segments: this.boss.segments ? this.boss.segments.map(function (segment) {
          return { x: segment.x, y: segment.y, angle: segment.angle };
        }) : null,
      };
    }
    return {
      version: 1,
      enemies: enemies,
      projectiles: projectiles,
      hazards: this.hazards,
      trophies: this.trophies,
      kills: this.kills,
      discovered: this.discovered,
      stats: this.stats,
      boss: bossSnapshot,
      gameWon: this.gameWon,
    };
  };

  /**
   * Восстановление подсистемы из снимка.
   * @param {Object} snapshot Снимок.
   * @returns {boolean} Успех.
   */
  Entities.deserialize = function (snapshot) {
    if (!snapshot || snapshot.version !== 1) {
      return false;
    }
    resetAll();
    var i;
    for (i = 0; i < snapshot.enemies.length; i++) {
      var saved = snapshot.enemies[i];
      if (!ENEMY_DEFS[saved.type]) {
        continue;
      }
      var enemy = spawnEnemy(saved.type, saved.x, saved.y);
      if (enemy) {
        enemy.hp = saved.hp;
        enemy.maxHp = saved.maxHp;
        enemy.aggro = saved.aggro;
        enemy.spawnX = saved.spawnX;
        enemy.spawnY = saved.spawnY;
        enemy.z = saved.z || 0;
        enemy.fuseTimer = saved.fuseTimer || 0;
        enemy.state = saved.state === 'leap' || saved.state === 'lunge' ? 'idle' : saved.state;
      }
    }
    for (i = 0; i < snapshot.projectiles.length; i++) {
      this.spawnProjectile(snapshot.projectiles[i]);
    }
    for (i = 0; i < snapshot.hazards.length; i++) {
      spawnHazard(snapshot.hazards[i]);
    }
    this.trophies = snapshot.trophies || [];
    this.kills = snapshot.kills || {};
    this.discovered = snapshot.discovered || {};
    this.stats = snapshot.stats || this.stats;
    this.gameWon = !!snapshot.gameWon;
    if (snapshot.boss) {
      restoreBoss(snapshot.boss);
    }
    return true;
  };

  /**
   * Восстанавливает босса из снимка.
   * @param {Object} saved Снимок босса.
   */
  function restoreBoss(saved) {
    var boss = null;
    if (saved.id === 'glurch') {
      boss = createGlurch(saved.x, saved.y);
      boss.comboIndex = saved.comboIndex;
      boss.targetX = saved.targetX;
      boss.targetY = saved.targetY;
      boss.state = 'aim';
      boss.stateTimer = 0.6;
      lockGlurchTarget(boss);
    } else if (saved.id === 'devourer') {
      boss = createDevourer();
      boss.x = saved.x;
      boss.y = saved.y;
      boss.pathAngle = saved.pathAngle;
      boss.chargeCooldown = saved.chargeCooldown;
      boss.state = 'patrol';
      if (saved.segments) {
        for (var s = 0; s < Math.min(saved.segments.length, boss.segments.length); s++) {
          boss.segments[s].x = saved.segments[s].x;
          boss.segments[s].y = saved.segments[s].y;
          boss.segments[s].angle = saved.segments[s].angle;
        }
      }
    } else if (saved.id === 'malugaz') {
      boss = createMalugaz(saved.x, saved.y);
      boss.anchorX = saved.anchorX;
      boss.anchorY = saved.anchorY;
      boss.teleportTimer = saved.teleportTimer;
      boss.runeTimer = saved.runeTimer;
      boss.volleyTimer = saved.volleyTimer;
      boss.orbAngle = saved.orbAngle;
      if (saved.orbCount > 0) {
        createMalugazOrbs(boss, saved.orbCount);
      }
    }
    if (!boss) {
      return;
    }
    boss.hp = saved.hp;
    boss.maxHp = saved.maxHp;
    boss.phase = saved.phase;
    Entities.boss = boss;
    Entities.discovered[saved.id] = true;
    Audio.setCombat(true);
    Events.emit('bossSpawned', { id: saved.id, name: BOSS_DEFS[saved.id].name, restored: true });
  }

  /* ====================================================================== */
  /* ГЛАВНЫЙ ТИК И РЕНДЕР                                                   */
  /* ====================================================================== */

  /**
   * Кадровое обновление подсистемы (dt из CK.Time — пауза соблюдается).
   * @param {number} rawDt Реальный dt кадра.
   */
  Entities.update = function (rawDt) {
    var dt = Time.lastScaledDt;
    if (dt <= 0 || !World.ready || !Player.ready) {
      return;
    }
    updateSpawnDirector(dt);
    updateEnemies(dt);
    updateBoss(dt);
    updateProjectiles(dt);
    updateHazards(dt);
    updateSlimeTrails(dt);
    updatePlayerKnockback(dt);
    updateTrophyPickup();
  };

  /**
   * Рендер подсистемы: зоны, враги, босс, снаряды.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X (с тряской).
   * @param {number} camY Камера Y.
   */
  Entities.render = function (ctx, camX, camY) {
    renderHazards(ctx, camX, camY);
    renderEnemies(ctx, camX, camY);
    renderBoss(ctx, camX, camY);
    renderProjectiles(ctx, camX, camY);
  };

  /* ====================================================================== */
  /* СВЯЗЫВАНИЕ СОБЫТИЙ МИРА И ИГРОКА                                        */
  /* ====================================================================== */

  Events.on('worldReady', function onWorldReadyEntities() {
    resetAll();
  });

  Events.on('worldLoaded', function onWorldLoadedEntities() {
    resetAll();
  });

  Events.on('bossSummonRequest', function onBossSummonRequest(payload) {
    Entities.summonBoss(payload.boss, payload.x, payload.y);
  });

  Events.on('playerAttack', function onPlayerAttackVfx(payload) {
    for (var i = 0; i < 3; i++) {
      var spread = (Math.random() - 0.5) * 0.8;
      var angle = payload.angle + spread;
      Particles.spawn({
        kind: 'spark',
        x: payload.x + Math.cos(angle) * 6,
        y: payload.y + Math.sin(angle) * 6,
        z: 5,
        vx: Math.cos(angle) * 60,
        vy: Math.sin(angle) * 60,
        vz: 20, gravity: 200,
        life: 0.15, size: 1,
        r: 220, g: 225, b: 235, glow: true,
      });
    }
  });

  Events.on('explosion', function onExplosionDamageEntities(payload) {
    var blastX = payload.x * TILE + 8;
    var blastY = payload.y * TILE + 8;
    var blastRadiusPx = (payload.radius + 0.5) * TILE;
    for (var i = Entities.enemies.length - 1; i >= 0; i--) {
      var enemy = Entities.enemies[i];
      var dist = distance(blastX, blastY, enemy.x, enemy.y);
      if (dist <= blastRadiusPx) {
        var damage = Math.round(40 * (1 - dist / blastRadiusPx)) + 5;
        damageEnemy(enemy, damage, false, false, blastX, blastY);
      }
    }
    if (Entities.boss) {
      var boss = Entities.boss;
      var bossDist = distance(blastX, blastY, boss.x, boss.y);
      if (bossDist <= blastRadiusPx + boss.hitRadius) {
        damageBoss(boss, 25, false, boss.x, boss.y, 1);
      }
    }
  });

  Events.on('playerDied', function onPlayerDiedEntities() {
    despawnBoss('герой пал');
    for (var i = Entities.enemies.length - 1; i >= 0; i--) {
      var enemy = Entities.enemies[i];
      if (distance(enemy.x, enemy.y, Player.x, Player.y) < 10 * TILE) {
        Lighting.removeTemporaryLight('ent_' + enemy.serial);
        Entities.enemies.splice(i, 1);
      }
    }
    Entities.projectiles.length = 0;
    Entities.hazards.length = 0;
    Entities.playerKnockback.time = 0;
  });

  Events.on('gameWon', function onGameWonEntities() {
    Entities.gameWon = true;
    despawnBoss('мир спасён');
    for (var i = Entities.enemies.length - 1; i >= 0; i--) {
      Particles.smokePuff(Entities.enemies[i].x, Entities.enemies[i].y - 6, 3);
      Lighting.removeTemporaryLight('ent_' + Entities.enemies[i].serial);
    }
    Entities.enemies.length = 0;
    Entities.projectiles.length = 0;
    Entities.hazards.length = 0;
  });

  Events.on('enderTeleport', function onPlayerPearlTeleport(payload) {
    for (var i = 0; i < Entities.enemies.length; i++) {
      var enemy = Entities.enemies[i];
      if (enemy.type === 'enderman_wisp' &&
          distance(enemy.x, enemy.y, payload.toX * TILE, payload.toY * TILE) < 6 * TILE) {
        enemy.aggro = true;
      }
    }
  });
})();