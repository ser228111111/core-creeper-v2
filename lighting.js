/**
 * @file lighting.js
 * @description CORE CREEPER — шаг 2. Четыре подсистемы в одном файле:
 *
 *   1. CK.Lighting      — двухслойный свет: персистентный туман войны
 *                         (CK.World.explored) + динамическое цветное освещение
 *                         с интерполяцией, затуханием через opaque-стены,
 *                         rim-подсветкой граней и биоамной цветокоррекцией.
 *   2. CK.Particles     — пул на 2000 частиц с псевдо-3D отскоком, текстом
 *                         урона/критов/опыта/лута, тряской и hitStop.
 *   3. CK.WeatherEffects— эмбиент биомов: пылинки, споры, угольки, пепел,
 *                         круги на воде, капли, светлячки, дым печей.
 *   4. CK.Audio         — процедурный Web Audio синтезатор: 48 SFX,
 *                         MusicSequencer с кроссфейдом по биомам, mute.
 *
 * ПОРЯДОК ВЫЗОВОВ В КАДРЕ (main.js, шаг 5):
 *   CK.Particles.update(rawDt);            // единственный драйвер CK.Time!
 *   CK.Lighting.update(rawDt, camX, camY, viewW, viewH, playerInfo);
 *   CK.WeatherEffects.update(rawDt, camX, camY, viewW, viewH);
 *   CK.Audio.update(rawDt);
 *   CK.World.render(ctx, camX + shakeX, camY + shakeY, ...);
 *   CK.Particles.render(ctx, camX + shakeX, camY + shakeY, ...);
 *   CK.Lighting.render(ctx, camX + shakeX, camY + shakeY, ...);
 *
 * Координаты: Particles/камера — ПИКСЕЛИ мира; Lighting/аудио-слушатель —
 * ТАЙЛЫ (дробные). Хелперы *AtTile конвертируют сами.
 * Зависимости: data.js, world.js (шаг 1). Никаких import/export/fetch.
 */
window.CK = window.CK || {};

(function defineLightingModule() {
  'use strict';

  var DATA = window.CK.DATA;
  var World = window.CK.World;
  var Events = window.CK.Events;

  /* ====================================================================== */
  /* ОБЩИЕ УТИЛИТЫ МОДУЛЯ                                                    */
  /* ====================================================================== */

  /** @const {number} Пикселей на тайл (дублируем, чтобы не зависеть от порядка). */
  var TILE_PIXELS = 16;

  /** @const {number} Максимальный rawDt одного кадра (защита от скачков). */
  var MAX_RAW_DT = 0.1;

  /** @const {number} Минимум для экспоненциальных аудио-рампов. */
  var AUDIO_EPSILON = 0.0001;

  /**
   * Ограничение значения диапазоном.
   * @param {number} value Значение.
   * @param {number} min Нижняя граница.
   * @param {number} max Верхняя граница.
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
   * @param {number} t Доля [0,1].
   * @returns {number} Интерполированное значение.
   */
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  /**
   * Плавная интерполяция smoothstep для мягких затуханий.
   * @param {number} t Доля [0,1].
   * @returns {number} Сглаженная доля.
   */
  function smoothstep(t) {
    var x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
  }

  /**
   * Детерминированный PRNG mulberry32 (локальная копия, независимо от world).
   * @param {number} seed Целочисленный сид.
   * @returns {function(): number} Генератор [0,1).
   */
  function mulberry32(seed) {
    var state = seed >>> 0;
    return function next() {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Хэш строки (FNV-подобный) для сидов музыкальных дорожек.
   * @param {string} text Строка.
   * @returns {number} Беззнаковый хэш.
   */
  function hashString(text) {
    var h = 0x811C9DC5;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /**
   * Хэш координат для стабильных фаз мерцания источников.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {number} salt Соль.
   * @returns {number} Беззнаковый хэш.
   */
  function hash2i(x, y, salt) {
    var h = (x * 0x27D4EB2F) ^ (y * 0x9E3779B9) ^ (salt * 0x85EBCA6B);
    h = Math.imul(h ^ (h >>> 16), 0xC2B2AE35);
    h = Math.imul(h ^ (h >>> 13), 0x27D4EB2F);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /**
   * HEX-строка '#RRGGBB' -> массив [r,g,b] в долях 0..1.
   * @param {string} hex Цвет.
   * @returns {number[]} Компоненты.
   */
  function hexToRgb01(hex) {
    var value = parseInt(hex.slice(1), 16);
    return [
      ((value >> 16) & 255) / 255,
      ((value >> 8) & 255) / 255,
      (value & 255) / 255,
    ];
  }

  /**
   * Создаёт offscreen-canvas.
   * @param {number} width Ширина.
   * @param {number} height Высота.
   * @returns {HTMLCanvasElement} Холст.
   */
  function makeCanvas(width, height) {
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width));
    canvas.height = Math.max(1, Math.floor(height));
    return canvas;
  }

  /**
   * Перевод тайловых координат в пиксельный центр тайла.
   * @param {number} tileX Тайл X.
   * @param {number} tileY Тайл Y.
   * @returns {{x:number,y:number}} Пиксельный центр.
   */
  function tileCenterPx(tileX, tileY) {
    return {
      x: tileX * TILE_PIXELS + TILE_PIXELS / 2,
      y: tileY * TILE_PIXELS + TILE_PIXELS / 2,
    };
  }

  /* ====================================================================== */
  /* CK.TIME — ОБЩИЙ СЕРВИС ВРЕМЕНИ: ПАУЗА / АВТОПАУЗА / HITSTOP             */
  /* ====================================================================== */

  /**
   * Единые игровые часы. CK.Particles.update — единственный драйвер
   * CK.Time.update(rawDt); остальные подсистемы читают lastScaledDt.
   * @namespace
   */
  var Time = {
    /** @type {boolean} Ручная пауза (меню). */
    paused: false,
    /** @type {boolean} Автопауза при скрытии вкладки. */
    autoPauseEnabled: true,
    /** @type {boolean} Внутренний флаг: пауза была включена автоматически. */
    autoPausedNow: false,
    /** @type {number} Внешний масштаб времени (слоумо от баффов). */
    timeScale: 1,
    /** @type {number} Остаток микро-замедления hitStop, секунд. */
    hitStopTimer: 0,
    /** @type {number} Масштаб времени внутри hitStop. */
    hitStopScale: 0.06,
    /** @type {number} Игровое (масштабированное) время, секунд. */
    gameTime: 0,
    /** @type {number} Реальное время работы, секунд. */
    unscaledTime: 0,
    /** @type {number} Масштабированный dt последнего кадра. */
    lastScaledDt: 0,
    /** @type {number} Реальный dt последнего кадра. */
    lastRealDt: 0,
  };
  window.CK.Time = Time;

  /**
   * Продвигает часы на один кадр. Вызывается ТОЛЬКО из Particles.update.
   * @param {number} rawDt Реальный dt кадра в секундах.
   */
  Time.update = function (rawDt) {
    var dt = rawDt;
    if (!isFinite(dt) || dt < 0) {
      dt = 0;
    }
    if (dt > MAX_RAW_DT) {
      dt = MAX_RAW_DT;
    }
    this.lastRealDt = dt;
    this.unscaledTime += dt;
    var scale = clamp(this.timeScale, 0, 4);
    if (this.hitStopTimer > 0) {
      this.hitStopTimer -= dt;
      scale *= this.hitStopScale;
    }
    if (this.paused) {
      scale = 0;
    }
    this.lastScaledDt = dt * scale;
    this.gameTime += this.lastScaledDt;
  };

  /**
   * Замораживает ли время (ручная или автопауза).
   * @returns {boolean} true, если игра на паузе.
   */
  Time.isFrozen = function () {
    return this.paused;
  };

  /**
   * Запрос микро-замедления (hit-stop) при мощных попаданиях.
   * @param {number} seconds Длительность замедления.
   */
  Time.hitStop = function (seconds) {
    if (!isFinite(seconds) || seconds <= 0) {
      return;
    }
    this.hitStopTimer = Math.max(this.hitStopTimer, Math.min(seconds, 0.25));
  };

  /**
   * Ручная установка паузы с событием для UI/аудио.
   * @param {boolean} value Пауза.
   */
  Time.setPaused = function (value) {
    var next = !!value;
    if (this.paused === next) {
      return;
    }
    this.paused = next;
    this.autoPausedNow = false;
    Events.emit('pauseChanged', { paused: next, auto: false });
  };

  document.addEventListener('visibilitychange', function onVisibility() {
    if (!Time.autoPauseEnabled) {
      return;
    }
    if (document.hidden) {
      if (!Time.paused) {
        Time.paused = true;
        Time.autoPausedNow = true;
        Events.emit('pauseChanged', { paused: true, auto: true });
      }
    } else if (Time.autoPausedNow) {
      Time.paused = false;
      Time.autoPausedNow = false;
      Events.emit('pauseChanged', { paused: false, auto: true });
    }
  });

  /* ====================================================================== */
  /* CK.LIGHTING — ТУМАН ВОЙНЫ + ЦВЕТНОЕ ОСВЕЩЕНИЕ + RIM                     */
  /* ====================================================================== */

  /** @const {number} Отступ световой сетки за край камеры, в тайлах. */
  var LIGHT_GRID_PADDING = 3;

  /** @const {number} Интервал пересчёта световой сетки, секунд. */
  var LIGHT_RECOMPUTE_INTERVAL = 0.1;

  /** @const {number} Пропускание света через одну opaque-стену (0..1). */
  var WALL_TRANSMITTANCE = 0.32;

  /** @const {number} Максимум стен, через которые свет ещё проходит. */
  var MAX_WALL_PENETRATION = 3;

  /** @const {number} Базовый радиус источника при intensity=1, тайлов. */
  var LIGHT_RADIUS_PER_INTENSITY = 9;

  /** @const {number} Минимальный радиус любого источника, тайлов. */
  var LIGHT_MIN_RADIUS = 2.5;

  /** @const {number} Лимит источников на один пересчёт (производительность). */
  var MAX_LIGHT_SOURCES = 72;

  /** @const {number} Уровень «памяти» исследованных, но тёмных зон. */
  var MEMORY_LIGHT_LEVEL = 0.11;

  /** @const {number} Порог перепада яркости для rim-подсветки. */
  var RIM_THRESHOLD = 0.14;

  /** @const {number} Усиление rim-подсветки. */
  var RIM_GAIN = 0.85;

  /** @const {number} Максимальная альфа rim-полосы. */
  var RIM_MAX_ALPHA = 0.5;

  /** @const {number} Радиус разведки вокруг игрока, тайлов. */
  var EXPLORE_RADIUS = 8;

  /** @const {number} Максимальная ширина световой сетки (тайлов). */
  var MAX_GRID_W = 128;

  /** @const {number} Максимальная высота световой сетки (тайлов). */
  var MAX_GRID_H = 80;

  /** @const {number} Идентификатор биома: Зал Ядра. */
  var BIOME_CORE = 0;
  /** @const {number} Земляные пещеры (Кольцо 1). */
  var BIOME_DIRT = 1;
  /** @const {number} Заросшие пещеры. */
  var BIOME_OVERGROWN = 2;
  /** @const {number} Каменные пещеры (Кольцо 2). */
  var BIOME_STONE = 3;
  /** @const {number} Руины (Кольцо 3). */
  var BIOME_RUINS = 4;
  /** @const {number} Лавовые разломы. */
  var BIOME_LAVA = 5;

  /**
   * Цветокоррекция темноты по биомам: ambient-уровень и оттенок.
   * @const {Array<{level:number,color:number[]}>}
   */
  var BIOME_AMBIENCE = [
    { level: 0.30, color: [0.62, 0.86, 0.92] },
    { level: 0.14, color: [0.72, 0.62, 0.52] },
    { level: 0.16, color: [0.56, 0.78, 0.58] },
    { level: 0.12, color: [0.58, 0.62, 0.72] },
    { level: 0.11, color: [0.60, 0.56, 0.84] },
    { level: 0.13, color: [0.92, 0.56, 0.34] },
  ];

  /** @const {number[]} Оттенок «памяти» тумана войны (холодный синий). */
  var MEMORY_TINT = [0.55, 0.62, 0.80];

  /** @const {number[]} Тёплый цвет фонаря игрока. */
  var PLAYER_LANTERN_COLOR = [1.0, 0.88, 0.66];
  /** @const {number[]} Цвет факела в руке. */
  var PLAYER_TORCH_COLOR = [1.0, 0.74, 0.42];
  /** @const {number[]} Золотой цвет баффа золотого яблока. */
  var GOLDEN_BUFF_COLOR = [1.0, 0.86, 0.40];
  /** @const {number[]} Циановый цвет зелья свечения. */
  var GLOW_BUFF_COLOR = [0.55, 0.95, 1.0];

  /**
   * Подсистема освещения.
   * @namespace
   */
  var Lighting = {
    ready: false,
    gridW: 0,
    gridH: 0,
    originX: 0,
    originY: 0,
    prevR: null,
    prevG: null,
    prevB: null,
    nextR: null,
    nextG: null,
    nextB: null,
    dispR: null,
    dispG: null,
    dispB: null,
    lightCanvas: null,
    lightCtx: null,
    lightImage: null,
    opaqueTable: null,
    temporaryLights: [],
    gatheredSources: [],
    recomputeTimer: 0,
    lastCamX: 0,
    lastCamY: 0,
    lastViewW: 960,
    lastViewH: 540,
    playerInfo: null,
    rimEnabled: true,
    glowEnabled: true,
    exploreEnabled: true,
  };
  window.CK.Lighting = Lighting;

  /**
   * Строит таблицу непрозрачности: DATA заморожен, поэтому свой массив.
   * Стены opaque; забор визуально решётчатый — свет пропускает.
   */
  function buildOpaqueTable() {
    var ids = DATA.TILE_IDS;
    Lighting.opaqueTable = new Uint8Array(ids.length);
    for (var i = 0; i < ids.length; i++) {
      var def = DATA.TILES[ids[i]];
      var opaque = def.solid === true && ids[i] !== 'fence';
      Lighting.opaqueTable[i] = opaque ? 1 : 0;
    }
  }

  /**
   * Ленивая инициализация после готовности мира; создаёт CK.World.explored.
   * @returns {boolean} Готова ли подсистема.
   */
  function ensureLightingReady() {
    if (Lighting.ready) {
      return true;
    }
    if (!World || !World.ready || !World.tiles) {
      return false;
    }
    if (!World.explored) {
      World.explored = new Uint8Array(World.SIZE * World.SIZE);
    }
    buildOpaqueTable();
    Lighting.gridW = 0;
    Lighting.gridH = 0;
    Lighting.recomputeTimer = LIGHT_RECOMPUTE_INTERVAL;
    Lighting.temporaryLights.length = 0;
    Lighting.ready = true;
    return true;
  }

  /**
   * Выделяет буферы сетки под размер вида (с запасом, без лишних аллокаций).
   * @param {number} w Ширина в тайлах.
   * @param {number} h Высота в тайлах.
   */
  function ensureGridSize(w, h) {
    var width = Math.min(MAX_GRID_W, w);
    var height = Math.min(MAX_GRID_H, h);
    if (width === Lighting.gridW && height === Lighting.gridH) {
      return;
    }
    Lighting.gridW = width;
    Lighting.gridH = height;
    var cells = width * height;
    Lighting.prevR = new Float32Array(cells);
    Lighting.prevG = new Float32Array(cells);
    Lighting.prevB = new Float32Array(cells);
    Lighting.nextR = new Float32Array(cells);
    Lighting.nextG = new Float32Array(cells);
    Lighting.nextB = new Float32Array(cells);
    Lighting.dispR = new Float32Array(cells);
    Lighting.dispG = new Float32Array(cells);
    Lighting.dispB = new Float32Array(cells);
    Lighting.lightCanvas = makeCanvas(width, height);
    Lighting.lightCtx = Lighting.lightCanvas.getContext('2d');
    Lighting.lightImage = Lighting.lightCtx.createImageData(width, height);
    Lighting.recomputeTimer = LIGHT_RECOMPUTE_INTERVAL;
  }

  /**
   * Помечает круг исследованным в персистентном тумане войны.
   * @param {number} cx Тайл X центра.
   * @param {number} cy Тайл Y центра.
   * @param {number} radius Радиус в тайлах.
   */
  Lighting.markExplored = function (cx, cy, radius) {
    if (!ensureLightingReady() || !this.exploreEnabled) {
      return;
    }
    var r = Math.max(1, Math.floor(radius));
    var minX = Math.max(0, Math.floor(cx) - r);
    var maxX = Math.min(World.SIZE - 1, Math.floor(cx) + r);
    var minY = Math.max(0, Math.floor(cy) - r);
    var maxY = Math.min(World.SIZE - 1, Math.floor(cy) + r);
    for (var y = minY; y <= maxY; y++) {
      for (var x = minX; x <= maxX; x++) {
        var dx = x - cx;
        var dy = y - cy;
        if (dx * dx + dy * dy <= r * r + 1) {
          World.explored[y * World.SIZE + x] = 1;
        }
      }
    }
  };

  /**
   * Исследован ли тайл.
   * @param {number} x Тайл X.
   * @param {number} y Тайл Y.
   * @returns {boolean} Исследован.
   */
  Lighting.isExplored = function (x, y) {
    if (!World.explored || x < 0 || y < 0 || x >= World.SIZE || y >= World.SIZE) {
      return false;
    }
    return World.explored[y * World.SIZE + x] === 1;
  };

  /**
   * Экспорт тумана войны для сохранений.
   * @returns {number[]} Массив 0/1 длиной SIZE*SIZE.
   */
  Lighting.exportFog = function () {
    if (!World.explored) {
      return [];
    }
    return Array.from(World.explored);
  };

  /**
   * Импорт тумана войны из сохранения.
   * @param {number[]} fogData Массив 0/1.
   * @returns {boolean} Успех.
   */
  Lighting.importFog = function (fogData) {
    if (!ensureLightingReady()) {
      return false;
    }
    if (!fogData || fogData.length !== World.SIZE * World.SIZE) {
      return false;
    }
    for (var i = 0; i < fogData.length; i++) {
      World.explored[i] = fogData[i] ? 1 : 0;
    }
    return true;
  };

  /**
   * Полный сброс тумана войны (новый мир).
   */
  Lighting.resetFog = function () {
    if (World.explored) {
      World.explored.fill(0);
    }
  };

  /**
   * Добавляет временный источник (снаряды, жемчуг, вспышки заклинаний).
   * Повторный вызов с тем же id заменяет источник.
   * @param {string} id Уникальный ключ.
   * @param {number} x Тайл X (дробный).
   * @param {number} y Тайл Y (дробный).
   * @param {number} radius Радиус в тайлах.
   * @param {number[]} color RGB 0..1.
   * @param {number} ttl Время жизни, секунд.
   * @param {number} [flicker] Скорость мерцания (0 — стабильный).
   */
  Lighting.addTemporaryLight = function (id, x, y, radius, color, ttl, flicker) {
    if (!ensureLightingReady()) {
      return;
    }
    for (var i = 0; i < this.temporaryLights.length; i++) {
      if (this.temporaryLights[i].id === id) {
        this.temporaryLights.splice(i, 1);
        break;
      }
    }
    this.temporaryLights.push({
      id: id,
      x: x,
      y: y,
      radius: Math.max(0.5, radius),
      color: color,
      ttl: Math.max(0.02, ttl),
      maxTtl: Math.max(0.02, ttl),
      flicker: flicker || 0,
    });
    if (this.temporaryLights.length > 96) {
      this.temporaryLights.shift();
    }
  };

  /**
   * Удаляет временный источник по id.
   * @param {string} id Ключ.
   */
  Lighting.removeTemporaryLight = function (id) {
    for (var i = 0; i < this.temporaryLights.length; i++) {
      if (this.temporaryLights[i].id === id) {
        this.temporaryLights.splice(i, 1);
        return;
      }
    }
  };

  /**
   * Определяет биом тайла для цветокоррекции и музыки.
   * @param {number} x Тайл X.
   * @param {number} y Тайл Y.
   * @returns {number} BIOME_*.
   */
  Lighting.biomeAt = function (x, y) {
    if (!World.ready) {
      return BIOME_DIRT;
    }
    var tileId = World.getTile(x, y);
    if (tileId === 'lava') {
      return BIOME_LAVA;
    }
    for (var d = 0; d < 4; d++) {
      var nx = x + [1, 0, -1, 0][d];
      var ny = y + [0, 1, 0, -1][d];
      if (World.getTile(nx, ny) === 'lava') {
        return BIOME_LAVA;
      }
    }
    var ring = World.ringOf(x, y);
    if (ring === 0) {
      return BIOME_CORE;
    }
    if (ring === 1) {
      if (tileId === 'grass' || tileId === 'wall_overgrown') {
        return BIOME_OVERGROWN;
      }
      for (var g = 0; g < 4; g++) {
        var gx = x + [1, 0, -1, 0][g];
        var gy = y + [0, 1, 0, -1][g];
        var neighbor = World.getTile(gx, gy);
        if (neighbor === 'grass' || neighbor === 'wall_overgrown') {
          return BIOME_OVERGROWN;
        }
      }
      return BIOME_DIRT;
    }
    if (ring === 2) {
      return BIOME_STONE;
    }
    return BIOME_RUINS;
  };

  /**
   * Считает непрозрачные клетки на луче источник->цель (без концов),
   * чтобы лицевая грань стены освещалась, а глубина гасла.
   * @param {number} sx Тайл X источника.
   * @param {number} sy Тайл Y источника.
   * @param {number} tx Тайл X цели.
   * @param {number} ty Тайл Y цели.
   * @returns {number} Число стен на пути.
   */
  function countWallBlockers(sx, sy, tx, ty) {
    var dx = tx - sx;
    var dy = ty - sy;
    var steps = Math.max(Math.abs(dx), Math.abs(dy));
    if (steps <= 1) {
      return 0;
    }
    var blockers = 0;
    var lastCell = -1;
    for (var s = 1; s < steps; s++) {
      var cx = Math.round(sx + (dx * s) / steps);
      var cy = Math.round(sy + (dy * s) / steps);
      if (cx < 0 || cy < 0 || cx >= World.SIZE || cy >= World.SIZE) {
        blockers += 1;
        continue;
      }
      var cell = cy * World.SIZE + cx;
      if (cell === lastCell) {
        continue;
      }
      lastCell = cell;
      if (Lighting.opaqueTable[World.tiles[cell]] === 1) {
        blockers += 1;
        if (blockers > MAX_WALL_PENETRATION) {
          return blockers;
        }
      }
    }
    return blockers;
  }

  /**
   * Добавляет вклад источника в сетку следующего пересчёта.
   * @param {Object} source Источник {x,y,radius,color,intensity}.
   */
  function accumulateSource(source) {
    var radius = source.radius;
    var minX = Math.max(Lighting.originX, Math.floor(source.x - radius));
    var maxX = Math.min(Lighting.originX + Lighting.gridW - 1, Math.ceil(source.x + radius));
    var minY = Math.max(Lighting.originY, Math.floor(source.y - radius));
    var maxY = Math.min(Lighting.originY + Lighting.gridH - 1, Math.ceil(source.y + radius));
    var sx = Math.round(source.x);
    var sy = Math.round(source.y);
    for (var ty = minY; ty <= maxY; ty++) {
      for (var tx = minX; tx <= maxX; tx++) {
        var dx = tx - source.x;
        var dy = ty - source.y;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > radius) {
          continue;
        }
        var blockers = countWallBlockers(sx, sy, tx, ty);
        if (blockers > MAX_WALL_PENETRATION) {
          continue;
        }
        var falloff = 1 - dist / radius;
        falloff = falloff * falloff;
        var transmittance = Math.pow(WALL_TRANSMITTANCE, blockers);
        var strength = source.intensity * falloff * transmittance;
        if (strength < 0.004) {
          continue;
        }
        var gi = (ty - Lighting.originY) * Lighting.gridW + (tx - Lighting.originX);
        Lighting.nextR[gi] = Math.min(1, Lighting.nextR[gi] + source.color[0] * strength);
        Lighting.nextG[gi] = Math.min(1, Lighting.nextG[gi] + source.color[1] * strength);
        Lighting.nextB[gi] = Math.min(1, Lighting.nextB[gi] + source.color[2] * strength);
      }
    }
  }

  /**
   * Заполняет сетку ambient-светом биомов и «памятью» тумана войны.
   */
  function fillAmbientGrid() {
    for (var gy = 0; gy < Lighting.gridH; gy++) {
      for (var gx = 0; gx < Lighting.gridW; gx++) {
        var gi = gy * Lighting.gridW + gx;
        var wx = Lighting.originX + gx;
        var wy = Lighting.originY + gy;
        var explored = false;
        if (wx >= 0 && wy >= 0 && wx < World.SIZE && wy < World.SIZE) {
          explored = World.explored[wy * World.SIZE + wx] === 1;
        }
        if (!explored) {
          Lighting.nextR[gi] = 0;
          Lighting.nextG[gi] = 0;
          Lighting.nextB[gi] = 0;
          continue;
        }
        var biome = Lighting.biomeAt(wx, wy);
        var ambience = BIOME_AMBIENCE[biome];
        var r = ambience.color[0] * ambience.level;
        var g = ambience.color[1] * ambience.level;
        var b = ambience.color[2] * ambience.level;
        Lighting.nextR[gi] = Math.max(r, MEMORY_TINT[0] * MEMORY_LIGHT_LEVEL);
        Lighting.nextG[gi] = Math.max(g, MEMORY_TINT[1] * MEMORY_LIGHT_LEVEL);
        Lighting.nextB[gi] = Math.max(b, MEMORY_TINT[2] * MEMORY_LIGHT_LEVEL);
      }
    }
  }

  /**
   * Собирает источники света в кадре: игрок, эмиссивные тайлы, объекты,
   * временные источники, светлячки и эндер-частицы.
   * @param {number} time Игровое время для мерцания.
   * @returns {Object[]} Список источников.
   */
  function gatherLightSources(time) {
    var sources = [];
    var viewMinX = Lighting.originX - LIGHT_MIN_RADIUS;
    var viewMaxX = Lighting.originX + Lighting.gridW + LIGHT_MIN_RADIUS;
    var viewMinY = Lighting.originY - LIGHT_MIN_RADIUS;
    var viewMaxY = Lighting.originY + Lighting.gridH + LIGHT_MIN_RADIUS;
    var player = Lighting.playerInfo;
    if (player) {
      var radius = 6.5;
      var color = PLAYER_LANTERN_COLOR;
      var intensity = 0.95;
      if (player.torchInHand) {
        radius = 8;
        color = PLAYER_TORCH_COLOR;
        intensity = 1.0 + 0.08 * Math.sin(time * 9);
      }
      if (player.buffs && player.buffs.goldenRegen) {
        radius = Math.max(radius, 10);
        color = GOLDEN_BUFF_COLOR;
        intensity = 1.05;
      }
      if (player.buffs && player.buffs.glow) {
        radius = Math.max(radius, 11);
        color = GLOW_BUFF_COLOR;
        intensity = 1.1;
      }
      if (player.lantern) {
        radius = Math.max(radius, 9);
      }
      sources.push({ x: player.x, y: player.y, radius: radius, color: color, intensity: intensity });
    }
    var emissiveArr = Array.from(World.emissive);
    for (var e = 0; e < emissiveArr.length; e++) {
      var flat = emissiveArr[e];
      var ex = flat % World.SIZE;
      var ey = Math.floor(flat / World.SIZE);
      if (ex < viewMinX || ex > viewMaxX || ey < viewMinY || ey > viewMaxY) {
        continue;
      }
      var tileId = DATA.TILE_IDS[World.tiles[flat]];
      var def = DATA.TILES[tileId];
      if (tileId === 'lava' && hash2i(ex, ey, 7) % 2 === 1) {
        continue;
      }
      var phase = (hash2i(ex, ey, 13) % 628) / 100;
      var source = null;
      if (tileId === 'lava') {
        source = {
          x: ex, y: ey, radius: 4.5,
          color: [1.0, 0.55, 0.22],
          intensity: 0.75 + 0.12 * Math.sin(time * 2.2 + phase),
        };
      } else if (tileId === 'core') {
        source = {
          x: ex, y: ey, radius: 12,
          color: [0.62, 0.9, 1.0],
          intensity: 1.0 + 0.1 * Math.sin(time * 1.4),
        };
      } else if (tileId.indexOf('statue_') === 0) {
        var statueColor = [0.6, 0.9, 0.6];
        if (tileId === 'statue_devourer') {
          statueColor = [1.0, 0.62, 0.35];
        }
        if (tileId === 'statue_hive') {
          statueColor = [1.0, 0.82, 0.4];
        }
        source = { x: ex, y: ey, radius: 6, color: statueColor, intensity: 0.7 };
      } else if (tileId === 'ore_crystal') {
        source = {
          x: ex, y: ey, radius: 4,
          color: [0.5, 0.9, 1.0],
          intensity: 0.55 + 0.1 * Math.sin(time * 3 + phase),
        };
      } else if (tileId === 'ore_diamond') {
        source = {
          x: ex, y: ey, radius: 3,
          color: [0.45, 0.85, 0.95],
          intensity: 0.35 + 0.08 * Math.sin(time * 4 + phase),
        };
      } else if (def.light) {
        source = { x: ex, y: ey, radius: 4, color: [0.7, 0.85, 1.0], intensity: def.light * 0.6 };
      }
      if (source) {
        sources.push(source);
      }
    }
    World.objects.forEach(function (obj) {
      if (obj.x < viewMinX || obj.x > viewMaxX || obj.y < viewMinY || obj.y > viewMaxY) {
        return;
      }
      if (obj.type === 'torch') {
        var torchPhase = (hash2i(obj.x, obj.y, 29) % 628) / 100;
        sources.push({
          x: obj.x, y: obj.y, radius: 7,
          color: [1.0, 0.72, 0.38],
          intensity: 0.9 + 0.1 * Math.sin(time * 8 + torchPhase),
        });
      } else if (obj.type === 'lamp') {
        sources.push({ x: obj.x, y: obj.y, radius: 9, color: [0.75, 0.92, 1.0], intensity: 1.0 });
      } else if (obj.type === 'furnace' && obj.burn > 0) {
        sources.push({
          x: obj.x, y: obj.y, radius: 5,
          color: [1.0, 0.6, 0.25],
          intensity: 0.7 + 0.15 * Math.sin(time * 6 + obj.x),
        });
      } else if (obj.type === 'tnt') {
        var blink = Math.abs(Math.sin(time * 14));
        sources.push({
          x: obj.x, y: obj.y, radius: 5,
          color: [1.0, 0.85, 0.6],
          intensity: 0.35 + 0.75 * blink,
        });
      } else if (obj.type === 'drill' && obj.active) {
        sources.push({ x: obj.x, y: obj.y, radius: 3, color: [0.5, 0.9, 1.0], intensity: 0.4 });
      } else if (obj.type === 'ground' && obj.item && obj.item.id === 'ender_pearl') {
        sources.push({
          x: obj.x, y: obj.y, radius: 3.5,
          color: [0.45, 0.95, 0.8],
          intensity: 0.5 + 0.12 * Math.sin(time * 5 + obj.y),
        });
      }
    });
    for (var t = 0; t < Lighting.temporaryLights.length; t++) {
      var temp = Lighting.temporaryLights[t];
      var fade = clamp(temp.ttl / temp.maxTtl, 0, 1);
      var flick = 1;
      if (temp.flicker > 0) {
        flick = 0.8 + 0.2 * Math.sin(time * temp.flicker + t);
      }
      sources.push({
        x: temp.x, y: temp.y, radius: temp.radius,
        color: temp.color, intensity: fade * flick,
      });
    }
    var particles = window.CK.Particles;
    if (particles && particles.pool) {
      var enderBudget = 8;
      for (var p = 0; p < particles.pool.length; p++) {
        var particle = particles.pool[p];
        if (!particle.active) {
          continue;
        }
        var ptx = particle.x / TILE_PIXELS;
        var pty = particle.y / TILE_PIXELS;
        if (ptx < viewMinX || ptx > viewMaxX || pty < viewMinY || pty > viewMaxY) {
          continue;
        }
        if (particle.kind === 'firefly') {
          var blinkPhase = Math.sin(time * 2.4 + particle.seed);
          var brightness = Math.max(0, blinkPhase);
          if (brightness > 0.15) {
            sources.push({
              x: ptx, y: pty, radius: 2.6,
              color: [0.75, 1.0, 0.5],
              intensity: 0.5 * brightness,
            });
          }
        } else if (particle.kind === 'ender' && enderBudget > 0) {
          enderBudget -= 1;
          sources.push({
            x: ptx, y: pty, radius: 2.2,
            color: [0.65, 0.45, 1.0],
            intensity: 0.4 * (particle.life / particle.maxLife),
          });
        }
      }
    }
    if (sources.length > MAX_LIGHT_SOURCES) {
      sources.sort(function (a, b) {
        return b.intensity * b.radius - a.intensity * a.radius;
      });
      sources.length = MAX_LIGHT_SOURCES;
    }
    return sources;
  }

  /**
   * Полный пересчёт целевой световой сетки.
   */
  function recomputeLightGrid() {
    fillAmbientGrid();
    var sources = gatherLightSources(Time.gameTime);
    Lighting.gatheredSources = sources;
    for (var s = 0; s < sources.length; s++) {
      var source = sources[s];
      if (!source.radius) {
        source.radius = LIGHT_MIN_RADIUS + source.intensity * LIGHT_RADIUS_PER_INTENSITY;
      }
      accumulateSource(source);
    }
    for (var i = 0; i < Lighting.nextR.length; i++) {
      if (!World.explored) {
        break;
      }
      var wx = Lighting.originX + (i % Lighting.gridW);
      var wy = Lighting.originY + Math.floor(i / Lighting.gridW);
      if (wx < 0 || wy < 0 || wx >= World.SIZE || wy >= World.SIZE) {
        Lighting.nextR[i] = 0;
        Lighting.nextG[i] = 0;
        Lighting.nextB[i] = 0;
      } else if (World.explored[wy * World.SIZE + wx] !== 1) {
        Lighting.nextR[i] = 0;
        Lighting.nextG[i] = 0;
        Lighting.nextB[i] = 0;
      }
    }
  }

  /**
   * Копирует next-сетку в prev-сетку (фиксация ключа интерполяции).
   */
  function snapshotGrid() {
    Lighting.prevR.set(Lighting.nextR);
    Lighting.prevG.set(Lighting.nextG);
    Lighting.prevB.set(Lighting.nextB);
  }

  /**
   * Интерполирует отображаемую сетку между prev и next.
   * @param {number} alpha Доля [0,1].
   */
  function interpolateGrid(alpha) {
    var t = clamp(alpha, 0, 1);
    for (var i = 0; i < Lighting.dispR.length; i++) {
      Lighting.dispR[i] = lerp(Lighting.prevR[i], Lighting.nextR[i], t);
      Lighting.dispG[i] = lerp(Lighting.prevG[i], Lighting.nextG[i], t);
      Lighting.dispB[i] = lerp(Lighting.prevB[i], Lighting.nextB[i], t);
    }
  }

  /**
   * Кадровое обновление освещения. Использует CK.Time.lastScaledDt,
   * поэтому на паузе мерцание и разведка корректно замирают.
   * @param {number} rawDt Реальный dt (для совместимости API).
   * @param {number} camX Камера X в пикселях.
   * @param {number} camY Камера Y в пикселях.
   * @param {number} viewW Ширина вида в пикселях.
   * @param {number} viewH Высота вида в пикселях.
   * @param {Object} [playerInfo] {x,y в тайлах, lantern, torchInHand, buffs}.
   */
  Lighting.update = function (rawDt, camX, camY, viewW, viewH, playerInfo) {
    if (!ensureLightingReady()) {
      return;
    }
    var dt = Time.lastScaledDt;
    this.lastCamX = camX;
    this.lastCamY = camY;
    this.lastViewW = viewW;
    this.lastViewH = viewH;
    if (playerInfo) {
      this.playerInfo = playerInfo;
    }
    if (this.playerInfo && dt > 0) {
      this.markExplored(this.playerInfo.x, this.playerInfo.y, EXPLORE_RADIUS);
    }
    for (var t = this.temporaryLights.length - 1; t >= 0; t--) {
      this.temporaryLights[t].ttl -= dt;
      if (this.temporaryLights[t].ttl <= 0) {
        this.temporaryLights.splice(t, 1);
      }
    }
    var newOriginX = Math.floor(camX / TILE_PIXELS) - LIGHT_GRID_PADDING;
    var newOriginY = Math.floor(camY / TILE_PIXELS) - LIGHT_GRID_PADDING;
    var newW = Math.ceil(viewW / TILE_PIXELS) + LIGHT_GRID_PADDING * 2;
    var newH = Math.ceil(viewH / TILE_PIXELS) + LIGHT_GRID_PADDING * 2;
    var originChanged = newOriginX !== this.originX || newOriginY !== this.originY;
    ensureGridSize(newW, newH);
    if (originChanged) {
      this.originX = newOriginX;
      this.originY = newOriginY;
      recomputeLightGrid();
      snapshotGrid();
      this.recomputeTimer = 0;
    } else {
      this.recomputeTimer += dt;
      if (this.recomputeTimer >= LIGHT_RECOMPUTE_INTERVAL) {
        snapshotGrid();
        recomputeLightGrid();
        this.recomputeTimer = 0;
      }
    }
    interpolateGrid(this.recomputeTimer / LIGHT_RECOMPUTE_INTERVAL);
  };

  /**
   * Уровень освещённости тайла (для геймплея: мобы, посевы).
   * @param {number} x Тайл X.
   * @param {number} y Тайл Y.
   * @returns {number} Яркость 0..1.
   */
  Lighting.lightLevelAt = function (x, y) {
    if (!this.ready) {
      return 0;
    }
    var gx = Math.floor(x) - this.originX;
    var gy = Math.floor(y) - this.originY;
    if (gx < 0 || gy < 0 || gx >= this.gridW || gy >= this.gridH) {
      return this.isExplored(x, y) ? MEMORY_LIGHT_LEVEL : 0;
    }
    var gi = gy * this.gridW + gx;
    return Math.max(this.dispR[gi], Math.max(this.dispG[gi], this.dispB[gi]));
  };

  /**
   * Записывает отображаемую сетку в ImageData светового холста.
   */
  function writeLightImage() {
    var pixels = Lighting.lightImage.data;
    for (var i = 0; i < Lighting.dispR.length; i++) {
      var o = i * 4;
      pixels[o] = Math.floor(clamp(Lighting.dispR[i], 0, 1) * 255);
      pixels[o + 1] = Math.floor(clamp(Lighting.dispG[i], 0, 1) * 255);
      pixels[o + 2] = Math.floor(clamp(Lighting.dispB[i], 0, 1) * 255);
      pixels[o + 3] = 255;
    }
    Lighting.lightCtx.putImageData(Lighting.lightImage, 0, 0);
  }

  /**
   * Rim-подсветка: грани стен, обращённые к более светлым соседям.
   * @param {CanvasRenderingContext2D} ctx Экранный контекст.
   * @param {number} camX Камера X в пикселях.
   * @param {number} camY Камера Y в пикселях.
   */
  function renderRimHighlights(ctx, camX, camY) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var gy = 1; gy < Lighting.gridH - 1; gy++) {
      for (var gx = 1; gx < Lighting.gridW - 1; gx++) {
        var wx = Lighting.originX + gx;
        var wy = Lighting.originY + gy;
        if (wx < 0 || wy < 0 || wx >= World.SIZE || wy >= World.SIZE) {
          continue;
        }
        if (Lighting.opaqueTable[World.tiles[wy * World.SIZE + wx]] !== 1) {
          continue;
        }
        var gi = gy * Lighting.gridW + gx;
        var wallLum = Lighting.dispR[gi] * 0.5 + Lighting.dispG[gi] * 0.35 + Lighting.dispB[gi] * 0.15;
        var px = wx * TILE_PIXELS - camX;
        var py = wy * TILE_PIXELS - camY;
        for (var d = 0; d < 4; d++) {
          var ngx = gx + [1, 0, -1, 0][d];
          var ngy = gy + [0, 1, 0, -1][d];
          var nwx = Lighting.originX + ngx;
          var nwy = Lighting.originY + ngy;
          if (nwx < 0 || nwy < 0 || nwx >= World.SIZE || nwy >= World.SIZE) {
            continue;
          }
          if (Lighting.opaqueTable[World.tiles[nwy * World.SIZE + nwx]] === 1) {
            continue;
          }
          var ni = ngy * Lighting.gridW + ngx;
          var nr = Lighting.dispR[ni];
          var ng = Lighting.dispG[ni];
          var nb = Lighting.dispB[ni];
          var neighborLum = nr * 0.5 + ng * 0.35 + nb * 0.15;
          var diff = neighborLum - wallLum;
          if (diff < RIM_THRESHOLD) {
            continue;
          }
          var alpha = Math.min(RIM_MAX_ALPHA, diff * RIM_GAIN);
          ctx.fillStyle = 'rgba(' + Math.floor(nr * 255) + ',' + Math.floor(ng * 255) + ',' + Math.floor(nb * 255) + ',' + alpha.toFixed(3) + ')';
          if (d === 0) {
            ctx.fillRect(px + TILE_PIXELS - 2, py, 2, TILE_PIXELS);
          } else if (d === 1) {
            ctx.fillRect(px, py + TILE_PIXELS - 2, TILE_PIXELS, 2);
          } else if (d === 2) {
            ctx.fillRect(px, py, 2, TILE_PIXELS);
          } else {
            ctx.fillRect(px, py, TILE_PIXELS, 2);
          }
        }
      }
    }
    ctx.restore();
  }

  /**
   * Мягкие аддитивные ореолы вокруг ярких источников.
   * @param {CanvasRenderingContext2D} ctx Экранный контекст.
   * @param {number} camX Камера X в пикселях.
   * @param {number} camY Камера Y в пикселях.
   */
  function renderSourceGlows(ctx, camX, camY) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var count = Math.min(40, Lighting.gatheredSources.length);
    for (var s = 0; s < count; s++) {
      var source = Lighting.gatheredSources[s];
      if (source.intensity < 0.4) {
        continue;
      }
      var px = source.x * TILE_PIXELS + TILE_PIXELS / 2 - camX;
      var py = source.y * TILE_PIXELS + TILE_PIXELS / 2 - camY;
      var glowRadius = source.radius * TILE_PIXELS * 0.45;
      var gradient = ctx.createRadialGradient(px, py, 0, px, py, glowRadius);
      var r = Math.floor(source.color[0] * 255);
      var g = Math.floor(source.color[1] * 255);
      var b = Math.floor(source.color[2] * 255);
      gradient.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',' + (source.intensity * 0.16).toFixed(3) + ')');
      gradient.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(px - glowRadius, py - glowRadius, glowRadius * 2, glowRadius * 2);
    }
    ctx.restore();
  }

  /**
   * Композитинг света на экран: multiply-слой + glow + rim.
   * @param {CanvasRenderingContext2D} ctx Экранный контекст.
   * @param {number} camX Камера X в пикселях.
   * @param {number} camY Камера Y в пикселях.
   * @param {number} viewW Ширина вида.
   * @param {number} viewH Высота вида.
   */
  Lighting.render = function (ctx, camX, camY, viewW, viewH) {
    if (!this.ready || !this.lightCanvas) {
      return;
    }
    writeLightImage();
    var destX = this.originX * TILE_PIXELS - camX;
    var destY = this.originY * TILE_PIXELS - camY;
    var destW = this.gridW * TILE_PIXELS;
    var destH = this.gridH * TILE_PIXELS;
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.lightCanvas, 0, 0, this.gridW, this.gridH, destX, destY, destW, destH);
    ctx.restore();
    ctx.imageSmoothingEnabled = false;
    if (this.glowEnabled) {
      renderSourceGlows(ctx, camX, camY);
    }
    if (this.rimEnabled) {
      renderRimHighlights(ctx, camX, camY);
    }
  };

  Events.on('worldReady', function onWorldReadyLighting() {
    Lighting.ready = false;
    ensureLightingReady();
    Lighting.resetFog();
  });

  Events.on('worldLoaded', function onWorldLoadedLighting() {
    Lighting.ready = false;
    ensureLightingReady();
  });

  /* ====================================================================== */
  /* CK.PARTICLES — ПУЛ 2000 ЧАСТИЦ, ПСЕВДО-3D, ТЕКСТ, ТРЯСКА, HITSTOP       */
  /* ====================================================================== */

  /** @const {number} Размер пула частиц. */
  var PARTICLE_POOL_SIZE = 2000;

  /** @const {number} Гравитация по умолчанию, px/s^2. */
  var DEFAULT_GRAVITY = 420;

  /** @const {number} Максимальная сила тряски в пикселях. */
  var SHAKE_MAX_OFFSET = 10;

  /** @const {number} Скорость спада травмы тряски в секунду. */
  var SHAKE_TRAUMA_DECAY = 1.6;

  /** @const {number} Нормировка addScreenShake: сила на полную травму. */
  var SHAKE_FULL_TRAUMA_MAGNITUDE = 16;

  /** @const {number} Отступ отрисовки частиц за краем экрана, px. */
  var PARTICLE_CULL_MARGIN = 48;

  /** @const {number} Максимальное число отскоков осколка до затухания. */
  var SHARD_MAX_BOUNCES = 3;

  /** @const {string[]} Процедурные руны: наборы отрезков [x1,y1,x2,y2] в сетке 6x6. */
  var RUNE_GLYPHS = [
    '3,0,3,6|1,2,5,2|1,4,5,4',
    '1,0,5,6|5,0,1,6|3,0,3,6',
    '1,1,5,1|1,1,1,5|5,1,5,5|1,5,5,5',
    '3,0,1,3|3,0,5,3|1,3,3,6|5,3,3,6',
    '1,0,1,6|1,3,5,0|1,3,5,6',
    '2,0,4,0|3,0,3,6|1,6,5,6',
  ];

  /**
   * Подсистема частиц.
   * @namespace
   */
  var Particles = {
    pool: [],
    freeStack: [],
    activeCount: 0,
    spawnSerial: 0,
    trauma: 0,
    shakeOffsetX: 0,
    shakeOffsetY: 0,
    enabled: true,
  };
  window.CK.Particles = Particles;

  /**
   * Создаёт пустую запись частицы со всеми полями (без аллокаций в рантайме).
   * @returns {Object} Заготовка частицы.
   */
  function createBlankParticle() {
    return {
      active: false,
      serial: 0,
      kind: 'shard',
      x: 0, y: 0, z: 0,
      vx: 0, vy: 0, vz: 0,
      gravity: 0,
      bounce: 0,
      bounceCount: 0,
      friction: 1,
      drag: 0,
      life: 0,
      maxLife: 1,
      size: 2,
      growRate: 0,
      r: 255, g: 255, b: 255,
      alpha: 1,
      rotation: 0,
      spin: 0,
      seed: 0,
      text: '',
      fontSize: 10,
      isCrit: false,
      outline: true,
      glow: false,
      windFactor: 0,
      anchorX: 0,
      anchorY: 0,
      orbitRadius: 0,
      orbitAngle: 0,
      runeIndex: 0,
      restOnGround: false,
    };
  }

  for (var initIndex = 0; initIndex < PARTICLE_POOL_SIZE; initIndex++) {
    Particles.pool.push(createBlankParticle());
    Particles.freeStack.push(initIndex);
  }

  /**
   * Выделяет частицу из пула; при переполнении крадёт самую старую.
   * @returns {Object} Частица для настройки.
   */
  function acquireParticle() {
    var index;
    if (Particles.freeStack.length > 0) {
      index = Particles.freeStack.pop();
    } else {
      var oldestSerial = Infinity;
      var oldestIndex = 0;
      for (var i = 0; i < Particles.pool.length; i++) {
        if (Particles.pool[i].active && Particles.pool[i].serial < oldestSerial) {
          oldestSerial = Particles.pool[i].serial;
          oldestIndex = i;
        }
      }
      index = oldestIndex;
      Particles.activeCount -= 1;
    }
    var particle = Particles.pool[index];
    particle.active = true;
    particle.serial = Particles.spawnSerial;
    Particles.spawnSerial += 1;
    Particles.activeCount += 1;
    particle.bounceCount = 0;
    particle.rotation = 0;
    particle.spin = 0;
    particle.growRate = 0;
    particle.windFactor = 0;
    particle.isCrit = false;
    particle.outline = true;
    particle.glow = false;
    particle.restOnGround = false;
    particle.text = '';
    particle.poolIndex = index;
    return particle;
  }

  /**
   * Возвращает частицу в пул.
   * @param {Object} particle Частица.
   */
  function releaseParticle(particle) {
    if (!particle.active) {
      return;
    }
    particle.active = false;
    Particles.activeCount -= 1;
    Particles.freeStack.push(particle.poolIndex);
  }

  /**
   * Универсальный спавн частицы с настройкой полей.
   * @param {Object} config Поля частицы (kind обязателен).
   * @returns {Object} Созданная частица.
   */
  Particles.spawn = function (config) {
    if (!this.enabled) {
      return null;
    }
    var particle = acquireParticle();
    particle.kind = config.kind || 'shard';
    particle.x = config.x || 0;
    particle.y = config.y || 0;
    particle.z = config.z || 0;
    particle.vx = config.vx || 0;
    particle.vy = config.vy || 0;
    particle.vz = config.vz || 0;
    particle.gravity = config.gravity !== undefined ? config.gravity : 0;
    particle.bounce = config.bounce !== undefined ? config.bounce : 0;
    particle.friction = config.friction !== undefined ? config.friction : 1;
    particle.drag = config.drag || 0;
    particle.life = config.life || 1;
    particle.maxLife = particle.life;
    particle.size = config.size || 2;
    particle.growRate = config.growRate || 0;
    particle.r = config.r !== undefined ? config.r : 255;
    particle.g = config.g !== undefined ? config.g : 255;
    particle.b = config.b !== undefined ? config.b : 255;
    particle.alpha = config.alpha !== undefined ? config.alpha : 1;
    particle.spin = config.spin || 0;
    particle.seed = Math.random() * 1000;
    particle.text = config.text || '';
    particle.fontSize = config.fontSize || 10;
    particle.isCrit = !!config.isCrit;
    particle.glow = !!config.glow;
    particle.windFactor = config.windFactor || 0;
    particle.anchorX = config.anchorX || particle.x;
    particle.anchorY = config.anchorY || particle.y;
    particle.orbitRadius = config.orbitRadius || 0;
    particle.orbitAngle = config.orbitAngle || 0;
    particle.runeIndex = config.runeIndex || 0;
    return particle;
  };

  /**
   * Число активных частиц заданного вида.
   * @param {string} kind Вид.
   * @returns {number} Количество.
   */
  Particles.countKind = function (kind) {
    var count = 0;
    for (var i = 0; i < this.pool.length; i++) {
      if (this.pool[i].active && this.pool[i].kind === kind) {
        count += 1;
      }
    }
    return count;
  };

  /**
   * Полная очистка пула.
   */
  Particles.clear = function () {
    for (var i = 0; i < this.pool.length; i++) {
      if (this.pool[i].active) {
        releaseParticle(this.pool[i]);
      }
    }
    this.trauma = 0;
    this.shakeOffsetX = 0;
    this.shakeOffsetY = 0;
  };

  /**
   * Добавляет травму тряски камеры.
   * @param {number} magnitude Сила (16 — максимум).
   * @param {number} [duration] Не используется напрямую: спад через травму.
   */
  Particles.addScreenShake = function (magnitude, duration) {
    var normalized = clamp(magnitude / SHAKE_FULL_TRAUMA_MAGNITUDE, 0, 1);
    this.trauma = clamp(this.trauma + normalized, 0, 1);
  };

  /**
   * Запрос микро-замедления при мощном ударе.
   * @param {number} seconds Длительность.
   */
  Particles.hitStop = function (seconds) {
    Time.hitStop(seconds);
  };

  /**
   * Текущее смещение камеры от тряски.
   * @returns {{x:number,y:number}} Смещение в пикселях.
   */
  Particles.getCameraOffset = function () {
    return { x: this.shakeOffsetX, y: this.shakeOffsetY };
  };

  /**
   * Обновление тряски: квадратичная травма, детерминированные синусы.
   * @param {number} dt Масштабированный dt.
   */
  function updateShake(dt) {
    if (dt <= 0) {
      return;
    }
    Particles.trauma = Math.max(0, Particles.trauma - SHAKE_TRAUMA_DECAY * dt);
    var amount = Particles.trauma * Particles.trauma;
    var t = Time.gameTime;
    Particles.shakeOffsetX = amount * SHAKE_MAX_OFFSET * (Math.sin(t * 47.3) * 0.6 + Math.sin(t * 91.7) * 0.4);
    Particles.shakeOffsetY = amount * SHAKE_MAX_OFFSET * (Math.sin(t * 53.1 + 2) * 0.6 + Math.sin(t * 83.9 + 4) * 0.4);
    if (Particles.trauma <= 0) {
      Particles.shakeOffsetX = 0;
      Particles.shakeOffsetY = 0;
    }
  }

  /**
   * Физика осколка с псевдо-3D отскоком от земли z=0.
   * @param {Object} p Частица.
   * @param {number} dt Шаг.
   */
  function updateShardPhysics(p, dt) {
    p.vz -= p.gravity * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    if (p.drag > 0) {
      var dragFactor = Math.max(0, 1 - p.drag * dt);
      p.vx *= dragFactor;
      p.vy *= dragFactor;
    }
    if (p.z <= 0 && p.vz < 0) {
      p.z = 0;
      p.bounceCount += 1;
      if (p.bounceCount >= SHARD_MAX_BOUNCES || Math.abs(p.vz) < 30) {
        p.vz = 0;
        p.vx *= 0.4;
        p.vy *= 0.4;
        p.restOnGround = true;
      } else {
        p.vz = -p.vz * p.bounce;
        p.vx *= p.friction;
        p.vy *= p.friction;
      }
    }
    if (p.restOnGround) {
      p.vx *= Math.max(0, 1 - 6 * dt);
      p.vy *= Math.max(0, 1 - 6 * dt);
    }
    p.rotation += p.spin * dt;
  }

  /**
   * Обновление одной частицы по её виду.
   * @param {Object} p Частица.
   * @param {number} dt Масштабированный шаг.
   */
  function updateParticle(p, dt) {
    p.life -= dt;
    if (p.life <= 0) {
      if (p.kind === 'bubble') {
        spawnBubblePop(p.x, p.y);
      }
      releaseParticle(p);
      return;
    }
    p.size += p.growRate * dt;
    if (p.size < 0.2) {
      p.size = 0.2;
    }
    if (p.kind === 'shard' || p.kind === 'splash') {
      updateShardPhysics(p, dt);
      return;
    }
    if (p.kind === 'spark') {
      p.vz -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.z < 0) {
        p.z = 0;
        p.vz = -p.vz * 0.3;
      }
      return;
    }
    if (p.kind === 'ring') {
      p.size += p.growRate * dt;
      p.alpha = clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'ripple') {
      p.size += p.growRate * dt;
      p.alpha = 0.6 * clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'smoke') {
      p.z += p.vz * dt;
      p.x += (p.vx + Math.sin(Time.gameTime * 1.3 + p.seed) * 4) * dt;
      p.y += p.vy * dt;
      p.alpha = 0.4 * clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'bubble') {
      p.z += p.vz * dt;
      p.x += Math.sin(Time.gameTime * 5 + p.seed) * 6 * dt;
      return;
    }
    if (p.kind === 'glow') {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.alpha = clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'rune') {
      p.z += p.vz * dt;
      p.rotation += p.spin * dt;
      p.alpha = clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'ender') {
      p.orbitAngle += p.spin * dt;
      p.orbitRadius = Math.max(0, p.orbitRadius - 14 * dt);
      p.x = p.anchorX + Math.cos(p.orbitAngle) * p.orbitRadius;
      p.y = p.anchorY + Math.sin(p.orbitAngle) * p.orbitRadius * 0.5;
      p.z += p.vz * dt;
      p.alpha = clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'text') {
      p.vy = lerp(p.vy, -8, clamp(3 * dt, 0, 1));
      p.y += p.vy * dt;
      p.x += p.vx * dt;
      var age = p.maxLife - p.life;
      p.alpha = age > p.maxLife * 0.6 ? clamp(p.life / (p.maxLife * 0.4), 0, 1) : 1;
      return;
    }
    if (p.kind === 'drip') {
      p.vz -= DEFAULT_GRAVITY * dt;
      p.z += p.vz * dt;
      if (p.z <= 0) {
        spawnDripSplash(p.x, p.y);
        releaseParticle(p);
      }
      return;
    }
    if (p.kind === 'firefly') {
      p.vx += Math.sin(Time.gameTime * 0.9 + p.seed) * 12 * dt;
      p.vy += Math.cos(Time.gameTime * 0.7 + p.seed * 1.3) * 12 * dt;
      p.vx = clamp(p.vx, -14, 14);
      p.vy = clamp(p.vy, -10, 10);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z = 6 + Math.sin(Time.gameTime * 1.8 + p.seed) * 3;
      return;
    }
    if (p.kind === 'ember') {
      p.z += p.vz * dt;
      p.x += (p.vx + Math.sin(Time.gameTime * 3 + p.seed) * 8) * dt;
      p.y += p.vy * dt;
      p.alpha = clamp(p.life / p.maxLife, 0, 1) * (0.7 + 0.3 * Math.sin(Time.gameTime * 10 + p.seed));
      return;
    }
    if (p.kind === 'ash') {
      p.z -= p.vz * dt;
      p.x += (p.vx + Math.sin(Time.gameTime * 0.8 + p.seed) * 6) * dt;
      if (p.z < 0) {
        p.z = 0;
      }
      p.alpha = 0.5 * clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'spore') {
      p.z += p.vz * dt;
      p.x += Math.sin(Time.gameTime * 0.6 + p.seed) * 5 * dt;
      p.alpha = 0.55 * clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'dust') {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += Math.sin(Time.gameTime * 0.5 + p.seed) * 2 * dt;
      p.alpha = 0.35 * clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    if (p.kind === 'heal') {
      p.z += p.vz * dt;
      p.alpha = clamp(p.life / p.maxLife, 0, 1);
      return;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }

  /**
   * Кадровое обновление частиц. ЕДИНСТВЕННЫЙ драйвер CK.Time.update.
   * На паузе физика, тексты и тряска полностью замирают.
   * @param {number} rawDt Реальный dt кадра.
   */
  Particles.update = function (rawDt) {
    Time.update(rawDt);
    var dt = Time.lastScaledDt;
    if (dt <= 0) {
      return;
    }
    updateShake(dt);
    for (var i = 0; i < this.pool.length; i++) {
      var particle = this.pool[i];
      if (particle.active) {
        updateParticle(particle, dt);
      }
    }
  };

  /* ---------------------------------------------------------------------- */
  /* ЭМИТТЕРЫ ЧАСТИЦ                                                         */
  /* ---------------------------------------------------------------------- */

  /**
   * Осколки разрушенного тайла с цветом материала.
   * @param {number} tileX Тайл X.
   * @param {number} tileY Тайл Y.
   * @param {string} tileId Идентификатор тайла.
   */
  Particles.burstTileDebrisAtTile = function (tileX, tileY, tileId) {
    var def = DATA.TILES[tileId];
    if (!def) {
      return;
    }
    var center = tileCenterPx(tileX, tileY);
    var base = hexToRgb01(def.pattern.base);
    var speck = hexToRgb01(def.pattern.speck);
    for (var i = 0; i < 12; i++) {
      var useBase = Math.random() < 0.5;
      var color = useBase ? base : speck;
      var angle = Math.random() * Math.PI * 2;
      var speed = 30 + Math.random() * 70;
      this.spawn({
        kind: 'shard',
        x: center.x + (Math.random() - 0.5) * 8,
        y: center.y + (Math.random() - 0.5) * 8,
        z: 4 + Math.random() * 6,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.5,
        vz: 90 + Math.random() * 120,
        gravity: DEFAULT_GRAVITY,
        bounce: 0.45,
        friction: 0.7,
        life: 0.9 + Math.random() * 0.7,
        size: 1.5 + Math.random() * 2,
        spin: (Math.random() - 0.5) * 12,
        r: Math.floor(color[0] * 255),
        g: Math.floor(color[1] * 255),
        b: Math.floor(color[2] * 255),
      });
    }
    this.spawn({
      kind: 'smoke',
      x: center.x, y: center.y, z: 2,
      vz: 14, life: 0.8, size: 5, growRate: 9,
      r: 140, g: 130, b: 120,
    });
  };

  /**
   * Искры удара инструментом по стене.
   * @param {number} tileX Тайл X.
   * @param {number} tileY Тайл Y.
   * @param {boolean} isStone Камень ли (белые искры) или земля (пыль).
   */
  Particles.hitSparksAtTile = function (tileX, tileY, isStone) {
    var center = tileCenterPx(tileX, tileY);
    var count = isStone ? 6 : 4;
    for (var i = 0; i < count; i++) {
      var angle = Math.random() * Math.PI * 2;
      var speed = 50 + Math.random() * 90;
      this.spawn({
        kind: 'spark',
        x: center.x, y: center.y, z: 6,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.5,
        vz: 40 + Math.random() * 80,
        gravity: DEFAULT_GRAVITY * 0.7,
        life: 0.25 + Math.random() * 0.2,
        size: 1.5,
        r: isStone ? 255 : 190,
        g: isStone ? 230 : 160,
        b: isStone ? 160 : 120,
        glow: true,
      });
    }
  };

  /**
   * Золотая вспышка критического удара.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  Particles.critBurst = function (px, py) {
    for (var i = 0; i < 10; i++) {
      var angle = (Math.PI * 2 * i) / 10;
      var speed = 90 + Math.random() * 60;
      this.spawn({
        kind: 'spark',
        x: px, y: py, z: 8,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.6,
        vz: 60 + Math.random() * 60,
        gravity: DEFAULT_GRAVITY * 0.5,
        life: 0.35,
        size: 2,
        r: 255, g: 220, b: 90,
        glow: true,
      });
    }
    this.spawn({
      kind: 'ring',
      x: px, y: py, size: 4, growRate: 90,
      life: 0.3, r: 255, g: 220, b: 110, glow: true,
    });
  };

  /**
   * Кольцо ударной волны.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {number} maxRadius Конечный радиус в пикселях.
   * @param {number[]} color RGB 0..255.
   */
  Particles.shockwave = function (px, py, maxRadius, color) {
    this.spawn({
      kind: 'ring',
      x: px, y: py,
      size: 6,
      growRate: maxRadius / 0.45,
      life: 0.45,
      r: color[0], g: color[1], b: color[2],
      glow: true,
    });
  };

  /**
   * Клуб дыма.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {number} size Начальный размер.
   */
  Particles.smokePuff = function (px, py, size) {
    this.spawn({
      kind: 'smoke',
      x: px, y: py, z: 4,
      vx: (Math.random() - 0.5) * 8,
      vz: 16 + Math.random() * 12,
      life: 1.4 + Math.random() * 0.8,
      size: size,
      growRate: 7,
      r: 120, g: 115, b: 110,
    });
  };

  /**
   * Полный эффект взрыва TNT: вспышка, кольцо, осколки, дым, тряска, hitStop.
   * @param {number} tileX Тайл X эпицентра.
   * @param {number} tileY Тайл Y эпицентра.
   * @param {number} radiusTiles Радиус в тайлах.
   */
  Particles.explosionAtTile = function (tileX, tileY, radiusTiles) {
    var center = tileCenterPx(tileX, tileY);
    var radiusPx = radiusTiles * TILE_PIXELS;
    this.spawn({
      kind: 'glow',
      x: center.x, y: center.y,
      size: radiusPx * 0.9,
      life: 0.22,
      r: 255, g: 240, b: 200,
      glow: true,
    });
    this.shockwave(center.x, center.y, radiusPx * 1.4, [255, 180, 90]);
    for (var i = 0; i < 26; i++) {
      var angle = Math.random() * Math.PI * 2;
      var speed = 60 + Math.random() * 160;
      this.spawn({
        kind: 'shard',
        x: center.x, y: center.y, z: 6,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.5,
        vz: 120 + Math.random() * 180,
        gravity: DEFAULT_GRAVITY,
        bounce: 0.4,
        friction: 0.65,
        life: 1 + Math.random(),
        size: 2 + Math.random() * 2.5,
        spin: (Math.random() - 0.5) * 16,
        r: 90 + Math.floor(Math.random() * 60),
        g: 80 + Math.floor(Math.random() * 40),
        b: 70,
      });
    }
    for (var s = 0; s < 8; s++) {
      this.spawn({
        kind: 'smoke',
        x: center.x + (Math.random() - 0.5) * radiusPx,
        y: center.y + (Math.random() - 0.5) * radiusPx * 0.6,
        z: 4 + Math.random() * 10,
        vz: 20 + Math.random() * 20,
        life: 1.6 + Math.random(),
        size: 8 + Math.random() * 8,
        growRate: 12,
        r: 90, g: 85, b: 80,
      });
    }
    for (var e = 0; e < 14; e++) {
      this.spawn({
        kind: 'ember',
        x: center.x + (Math.random() - 0.5) * radiusPx,
        y: center.y + (Math.random() - 0.5) * radiusPx * 0.5,
        z: 2,
        vx: (Math.random() - 0.5) * 40,
        vz: 30 + Math.random() * 50,
        life: 0.7 + Math.random() * 0.6,
        size: 1.5 + Math.random(),
        r: 255, g: 150 + Math.floor(Math.random() * 80), b: 50,
        glow: true,
      });
    }
    this.addScreenShake(12, 0.5);
    this.hitStop(0.06);
  };

  /**
   * Фиолетовый телепорт жемчугом Эндера: столбы частиц в двух точках.
   * @param {number} fromTileX Тайл X откуда.
   * @param {number} fromTileY Тайл Y откуда.
   * @param {number} toTileX Тайл X куда.
   * @param {number} toTileY Тайл Y куда.
   */
  Particles.enderTeleportAtTiles = function (fromTileX, fromTileY, toTileX, toTileY) {
    var from = tileCenterPx(fromTileX, fromTileY);
    var to = tileCenterPx(toTileX, toTileY);
    var points = [from, to];
    for (var pointIndex = 0; pointIndex < points.length; pointIndex++) {
      var point = points[pointIndex];
      for (var i = 0; i < 22; i++) {
        this.spawn({
          kind: 'ender',
          x: point.x, y: point.y,
          anchorX: point.x,
          anchorY: point.y - Math.random() * 14,
          orbitRadius: 4 + Math.random() * 12,
          orbitAngle: Math.random() * Math.PI * 2,
          spin: 3 + Math.random() * 5,
          vz: 12 + Math.random() * 26,
          z: Math.random() * 10,
          life: 0.6 + Math.random() * 0.7,
          size: 1.5 + Math.random() * 1.5,
          r: 170 + Math.floor(Math.random() * 50),
          g: 90 + Math.floor(Math.random() * 50),
          b: 255,
          glow: true,
        });
      }
      this.spawn({
        kind: 'glow',
        x: point.x, y: point.y - 8,
        size: 22, life: 0.35,
        r: 160, g: 100, b: 255,
        glow: true,
      });
      this.spawn({
        kind: 'ring',
        x: point.x, y: point.y,
        size: 3, growRate: 70, life: 0.4,
        r: 170, g: 110, b: 255,
        glow: true,
      });
    }
    if (window.CK.Lighting) {
      window.CK.Lighting.addTemporaryLight('ender_from', fromTileX, fromTileY, 4, [0.66, 0.44, 1.0], 0.6, 12);
      window.CK.Lighting.addTemporaryLight('ender_to', toTileX, toTileY, 5, [0.66, 0.44, 1.0], 0.8, 12);
    }
  };

  /**
   * Брызги воды при падении чего-либо.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  Particles.waterSplash = function (px, py) {
    for (var i = 0; i < 8; i++) {
      var angle = Math.random() * Math.PI * 2;
      var speed = 25 + Math.random() * 55;
      this.spawn({
        kind: 'splash',
        x: px, y: py, z: 1,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.4,
        vz: 70 + Math.random() * 90,
        gravity: DEFAULT_GRAVITY,
        bounce: 0,
        life: 0.5 + Math.random() * 0.3,
        size: 1.5,
        r: 130, g: 190, b: 220,
      });
    }
    this.spawn({
      kind: 'ripple',
      x: px, y: py,
      size: 3, growRate: 26, life: 0.9,
      r: 160, g: 210, b: 235,
    });
  };

  /**
   * Мини-всплеск при падении капли с потолка.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnDripSplash(px, py) {
    for (var i = 0; i < 3; i++) {
      Particles.spawn({
        kind: 'splash',
        x: px, y: py, z: 0.5,
        vx: (Math.random() - 0.5) * 30,
        vy: (Math.random() - 0.5) * 12,
        vz: 40 + Math.random() * 40,
        gravity: DEFAULT_GRAVITY,
        life: 0.3,
        size: 1,
        r: 140, g: 195, b: 225,
      });
    }
  }

  /**
   * Лопнувший пузырёк.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnBubblePop(px, py) {
    Particles.spawn({
      kind: 'ripple',
      x: px, y: py,
      size: 1.5, growRate: 14, life: 0.4,
      r: 170, g: 215, b: 235,
    });
  }

  /**
   * Искры подбора предмета.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  Particles.pickupSparkle = function (px, py) {
    for (var i = 0; i < 5; i++) {
      this.spawn({
        kind: 'spark',
        x: px + (Math.random() - 0.5) * 8,
        y: py + (Math.random() - 0.5) * 8,
        z: 4,
        vx: (Math.random() - 0.5) * 30,
        vy: -10 - Math.random() * 20,
        vz: 50 + Math.random() * 40,
        gravity: DEFAULT_GRAVITY * 0.4,
        life: 0.4,
        size: 1.5,
        r: 255, g: 245, b: 170,
        glow: true,
      });
    }
  };

  /**
   * Колонна света и рун при повышении уровня навыка.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  Particles.levelUpColumn = function (px, py) {
    for (var i = 0; i < 10; i++) {
      this.spawn({
        kind: 'rune',
        x: px + (Math.random() - 0.5) * 18,
        y: py + (Math.random() - 0.5) * 8,
        z: Math.random() * 10,
        vz: 26 + Math.random() * 24,
        spin: (Math.random() - 0.5) * 2,
        life: 1.2 + Math.random() * 0.6,
        size: 5 + Math.random() * 3,
        runeIndex: Math.floor(Math.random() * RUNE_GLYPHS.length),
        r: 255, g: 225, b: 120,
        glow: true,
      });
    }
    this.spawn({
      kind: 'glow',
      x: px, y: py - 10,
      size: 26, life: 0.8,
      r: 255, g: 235, b: 150,
      glow: true,
    });
    this.shockwave(px, py, 40, [255, 225, 130]);
  };

  /**
   * Зелёные крестики исцеления.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  Particles.healBurst = function (px, py) {
    for (var i = 0; i < 5; i++) {
      this.spawn({
        kind: 'heal',
        x: px + (Math.random() - 0.5) * 16,
        y: py + (Math.random() - 0.5) * 8,
        z: 6 + Math.random() * 8,
        vz: 20 + Math.random() * 16,
        life: 0.8 + Math.random() * 0.4,
        size: 3,
        r: 110, g: 235, b: 130,
        glow: true,
      });
    }
  };

  /**
   * Древние руны у Ядра/кристаллов.
   * @param {number} tileX Тайл X.
   * @param {number} tileY Тайл Y.
   */
  Particles.ancientRuneAtTile = function (tileX, tileY) {
    var center = tileCenterPx(tileX, tileY);
    this.spawn({
      kind: 'rune',
      x: center.x + (Math.random() - 0.5) * 10,
      y: center.y,
      z: 2,
      vz: 12 + Math.random() * 10,
      spin: (Math.random() - 0.5) * 1.2,
      life: 1.6,
      size: 4 + Math.random() * 3,
      runeIndex: Math.floor(Math.random() * RUNE_GLYPHS.length),
      r: 130, g: 230, b: 255,
      glow: true,
    });
  };

  /**
   * Универсальный всплывающий текст.
   * @param {string} text Текст.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {Object} [opts] {r,g,b,fontSize,isCrit,life}.
   */
  Particles.addFloatingText = function (text, px, py, opts) {
    var options = opts || {};
    this.spawn({
      kind: 'text',
      text: String(text),
      x: px + (Math.random() - 0.5) * 6,
      y: py - 10,
      vy: -34,
      life: options.life || 1.1,
      fontSize: options.fontSize || 10,
      isCrit: !!options.isCrit,
      r: options.r !== undefined ? options.r : 255,
      g: options.g !== undefined ? options.g : 255,
      b: options.b !== undefined ? options.b : 255,
    });
  };

  /**
   * Число урона (крит — крупнее и золотой).
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {number} amount Урон.
   * @param {boolean} isCrit Критический ли удар.
   */
  Particles.addDamageNumber = function (px, py, amount, isCrit) {
    this.addFloatingText(String(Math.round(amount)), px, py, {
      r: isCrit ? 255 : 255,
      g: isCrit ? 215 : 110,
      b: isCrit ? 80 : 100,
      fontSize: isCrit ? 14 : 10,
      isCrit: isCrit,
      life: isCrit ? 1.3 : 1.0,
    });
    if (isCrit) {
      this.critBurst(px, py);
      this.addScreenShake(3, 0.15);
      this.hitStop(0.04);
    }
  };

  /**
   * Текст опыта.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {number} amount Количество XP.
   * @param {string} skillName Название навыка.
   */
  Particles.addXpText = function (px, py, amount, skillName) {
    this.addFloatingText('+' + amount + ' ' + skillName, px, py - 8, {
      r: 130, g: 225, b: 255, fontSize: 8, life: 1.2,
    });
  };

  /**
   * Подпись подобранного лута.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {string} itemName Название предмета.
   * @param {number} count Количество.
   */
  Particles.addLootLabel = function (px, py, itemName, count) {
    this.addFloatingText('+' + count + ' ' + itemName, px, py, {
      r: 235, g: 235, b: 210, fontSize: 8, life: 1.4,
    });
  };

  /**
   * Текст исцеления.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @param {number} amount HP.
   */
  Particles.addHealText = function (px, py, amount) {
    this.addFloatingText('+' + Math.round(amount), px, py, {
      r: 120, g: 240, b: 140, fontSize: 10, life: 1.1,
    });
    this.healBurst(px, py);
  };

  /* ---------------------------------------------------------------------- */
  /* РЕНДЕР ЧАСТИЦ                                                           */
  /* ---------------------------------------------------------------------- */

  /**
   * Рисует тень псевдо-3D частицы на земле.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} p Частица.
   * @param {number} sx Экранный X.
   * @param {number} sy Экранный Y (земля).
   */
  function renderParticleShadow(ctx, p, sx, sy) {
    if (p.z <= 0.5) {
      return;
    }
    var shadowAlpha = 0.22 * clamp(1 - p.z / 48, 0, 1);
    if (shadowAlpha <= 0.01) {
      return;
    }
    ctx.fillStyle = 'rgba(0,0,0,' + shadowAlpha.toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(sx, sy + 1, p.size * 0.9, p.size * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * Рисует одну частицу в нормальном режиме композитинга.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} p Частица.
   * @param {number} sx Экранный X.
   * @param {number} sy Экранный Y с учётом z.
   */
  function renderNormalParticle(ctx, p, sx, sy) {
    var colorBase = 'rgba(' + p.r + ',' + p.g + ',' + p.b + ',';
    if (p.kind === 'shard' || p.kind === 'splash') {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(p.rotation);
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
      ctx.restore();
      return;
    }
    if (p.kind === 'smoke') {
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(sx, sy, p.size, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    if (p.kind === 'bubble') {
      ctx.strokeStyle = colorBase + (p.alpha * 0.8).toFixed(3) + ')';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(sx, sy, p.size, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    if (p.kind === 'ripple') {
      ctx.strokeStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(sx, sy, p.size, p.size * 0.45, 0, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    if (p.kind === 'drip') {
      ctx.fillStyle = colorBase + '0.85)';
      ctx.fillRect(sx - 0.5, sy - 2, 1, 3);
      return;
    }
    if (p.kind === 'ash') {
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.fillRect(sx - 1, sy - 1, 2, 2);
      return;
    }
    if (p.kind === 'spore' || p.kind === 'dust') {
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(sx, sy, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Рисует рунический глиф набором отрезков.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} p Частица-руна.
   * @param {number} sx Экранный X.
   * @param {number} sy Экранный Y.
   */
  function renderRuneGlyph(ctx, p, sx, sy) {
    var glyph = RUNE_GLYPHS[p.runeIndex % RUNE_GLYPHS.length];
    var segments = glyph.split('|');
    var scale = p.size / 6;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(p.rotation);
    ctx.strokeStyle = 'rgba(' + p.r + ',' + p.g + ',' + p.b + ',' + p.alpha.toFixed(3) + ')';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = 0; i < segments.length; i++) {
      var coords = segments[i].split(',');
      ctx.moveTo((Number(coords[0]) - 3) * scale, (Number(coords[1]) - 3) * scale);
      ctx.lineTo((Number(coords[2]) - 3) * scale, (Number(coords[3]) - 3) * scale);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Рисует одну аддитивную (светящуюся) частицу.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} p Частица.
   * @param {number} sx Экранный X.
   * @param {number} sy Экранный Y.
   */
  function renderAdditiveParticle(ctx, p, sx, sy) {
    var colorBase = 'rgba(' + p.r + ',' + p.g + ',' + p.b + ',';
    if (p.kind === 'spark') {
      ctx.strokeStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx - p.vx * 0.03, sy - (p.vy - p.vz) * 0.03);
      ctx.stroke();
      return;
    }
    if (p.kind === 'ring') {
      ctx.strokeStyle = colorBase + (p.alpha * 0.8).toFixed(3) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, p.size, p.size * 0.6, 0, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    if (p.kind === 'glow' || p.kind === 'firefly') {
      var glowAlpha = p.alpha;
      if (p.kind === 'firefly') {
        glowAlpha *= Math.max(0, Math.sin(Time.gameTime * 2.4 + p.seed));
      }
      if (glowAlpha <= 0.02) {
        return;
      }
      var gradient = ctx.createRadialGradient(sx, sy, 0, sx, sy, p.size * 3);
      gradient.addColorStop(0, colorBase + (glowAlpha * 0.8).toFixed(3) + ')');
      gradient.addColorStop(1, colorBase + '0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(sx - p.size * 3, sy - p.size * 3, p.size * 6, p.size * 6);
      return;
    }
    if (p.kind === 'ember') {
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.fillRect(sx - p.size / 2, sy - p.size / 2, p.size, p.size);
      return;
    }
    if (p.kind === 'rune') {
      renderRuneGlyph(ctx, p, sx, sy);
      return;
    }
    if (p.kind === 'ender') {
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.fillRect(sx - p.size / 2, sy - p.size / 2, p.size, p.size);
      ctx.fillStyle = colorBase + (p.alpha * 0.35).toFixed(3) + ')';
      ctx.fillRect(sx - p.size, sy - p.size, p.size * 2, p.size * 2);
      return;
    }
    if (p.kind === 'heal') {
      ctx.fillStyle = colorBase + p.alpha.toFixed(3) + ')';
      ctx.fillRect(sx - p.size / 2, sy - p.size * 1.5, p.size, p.size * 3);
      ctx.fillRect(sx - p.size * 1.5, sy - p.size / 2, p.size * 3, p.size);
    }
  }

  /**
   * Рисует всплывающий текст с обводкой и крит-пульсацией.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} p Частица-текст.
   * @param {number} sx Экранный X.
   * @param {number} sy Экранный Y.
   */
  function renderFloatingText(ctx, p, sx, sy) {
    var age = p.maxLife - p.life;
    var scale = 1;
    if (p.isCrit) {
      scale = 1 + 0.6 * Math.exp(-age * 8);
    }
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(scale, scale);
    ctx.font = 'bold ' + p.fontSize + 'px "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = p.alpha;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(7,8,12,0.9)';
    ctx.strokeText(p.text, 0, 0);
    ctx.fillStyle = 'rgb(' + p.r + ',' + p.g + ',' + p.b + ')';
    ctx.fillText(p.text, 0, 0);
    ctx.restore();
  }

  /**
   * Рендер всех частиц: тени, нормальный проход, аддитивный проход, текст.
   * @param {CanvasRenderingContext2D} ctx Экранный контекст.
   * @param {number} camX Камера X в пикселях (уже с тряской).
   * @param {number} camY Камера Y в пикселях.
   * @param {number} viewW Ширина вида.
   * @param {number} viewH Высота вида.
   */
  Particles.render = function (ctx, camX, camY, viewW, viewH) {
    var i;
    var p;
    var sx;
    var sy;
    for (i = 0; i < this.pool.length; i++) {
      p = this.pool[i];
      if (!p.active || p.kind === 'text') {
        continue;
      }
      sx = p.x - camX;
      sy = p.y - camY;
      if (sx < -PARTICLE_CULL_MARGIN || sx > viewW + PARTICLE_CULL_MARGIN ||
          sy < -PARTICLE_CULL_MARGIN || sy > viewH + PARTICLE_CULL_MARGIN) {
        continue;
      }
      if (p.kind === 'shard' || p.kind === 'splash') {
        renderParticleShadow(ctx, p, sx, sy);
      }
      renderNormalParticle(ctx, p, sx, sy - p.z);
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (i = 0; i < this.pool.length; i++) {
      p = this.pool[i];
      if (!p.active || !p.glow) {
        continue;
      }
      sx = p.x - camX;
      sy = p.y - camY - p.z;
      if (sx < -PARTICLE_CULL_MARGIN || sx > viewW + PARTICLE_CULL_MARGIN ||
          sy < -PARTICLE_CULL_MARGIN || sy > viewH + PARTICLE_CULL_MARGIN) {
        continue;
      }
      renderAdditiveParticle(ctx, p, sx, sy);
    }
    ctx.restore();
    for (i = 0; i < this.pool.length; i++) {
      p = this.pool[i];
      if (!p.active || p.kind !== 'text') {
        continue;
      }
      sx = p.x - camX;
      sy = p.y - camY;
      if (sx < -PARTICLE_CULL_MARGIN || sx > viewW + PARTICLE_CULL_MARGIN ||
          sy < -PARTICLE_CULL_MARGIN || sy > viewH + PARTICLE_CULL_MARGIN) {
        continue;
      }
      renderFloatingText(ctx, p, sx, sy);
    }
  };

  Events.on('tileBroken', function onTileBrokenParticles(payload) {
    Particles.burstTileDebrisAtTile(payload.x, payload.y, payload.tileId);
  });

  Events.on('tileHit', function onTileHitParticles(payload) {
    var tileId = World.getTile(payload.x, payload.y);
    var def = DATA.TILES[tileId];
    if (def) {
      Particles.hitSparksAtTile(payload.x, payload.y, def.tool === 'pickaxe');
    }
  });

  Events.on('explosion', function onExplosionParticles(payload) {
    Particles.explosionAtTile(payload.x, payload.y, payload.radius);
  });

  Events.on('rootBroken', function onRootBrokenParticles(payload) {
    Particles.burstTileDebrisAtTile(payload.x, payload.y, 'wood_wall');
  });

  /* ====================================================================== */
  /* CK.WEATHEREFFECTS — ЭМБИЕНТ БИОМОВ И АТМОСФЕРА МАШИН                    */
  /* ====================================================================== */

  /** @const {number} Интервал сэмплирования атмосферы, секунд. */
  var WEATHER_SAMPLE_INTERVAL = 0.12;

  /** @const {number} Число случайных точек вида за сэмпл. */
  var WEATHER_SAMPLES_PER_TICK = 20;

  /** @const {number} Интервал машинной атмосферы, секунд. */
  var MACHINE_AMBIENCE_INTERVAL = 0.5;

  /** @const {number} Лимит светлячков одновременно. */
  var MAX_FIREFLIES = 14;

  /** @const {number} Вероятность пылинки у Ядра на сэмпл. */
  var CORE_DUST_CHANCE = 0.30;

  /** @const {number} Вероятность споры у травы на сэмпл. */
  var SPORE_CHANCE = 0.16;

  /** @const {number} Вероятность уголька у лавы на сэмпл. */
  var EMBER_CHANCE = 0.34;

  /** @const {number} Вероятность пепла у лавы на сэмпл. */
  var ASH_CHANCE = 0.18;

  /** @const {number} Вероятность круга на воде на сэмпл. */
  var RIPPLE_CHANCE = 0.10;

  /** @const {number} Вероятность капли в пещере на сэмпл. */
  var DRIP_CHANCE = 0.05;

  /** @const {number} Вероятность светлячка в зарослях на сэмпл. */
  var FIREFLY_CHANCE = 0.08;

  /** @const {number} Вероятность руны у кристаллов на сэмпл. */
  var CRYSTAL_RUNE_CHANCE = 0.06;

  /**
   * Подсистема атмосферных эффектов.
   * @namespace
   */
  var WeatherEffects = {
    enabled: true,
    density: 1,
    sampleTimer: 0,
    machineTimer: 0,
    lastCamX: 0,
    lastCamY: 0,
    lastViewW: 960,
    lastViewH: 540,
  };
  window.CK.WeatherEffects = WeatherEffects;

  /**
   * Включает/выключает эмбиент.
   * @param {boolean} value Включён ли.
   */
  WeatherEffects.setEnabled = function (value) {
    this.enabled = !!value;
  };

  /**
   * Множитель плотности эффектов (настройки графики).
   * @param {number} value 0..2.
   */
  WeatherEffects.setDensity = function (value) {
    this.density = clamp(value, 0, 2);
  };

  /**
   * Пылинки в Зале Ядра.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnCoreDust(px, py) {
    Particles.spawn({
      kind: 'dust',
      x: px, y: py, z: 4 + Math.random() * 14,
      vx: (Math.random() - 0.5) * 5,
      vy: (Math.random() - 0.5) * 4,
      life: 3 + Math.random() * 3,
      size: 0.8 + Math.random() * 0.8,
      r: 150, g: 220, b: 235,
    });
  }

  /**
   * Споры грибов в зарослях.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnMushroomSpore(px, py) {
    Particles.spawn({
      kind: 'spore',
      x: px, y: py, z: 1,
      vz: 5 + Math.random() * 7,
      life: 3.5 + Math.random() * 2.5,
      size: 1 + Math.random(),
      r: 150, g: 220, b: 140,
    });
  }

  /**
   * Уголёк над лавой.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnLavaEmber(px, py) {
    Particles.spawn({
      kind: 'ember',
      x: px, y: py, z: 1,
      vx: (Math.random() - 0.5) * 14,
      vy: -2 - Math.random() * 4,
      vz: 18 + Math.random() * 26,
      life: 1 + Math.random() * 1.2,
      size: 1 + Math.random() * 1.4,
      r: 255, g: 140 + Math.floor(Math.random() * 90), b: 40,
      glow: true,
    });
  }

  /**
   * Падающий пепел у лавовых разломов.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnLavaAsh(px, py) {
    Particles.spawn({
      kind: 'ash',
      x: px, y: py, z: 24 + Math.random() * 16,
      vx: (Math.random() - 0.5) * 6,
      vz: 6 + Math.random() * 6,
      life: 3 + Math.random() * 2,
      size: 1,
      r: 120, g: 105, b: 100,
    });
  }

  /**
   * Круг на воде.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnWaterRipple(px, py) {
    Particles.spawn({
      kind: 'ripple',
      x: px, y: py,
      size: 1.5, growRate: 9 + Math.random() * 8,
      life: 1.2 + Math.random() * 0.6,
      r: 150, g: 205, b: 230,
    });
  }

  /**
   * Капля с потолка пещеры.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnCeilingDrip(px, py) {
    Particles.spawn({
      kind: 'drip',
      x: px, y: py,
      z: 26 + Math.random() * 10,
      vz: 0,
      life: 2,
      size: 1,
      r: 140, g: 195, b: 225,
    });
  }

  /**
   * Светлячок в зарослях (частица + источник света через Lighting).
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   */
  function spawnFirefly(px, py) {
    Particles.spawn({
      kind: 'firefly',
      x: px, y: py, z: 6,
      vx: (Math.random() - 0.5) * 8,
      vy: (Math.random() - 0.5) * 6,
      life: 6 + Math.random() * 6,
      size: 1.2,
      r: 190, g: 255, b: 130,
      glow: true,
    });
  }

  /**
   * Один сэмпл атмосферы в случайной точке вида.
   * @param {number} camX Камера X в пикселях.
   * @param {number} camY Камера Y в пикселях.
   * @param {number} viewW Ширина вида.
   * @param {number} viewH Высота вида.
   */
  function sampleAmbiencePoint(camX, camY, viewW, viewH) {
    var px = camX + Math.random() * viewW;
    var py = camY + Math.random() * viewH;
    var tileX = Math.floor(px / TILE_PIXELS);
    var tileY = Math.floor(py / TILE_PIXELS);
    if (tileX < 0 || tileY < 0 || tileX >= World.SIZE || tileY >= World.SIZE) {
      return;
    }
    if (Lighting.ready && !Lighting.isExplored(tileX, tileY)) {
      return;
    }
    var tileId = World.getTile(tileX, tileY);
    var biome = Lighting.biomeAt(tileX, tileY);
    var roll = Math.random();
    if (biome === BIOME_CORE && roll < CORE_DUST_CHANCE * WeatherEffects.density) {
      spawnCoreDust(px, py);
      if (Math.random() < CRYSTAL_RUNE_CHANCE) {
        Particles.ancientRuneAtTile(tileX, tileY);
      }
      return;
    }
    if (tileId === 'lava') {
      if (roll < EMBER_CHANCE * WeatherEffects.density) {
        spawnLavaEmber(px, py);
      }
      return;
    }
    if (biome === BIOME_LAVA && roll < ASH_CHANCE * WeatherEffects.density) {
      spawnLavaAsh(px, py);
      return;
    }
    if (tileId === 'water' || tileId === 'deep_water') {
      if (roll < RIPPLE_CHANCE * WeatherEffects.density) {
        spawnWaterRipple(px, py);
      }
      return;
    }
    if (tileId === 'ore_crystal' || tileId === 'ore_diamond') {
      if (roll < CRYSTAL_RUNE_CHANCE * WeatherEffects.density) {
        Particles.ancientRuneAtTile(tileX, tileY);
      }
      return;
    }
    if (biome === BIOME_OVERGROWN) {
      if (roll < SPORE_CHANCE * WeatherEffects.density) {
        spawnMushroomSpore(px, py);
      } else if (roll < SPORE_CHANCE + FIREFLY_CHANCE &&
                 Particles.countKind('firefly') < MAX_FIREFLIES) {
        spawnFirefly(px, py);
      }
      return;
    }
    if (World.getTileDef(tileX, tileY).solid) {
      return;
    }
    var above = World.getTile(tileX, tileY - 1);
    if (DATA.TILES[above].solid && roll < DRIP_CHANCE * WeatherEffects.density) {
      spawnCeilingDrip(px, py);
    }
  }

  /**
   * Атмосфера машин: дым печей, искры буров, искры фитиля TNT,
   * пузырьки котелков, потрескивание печей рядом со слушателем.
   */
  function updateMachineAmbience() {
    var camMinX = WeatherEffects.lastCamX - 32;
    var camMaxX = WeatherEffects.lastCamX + WeatherEffects.lastViewW + 32;
    var camMinY = WeatherEffects.lastCamY - 32;
    var camMaxY = WeatherEffects.lastCamY + WeatherEffects.lastViewH + 32;
    World.objects.forEach(function (obj) {
      var center = tileCenterPx(obj.x, obj.y);
      if (center.x < camMinX || center.x > camMaxX || center.y < camMinY || center.y > camMaxY) {
        return;
      }
      if (Lighting.ready && !Lighting.isExplored(obj.x, obj.y)) {
        return;
      }
      if (obj.type === 'furnace' && obj.burn > 0) {
        if (Math.random() < 0.6 * WeatherEffects.density) {
          Particles.smokePuff(center.x + 2, center.y - 6, 2.5);
        }
        if (Math.random() < 0.3) {
          Particles.spawn({
            kind: 'ember',
            x: center.x, y: center.y + 2, z: 5,
            vx: (Math.random() - 0.5) * 8,
            vz: 14 + Math.random() * 10,
            life: 0.5,
            size: 1,
            r: 255, g: 170, b: 60,
            glow: true,
          });
        }
        if (window.CK.Audio && Math.random() < 0.25) {
          window.CK.Audio.playAt('furnace_crackle', obj.x, obj.y);
        }
      } else if (obj.type === 'drill' && obj.active && Math.random() < 0.5) {
        Particles.hitSparksAtTile(obj.x, obj.y, true);
      } else if (obj.type === 'tnt' && Math.random() < 0.8) {
        Particles.spawn({
          kind: 'spark',
          x: center.x - 1, y: center.y - 7, z: 9,
          vx: (Math.random() - 0.5) * 24,
          vy: -6,
          vz: 30 + Math.random() * 30,
          gravity: DEFAULT_GRAVITY * 0.5,
          life: 0.3,
          size: 1.2,
          r: 255, g: 220, b: 130,
          glow: true,
        });
      } else if (obj.type === 'station' && obj.station === 'cooking_pot' && Math.random() < 0.2) {
        Particles.spawn({
          kind: 'bubble',
          x: center.x + (Math.random() - 0.5) * 8,
          y: center.y - 2, z: 6,
          vz: 8 + Math.random() * 6,
          life: 0.7 + Math.random() * 0.5,
          size: 1 + Math.random(),
          r: 200, g: 220, b: 230,
        });
      }
    });
  }

  /**
   * Кадровое обновление атмосферы. Стоит на паузе вместе со временем.
   * @param {number} rawDt Реальный dt (не используется напрямую).
   * @param {number} camX Камера X в пикселях.
   * @param {number} camY Камера Y в пикселях.
   * @param {number} viewW Ширина вида.
   * @param {number} viewH Высота вида.
   */
  WeatherEffects.update = function (rawDt, camX, camY, viewW, viewH) {
    if (!this.enabled || !World.ready) {
      return;
    }
    var dt = Time.lastScaledDt;
    if (dt <= 0) {
      return;
    }
    this.lastCamX = camX;
    this.lastCamY = camY;
    this.lastViewW = viewW;
    this.lastViewH = viewH;
    this.sampleTimer += dt;
    if (this.sampleTimer >= WEATHER_SAMPLE_INTERVAL) {
      this.sampleTimer = 0;
      var samples = Math.floor(WEATHER_SAMPLES_PER_TICK * this.density);
      for (var i = 0; i < samples; i++) {
        sampleAmbiencePoint(camX, camY, viewW, viewH);
      }
    }
    this.machineTimer += dt;
    if (this.machineTimer >= MACHINE_AMBIENCE_INTERVAL) {
      this.machineTimer = 0;
      updateMachineAmbience();
    }
  };

  /* ====================================================================== */
  /* CK.AUDIO — ПРОЦЕДУРНЫЙ СИНТЕЗАТОР WEB AUDIO + MUSIC SEQUENCER           */
  /* ====================================================================== */

  /** @const {number} Горизонт планирования нот секвенсора, секунд. */
  var MUSIC_LOOKAHEAD = 0.18;

  /** @const {number} Интервал таймера секвенсора, мс. */
  var MUSIC_SCHEDULER_INTERVAL_MS = 40;

  /** @const {number} Длительность кроссфейда дорожек, секунд. */
  var MUSIC_CROSSFADE_SECONDS = 4;

  /** @const {number} Радиус слышимости позиционных звуков, тайлов. */
  var HEARING_RADIUS = 24;

  /** @const {number} Минимальный интервал одинаковых SFX, секунд. */
  var SFX_THROTTLE_SECONDS = 0.05;

  /** @const {string} Ключ localStorage для настроек звука. */
  var AUDIO_SETTINGS_KEY = 'ck_audio_v1';

  /** @const {number} Полутонов в октаве. */
  var SEMITONES_PER_OCTAVE = 12;

  /**
   * Подсистема аудио.
   * @namespace
   */
  var Audio = {
    ctx: null,
    masterGain: null,
    sfxBus: null,
    musicBus: null,
    delaySend: null,
    noiseBuffer: null,
    unlocked: false,
    muted: false,
    masterVolume: 0.8,
    sfxVolume: 0.9,
    musicVolume: 0.55,
    listenerX: 128,
    listenerY: 128,
    lastPlayed: {},
    autoBiome: true,
    combat: false,
    sequencer: null,
  };
  window.CK.Audio = Audio;

  /**
   * Загружает настройки громкости из localStorage (безопасно для file://).
   */
  function loadAudioSettings() {
    try {
      var raw = window.localStorage.getItem(AUDIO_SETTINGS_KEY);
      if (!raw) {
        return;
      }
      var parsed = JSON.parse(raw);
      if (typeof parsed.master === 'number') {
        Audio.masterVolume = clamp(parsed.master, 0, 1);
      }
      if (typeof parsed.sfx === 'number') {
        Audio.sfxVolume = clamp(parsed.sfx, 0, 1);
      }
      if (typeof parsed.music === 'number') {
        Audio.musicVolume = clamp(parsed.music, 0, 1);
      }
      if (typeof parsed.muted === 'boolean') {
        Audio.muted = parsed.muted;
      }
    } catch (err) {
      console.warn('[CK.Audio] Настройки не загружены:', err.message);
    }
  }

  /**
   * Сохраняет настройки громкости.
   */
  function saveAudioSettings() {
    try {
      window.localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify({
        master: Audio.masterVolume,
        sfx: Audio.sfxVolume,
        music: Audio.musicVolume,
        muted: Audio.muted,
      }));
    } catch (err) {
      console.warn('[CK.Audio] Настройки не сохранены:', err.message);
    }
  }

  /**
   * Применяет громкости к шинам с плавным рампом.
   */
  function applyVolumes() {
    if (!Audio.ctx) {
      return;
    }
    var now = Audio.ctx.currentTime;
    var masterTarget = Audio.muted ? 0 : Audio.masterVolume;
    Audio.masterGain.gain.setTargetAtTime(masterTarget, now, 0.05);
    Audio.sfxBus.gain.setTargetAtTime(Audio.sfxVolume, now, 0.05);
    Audio.musicBus.gain.setTargetAtTime(Audio.musicVolume, now, 0.05);
  }

  /**
   * Создаёт AudioContext и граф шин по первому жесту пользователя.
   */
  function unlockAudio() {
    if (Audio.unlocked) {
      if (Audio.ctx && Audio.ctx.state === 'suspended') {
        Audio.ctx.resume();
      }
      return;
    }
    var ContextClass = window.AudioContext || window.webkitAudioContext;
    if (!ContextClass) {
      console.warn('[CK.Audio] Web Audio API недоступен.');
      return;
    }
    Audio.ctx = new ContextClass();
    var compressor = Audio.ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 24;
    compressor.ratio.value = 8;
    compressor.connect(Audio.ctx.destination);
    Audio.masterGain = Audio.ctx.createGain();
    Audio.masterGain.connect(compressor);
    Audio.sfxBus = Audio.ctx.createGain();
    Audio.sfxBus.connect(Audio.masterGain);
    Audio.musicBus = Audio.ctx.createGain();
    Audio.musicBus.connect(Audio.masterGain);
    var delayNode = Audio.ctx.createDelay(1.2);
    delayNode.delayTime.value = 0.42;
    var feedbackGain = Audio.ctx.createGain();
    feedbackGain.gain.value = 0.34;
    var delayFilter = Audio.ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = 1900;
    var wetGain = Audio.ctx.createGain();
    wetGain.gain.value = 0.3;
    Audio.delaySend = Audio.ctx.createGain();
    Audio.delaySend.gain.value = 1;
    Audio.delaySend.connect(delayNode);
    delayNode.connect(delayFilter);
    delayFilter.connect(feedbackGain);
    feedbackGain.connect(delayNode);
    delayFilter.connect(wetGain);
    wetGain.connect(Audio.musicBus);
    var sampleRate = Audio.ctx.sampleRate;
    var bufferLength = Math.floor(sampleRate * 2);
    Audio.noiseBuffer = Audio.ctx.createBuffer(1, bufferLength, sampleRate);
    var channel = Audio.noiseBuffer.getChannelData(0);
    var noiseRand = mulberry32(0x6A09E667);
    for (var i = 0; i < bufferLength; i++) {
      channel[i] = noiseRand() * 2 - 1;
    }
    Audio.unlocked = true;
    applyVolumes();
    Audio.sequencer.start();
    Events.emit('audioUnlocked', {});
  }

  /**
   * Инициализация аудио: настройки, разблокировка по жесту, события мира.
   */
  Audio.init = function () {
    loadAudioSettings();
    var unlockHandler = function onFirstGesture() {
      unlockAudio();
      document.removeEventListener('pointerdown', unlockHandler);
      document.removeEventListener('keydown', unlockHandler);
    };
    document.addEventListener('pointerdown', unlockHandler);
    document.addEventListener('keydown', unlockHandler);
    this.sequencer = createMusicSequencer();
    bindAudioEvents();
  };

  /**
   * Устанавливает позицию слушателя в тайлах.
   * @param {number} x Тайл X.
   * @param {number} y Тайл Y.
   */
  Audio.setListener = function (x, y) {
    if (isFinite(x) && isFinite(y)) {
      this.listenerX = x;
      this.listenerY = y;
    }
  };

  /**
   * Мастер-громкость.
   * @param {number} value 0..1.
   */
  Audio.setMasterVolume = function (value) {
    this.masterVolume = clamp(value, 0, 1);
    applyVolumes();
    saveAudioSettings();
  };

  /**
   * Громкость эффектов.
   * @param {number} value 0..1.
   */
  Audio.setSfxVolume = function (value) {
    this.sfxVolume = clamp(value, 0, 1);
    applyVolumes();
    saveAudioSettings();
  };

  /**
   * Громкость музыки.
   * @param {number} value 0..1.
   */
  Audio.setMusicVolume = function (value) {
    this.musicVolume = clamp(value, 0, 1);
    applyVolumes();
    saveAudioSettings();
  };

  /**
   * Переключает полный mute (кнопка настроек).
   * @returns {boolean} Новое состояние mute.
   */
  Audio.toggleMute = function () {
    this.muted = !this.muted;
    applyVolumes();
    saveAudioSettings();
    Events.emit('audioMuteChanged', { muted: this.muted });
    return this.muted;
  };

  /**
   * Создаёт паннер с фолбэком, если StereoPanner недоступен.
   * @param {number} pan Панорама -1..1.
   * @returns {AudioNode|null} Узел панорамы.
   */
  function createPanner(pan) {
    if (!Audio.ctx) {
      return null;
    }
    if (typeof Audio.ctx.createStereoPanner === 'function') {
      var panner = Audio.ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      return panner;
    }
    return null;
  }

  /**
   * Планирует осцилляторную ноту с огибающей.
   * @param {Object} opts {type,freq,endFreq,time,duration,gain,attack,pan,bus,detune}.
   */
  function scheduleOscillator(opts) {
    if (!Audio.ctx || !Audio.unlocked) {
      return;
    }
    var ctx = Audio.ctx;
    var startTime = Math.max(ctx.currentTime, opts.time || ctx.currentTime);
    var duration = Math.max(0.02, opts.duration || 0.2);
    var gainValue = Math.max(AUDIO_EPSILON, opts.gain !== undefined ? opts.gain : 0.2);
    var attack = Math.max(0.002, opts.attack || 0.005);
    var osc = ctx.createOscillator();
    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(20, opts.freq || 440), startTime);
    if (opts.endFreq && opts.endFreq > 0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.endFreq), startTime + duration);
    }
    if (opts.detune) {
      osc.detune.value = opts.detune;
    }
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(AUDIO_EPSILON, startTime);
    gainNode.gain.exponentialRampToValueAtTime(gainValue, startTime + attack);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, startTime + duration);
    osc.connect(gainNode);
    var tail = gainNode;
    var panner = createPanner(opts.pan || 0);
    if (panner) {
      gainNode.connect(panner);
      tail = panner;
    }
    tail.connect(opts.bus || Audio.sfxBus);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.05);
  }

  /**
   * Планирует шумовой всплеск через фильтр с огибающей.
   * @param {Object} opts {time,duration,gain,filterType,freq,endFreq,q,pan,bus,attack}.
   */
  function scheduleNoise(opts) {
    if (!Audio.ctx || !Audio.unlocked || !Audio.noiseBuffer) {
      return;
    }
    var ctx = Audio.ctx;
    var startTime = Math.max(ctx.currentTime, opts.time || ctx.currentTime);
    var duration = Math.max(0.02, opts.duration || 0.2);
    var gainValue = Math.max(AUDIO_EPSILON, opts.gain !== undefined ? opts.gain : 0.2);
    var attack = Math.max(0.002, opts.attack || 0.004);
    var source = ctx.createBufferSource();
    source.buffer = Audio.noiseBuffer;
    source.loop = true;
    var filter = ctx.createBiquadFilter();
    filter.type = opts.filterType || 'lowpass';
    filter.frequency.setValueAtTime(Math.max(40, opts.freq || 1000), startTime);
    if (opts.endFreq && opts.endFreq > 0) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, opts.endFreq), startTime + duration);
    }
    filter.Q.value = opts.q !== undefined ? opts.q : 0.8;
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(AUDIO_EPSILON, startTime);
    gainNode.gain.exponentialRampToValueAtTime(gainValue, startTime + attack);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, startTime + duration);
    source.connect(filter);
    filter.connect(gainNode);
    var tail = gainNode;
    var panner = createPanner(opts.pan || 0);
    if (panner) {
      gainNode.connect(panner);
      tail = panner;
    }
    tail.connect(opts.bus || Audio.sfxBus);
    source.start(startTime);
    source.stop(startTime + duration + 0.05);
  }

  /**
   * MIDI-нота в герцы.
   * @param {number} midi Номер ноты.
   * @returns {number} Частота.
   */
  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / SEMITONES_PER_OCTAVE);
  }

  /* ---------------------------------------------------------------------- */
  /* 48 ПРОЦЕДУРНЫХ ЗВУКОВ                                                   */
  /* ---------------------------------------------------------------------- */

  /** Копание земли: мягкий низкий шорох. @param {Object} [o] {gain,pan}. */
  Audio.playDigDirt = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.12, gain: 0.25 * g, filterType: 'lowpass', freq: 500, endFreq: 180, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 110, endFreq: 60, duration: 0.1, gain: 0.12 * g, pan: opts.pan });
  };

  /** Копание камня: звонкий стук. @param {Object} [o] Опции. */
  Audio.playDigStone = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.07, gain: 0.3 * g, filterType: 'bandpass', freq: 2400, q: 2, pan: opts.pan });
    scheduleOscillator({ type: 'square', freq: 320, endFreq: 140, duration: 0.06, gain: 0.08 * g, pan: opts.pan });
  };

  /** Копание глины: влажный чавк. @param {Object} [o] Опции. */
  Audio.playDigClay = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.14, gain: 0.22 * g, filterType: 'lowpass', freq: 700, endFreq: 250, q: 3, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 180, endFreq: 90, duration: 0.12, gain: 0.1 * g, pan: opts.pan });
  };

  /** Рубка дерева: сухой тук. @param {Object} [o] Опции. */
  Audio.playDigWood = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'triangle', freq: 220, endFreq: 110, duration: 0.09, gain: 0.2 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.05, gain: 0.14 * g, filterType: 'bandpass', freq: 1200, q: 1.5, pan: opts.pan });
  };

  /** Добыча кристалла: стеклянный звон. @param {Object} [o] Опции. */
  Audio.playDigCrystal = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 1240, endFreq: 1100, duration: 0.16, gain: 0.12 * g, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 1860, duration: 0.12, gain: 0.06 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.05, gain: 0.1 * g, filterType: 'highpass', freq: 4000, pan: opts.pan });
  };

  /** Добыча обсидиана: глухой тяжёлый удар. @param {Object} [o] Опции. */
  Audio.playDigObsidian = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 90, endFreq: 45, duration: 0.18, gain: 0.24 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.1, gain: 0.16 * g, filterType: 'lowpass', freq: 900, endFreq: 200, pan: opts.pan });
  };

  /** Разрушение улья: хруст сот. @param {Object} [o] Опции. */
  Audio.playDigHive = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.12, gain: 0.2 * g, filterType: 'bandpass', freq: 900, q: 4, pan: opts.pan });
    scheduleOscillator({ type: 'sawtooth', freq: 260, endFreq: 170, duration: 0.08, gain: 0.05 * g, pan: opts.pan });
  };

  /** Полное разрушение тайла: рассыпание. @param {Object} [o] Опции. */
  Audio.playTileBreak = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.22, gain: 0.3 * g, filterType: 'lowpass', freq: 1600, endFreq: 300, pan: opts.pan });
    scheduleOscillator({ type: 'triangle', freq: 160, endFreq: 70, duration: 0.16, gain: 0.14 * g, pan: opts.pan });
  };

  /** Взмах оружием: свист воздуха. @param {Object} [o] Опции. */
  Audio.playSwing = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.14, gain: 0.14 * g, filterType: 'bandpass', freq: 600, endFreq: 2200, q: 1.2, attack: 0.05, pan: opts.pan });
  };

  /** Попадание мечом: плотный шлепок. @param {Object} [o] Опции. */
  Audio.playSwordHit = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.08, gain: 0.26 * g, filterType: 'lowpass', freq: 1400, endFreq: 400, pan: opts.pan });
    scheduleOscillator({ type: 'square', freq: 200, endFreq: 90, duration: 0.07, gain: 0.1 * g, pan: opts.pan });
  };

  /** Критический удар: звонкий акцент. @param {Object} [o] Опции. */
  Audio.playCrit = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'square', freq: 880, endFreq: 440, duration: 0.1, gain: 0.12 * g, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 1760, duration: 0.14, gain: 0.1 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.06, gain: 0.2 * g, filterType: 'highpass', freq: 3000, pan: opts.pan });
  };

  /** Выстрел из лука: тетива и свист. @param {Object} [o] Опции. */
  Audio.playBowShot = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'triangle', freq: 340, endFreq: 180, duration: 0.08, gain: 0.16 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.18, gain: 0.1 * g, filterType: 'bandpass', freq: 1800, endFreq: 3600, q: 2, attack: 0.04, pan: opts.pan });
  };

  /** Попадание стрелы: короткий тук. @param {Object} [o] Опции. */
  Audio.playArrowHit = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'triangle', freq: 260, endFreq: 120, duration: 0.06, gain: 0.18 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.04, gain: 0.12 * g, filterType: 'bandpass', freq: 1500, q: 2, pan: opts.pan });
  };

  /** Урон игроку: приглушённый ох. @param {Object} [o] Опции. */
  Audio.playHurt = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sawtooth', freq: 220, endFreq: 110, duration: 0.16, gain: 0.12 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.1, gain: 0.14 * g, filterType: 'lowpass', freq: 800, endFreq: 300, pan: opts.pan });
  };

  /** Гибель врага: нисходящий распад. @param {Object} [o] Опции. */
  Audio.playEnemyDie = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sawtooth', freq: 300, endFreq: 60, duration: 0.3, gain: 0.12 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.24, gain: 0.16 * g, filterType: 'lowpass', freq: 1200, endFreq: 200, pan: opts.pan });
  };

  /** Прыжок слизня: пружинистый бойнг. @param {Object} [o] Опции. */
  Audio.playSlimeBounce = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 180, endFreq: 420, duration: 0.12, gain: 0.16 * g, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 90, endFreq: 210, duration: 0.12, gain: 0.1 * g, pan: opts.pan });
  };

  /** Заброс удочки: свист лески. @param {Object} [o] Опции. */
  Audio.playFishingCast = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.3, gain: 0.1 * g, filterType: 'bandpass', freq: 900, endFreq: 3200, q: 3, attack: 0.1, pan: opts.pan });
  };

  /** Всплеск поплавка. @param {Object} [o] Опции. */
  Audio.playFishingSplash = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.2, gain: 0.22 * g, filterType: 'lowpass', freq: 2200, endFreq: 500, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 300, endFreq: 120, duration: 0.12, gain: 0.08 * g, pan: opts.pan });
  };

  /** Поклёвка: двойной бултых. @param {Object} [o] Опции. */
  Audio.playFishingBite = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'sine', freq: 520, endFreq: 380, duration: 0.06, gain: 0.14 * g, time: now, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 620, endFreq: 440, duration: 0.06, gain: 0.14 * g, time: now + 0.09, pan: opts.pan });
  };

  /** Подсечка: трещотка катушки. @param {Object} [o] Опции. */
  Audio.playFishingReel = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    for (var i = 0; i < 5; i++) {
      scheduleNoise({ time: now + i * 0.05, duration: 0.03, gain: 0.1 * g, filterType: 'bandpass', freq: 2600, q: 5, pan: opts.pan });
    }
  };

  /** Ковка на наковальне: металлический clang. @param {Object} [o] Опции. */
  Audio.playAnvilForge = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'square', freq: 523, duration: 0.2, gain: 0.08 * g, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 1244, duration: 0.28, gain: 0.09 * g, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 2081, duration: 0.16, gain: 0.05 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.05, gain: 0.2 * g, filterType: 'highpass', freq: 3500, pan: opts.pan });
  };

  /** Потрескивание печи. @param {Object} [o] Опции. */
  Audio.playFurnaceCrackle = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleNoise({ duration: 0.3, gain: 0.06 * g, filterType: 'lowpass', freq: 420, pan: opts.pan });
    for (var i = 0; i < 3; i++) {
      scheduleNoise({ time: now + Math.random() * 0.25, duration: 0.02, gain: 0.08 * g, filterType: 'bandpass', freq: 1800 + Math.random() * 1600, q: 6, pan: opts.pan });
    }
  };

  /** Плавка завершена: шипение и слиток. @param {Object} [o] Опции. */
  Audio.playSmeltDone = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.35, gain: 0.14 * g, filterType: 'highpass', freq: 2600, endFreq: 5200, attack: 0.05, pan: opts.pan });
    scheduleOscillator({ type: 'triangle', freq: 660, duration: 0.16, gain: 0.1 * g, pan: opts.pan });
  };

  /** Кипение котелка: бульки. @param {Object} [o] Опции. */
  Audio.playCookingBubble = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    for (var i = 0; i < 4; i++) {
      scheduleOscillator({
        type: 'sine',
        freq: 280 + Math.random() * 320,
        endFreq: 500 + Math.random() * 300,
        duration: 0.07,
        gain: 0.07 * g,
        time: now + i * 0.08 + Math.random() * 0.03,
        pan: opts.pan,
      });
    }
  };

  /** Еда: три хруста. @param {Object} [o] Опции. */
  Audio.playEat = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    for (var i = 0; i < 3; i++) {
      scheduleNoise({ time: now + i * 0.12, duration: 0.06, gain: 0.18 * g, filterType: 'lowpass', freq: 900, endFreq: 400, pan: opts.pan });
    }
  };

  /** Питьё: глотки. @param {Object} [o] Опции. */
  Audio.playDrink = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    for (var i = 0; i < 3; i++) {
      scheduleOscillator({ type: 'sine', freq: 200 + i * 40, endFreq: 120, duration: 0.09, gain: 0.1 * g, time: now + i * 0.14, pan: opts.pan });
    }
  };

  /** Подбор предмета: восходящий дзынь. @param {Object} [o] Опции. */
  Audio.playPickup = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'triangle', freq: 660, duration: 0.06, gain: 0.12 * g, time: now, pan: opts.pan });
    scheduleOscillator({ type: 'triangle', freq: 990, duration: 0.09, gain: 0.12 * g, time: now + 0.06, pan: opts.pan });
  };

  /** Крафт: тук и колокольчик. @param {Object} [o] Опции. */
  Audio.playCraft = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleNoise({ duration: 0.05, gain: 0.14 * g, filterType: 'bandpass', freq: 1100, q: 2, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 1320, duration: 0.14, gain: 0.09 * g, time: now + 0.05, pan: opts.pan });
  };

  /** Установка блока: глухой тук. @param {Object} [o] Опции. */
  Audio.playPlace = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 140, endFreq: 80, duration: 0.08, gain: 0.18 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.04, gain: 0.1 * g, filterType: 'lowpass', freq: 600, pan: opts.pan });
  };

  /** Повышение уровня: восходящее арпеджио. @param {Object} [o] Опции. */
  Audio.playLevelUp = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    var notes = [60, 64, 67, 72];
    for (var i = 0; i < notes.length; i++) {
      scheduleOscillator({ type: 'sine', freq: midiToFreq(notes[i]), duration: 0.22, gain: 0.12 * g, time: now + i * 0.09, pan: opts.pan });
      scheduleOscillator({ type: 'sine', freq: midiToFreq(notes[i]) * 2, duration: 0.14, gain: 0.05 * g, time: now + i * 0.09, pan: opts.pan });
    }
  };

  /** Достижение: двойной фанфарный звон. @param {Object} [o] Опции. */
  Audio.playAchievement = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'triangle', freq: midiToFreq(67), duration: 0.18, gain: 0.12 * g, time: now, pan: opts.pan });
    scheduleOscillator({ type: 'triangle', freq: midiToFreq(72), duration: 0.3, gain: 0.12 * g, time: now + 0.14, pan: opts.pan });
    scheduleNoise({ time: now + 0.14, duration: 0.25, gain: 0.05 * g, filterType: 'highpass', freq: 5000, attack: 0.08, pan: opts.pan });
  };

  /** Рык босса: низкий рык с рычанием. @param {Object} [o] Опции. */
  Audio.playBossRoar = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sawtooth', freq: 75, endFreq: 42, duration: 0.9, gain: 0.16 * g, attack: 0.08, pan: opts.pan });
    scheduleOscillator({ type: 'sawtooth', freq: 78, endFreq: 45, duration: 0.9, gain: 0.12 * g, attack: 0.08, detune: 12, pan: opts.pan });
    scheduleNoise({ duration: 0.8, gain: 0.14 * g, filterType: 'lowpass', freq: 600, endFreq: 150, q: 2, attack: 0.1, pan: opts.pan });
  };

  /** ШИПЕНИЕ КРИПЕРА перед взрывом: узнаваемое «шшшш». @param {Object} [o] Опции. */
  Audio.playCreeperFuse = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleNoise({
      duration: 1.4, gain: 0.22 * g,
      filterType: 'bandpass', freq: 3400, endFreq: 900, q: 1.4,
      attack: 0.15, pan: opts.pan,
    });
    for (var i = 0; i < 10; i++) {
      scheduleNoise({
        time: now + 0.1 + i * 0.13,
        duration: 0.02,
        gain: 0.08 * g,
        filterType: 'highpass',
        freq: 5000,
        pan: opts.pan,
      });
    }
  };

  /** Телепорт жемчугом Эндера: двунаправленный «ввуп». @param {Object} [o] Опции. */
  Audio.playEnderTeleport = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'sine', freq: 300, endFreq: 1300, duration: 0.22, gain: 0.14 * g, time: now, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 1300, endFreq: 420, duration: 0.26, gain: 0.14 * g, time: now + 0.2, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 2080, duration: 0.3, gain: 0.05 * g, time: now + 0.05, pan: opts.pan });
    scheduleNoise({ duration: 0.4, gain: 0.08 * g, filterType: 'highpass', freq: 3800, attack: 0.18, pan: opts.pan });
  };

  /** МОЩНЫЙ взрыв TNT: суб-удар, рёв и обломки. @param {Object} [o] Опции. */
  Audio.playExplosion = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'sine', freq: 95, endFreq: 28, duration: 0.8, gain: 0.5 * g, attack: 0.005, pan: opts.pan });
    scheduleNoise({ duration: 1.1, gain: 0.4 * g, filterType: 'lowpass', freq: 3200, endFreq: 120, attack: 0.005, pan: opts.pan });
    scheduleNoise({ time: now + 0.05, duration: 0.5, gain: 0.16 * g, filterType: 'bandpass', freq: 900, q: 1.2, pan: opts.pan });
    for (var i = 0; i < 6; i++) {
      scheduleNoise({
        time: now + 0.15 + Math.random() * 0.6,
        duration: 0.05,
        gain: 0.1 * g,
        filterType: 'bandpass',
        freq: 1200 + Math.random() * 2200,
        q: 4,
        pan: opts.pan,
      });
    }
  };

  /** Тиканье фитиля динамита. @param {Object} [o] Опции. */
  Audio.playTntTick = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.02, gain: 0.1 * g, filterType: 'highpass', freq: 4500, pan: opts.pan });
  };

  /** Шаг по воде: шлепок. @param {Object} [o] Опции. */
  Audio.playWaterStep = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.09, gain: 0.12 * g, filterType: 'lowpass', freq: 1800, endFreq: 600, pan: opts.pan });
  };

  /** Шаг по камню: тихий тук. @param {Object} [o] Опции. */
  Audio.playFootstep = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.04, gain: 0.07 * g, filterType: 'lowpass', freq: 700, endFreq: 300, pan: opts.pan });
  };

  /** Клик интерфейса. @param {Object} [o] Опции. */
  Audio.playUiClick = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'square', freq: 900, duration: 0.04, gain: 0.06 * g, pan: opts.pan });
  };

  /** Наведение на слот. @param {Object} [o] Опции. */
  Audio.playUiHover = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 1200, duration: 0.03, gain: 0.03 * g, pan: opts.pan });
  };

  /** Открытие сундука: скрип и защёлка. @param {Object} [o] Опции. */
  Audio.playChestOpen = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sawtooth', freq: 120, endFreq: 190, duration: 0.22, gain: 0.06 * g, attack: 0.04, pan: opts.pan });
    scheduleNoise({ duration: 0.04, gain: 0.12 * g, filterType: 'bandpass', freq: 1600, q: 3, pan: opts.pan });
  };

  /** Закрытие сундука: стук крышки. @param {Object} [o] Опции. */
  Audio.playChestClose = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'triangle', freq: 180, endFreq: 100, duration: 0.09, gain: 0.14 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.03, gain: 0.1 * g, filterType: 'lowpass', freq: 800, pan: opts.pan });
  };

  /** Работа бура: скрежет. @param {Object} [o] Опции. */
  Audio.playDrillGrind = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'square', freq: 92, endFreq: 78, duration: 0.16, gain: 0.06 * g, pan: opts.pan });
    scheduleNoise({ duration: 0.16, gain: 0.1 * g, filterType: 'bandpass', freq: 750, q: 3, pan: opts.pan });
  };

  /** Тик конвейера. @param {Object} [o] Опции. */
  Audio.playConveyorTick = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleNoise({ duration: 0.02, gain: 0.05 * g, filterType: 'bandpass', freq: 2000, q: 4, pan: opts.pan });
  };

  /** Клац манипулятора. @param {Object} [o] Опции. */
  Audio.playManipulatorClack = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleNoise({ time: now, duration: 0.025, gain: 0.09 * g, filterType: 'bandpass', freq: 1400, q: 5, pan: opts.pan });
    scheduleNoise({ time: now + 0.06, duration: 0.025, gain: 0.07 * g, filterType: 'bandpass', freq: 1900, q: 5, pan: opts.pan });
  };

  /** Гул Древнего Ядра: медленный аккорд. @param {Object} [o] Опции. */
  Audio.playRuneHum = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 220, duration: 1.4, gain: 0.1 * g, attack: 0.5, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 330, duration: 1.4, gain: 0.07 * g, attack: 0.6, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 440, duration: 1.2, gain: 0.04 * g, attack: 0.7, pan: opts.pan });
  };

  /** Золотое яблоко: сияющий аккорд. @param {Object} [o] Опции. */
  Audio.playGoldenApple = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    var chord = [72, 76, 79, 84];
    for (var i = 0; i < chord.length; i++) {
      scheduleOscillator({ type: 'sine', freq: midiToFreq(chord[i]), duration: 0.6, gain: 0.08 * g, time: now + i * 0.05, attack: 0.02, pan: opts.pan });
    }
    scheduleNoise({ duration: 0.5, gain: 0.04 * g, filterType: 'highpass', freq: 6000, attack: 0.15, pan: opts.pan });
  };

  /** Пластинка C418: процедурный чиптюн-проигрыш. @param {Object} [o] Опции. */
  Audio.playMusicDisc = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    var melody = [64, 67, 69, 72, 69, 67, 64, 62, 60, 62, 64, 67, 64, 62, 60, 57];
    var stepSeconds = 0.28;
    for (var i = 0; i < melody.length; i++) {
      scheduleOscillator({
        type: 'square', freq: midiToFreq(melody[i]),
        duration: stepSeconds * 0.9, gain: 0.05 * g,
        time: now + i * stepSeconds, bus: Audio.musicBus, pan: opts.pan,
      });
      if (i % 4 === 0) {
        scheduleOscillator({
          type: 'triangle', freq: midiToFreq(melody[i] - 24),
          duration: stepSeconds * 3.5, gain: 0.06 * g,
          time: now + i * stepSeconds, bus: Audio.musicBus, pan: opts.pan,
        });
      }
    }
  };

  /** Плеск рыбы у берега. @param {Object} [o] Опции. */
  Audio.playFishFlop = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleNoise({ time: now, duration: 0.06, gain: 0.12 * g, filterType: 'lowpass', freq: 1500, endFreq: 500, pan: opts.pan });
    scheduleNoise({ time: now + 0.1, duration: 0.05, gain: 0.09 * g, filterType: 'lowpass', freq: 1200, endFreq: 400, pan: opts.pan });
  };

  /** Жужжание улья: пилящий дрон. @param {Object} [o] Опции. */
  Audio.playHiveBuzz = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sawtooth', freq: 165, endFreq: 150, duration: 0.5, gain: 0.05 * g, attack: 0.1, pan: opts.pan });
    scheduleOscillator({ type: 'sawtooth', freq: 168, endFreq: 152, duration: 0.5, gain: 0.04 * g, attack: 0.1, detune: 8, pan: opts.pan });
  };

  /** Всплеск лавы: густой бульк. @param {Object} [o] Опции. */
  Audio.playLavaBubble = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 130, endFreq: 65, duration: 0.22, gain: 0.12 * g, attack: 0.03, pan: opts.pan });
    scheduleNoise({ duration: 0.12, gain: 0.06 * g, filterType: 'lowpass', freq: 350, pan: opts.pan });
  };

  /** Звон монет/лута: рассыпанные монетки. @param {Object} [o] Опции. */
  Audio.playLootJingle = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    for (var i = 0; i < 4; i++) {
      scheduleOscillator({
        type: 'sine', freq: 1500 + Math.random() * 900,
        duration: 0.08, gain: 0.06 * g,
        time: now + i * 0.05, pan: opts.pan,
      });
    }
  };

  /** Телепорт Ядра: глубокий подъём. @param {Object} [o] Опции. */
  Audio.playCorePulse = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 55, endFreq: 110, duration: 1.2, gain: 0.16 * g, attack: 0.4, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 880, endFreq: 1760, duration: 0.8, gain: 0.04 * g, attack: 0.3, pan: opts.pan });
  };

  /** Щелчок переключения режима машины. @param {Object} [o] Опции. */
  Audio.playWrenchTurn = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleNoise({ time: now, duration: 0.03, gain: 0.1 * g, filterType: 'bandpass', freq: 2300, q: 6, pan: opts.pan });
    scheduleNoise({ time: now + 0.07, duration: 0.03, gain: 0.08 * g, filterType: 'bandpass', freq: 2800, q: 6, pan: opts.pan });
  };

  /** Пузырь зелья при выпивании. @param {Object} [o] Опции. */
  Audio.playPotionGulp = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'sine', freq: 240, endFreq: 480, duration: 0.12, gain: 0.1 * g, time: now, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 300, endFreq: 620, duration: 0.12, gain: 0.08 * g, time: now + 0.13, pan: opts.pan });
    scheduleNoise({ time: now + 0.26, duration: 0.1, gain: 0.05 * g, filterType: 'highpass', freq: 4000, pan: opts.pan });
  };

  /** Свист падающей бомбы. @param {Object} [o] Опции. */
  Audio.playBombWhistle = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    scheduleOscillator({ type: 'sine', freq: 1400, endFreq: 350, duration: 0.6, gain: 0.07 * g, attack: 0.05, pan: opts.pan });
  };

  /** Тихий звон кристальной жилы. @param {Object} [o] Опции. */
  Audio.playCrystalChime = function (o) {
    var opts = o || {};
    var g = opts.gain !== undefined ? opts.gain : 1;
    var now = Audio.ctx ? Audio.ctx.currentTime : 0;
    scheduleOscillator({ type: 'sine', freq: 1568, duration: 0.5, gain: 0.05 * g, time: now, pan: opts.pan });
    scheduleOscillator({ type: 'sine', freq: 2093, duration: 0.4, gain: 0.035 * g, time: now + 0.12, pan: opts.pan });
  };

  /**
   * Реестр именованных звуков для play/playAt.
   * @const {Object.<string, Function>}
   */
  var SOUND_REGISTRY = {
    dig_dirt: Audio.playDigDirt,
    dig_stone: Audio.playDigStone,
    dig_clay: Audio.playDigClay,
    dig_wood: Audio.playDigWood,
    dig_crystal: Audio.playDigCrystal,
    dig_obsidian: Audio.playDigObsidian,
    dig_hive: Audio.playDigHive,
    tile_break: Audio.playTileBreak,
    swing: Audio.playSwing,
    sword_hit: Audio.playSwordHit,
    crit: Audio.playCrit,
    bow_shot: Audio.playBowShot,
    arrow_hit: Audio.playArrowHit,
    hurt: Audio.playHurt,
    enemy_die: Audio.playEnemyDie,
    slime_bounce: Audio.playSlimeBounce,
    fishing_cast: Audio.playFishingCast,
    fishing_splash: Audio.playFishingSplash,
    fishing_bite: Audio.playFishingBite,
    fishing_reel: Audio.playFishingReel,
    anvil_forge: Audio.playAnvilForge,
    furnace_crackle: Audio.playFurnaceCrackle,
    smelt_done: Audio.playSmeltDone,
    cooking_bubble: Audio.playCookingBubble,
    eat: Audio.playEat,
    drink: Audio.playDrink,
    pickup: Audio.playPickup,
    craft: Audio.playCraft,
    place: Audio.playPlace,
    level_up: Audio.playLevelUp,
    achievement: Audio.playAchievement,
    boss_roar: Audio.playBossRoar,
    creeper_fuse: Audio.playCreeperFuse,
    ender_teleport: Audio.playEnderTeleport,
    explosion: Audio.playExplosion,
    tnt_tick: Audio.playTntTick,
    water_step: Audio.playWaterStep,
    footstep: Audio.playFootstep,
    ui_click: Audio.playUiClick,
    ui_hover: Audio.playUiHover,
    chest_open: Audio.playChestOpen,
    chest_close: Audio.playChestClose,
    drill_grind: Audio.playDrillGrind,
    conveyor_tick: Audio.playConveyorTick,
    manipulator_clack: Audio.playManipulatorClack,
    rune_hum: Audio.playRuneHum,
    golden_apple: Audio.playGoldenApple,
    music_disc: Audio.playMusicDisc,
    fish_flop: Audio.playFishFlop,
    hive_buzz: Audio.playHiveBuzz,
    lava_bubble: Audio.playLavaBubble,
    loot_jingle: Audio.playLootJingle,
    core_pulse: Audio.playCorePulse,
    wrench_turn: Audio.playWrenchTurn,
    potion_gulp: Audio.playPotionGulp,
    bomb_whistle: Audio.playBombWhistle,
    crystal_chime: Audio.playCrystalChime,
  };

  /**
   * Проигрывает именованный звук с троттлингом.
   * @param {string} name Имя из реестра.
   * @param {Object} [opts] {gain,pan}.
   * @returns {boolean} Проигран ли.
   */
  Audio.play = function (name, opts) {
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running') {
      return false;
    }
    var fn = SOUND_REGISTRY[name];
    if (!fn) {
      console.warn('[CK.Audio] Неизвестный звук: ' + name);
      return false;
    }
    var now = this.ctx.currentTime;
    var last = this.lastPlayed[name] || -1;
    if (now - last < SFX_THROTTLE_SECONDS) {
      return false;
    }
    this.lastPlayed[name] = now;
    fn(opts || {});
    return true;
  };

  /**
   * Позиционный звук: затухание и панорама от слушателя (тайлы).
   * @param {string} name Имя звука.
   * @param {number} tileX Тайл X источника.
   * @param {number} tileY Тайл Y источника.
   * @returns {boolean} Проигран ли.
   */
  Audio.playAt = function (name, tileX, tileY) {
    var dx = tileX - this.listenerX;
    var dy = tileY - this.listenerY;
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > HEARING_RADIUS) {
      return false;
    }
    var falloff = 1 - dist / HEARING_RADIUS;
    falloff = falloff * falloff;
    var pan = clamp(dx / 12, -1, 1);
    return this.play(name, { gain: falloff, pan: pan });
  };

  /**
   * Таблица «тайл -> звук копания» (DATA заморожен — своя таблица).
   * @const {Object.<string, string>}
   */
  var DIG_SOUND_BY_TILE = {
    dirt: 'dig_dirt',
    grass: 'dig_dirt',
    tilled: 'dig_dirt',
    watered: 'dig_dirt',
    clay_floor: 'dig_clay',
    wall_dirt: 'dig_dirt',
    wall_clay: 'dig_clay',
    wall_stone: 'dig_stone',
    wall_overgrown: 'dig_stone',
    wall_ancient: 'dig_stone',
    wall_obsidian: 'dig_obsidian',
    wall_hive: 'dig_hive',
    ore_copper: 'dig_stone',
    ore_tin: 'dig_stone',
    ore_iron: 'dig_stone',
    ore_gold: 'dig_stone',
    ore_scarlet: 'dig_stone',
    ore_coal: 'dig_stone',
    ore_crystal: 'dig_crystal',
    ore_diamond: 'dig_crystal',
    bridge_wood: 'dig_wood',
    bridge_stone: 'dig_stone',
    wood_wall: 'dig_wood',
    stone_wall: 'dig_stone',
    fence: 'dig_wood',
  };

  /**
   * Привязка звуков к событиям мира шага 1.
   */
  function bindAudioEvents() {
    Events.on('tileHit', function onTileHitSound(payload) {
      var tileId = World.getTile(payload.x, payload.y);
      var soundName = DIG_SOUND_BY_TILE[tileId] || 'dig_stone';
      Audio.playAt(soundName, payload.x, payload.y);
    });
    Events.on('tileBroken', function onTileBrokenSound(payload) {
      Audio.playAt('tile_break', payload.x, payload.y);
      if (payload.tileId === 'ore_diamond') {
        Audio.play('crystal_chime', { gain: 1 });
      }
    });
    Events.on('rootHit', function onRootHitSound(payload) {
      Audio.playAt('dig_wood', payload.x, payload.y);
    });
    Events.on('rootBroken', function onRootBrokenSound(payload) {
      Audio.playAt('tile_break', payload.x, payload.y);
    });
    Events.on('explosion', function onExplosionSound(payload) {
      Audio.playAt('explosion', payload.x, payload.y);
    });
    Events.on('tntIgnited', function onTntIgnitedSound(payload) {
      Audio.playAt('creeper_fuse', payload.x, payload.y);
    });
    Events.on('smeltDone', function onSmeltDoneSound(payload) {
      Audio.playAt('smelt_done', payload.x, payload.y);
    });
    Events.on('drillMined', function onDrillMinedSound(payload) {
      Audio.playAt('drill_grind', payload.x, payload.y);
    });
    Events.on('manipulatorMoved', function onManipulatorSound(payload) {
      Audio.playAt('manipulator_clack', payload.x, payload.y);
    });
    Events.on('itemMoved', function onItemMovedSound(payload) {
      Audio.playAt('conveyor_tick', payload.to[0], payload.to[1]);
    });
    Events.on('objectPlaced', function onObjectPlacedSound(payload) {
      Audio.playAt('place', payload.x, payload.y);
    });
    Events.on('cropHarvested', function onCropHarvestedSound(payload) {
      Audio.playAt('pickup', payload.x, payload.y);
    });
    Events.on('cropGrown', function onCropGrownSound(payload) {
      if (payload.stage >= 3) {
        Audio.playAt('crystal_chime', payload.x, payload.y);
      }
    });
    Events.on('worldReady', function onWorldReadySound() {
      Audio.play('rune_hum', { gain: 0.7 });
    });
  }

  /* ---------------------------------------------------------------------- */
  /* MUSIC SEQUENCER: 6 ДОРОЖЕК, КРОССФЕЙД, ПАУЗА                            */
  /* ---------------------------------------------------------------------- */

  /** @const {number[]} Мажорная пентатоника (полутона). */
  var SCALE_MAJOR_PENT = [0, 2, 4, 7, 9];
  /** @const {number[]} Минорная пентатоника. */
  var SCALE_MINOR_PENT = [0, 3, 5, 7, 10];
  /** @const {number[]} Дорийский лад. */
  var SCALE_DORIAN = [0, 2, 3, 5, 7, 9, 10];
  /** @const {number[]} Гармонический минор для боя. */
  var SCALE_HARMONIC_MINOR = [0, 2, 3, 5, 7, 8, 11];

  /**
   * Дорожки по биомам: темп, лад, паттерны на 16 шагов.
   * @const {Object.<string, Object>}
   */
  var MUSIC_TRACKS = {
    core: {
      bpm: 60, root: 57, scale: SCALE_MAJOR_PENT,
      melodyDensity: 0.32, melodyType: 'sine', melodyOctave: 12,
      padType: 'triangle', padGain: 0.05, delayAmount: 0.6,
      bassPattern: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
      kickPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      hatPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      snarePattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      chordCycle: [[0, 2, 4], [1, 3, 5], [0, 2, 4], [2, 4, 6]],
    },
    caves: {
      bpm: 54, root: 50, scale: SCALE_MINOR_PENT,
      melodyDensity: 0.2, melodyType: 'sine', melodyOctave: 12,
      padType: 'triangle', padGain: 0.045, delayAmount: 0.7,
      bassPattern: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      kickPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      hatPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      snarePattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      chordCycle: [[0, 2, 4], [0, 2, 4], [1, 3, 5], [0, 2, 4]],
    },
    overgrown: {
      bpm: 66, root: 55, scale: SCALE_MAJOR_PENT,
      melodyDensity: 0.4, melodyType: 'triangle', melodyOctave: 12,
      padType: 'triangle', padGain: 0.04, delayAmount: 0.5,
      bassPattern: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0],
      kickPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      hatPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      snarePattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      chordCycle: [[0, 2, 4], [2, 4, 6], [1, 3, 5], [0, 2, 4]],
    },
    ruins: {
      bpm: 92, root: 45, scale: SCALE_DORIAN,
      melodyDensity: 0.45, melodyType: 'square', melodyOctave: 24,
      padType: 'sawtooth', padGain: 0.028, delayAmount: 0.4,
      bassPattern: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0],
      kickPattern: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
      hatPattern: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
      snarePattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      chordCycle: [[0, 2, 4], [0, 2, 4], [3, 5, 7], [1, 3, 5]],
    },
    lava: {
      bpm: 78, root: 40, scale: SCALE_MINOR_PENT,
      melodyDensity: 0.16, melodyType: 'sine', melodyOctave: 24,
      padType: 'sawtooth', padGain: 0.03, delayAmount: 0.55,
      bassPattern: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
      kickPattern: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
      hatPattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      snarePattern: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      chordCycle: [[0, 2, 4], [0, 2, 4], [0, 2, 4], [1, 3, 5]],
    },
    boss: {
      bpm: 132, root: 43, scale: SCALE_HARMONIC_MINOR,
      melodyDensity: 0.58, melodyType: 'square', melodyOctave: 24,
      padType: 'sawtooth', padGain: 0.03, delayAmount: 0.25,
      bassPattern: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1],
      kickPattern: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      hatPattern: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
      snarePattern: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      chordCycle: [[0, 2, 4], [0, 2, 4], [3, 5, 7], [4, 6, 8]],
    },
  };

  /**
   * Соответствие биомов музыкальным дорожкам.
   * @const {Object.<number, string>}
   */
  var BIOME_TRACK_MAP = {};
  BIOME_TRACK_MAP[BIOME_CORE] = 'core';
  BIOME_TRACK_MAP[BIOME_DIRT] = 'caves';
  BIOME_TRACK_MAP[BIOME_OVERGROWN] = 'overgrown';
  BIOME_TRACK_MAP[BIOME_STONE] = 'caves';
  BIOME_TRACK_MAP[BIOME_RUINS] = 'ruins';
  BIOME_TRACK_MAP[BIOME_LAVA] = 'lava';

  /**
   * Пад-нота дорожки: два расстроенных осциллятора через lowpass.
   * @param {Object} deck Дека секвенсора.
   * @param {number} midi Нота.
   * @param {number} time Время старта.
   * @param {number} duration Длительность.
   * @param {Object} track Дорожка.
   */
  function schedulePadNote(deck, midi, time, duration, track) {
    var ctx = Audio.ctx;
    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 950;
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(AUDIO_EPSILON, time);
    gainNode.gain.exponentialRampToValueAtTime(track.padGain, time + duration * 0.3);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + duration);
    filter.connect(gainNode);
    gainNode.connect(deck.gain);
    var freq = midiToFreq(midi);
    for (var v = 0; v < 2; v++) {
      var osc = ctx.createOscillator();
      osc.type = track.padType;
      osc.frequency.value = freq;
      osc.detune.value = v === 0 ? -5 : 5;
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + duration + 0.1);
    }
  }

  /**
   * Мелодическая нота с посылом в delay.
   * @param {Object} deck Дека.
   * @param {number} midi Нота.
   * @param {number} time Время.
   * @param {number} duration Длительность.
   * @param {Object} track Дорожка.
   */
  function scheduleMelodyNote(deck, midi, time, duration, track) {
    var ctx = Audio.ctx;
    var osc = ctx.createOscillator();
    osc.type = track.melodyType;
    osc.frequency.value = midiToFreq(midi);
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(AUDIO_EPSILON, time);
    gainNode.gain.exponentialRampToValueAtTime(0.07, time + 0.015);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + duration);
    osc.connect(gainNode);
    gainNode.connect(deck.gain);
    var sendGain = ctx.createGain();
    sendGain.gain.value = track.delayAmount;
    gainNode.connect(sendGain);
    sendGain.connect(Audio.delaySend);
    osc.start(time);
    osc.stop(time + duration + 0.05);
    var harmonic = ctx.createOscillator();
    harmonic.type = 'sine';
    harmonic.frequency.value = midiToFreq(midi) * 2.01;
    var harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(AUDIO_EPSILON, time);
    harmonicGain.gain.exponentialRampToValueAtTime(0.02, time + 0.02);
    harmonicGain.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + duration * 0.7);
    harmonic.connect(harmonicGain);
    harmonicGain.connect(deck.gain);
    harmonic.start(time);
    harmonic.stop(time + duration + 0.05);
  }

  /**
   * Басовая нота дорожки.
   * @param {Object} deck Дека.
   * @param {number} midi Нота.
   * @param {number} time Время.
   * @param {number} duration Длительность.
   */
  function scheduleBassNote(deck, midi, time, duration) {
    var ctx = Audio.ctx;
    var osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = midiToFreq(midi);
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(AUDIO_EPSILON, time);
    gainNode.gain.exponentialRampToValueAtTime(0.11, time + 0.02);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + duration);
    osc.connect(gainNode);
    gainNode.connect(deck.gain);
    osc.start(time);
    osc.stop(time + duration + 0.05);
  }

  /**
   * Бочка: питч-дропающийся синус.
   * @param {Object} deck Дека.
   * @param {number} time Время.
   */
  function scheduleKick(deck, time) {
    var ctx = Audio.ctx;
    var osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, time);
    osc.frequency.exponentialRampToValueAtTime(38, time + 0.12);
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.28, time);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + 0.14);
    osc.connect(gainNode);
    gainNode.connect(deck.gain);
    osc.start(time);
    osc.stop(time + 0.2);
  }

  /**
   * Хай-хэт: короткий верхний шум.
   * @param {Object} deck Дека.
   * @param {number} time Время.
   */
  function scheduleHat(deck, time) {
    var ctx = Audio.ctx;
    var source = ctx.createBufferSource();
    source.buffer = Audio.noiseBuffer;
    var filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6500;
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.06, time);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + 0.04);
    source.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(deck.gain);
    source.start(time);
    source.stop(time + 0.06);
  }

  /**
   * Малый барабан: шум + тон.
   * @param {Object} deck Дека.
   * @param {number} time Время.
   */
  function scheduleSnare(deck, time) {
    var ctx = Audio.ctx;
    var source = ctx.createBufferSource();
    source.buffer = Audio.noiseBuffer;
    var filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1900;
    filter.Q.value = 1.2;
    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.12, time);
    gainNode.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + 0.12);
    source.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(deck.gain);
    source.start(time);
    source.stop(time + 0.15);
    var osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 190;
    var oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.06, time);
    oscGain.gain.exponentialRampToValueAtTime(AUDIO_EPSILON, time + 0.08);
    osc.connect(oscGain);
    oscGain.connect(deck.gain);
    osc.start(time);
    osc.stop(time + 0.1);
  }

  /**
   * MIDI-нота из степени лада с переносом октав.
   * @param {Object} track Дорожка.
   * @param {number} degree Степень (может выходить за длину лада).
   * @returns {number} MIDI-номер.
   */
  function degreeToMidi(track, degree) {
    var scaleLength = track.scale.length;
    var octave = Math.floor(degree / scaleLength);
    var index = ((degree % scaleLength) + scaleLength) % scaleLength;
    return track.root + track.scale[index] + octave * SEMITONES_PER_OCTAVE;
  }

  /**
   * Планирует один 16-й шаг дорожки.
   * @param {Object} deck Дека.
   * @param {number} step Индекс шага.
   * @param {number} time Время шага.
   */
  function scheduleStep(deck, step, time) {
    var track = MUSIC_TRACKS[deck.trackId];
    var stepSeconds = 60 / track.bpm / 4;
    var stepInBar = step % 16;
    var barIndex = Math.floor(step / 16) % track.chordCycle.length;
    var chord = track.chordCycle[barIndex];
    if (stepInBar === 0) {
      for (var c = 0; c < chord.length; c++) {
        schedulePadNote(deck, degreeToMidi(track, chord[c]), time, stepSeconds * 16, track);
      }
    }
    if (track.bassPattern[stepInBar] === 1) {
      scheduleBassNote(deck, degreeToMidi(track, chord[0]) - 12, time, stepSeconds * 2);
    }
    if (track.kickPattern[stepInBar] === 1) {
      scheduleKick(deck, time);
    }
    if (track.hatPattern[stepInBar] === 1) {
      scheduleHat(deck, time);
    }
    if (track.snarePattern[stepInBar] === 1) {
      scheduleSnare(deck, time);
    }
    if (deck.prng() < track.melodyDensity) {
      var move = Math.floor(deck.prng() * 5) - 2;
      deck.melodyDegree = clamp(deck.melodyDegree + move, 0, track.scale.length * 2);
      var midi = degreeToMidi(track, deck.melodyDegree) + track.melodyOctave;
      var noteLength = stepSeconds * (deck.prng() < 0.3 ? 4 : 2);
      scheduleMelodyNote(deck, midi, time, noteLength, track);
    }
  }

  /**
   * Фабрика секвенсора с дека-кроссфейдом и таймером планирования.
   * @returns {Object} Секвенсор.
   */
  function createMusicSequencer() {
    var sequencer = {
      decks: [],
      currentTrackId: null,
      timerId: null,
    };

    /**
     * Создаёт новую деку дорожки с нулевой громкостью.
     * @param {string} trackId Дорожка.
     * @returns {Object} Дека.
     */
    function createDeck(trackId) {
      var gainNode = Audio.ctx.createGain();
      gainNode.gain.value = AUDIO_EPSILON;
      gainNode.connect(Audio.musicBus);
      return {
        trackId: trackId,
        gain: gainNode,
        stepIndex: 0,
        nextStepTime: Audio.ctx.currentTime + 0.1,
        prng: mulberry32(hashString(trackId) ^ 0x5BD1E995),
        melodyDegree: 4,
        stopAt: 0,
      };
    }

    /**
     * Переключает дорожку с плавным кроссфейдом.
     * @param {string} trackId Новая дорожка.
     */
    sequencer.setTrack = function (trackId) {
      if (!Audio.ctx || !MUSIC_TRACKS[trackId]) {
        return;
      }
      if (this.currentTrackId === trackId) {
        return;
      }
      this.currentTrackId = trackId;
      var now = Audio.ctx.currentTime;
      for (var i = 0; i < this.decks.length; i++) {
        var oldDeck = this.decks[i];
        oldDeck.gain.gain.cancelScheduledValues(now);
        oldDeck.gain.gain.setValueAtTime(Math.max(AUDIO_EPSILON, oldDeck.gain.gain.value), now);
        oldDeck.gain.gain.linearRampToValueAtTime(0, now + MUSIC_CROSSFADE_SECONDS);
        oldDeck.stopAt = now + MUSIC_CROSSFADE_SECONDS + 0.15;
      }
      var deck = createDeck(trackId);
      deck.gain.gain.setValueAtTime(AUDIO_EPSILON, now);
      deck.gain.gain.linearRampToValueAtTime(1, now + MUSIC_CROSSFADE_SECONDS);
      this.decks.push(deck);
    };

    /**
     * Такт планировщика: планирует шаги всех живых дек.
     */
    sequencer.tick = function () {
      if (!Audio.ctx || Audio.ctx.state !== 'running') {
        return;
      }
      var now = Audio.ctx.currentTime;
      for (var i = this.decks.length - 1; i >= 0; i--) {
        var deck = this.decks[i];
        if (deck.stopAt > 0 && now >= deck.stopAt) {
          deck.gain.disconnect();
          this.decks.splice(i, 1);
          continue;
        }
        var track = MUSIC_TRACKS[deck.trackId];
        var stepSeconds = 60 / track.bpm / 4;
        if (Time.isFrozen() || Audio.muted) {
          deck.nextStepTime = now + stepSeconds;
          continue;
        }
        if (deck.nextStepTime < now) {
          deck.nextStepTime = now + 0.02;
        }
        while (deck.nextStepTime < now + MUSIC_LOOKAHEAD) {
          scheduleStep(deck, deck.stepIndex, deck.nextStepTime);
          deck.stepIndex += 1;
          deck.nextStepTime += stepSeconds;
        }
      }
    };

    /**
     * Запускает таймер планировщика.
     */
    sequencer.start = function () {
      if (this.timerId !== null) {
        return;
      }
      var self = this;
      this.timerId = window.setInterval(function schedulerTick() {
        self.tick();
      }, MUSIC_SCHEDULER_INTERVAL_MS);
      this.setTrack('core');
    };

    /**
     * Останавливает секвенсор и гасит деки.
     */
    sequencer.stop = function () {
      if (this.timerId !== null) {
        window.clearInterval(this.timerId);
        this.timerId = null;
      }
      for (var i = 0; i < this.decks.length; i++) {
        this.decks[i].gain.disconnect();
      }
      this.decks.length = 0;
      this.currentTrackId = null;
    };

    return sequencer;
  }

  /**
   * Режим боя: напряжённая дорожка поверх биомной.
   * @param {boolean} value Идёт ли бой с боссом.
   */
  Audio.setCombat = function (value) {
    this.combat = !!value;
  };

  /**
   * Кадровое обновление аудио: слушатель и авто-выбор дорожки по биому.
   * @param {number} rawDt Реальный dt кадра.
   */
  Audio.update = function (rawDt) {
    if (!this.unlocked || !this.sequencer) {
      return;
    }
    if (this.combat) {
      this.sequencer.setTrack('boss');
      return;
    }
    if (!this.autoBiome || !World.ready) {
      return;
    }
    var biome = Lighting.biomeAt(Math.floor(this.listenerX), Math.floor(this.listenerY));
    var trackId = BIOME_TRACK_MAP[biome] || 'caves';
    this.sequencer.setTrack(trackId);
  };

  Events.on('pauseChanged', function onPauseAudio(payload) {
    if (!Audio.ctx) {
      return;
    }
    if (payload.paused && Audio.ctx.state === 'running') {
      Audio.ctx.suspend();
    } else if (!payload.paused && Audio.ctx.state === 'suspended') {
      Audio.ctx.resume();
    }
  });

  /* ====================================================================== */
  /* АВТОЗАПУСК ПОДСИСТЕМ                                                    */
  /* ====================================================================== */

  Audio.init();

  Events.on('worldReady', function onWorldReadyListener() {
    var spawn = World.findSpawn();
    Audio.setListener(spawn.x, spawn.y);
  });
})();