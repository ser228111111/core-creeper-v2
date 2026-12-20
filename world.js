/**
 * @file world.js
 * @description CORE CREEPER — шаг 1. Мир 256x256, чанки 16x16, Simplex-шум,
 * PRNG mulberry32, концентрические кольца, 12 префабов комнат, 80+ диких
 * корней, валуны 2x2, полная тиковая симуляция машин и TNT. Плюс CK.GFX —
 * кэш процедурных спрайтов и тайловых паттернов в offscreen-canvas.
 */
window.CK = window.CK || {};

(function defineWorld() {
  'use strict';

  var DATA = window.CK.DATA;

  /** @const {number} Сторона карты в тайлах. */
  var MAP_SIZE = 256;
  /** @const {number} Сторона чанка в тайлах. */
  var CHUNK_SIZE = 16;
  /** @const {number} Чанков на сторону. */
  var CHUNKS_PER_SIDE = MAP_SIZE / CHUNK_SIZE;
  /** @const {number} Пикселей на тайл. */
  var TILE_PIXELS = 16;
  /** @const {number} Центр мира. */
  var CENTER = MAP_SIZE / 2;
  /** @const {number} Радиус Зала Ядра. */
  var CORE_RADIUS = 10;
  /** @const {number} Внешний радиус Кольца 1. */
  var RING1_RADIUS = 34;
  /** @const {number} Внешний радиус Кольца 2. */
  var RING2_RADIUS = 66;
  /** @const {number} Внешний радиус Кольца 3. */
  var RING3_RADIUS = 100;
  /** @const {number} Граница проходимого мира (дальше — пропасть). */
  var EDGE_RADIUS = 122;
  /** @const {number} Радиус туннеля Пожирателя. */
  var DEVOURER_TUNNEL_RADIUS = 50;
  /** @const {number} Полуширина туннеля Пожирателя. */
  var DEVOURER_TUNNEL_HALF_WIDTH = 2;
  /** @const {number} Шаг фиксированной симуляции, секунд. */
  var TICK_SECONDS = 0.1;
  /** @const {number} Максимум шагов симуляции за вызов updateTick. */
  var MAX_STEPS_PER_UPDATE = 5;
  /** @const {number} Целевое число диких корней при генерации. */
  var WILD_ROOT_TARGET = 120;
  /** @const {number} Радиус взрыва TNT. */
  var TNT_RADIUS = 3;
  /** @const {number} Радиус взрыва малой бомбы. */
  var BOMB_RADIUS = 2;
  /** @const {number} Смещения соседей: вправо, вниз, влево, вверх. */
  var DIR_DX = [1, 0, -1, 0];
  /** @const {number} Смещения соседей по Y. */
  var DIR_DY = [0, 1, 0, -1];

  /* ==================================================================== */
  /* ШИНА СОБЫТИЙ                                                         */
  /* ==================================================================== */

  /** Простая шина событий для UI, звука и достижений. */
  var Events = {
    listeners: {},
    /**
     * Подписка на событие.
     * @param {string} name Имя события.
     * @param {Function} handler Обработчик.
     */
    on: function (name, handler) {
      if (!this.listeners[name]) {
        this.listeners[name] = [];
      }
      this.listeners[name].push(handler);
    },
    /**
     * Отписка от события.
     * @param {string} name Имя события.
     * @param {Function} handler Ранее подписанный обработчик.
     */
    off: function (name, handler) {
      var list = this.listeners[name];
      if (!list) {
        return;
      }
      var index = list.indexOf(handler);
      if (index >= 0) {
        list.splice(index, 1);
      }
    },
    /**
     * Рассылка события. Ошибка одного слушателя не ломает остальных.
     * @param {string} name Имя события.
     * @param {*} payload Данные события.
     */
    emit: function (name, payload) {
      var list = this.listeners[name];
      if (!list) {
        return;
      }
      for (var i = 0; i < list.length; i++) {
        try {
          list[i](payload);
        } catch (err) {
          console.error('[CK.Events] ' + name, err);
        }
      }
    },
  };
  window.CK.Events = Events;

  /* ==================================================================== */
  /* PRNG И ШУМ                                                           */
  /* ==================================================================== */

  /**
   * Детерминированный PRNG mulberry32.
   * @param {number} seed Целочисленный сид.
   * @returns {function(): number} Генератор [0, 1).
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
   * Целочисленный хэш координат для стабильных вариантов тайлов.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {number} salt Соль (сид мира).
   * @returns {number} Беззнаковое 32-битное значение.
   */
  function hash2i(x, y, salt) {
    var h = (x * 0x27D4EB2F) ^ (y * 0x9E3779B9) ^ (salt * 0x85EBCA6B);
    h = Math.imul(h ^ (h >>> 16), 0xC2B2AE35);
    h = Math.imul(h ^ (h >>> 13), 0x27D4EB2F);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /**
   * Классический 2D Simplex-шум (Gustavson), сидируемый через PRNG.
   * @param {function(): number} rand Генератор [0,1).
   * @constructor
   */
  function SimplexNoise2D(rand) {
    this.perm = new Uint8Array(512);
    var source = new Uint8Array(256);
    var i;
    for (i = 0; i < 256; i++) {
      source[i] = i;
    }
    for (i = 255; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = source[i];
      source[i] = source[j];
      source[j] = tmp;
    }
    for (i = 0; i < 512; i++) {
      this.perm[i] = source[i & 255];
    }
  }

  /** @const {number[]} 12 градиентов Simplex. */
  SimplexNoise2D.GRADIENTS = [
    1, 1, -1, 1, 1, -1, -1, -1,
    1, 0, -1, 0, 1, 0, -1, 0,
    0, 1, 0, -1, 0, 1, 0, -1,
  ];

  /** @const {number} Skew-фактор 2D. */
  SimplexNoise2D.F2 = 0.5 * (Math.sqrt(3) - 1);
  /** @const {number} Unskew-фактор 2D. */
  SimplexNoise2D.G2 = (3 - Math.sqrt(3)) / 6;

  /**
   * Значение шума в точке, диапазон примерно [-1, 1].
   * @param {number} xin Координата X.
   * @param {number} yin Координата Y.
   * @returns {number} Шум.
   */
  SimplexNoise2D.prototype.noise = function (xin, yin) {
    var F2 = SimplexNoise2D.F2;
    var G2 = SimplexNoise2D.G2;
    var grads = SimplexNoise2D.GRADIENTS;
    var s = (xin + yin) * F2;
    var i = Math.floor(xin + s);
    var j = Math.floor(yin + s);
    var t = (i + j) * G2;
    var x0 = xin - (i - t);
    var y0 = yin - (j - t);
    var i1 = x0 > y0 ? 1 : 0;
    var j1 = x0 > y0 ? 0 : 1;
    var x1 = x0 - i1 + G2;
    var y1 = y0 - j1 + G2;
    var x2 = x0 - 1 + 2 * G2;
    var y2 = y0 - 1 + 2 * G2;
    var ii = i & 255;
    var jj = j & 255;
    var n = 0;
    var t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      var g0 = (this.perm[ii + this.perm[jj]] % 12) * 2;
      t0 *= t0;
      n += t0 * t0 * (grads[g0] * x0 + grads[g0 + 1] * y0);
    }
    var t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      var g1 = (this.perm[ii + i1 + this.perm[jj + j1]] % 12) * 2;
      t1 *= t1;
      n += t1 * t1 * (grads[g1] * x1 + grads[g1 + 1] * y1);
    }
    var t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      var g2 = (this.perm[ii + 1 + this.perm[jj + 1]] % 12) * 2;
      t2 *= t2;
      n += t2 * t2 * (grads[g2] * x2 + grads[g2 + 1] * y2);
    }
    return 70 * n;
  };

  /* ==================================================================== */
  /* CK.GFX — КЭШ СПРАЙТОВ И ТАЙЛОВЫХ ПАТТЕРНОВ                            */
  /* ==================================================================== */

  var GFX = {
    spriteCache: {},
    tileCache: {},
  };
  window.CK.GFX = GFX;

  /**
   * Создаёт offscreen-canvas заданного размера.
   * @param {number} width Ширина.
   * @param {number} height Высота.
   * @returns {HTMLCanvasElement} Холст.
   */
  function makeCanvas(width, height) {
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  /**
   * Рисует ASCII-спрайт 16x16 в offscreen-canvas с кэшированием.
   * Строки короче 16 добиваются '.', длиннее — обрезаются (защита).
   * @param {string} spriteId Ключ SPRITE_MATRICES.
   * @param {string} [paletteOverride] Альтернативная палитра.
   * @returns {HTMLCanvasElement} Кэшированный холст 16x16.
   */
  GFX.getSprite = function (spriteId, paletteOverride) {
    var matrix = DATA.SPRITE_MATRICES[spriteId];
    if (!matrix) {
      spriteId = 'stone';
      matrix = DATA.SPRITE_MATRICES.stone;
    }
    var paletteName = paletteOverride || matrix.palette;
    var cacheKey = spriteId + '|' + paletteName;
    if (GFX.spriteCache[cacheKey]) {
      return GFX.spriteCache[cacheKey];
    }
    var palette = DATA.PALETTES[paletteName] || DATA.PALETTES.stone;
    var canvas = makeCanvas(TILE_PIXELS, TILE_PIXELS);
    var ctx = canvas.getContext('2d');
    for (var row = 0; row < TILE_PIXELS; row++) {
      var line = matrix.pixels[row] || '';
      if (line.length < TILE_PIXELS) {
        line = line + '................'.slice(0, TILE_PIXELS - line.length);
      }
      for (var col = 0; col < TILE_PIXELS; col++) {
        var ch = line.charAt(col);
        if (ch === '.' || ch === ' ') {
          continue;
        }
        var color = palette[ch];
        if (!color) {
          continue;
        }
        ctx.fillStyle = color;
        ctx.fillRect(col, row, 1, 1);
      }
    }
    GFX.spriteCache[cacheKey] = canvas;
    return canvas;
  };

  /**
   * Кэшированный 16x16 паттерн тайла (4 варианта на тайл).
   * @param {string} tileId Ключ TILES.
   * @param {number} variant Вариант 0..3.
   * @param {number} quadX Квадрант валуна 0/1.
   * @param {number} quadY Квадрант валуна 0/1.
   * @returns {HTMLCanvasElement} Холст паттерна.
   */
  GFX.getTilePattern = function (tileId, variant, quadX, quadY) {
    var cacheKey = tileId + '|' + variant + '|' + quadX + '|' + quadY;
    if (GFX.tileCache[cacheKey]) {
      return GFX.tileCache[cacheKey];
    }
    var def = DATA.TILES[tileId];
    var canvas = makeCanvas(TILE_PIXELS, TILE_PIXELS);
    var ctx = canvas.getContext('2d');
    paintTilePattern(ctx, def, variant, quadX, quadY, tileId);
    GFX.tileCache[cacheKey] = canvas;
    return canvas;
  };

  /**
   * Процедурная отрисовка паттерна тайла по стилю.
   * @param {CanvasRenderingContext2D} ctx Контекст 16x16.
   * @param {Object} def Определение тайла.
   * @param {number} variant Вариант узора.
   * @param {number} quadX Квадрант валуна.
   * @param {number} quadY Квадрант валуна.
   * @param {string} tileId Идентификатор тайла.
   */
  function paintTilePattern(ctx, def, variant, quadX, quadY, tileId) {
    var p = def.pattern;
    var rand = mulberry32(hash2i(variant, quadX * 2 + quadY, tileId.length * 131));
    ctx.fillStyle = p.base;
    ctx.fillRect(0, 0, TILE_PIXELS, TILE_PIXELS);
    var px;
    var py;
    if (p.style === 'void') {
      for (px = 0; px < 6; px++) {
        if (rand() < 0.4) {
          ctx.fillStyle = p.speck;
          ctx.fillRect(Math.floor(rand() * 16), Math.floor(rand() * 16), 1, 1);
        }
      }
      return;
    }
    if (p.style === 'noise' || p.style === 'grass' || p.style === 'ore' || p.style === 'hive') {
      for (px = 0; px < 26; px++) {
        ctx.fillStyle = rand() < 0.5 ? p.speck : p.edge;
        ctx.fillRect(Math.floor(rand() * 16), Math.floor(rand() * 16), 1, 1);
      }
      if (p.style === 'grass') {
        ctx.fillStyle = p.speck;
        for (px = 0; px < 5; px++) {
          var gx = Math.floor(rand() * 15);
          var gy = Math.floor(rand() * 13);
          ctx.fillRect(gx, gy, 1, 3);
        }
      }
      if (p.style === 'ore') {
        ctx.fillStyle = p.accent;
        for (px = 0; px < 4; px++) {
          var ox = 2 + Math.floor(rand() * 11);
          var oy = 2 + Math.floor(rand() * 11);
          ctx.fillRect(ox, oy, 2, 2);
          ctx.fillRect(ox + 1, oy - 1, 1, 1);
        }
      }
      if (p.style === 'hive') {
        ctx.fillStyle = p.edge;
        for (py = 2; py < 16; py += 5) {
          for (px = 2; px < 16; px += 5) {
            ctx.fillRect(px, py, 3, 1);
            ctx.fillRect(px, py + 2, 3, 1);
            ctx.fillRect(px - 1, py + 1, 1, 1);
            ctx.fillRect(px + 3, py + 1, 1, 1);
          }
        }
      }
      ctx.fillStyle = p.edge;
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(15, 0, 1, 16);
      return;
    }
    if (p.style === 'brick' || p.style === 'planks') {
      ctx.fillStyle = p.edge;
      for (py = 3; py < 16; py += 4) {
        ctx.fillRect(0, py, 16, 1);
      }
      for (var rowIdx = 0; rowIdx < 4; rowIdx++) {
        var offset = (rowIdx + variant) % 2 === 0 ? 4 : 10;
        ctx.fillRect(offset, rowIdx * 4, 1, 3);
      }
      ctx.fillStyle = p.speck;
      for (px = 0; px < 8; px++) {
        ctx.fillRect(Math.floor(rand() * 16), Math.floor(rand() * 16), 1, 1);
      }
      return;
    }
    if (p.style === 'mosaic') {
      for (py = 0; py < 4; py++) {
        for (px = 0; px < 4; px++) {
          ctx.fillStyle = (px + py + variant) % 2 === 0 ? p.base : p.speck;
          ctx.fillRect(px * 4, py * 4, 4, 4);
        }
      }
      ctx.fillStyle = p.edge;
      for (px = 0; px < 16; px += 4) {
        ctx.fillRect(px, 0, 1, 16);
        ctx.fillRect(0, px, 16, 1);
      }
      ctx.fillStyle = p.accent;
      ctx.fillRect(6 + variant, 6, 2, 2);
      return;
    }
    if (p.style === 'tilled') {
      ctx.fillStyle = p.speck;
      for (py = 2; py < 16; py += 4) {
        ctx.fillRect(0, py, 16, 2);
      }
      ctx.fillStyle = p.edge;
      ctx.fillRect(0, 15, 16, 1);
      if (p.accent) {
        ctx.fillStyle = p.accent;
        ctx.fillRect(2 + variant, 1, 1, 1);
        ctx.fillRect(9, 5 + variant, 1, 1);
      }
      return;
    }
    if (p.style === 'water') {
      ctx.fillStyle = p.speck;
      for (py = 1 + variant; py < 16; py += 5) {
        ctx.fillRect((py * 3) % 8, py, 6, 1);
      }
      ctx.fillStyle = p.edge;
      ctx.fillRect(0, 15, 16, 1);
      return;
    }
    if (p.style === 'lava') {
      ctx.fillStyle = p.speck;
      for (px = 0; px < 6; px++) {
        ctx.fillRect(Math.floor(rand() * 13), Math.floor(rand() * 13), 3, 2);
      }
      ctx.fillStyle = p.accent;
      ctx.fillRect(3 + variant, 4, 2, 2);
      ctx.fillRect(9, 9 + variant, 2, 1);
      ctx.fillStyle = p.edge;
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(15, 0, 1, 16);
      return;
    }
    if (p.style === 'boulder') {
      ctx.fillStyle = p.speck;
      for (px = 0; px < 18; px++) {
        ctx.fillRect(Math.floor(rand() * 16), Math.floor(rand() * 16), 2, 1);
      }
      ctx.fillStyle = p.accent;
      for (px = 0; px < 3; px++) {
        ctx.fillRect(2 + Math.floor(rand() * 10), 2 + Math.floor(rand() * 10), 3, 3);
      }
      ctx.fillStyle = p.edge;
      if (quadX === 0) {
        ctx.fillRect(0, 0, 2, 16);
      }
      if (quadX === 1) {
        ctx.fillRect(14, 0, 2, 16);
      }
      if (quadY === 0) {
        ctx.fillRect(0, 0, 16, 2);
      }
      if (quadY === 1) {
        ctx.fillRect(0, 14, 16, 2);
      }
      return;
    }
    if (p.style === 'core' || p.style === 'statue') {
      ctx.fillStyle = p.speck;
      ctx.fillRect(1, 1, 14, 14);
      ctx.fillStyle = p.edge;
      ctx.fillRect(0, 0, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(0, 0, 1, 16);
      ctx.fillRect(15, 0, 1, 16);
      ctx.fillStyle = p.accent;
      if (p.style === 'core') {
        ctx.fillRect(5, 5, 6, 6);
        ctx.fillRect(7, 2, 2, 12);
        ctx.fillRect(2, 7, 12, 2);
      } else {
        ctx.fillRect(6, 3, 4, 4);
        ctx.fillRect(5, 7, 6, 5);
        ctx.fillRect(3, 12, 10, 2);
      }
      return;
    }
    if (p.style === 'bridge') {
      ctx.fillStyle = p.speck;
      for (px = 0; px < 16; px += 4) {
        ctx.fillRect(px, 0, 3, 16);
      }
      ctx.fillStyle = p.edge;
      ctx.fillRect(0, 0, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
      return;
    }
    if (p.style === 'fence') {
      ctx.clearRect(0, 0, 16, 16);
      ctx.fillStyle = p.base;
      ctx.fillRect(6, 2, 4, 14);
      ctx.fillRect(0, 5, 16, 2);
      ctx.fillRect(0, 10, 16, 2);
      ctx.fillStyle = p.edge;
      ctx.fillRect(6, 2, 1, 14);
      ctx.fillRect(9, 2, 1, 14);
      return;
    }
  }

  /* ==================================================================== */
  /* 12 ШАБЛОНОВ КОМНАТ (ПРЕФАБЫ)                                         */
  /* Легенда: '#' древний кирпич, '%' каменная стена, '.' мозаика,        */
  /* ',' земля, 'g' трава, 's' каменный пол, 'c' глиняный пол,            */
  /* 'w' вода, 'L' лава, 'b' базальт, 'D' обсидиан, 'h' улей,             */
  /* 'o' руда кольца, 'C' сундук, 'T' факел, 'R' корень, 'm' гриб.        */
  /* ==================================================================== */

  /** @const {Object[]} Шаблоны структур. */
  var PREFAB_STRUCTURES = [
    {
      name: 'ruin_hut', minRing: 3, maxRing: 3,
      layout: [
        '#########',
        '#.......#',
        '#.C...T.#',
        '#.......#',
        '#...m...#',
        '#.......#',
        '###...###',
      ],
    },
    {
      name: 'crystal_shrine', minRing: 3, maxRing: 3,
      layout: [
        '%.......%',
        '..o...o..',
        '....T....',
        '..o.C.o..',
        '....T....',
        '..o...o..',
        '%.......%',
      ],
    },
    {
      name: 'lava_forge', minRing: 3, maxRing: 3,
      layout: [
        'DDDDDDDDD',
        'Dbb...bbD',
        'Db.LLL.bD',
        'D..LCL..D',
        'Db.LLL.bD',
        'Dbb...bbD',
        'DDDD.DDDD',
      ],
    },
    {
      name: 'mushroom_grove', minRing: 2, maxRing: 3,
      layout: [
        'ggggggggg',
        'g.m.g.m.g',
        'ggg.g.ggg',
        'g.R.g.R.g',
        'ggg...ggg',
        'g.m.g.m.g',
        'ggggggggg',
      ],
    },
    {
      name: 'clay_pit', minRing: 2, maxRing: 2,
      layout: [
        '%%%%%%%%%',
        '%ccccccc%',
        '%cc.c.cc%',
        '%c..C..c%',
        '%cc.c.cc%',
        '%ccccccc%',
        '%%%%.%%%%',
      ],
    },
    {
      name: 'ore_vault', minRing: 2, maxRing: 3,
      layout: [
        '%%%%%%%%%',
        '%o.....o%',
        '%.%%.%%.%',
        '%.%C.T%.%',
        '%.%%.%%.%',
        '%o.....o%',
        '%%%%.%%%%',
      ],
    },
    {
      name: 'hive_chamber', minRing: 3, maxRing: 3,
      layout: [
        'hhhhhhhhh',
        'h.......h',
        'h.h...h.h',
        'h..mCm..h',
        'h.h...h.h',
        'h...T...h',
        'hhhh.hhhh',
      ],
    },
    {
      name: 'flooded_crypt', minRing: 2, maxRing: 3,
      layout: [
        '#########',
        '#..www..#',
        '#.wwwww.#',
        '#.wwCww.#',
        '#.wwwww.#',
        '#..www..#',
        '####.####',
      ],
    },
    {
      name: 'garden_ruin', minRing: 2, maxRing: 2,
      layout: [
        '#.......#',
        '.gg.R.gg.',
        '.g,,,,,g.',
        '.R,,C,,R.',
        '.g,,,,,g.',
        '.gg.R.gg.',
        '#.......#',
      ],
    },
    {
      name: 'diamond_vault', minRing: 3, maxRing: 3,
      layout: [
        'DDDDDDDDD',
        'D.......D',
        'D.D...D.D',
        'D..oCo..D',
        'D.D...D.D',
        'D...T...D',
        'DDDD.DDDD',
      ],
    },
    {
      name: 'abandoned_camp', minRing: 1, maxRing: 2,
      layout: [
        ',,,,,,,,,',
        ',T.....T,',
        ',..,,,..,',
        ',.,C.R.,,',
        ',..,,,..,',
        ',g.....g,',
        ',,,,,,,,,',
      ],
    },
    {
      name: 'bridge_crossing', minRing: 2, maxRing: 3,
      layout: [
        'wwww.wwww',
        'wwww.wwww',
        'wwww.wwww',
        '.........',
        'wwww.wwww',
        'wwww.wwww',
        'wwwwTwwww',
      ],
    },
  ];

  /* ==================================================================== */
  /* СОСТОЯНИЕ МИРА                                                       */
  /* ==================================================================== */

  var World = {
    SIZE: MAP_SIZE,
    CHUNK: CHUNK_SIZE,
    TILE: TILE_PIXELS,
    tiles: null,
    tileHp: null,
    objects: null,
    chunkDirty: null,
    chunkCanvas: null,
    emissive: null,
    stats: null,
    seed: 0,
    rand: null,
    noise: null,
    accumulator: 0,
    simTime: 0,
    rootCount: 0,
    ready: false,
  };
  window.CK.World = World;

  /**
   * Индекс тайла в плоском массиве.
   * @param {number} X Координата X.
   * @param {number} y Координата Y.
   * @returns {number} Индекс.
   */
  function idx(x, y) {
    return y * MAP_SIZE + x;
  }

  /**
   * Проверка границ карты.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {boolean} Внутри ли карты.
   */
  function inBounds(x, y) {
    return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE;
  }

  /**
   * Идентификатор тайла по координатам (за границей — void).
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {string} Ключ TILES.
   */
  World.getTile = function (x, y) {
    if (!inBounds(x, y)) {
      return 'void';
    }
    return DATA.TILE_IDS[this.tiles[idx(x, y)]];
  };

  /**
   * Определение тайла по координатам.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {Object} Определение из DATA.TILES.
   */
  World.getTileDef = function (x, y) {
    return DATA.TILES[this.getTile(x, y)];
  };

  /**
   * Установка тайла с пометкой грязных чанков и учётом светимости.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {string} tileId Ключ TILES.
   */
  World.setTile = function (x, y, tileId) {
    if (!inBounds(x, y)) {
      return;
    }
    var tileIndex = DATA.TILE_IDS.indexOf(tileId);
    if (tileIndex < 0) {
      return;
    }
    var flat = idx(x, y);
    var oldId = DATA.TILE_IDS[this.tiles[flat]];
    this.tiles[flat] = tileIndex;
    var oldDef = DATA.TILES[oldId];
    var newDef = DATA.TILES[tileId];
    this.tileHp[flat] = newDef.breakable ? newDef.hardness : 0;
    if (oldDef.light) {
      this.emissive.delete(flat);
    }
    if (newDef.light) {
      this.emissive.add(flat);
    }
    var cx = Math.floor(x / CHUNK_SIZE);
    var cy = Math.floor(y / CHUNK_SIZE);
    this.chunkDirty[cy * CHUNKS_PER_SIDE + cx] = 1;
  };

  /**
   * Проходим ли тайл для существ (мосты поверх воды проходимы).
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {boolean} Можно ли наступить.
   */
  World.isWalkable = function (x, y) {
    var def = this.getTileDef(x, y);
    if (def.walkable === true) {
      return true;
    }
    if (def.walkable === false) {
      return false;
    }
    return !def.solid;
  };

  /**
   * Объект на тайле (машина, растение, TNT...).
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {Object|null} Объект или null.
   */
  World.getObject = function (x, y) {
    if (!inBounds(x, y)) {
      return null;
    }
    return this.objects.get(idx(x, y)) || null;
  };

  /**
   * Ставит объект, если тайл свободен и проходим.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {Object} obj Запись объекта с полем type.
   * @returns {boolean} Успех установки.
   */
  World.placeObject = function (x, y, obj) {
    if (!inBounds(x, y) || this.getObject(x, y)) {
      return false;
    }
    if (!this.isWalkable(x, y)) {
      return false;
    }
    obj.x = x;
    obj.y = y;
    this.objects.set(idx(x, y), obj);
    if (obj.type === 'root') {
      this.rootCount += 1;
    }
    Events.emit('objectPlaced', { x: x, y: y, obj: obj });
    return true;
  };

  /**
   * Удаляет объект с тайла.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {Object|null} Удалённый объект.
   */
  World.removeObject = function (x, y) {
    var key = idx(x, y);
    var obj = this.objects.get(key);
    if (!obj) {
      return null;
    }
    this.objects.delete(key);
    if (obj.type === 'root') {
      this.rootCount -= 1;
    }
    Events.emit('objectRemoved', { x: x, y: y, obj: obj });
    return obj;
  };

  /**
   * Урон по разрушаемому тайлу с учётом инструмента и тира.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {number} power Сила удара.
   * @param {string} toolType Тип инструмента ('pickaxe'...).
   * @param {number} toolTier Тир инструмента.
   * @returns {Object} {blocked, broken, drops:[{id,count}]}.
   */
  World.damageTile = function (x, y, power, toolType, toolTier) {
    var result = { blocked: false, broken: false, drops: [] };
    var def = this.getTileDef(x, y);
    if (!def.breakable) {
      result.blocked = true;
      return result;
    }
    if (def.minTier !== undefined && toolTier < def.minTier) {
      result.blocked = true;
      return result;
    }
    var effective = power;
    if (def.tool && def.tool !== toolType) {
      effective = power * 0.25;
    }
    var flat = idx(x, y);
    this.tileHp[flat] -= effective;
    Events.emit('tileHit', { x: x, y: y, remaining: this.tileHp[flat] });
    if (this.tileHp[flat] > 0) {
      return result;
    }
    result.broken = true;
    var tileId = this.getTile(x, y);
    var floor = this.ringOf(x, y) >= 2 ? 'stone_floor' : 'dirt';
    if (tileId === 'tilled' || tileId === 'watered' || tileId === 'grass' || tileId === 'dirt' || tileId === 'clay_floor') {
      floor = 'dirt';
    }
    if (tileId === 'bridge_wood' || tileId === 'bridge_stone') {
      floor = 'water';
    }
    this.setTile(x, y, floor);
    if (def.drop) {
      result.drops.push({ id: def.drop, count: def.dropCount || 1 });
    }
    if (tileId === 'wall_overgrown' && this.rand() < 0.5) {
      result.drops.push({ id: 'fiber', count: 1 });
    }
    if (tileId.indexOf('ore_') === 0) {
      result.drops.push({ id: 'stone', count: 1 });
      if (tileId === 'ore_diamond') {
        this.stats.diamondsMined += 1;
      }
    }
    this.stats.tilesBroken += 1;
    Events.emit('tileBroken', { x: x, y: y, tileId: tileId, drops: result.drops });
    return result;
  };

  /**
   * Кольцо мира по координатам: 0 ядро, 1..3 кольца, 4 край.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {number} Номер кольца.
   */
  World.ringOf = function (x, y) {
    var dist = Math.sqrt((x - CENTER) * (x - CENTER) + (y - CENTER) * (y - CENTER));
    if (dist <= CORE_RADIUS) {
      return 0;
    }
    if (dist <= RING1_RADIUS) {
      return 1;
    }
    if (dist <= RING2_RADIUS) {
      return 2;
    }
    if (dist <= RING3_RADIUS) {
      return 3;
    }
    return 4;
  };

  /* ==================================================================== */
  /* ГЕНЕРАЦИЯ МИРА                                                       */
  /* ==================================================================== */

  /**
   * Инициализация и полная генерация мира.
   * @param {number} seed Сид мира.
   * @returns {Object} Отчёт о генерации для экрана загрузки.
   */
  World.init = function (seed) {
    this.seed = seed >>> 0;
    this.rand = mulberry32(this.seed);
    this.noise = new SimplexNoise2D(mulberry32(this.seed ^ 0xDEADBEEF));
    this.tiles = new Uint8Array(MAP_SIZE * MAP_SIZE);
    this.tileHp = new Float32Array(MAP_SIZE * MAP_SIZE);
    this.objects = new Map();
    this.emissive = new Set();
    this.chunkDirty = new Uint8Array(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE);
    this.chunkCanvas = new Array(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE);
    this.accumulator = 0;
    this.simTime = 0;
    this.rootCount = 0;
    this.stats = {
      tilesBroken: 0, tilesPlaced: 0, woodCollected: 0, cropsHarvested: 0,
      itemsCrafted: 0, tntDetonated: 0, diamondsMined: 0, drillsPlaced: 0,
      conveyorsPlaced: 0, fishCaught: 0, fishKingCaught: 0, mealsCooked: 0,
      copperSmelted: 0, ironSmelted: 0, goldSmelted: 0, scarletSmelted: 0,
      coreTouched: 0, ring3Reached: 0, creeperHeadCrafted: 0, goldenApplesEaten: 0,
      slimeBossKilled: 0, devourerBossKilled: 0, hiveBossKilled: 0,
    };
    generateBaseTerrain(this);
    carveDevourerTunnel(this);
    scatterPonds(this);
    scatterLavaLakes(this);
    var veinCount = growOreVeins(this);
    var boulderCount = placeBoulders(this);
    placeCoreChamber(this);
    var rootCount = placeWildRoots(this);
    var prefabCount = placePrefabs(this);
    for (var c = 0; c < this.chunkDirty.length; c++) {
      this.chunkDirty[c] = 1;
    }
    this.ready = true;
    Events.emit('worldReady', { seed: this.seed });
    return {
      seed: this.seed,
      tileCount: MAP_SIZE * MAP_SIZE,
      rootCount: rootCount,
      boulderCount: boulderCount,
      veinCount: veinCount,
      prefabCount: prefabCount,
    };
  };

  /**
   * Базовый проход: кольца, стены и полы по Simplex-шуму.
   * @param {Object} world Состояние мира.
   */
  function generateBaseTerrain(world) {
    var noise = world.noise;
    for (var y = 0; y < MAP_SIZE; y++) {
      for (var x = 0; x < MAP_SIZE; x++) {
        var dx = x - CENTER;
        var dy = y - CENTER;
        var dist = Math.sqrt(dx * dx + dy * dy);
        var tileId = 'void';
        if (dist <= EDGE_RADIUS) {
          var wallNoise = noise.noise(x * 0.07, y * 0.07);
          var detail = noise.noise(x * 0.19 + 40, y * 0.19 + 40);
          if (dist <= CORE_RADIUS) {
            tileId = 'mosaic';
          } else if (dist <= RING1_RADIUS) {
            if (wallNoise > 0.28) {
              tileId = detail > 0.35 ? 'wall_overgrown' : 'wall_dirt';
            } else {
              tileId = detail > 0.1 ? 'grass' : 'dirt';
            }
          } else if (dist <= RING2_RADIUS) {
            if (wallNoise > 0.22) {
              tileId = detail > 0.45 ? 'wall_clay' : 'wall_stone';
            } else {
              tileId = detail > 0.4 ? 'clay_floor' : 'stone_floor';
            }
          } else if (dist <= RING3_RADIUS) {
            if (wallNoise > 0.18) {
              tileId = detail > 0.5 ? 'wall_ancient' : 'wall_stone';
            } else {
              tileId = detail > 0.45 ? 'mosaic' : 'stone_floor';
            }
          } else {
            tileId = wallNoise > -0.2 ? 'wall_obsidian' : 'wall_stone';
          }
        }
        var flat = idx(x, y);
        world.tiles[flat] = DATA.TILE_IDS.indexOf(tileId);
        var def = DATA.TILES[tileId];
        world.tileHp[flat] = def.breakable ? def.hardness : 0;
        if (def.light) {
          world.emissive.add(flat);
        }
      }
    }
  }

  /**
   * Круговой туннель Пожирателя в Кольце 2.
   * @param {Object} world Состояние мира.
   */
  function carveDevourerTunnel(world) {
    for (var y = CENTER - RING2_RADIUS; y <= CENTER + RING2_RADIUS; y++) {
      for (var x = CENTER - RING2_RADIUS; x <= CENTER + RING2_RADIUS; x++) {
        var dx = x - CENTER;
        var dy = y - CENTER;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (Math.abs(dist - DEVOURER_TUNNEL_RADIUS) <= DEVOURER_TUNNEL_HALF_WIDTH) {
          var mosaic = hash2i(x, y, world.seed) % 9 === 0;
          world.setTile(x, y, mosaic ? 'mosaic' : 'stone_floor');
        }
      }
    }
  }

  /**
   * Пруды воды в Кольцах 1-2 (.blob-разрастание от случайных точек).
   * @param {Object} world Состояние мира.
   */
  function scatterPonds(world) {
    for (var pond = 0; pond < 14; pond++) {
      var angle = world.rand() * Math.PI * 2;
      var radius = RING1_RADIUS * 0.5 + world.rand() * (RING2_RADIUS - RING1_RADIUS * 0.5);
      var px = Math.round(CENTER + Math.cos(angle) * radius);
      var py = Math.round(CENTER + Math.sin(angle) * radius);
      growBlob(world, px, py, 26 + Math.floor(world.rand() * 30), 'water', 'deep_water');
    }
  }

  /**
   * Лавовые озёра Кольца 3.
   * @param {Object} world Состояние мира.
   */
  function scatterLavaLakes(world) {
    for (var lake = 0; lake < 10; lake++) {
      var angle = world.rand() * Math.PI * 2;
      var radius = RING2_RADIUS + 6 + world.rand() * (RING3_RADIUS - RING2_RADIUS - 12);
      var px = Math.round(CENTER + Math.cos(angle) * radius);
      var py = Math.round(CENTER + Math.sin(angle) * radius);
      growBlob(world, px, py, 18 + Math.floor(world.rand() * 22), 'lava', 'lava');
    }
  }

  /**
   * Разрастание пятна тайлов случайным блужданием.
   * @param {Object} world Состояние мира.
   * @param {number} sx Стартовый X.
   * @param {number} sy Стартовый Y.
   * @param {number} size Число тайлов пятна.
   * @param {string} edgeTile Тайл края.
   * @param {string} coreTile Тайл сердцевины.
   */
  function growBlob(world, sx, sy, size, edgeTile, coreTile) {
    var cx = sx;
    var cy = sy;
    for (var i = 0; i < size; i++) {
      if (inBounds(cx, cy) && world.ringOf(cx, cy) > 0) {
        world.setTile(cx, cy, i < size * 0.4 ? coreTile : edgeTile);
      }
      var dir = Math.floor(world.rand() * 4);
      cx += DIR_DX[dir];
      cy += DIR_DY[dir];
    }
  }

  /**
   * Рудные жилы по кольцам, включая редкие алмазы в Кольце 3.
   * @param {Object} world Состояние мира.
   * @returns {number} Число созданных жил.
   */
  function growOreVeins(world) {
    var plans = [
      { tile: 'ore_copper', ringMin: 1, ringMax: 1, veins: 26, size: 7 },
      { tile: 'ore_tin', ringMin: 1, ringMax: 1, veins: 22, size: 6 },
      { tile: 'ore_coal', ringMin: 1, ringMax: 2, veins: 26, size: 7 },
      { tile: 'ore_iron', ringMin: 2, ringMax: 2, veins: 26, size: 7 },
      { tile: 'ore_gold', ringMin: 3, ringMax: 3, veins: 16, size: 6 },
      { tile: 'ore_scarlet', ringMin: 3, ringMax: 3, veins: 14, size: 5 },
      { tile: 'ore_crystal', ringMin: 3, ringMax: 3, veins: 12, size: 5 },
      { tile: 'ore_diamond', ringMin: 3, ringMax: 3, veins: 7, size: 3 },
    ];
    var created = 0;
    for (var p = 0; p < plans.length; p++) {
      var plan = plans[p];
      for (var v = 0; v < plan.veins; v++) {
        var spot = findRingSpot(world, plan.ringMin, plan.ringMax, 300);
        if (!spot) {
          continue;
        }
        var vx = spot.x;
        var vy = spot.y;
        for (var s = 0; s < plan.size; s++) {
          var current = world.getTile(vx, vy);
          if (current.indexOf('wall_') === 0) {
            world.setTile(vx, vy, plan.tile);
          }
          var dir = Math.floor(world.rand() * 4);
          vx += DIR_DX[dir];
          vy += DIR_DY[dir];
        }
        created += 1;
      }
    }
    return created;
  }

  /**
   * Поиск случайной точки в кольцах с условием на тайл.
   * @param {Object} world Состояние мира.
   * @param {number} ringMin Минимальное кольцо.
   * @param {number} ringMax Максимальное кольцо.
   * @param {number} attempts Лимит попыток.
   * @returns {{x:number,y:number}|null} Подходящая точка.
   */
  function findRingSpot(world, ringMin, ringMax, attempts) {
    for (var a = 0; a < attempts; a++) {
      var angle = world.rand() * Math.PI * 2;
      var radius = 12 + world.rand() * (EDGE_RADIUS - 14);
      var x = Math.round(CENTER + Math.cos(angle) * radius);
      var y = Math.round(CENTER + Math.sin(angle) * radius);
      var ring = world.ringOf(x, y);
      if (ring >= ringMin && ring <= ringMax) {
        return { x: x, y: y };
      }
    }
    return null;
  }

  /**
   * Гигантские неразрушимые валуны 2x2 для авто-буров.
   * @param {Object} world Состояние мира.
   * @returns {number} Число валунов.
   */
  function placeBoulders(world) {
    var plans = [
      { tile: 'boulder_copper', ring: 1, count: 4 },
      { tile: 'boulder_tin', ring: 1, count: 4 },
      { tile: 'boulder_iron', ring: 2, count: 5 },
      { tile: 'boulder_gold', ring: 3, count: 4 },
      { tile: 'boulder_scarlet', ring: 3, count: 4 },
      { tile: 'boulder_crystal', ring: 3, count: 3 },
    ];
    var placed = 0;
    for (var p = 0; p < plans.length; p++) {
      var plan = plans[p];
      for (var n = 0; n < plan.count; n++) {
        for (var attempt = 0; attempt < 200; attempt++) {
          var spot = findRingSpot(world, plan.ring, plan.ring, 50);
          if (!spot) {
            break;
          }
          var ok = true;
          for (var qy = 0; qy < 2 && ok; qy++) {
            for (var qx = 0; qx < 2 && ok; qx++) {
              var tx = spot.x + qx;
              var ty = spot.y + qy;
              var tid = world.getTile(tx, ty);
              if (tid.indexOf('boulder_') === 0 || tid === 'core' || tid.indexOf('statue_') === 0 || world.getObject(tx, ty)) {
                ok = false;
              }
            }
          }
          if (!ok) {
            continue;
          }
          for (var by = 0; by < 2; by++) {
            for (var bx = 0; bx < 2; bx++) {
              world.setTile(spot.x + bx, spot.y + by, plan.tile);
            }
          }
          placed += 1;
          break;
        }
      }
    }
    return placed;
  }

  /**
   * Зал Ядра: Древнее Ядро в центре и 3 статуи боссов вокруг.
   * @param {Object} world Состояние мира.
   */
  function placeCoreChamber(world) {
    world.setTile(CENTER, CENTER, 'core');
    var statues = ['statue_slime', 'statue_devourer', 'statue_hive'];
    for (var s = 0; s < statues.length; s++) {
      var angle = (Math.PI * 2 * s) / 3 - Math.PI / 2;
      var sx = Math.round(CENTER + Math.cos(angle) * 6);
      var sy = Math.round(CENTER + Math.sin(angle) * 6);
      world.setTile(sx, sy, statues[s]);
    }
    for (var t = 0; t < 4; t++) {
      var ta = (Math.PI * 2 * t) / 4 + Math.PI / 4;
      var tx = Math.round(CENTER + Math.cos(ta) * 8);
      var ty = Math.round(CENTER + Math.sin(ta) * 8);
      world.placeObject(tx, ty, { type: 'torch', light: 0.8 });
    }
  }

  /**
   * Обязательные 80+ диких корней в Кольцах 1-2.
   * @param {Object} world Состояние мира.
   * @returns {number} Число размещённых корней.
   */
  function placeWildRoots(world) {
    var placed = 0;
    for (var attempt = 0; attempt < 900 && placed < WILD_ROOT_TARGET; attempt++) {
      var spot = findRingSpot(world, 1, 2, 20);
      if (!spot) {
        continue;
      }
      var tileId = world.getTile(spot.x, spot.y);
      if ((tileId === 'dirt' || tileId === 'grass') && !world.getObject(spot.x, spot.y)) {
        var nearRoot = false;
        for (var d = 0; d < 4; d++) {
          var neighbor = world.getObject(spot.x + DIR_DX[d], spot.y + DIR_DY[d]);
          if (neighbor && neighbor.type === 'root') {
            nearRoot = true;
          }
        }
        if (nearRoot) {
          continue;
        }
        world.placeObject(spot.x, spot.y, {
          type: 'root', hp: DATA.ROOT_DEFS.hp, wild: true, spreadTimer: world.rand() * DATA.ROOT_DEFS.spreadSeconds,
        });
        placed += 1;
      }
    }
    while (placed < DATA.ROOT_DEFS.minWildRoots) {
      var fx = CENTER - RING2_RADIUS + Math.floor(world.rand() * RING2_RADIUS * 2);
      var fy = CENTER - RING2_RADIUS + Math.floor(world.rand() * RING2_RADIUS * 2);
      var ring = world.ringOf(fx, fy);
      if ((ring === 1 || ring === 2) && !world.getObject(fx, fy) && world.getTile(fx, fy) !== 'void') {
        world.setTile(fx, fy, 'dirt');
        world.placeObject(fx, fy, { type: 'root', hp: DATA.ROOT_DEFS.hp, wild: true, spreadTimer: 0 });
        placed += 1;
      }
    }
    return placed;
  }

  /**
   * Размещение префабов комнат по кольцам.
   * @param {Object} world Состояние мира.
   * @returns {number} Число размещённых комнат.
   */
  function placePrefabs(world) {
    var placed = 0;
    for (var p = 0; p < PREFAB_STRUCTURES.length; p++) {
      var prefab = PREFAB_STRUCTURES[p];
      var copies = prefab.name === 'diamond_vault' ? 1 : 2;
      for (var copy = 0; copy < copies; copy++) {
        for (var attempt = 0; attempt < 120; attempt++) {
          var spot = findRingSpot(world, prefab.minRing, prefab.maxRing, 40);
          if (!spot) {
            break;
          }
          var w = prefab.layout[0].length;
          var h = prefab.layout.length;
          var ox = spot.x - Math.floor(w / 2);
          var oy = spot.y - Math.floor(h / 2);
          var fits = true;
          for (var ry = 0; ry < h && fits; ry++) {
            for (var rx = 0; rx < w && fits; rx++) {
              var tx = ox + rx;
              var ty = oy + ry;
              if (!inBounds(tx, ty)) {
                fits = false;
                break;
              }
              var tid = world.getTile(tx, ty);
              if (tid.indexOf('boulder_') === 0 || tid === 'core' || tid.indexOf('statue_') === 0 || tid === 'void') {
                fits = false;
              }
            }
          }
          if (!fits) {
            continue;
          }
          stampPrefab(world, prefab, ox, oy);
          placed += 1;
          break;
        }
      }
    }
    return placed;
  }

  /**
   * Печать одного префаба в мир по легенде символов.
   * @param {Object} world Состояние мира.
   * @param {Object} prefab Шаблон.
   * @param {number} ox Левый верхний X.
   * @param {number} oy Левый верхний Y.
   */
  function stampPrefab(world, prefab, ox, oy) {
    var ring = world.ringOf(ox, oy);
    var oreChoices = ring >= 3 ? ['ore_gold', 'ore_scarlet', 'ore_crystal'] : ['ore_iron', 'ore_coal'];
    if (prefab.name === 'diamond_vault') {
      oreChoices = ['ore_diamond'];
    }
    for (var ry = 0; ry < prefab.layout.length; ry++) {
      var line = prefab.layout[ry];
      for (var rx = 0; rx < line.length; rx++) {
        var ch = line.charAt(rx);
        var tx = ox + rx;
        var ty = oy + ry;
        if (ch === '#') { world.setTile(tx, ty, 'wall_ancient'); }
        else if (ch === '%') { world.setTile(tx, ty, 'wall_stone'); }
        else if (ch === '.') { world.setTile(tx, ty, 'mosaic'); }
        else if (ch === ',') { world.setTile(tx, ty, 'dirt'); }
        else if (ch === 'g') { world.setTile(tx, ty, 'grass'); }
        else if (ch === 's') { world.setTile(tx, ty, 'stone_floor'); }
        else if (ch === 'c') { world.setTile(tx, ty, 'clay_floor'); }
        else if (ch === 'w') { world.setTile(tx, ty, 'water'); }
        else if (ch === 'L') { world.setTile(tx, ty, 'lava'); }
        else if (ch === 'b') { world.setTile(tx, ty, 'basalt'); }
        else if (ch === 'D') { world.setTile(tx, ty, 'wall_obsidian'); }
        else if (ch === 'h') { world.setTile(tx, ty, 'wall_hive'); }
        else if (ch === 'o') {
          world.setTile(tx, ty, oreChoices[Math.floor(world.rand() * oreChoices.length)]);
        } else if (ch === 'C') {
          world.setTile(tx, ty, 'stone_floor');
          world.placeObject(tx, ty, makeChestWithLoot(world, ring));
        } else if (ch === 'T') {
          world.setTile(tx, ty, 'stone_floor');
          world.placeObject(tx, ty, { type: 'torch', light: 0.8 });
        } else if (ch === 'R') {
          world.setTile(tx, ty, 'dirt');
          world.placeObject(tx, ty, { type: 'root', hp: DATA.ROOT_DEFS.hp, wild: true, spreadTimer: 0 });
        } else if (ch === 'm') {
          world.setTile(tx, ty, 'grass');
          world.placeObject(tx, ty, { type: 'decor', sprite: 'mushroom', pick: 'mushroom' });
        }
      }
    }
  }

  /**
   * Сундук префаба с лутом по кольцу.
   * @param {Object} world Состояние мира.
   * @param {number} ring Кольцо размещения.
   * @returns {Object} Объект сундука.
   */
  function makeChestWithLoot(world, ring) {
    var inventory = new Array(DATA.MACHINE_DEFS.chestSlots).fill(null);
    var lootPool = ['torch', 'glowberry', 'coal', 'fiber', 'root_seed', 'carrot_seed'];
    if (ring >= 2) {
      lootPool.push('copper_bar', 'iron_ore', 'empty_bottle', 'creeper_gunpowder');
    }
    if (ring >= 3) {
      lootPool.push('gold_ore', 'ancient_crystal', 'ender_dust', 'robot_arm', 'crystal_lens', 'scarlet_plate', 'hive_wax', 'hearty_stew', 'bomb');
    }
    var stacks = 2 + Math.floor(world.rand() * 3);
    for (var s = 0; s < stacks; s++) {
      var slot = Math.floor(world.rand() * inventory.length);
      var id = lootPool[Math.floor(world.rand() * lootPool.length)];
      inventory[slot] = { id: id, count: 1 + Math.floor(world.rand() * 4) };
    }
    return { type: 'chest', inventory: inventory };
  }

  /* ==================================================================== */
  /* ВЗАИМОДЕЙСТВИЕ: ПОСАДКА, ПОЛИВ, УРОЖАЙ, КОРНИ                        */
  /* ==================================================================== */

  /**
   * Вспашка грядки мотыгой.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {boolean} Успех.
   */
  World.tillSoil = function (x, y) {
    var tileId = this.getTile(x, y);
    if ((tileId === 'dirt' || tileId === 'grass') && !this.getObject(x, y)) {
      this.setTile(x, y, 'tilled');
      return true;
    }
    return false;
  };

  /**
   * Полив грядки лейкой.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {boolean} Успех.
   */
  World.waterSoil = function (x, y) {
    if (this.getTile(x, y) === 'tilled') {
      this.setTile(x, y, 'watered');
      var crop = this.getObject(x, y);
      if (crop && crop.type === 'crop') {
        crop.watered = true;
      }
      return true;
    }
    return false;
  };

  /**
   * Посадка семени на вспаханную/политую грядку.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {string} seedId Предмет-семя.
   * @returns {boolean} Успех.
   */
  World.plantSeed = function (x, y, seedId) {
    var item = DATA.ITEMS[seedId];
    if (!item || item.kind !== 'seed') {
      return false;
    }
    var tileId = this.getTile(x, y);
    if (item.crop === 'root') {
      if ((tileId === 'dirt' || tileId === 'grass' || tileId === 'tilled' || tileId === 'watered') && !this.getObject(x, y)) {
        return this.placeObject(x, y, { type: 'root', hp: DATA.ROOT_DEFS.hp, wild: false, spreadTimer: 0 });
      }
      return false;
    }
    if ((tileId === 'tilled' || tileId === 'watered') && !this.getObject(x, y)) {
      return this.placeObject(x, y, {
        type: 'crop', crop: item.crop, stage: 0, timer: 0, watered: tileId === 'watered',
      });
    }
    return false;
  };

  /**
   * Сбор созревшего урожая.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @returns {Array|null} Дроп [{id,count}] или null.
   */
  World.harvestCrop = function (x, y) {
    var obj = this.getObject(x, y);
    if (!obj || obj.type !== 'crop') {
      return null;
    }
    var def = DATA.CROP_DEFS[obj.crop];
    if (obj.stage < def.stages - 1) {
      return null;
    }
    var count = def.yieldMin + Math.floor(this.rand() * (def.yieldMax - def.yieldMin + 1));
    var drops = [{ id: def.fruit, count: count }];
    if (this.rand() < 0.6) {
      drops.push({ id: def.seed, count: 1 });
    }
    this.removeObject(x, y);
    if (this.getTile(x, y) === 'watered') {
      this.setTile(x, y, 'tilled');
    }
    this.stats.cropsHarvested += 1;
    Events.emit('cropHarvested', { x: x, y: y, crop: obj.crop, drops: drops });
    return drops;
  };

  /**
   * Удар по дикому корню: древесина, шанс побега, пенёк с регенерацией.
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {number} power Сила удара.
   * @returns {Array|null} Дроп при уничтожении.
   */
  World.hitRoot = function (x, y, power) {
    var obj = this.getObject(x, y);
    if (!obj || obj.type !== 'root') {
      return null;
    }
    obj.hp -= Math.max(1, Math.floor(power / 6));
    Events.emit('rootHit', { x: x, y: y, hp: obj.hp });
    if (obj.hp > 0) {
      return null;
    }
    var defs = DATA.ROOT_DEFS;
    var woodCount = defs.woodMin + Math.floor(this.rand() * (defs.woodMax - defs.woodMin + 1));
    var drops = [{ id: 'wood', count: woodCount }];
    if (this.rand() < defs.seedChance) {
      drops.push({ id: 'root_seed', count: 1 });
    }
    this.removeObject(x, y);
    this.placeObject(x, y, { type: 'root_stump', timer: defs.regrowSeconds, wild: obj.wild });
    this.stats.woodCollected += woodCount;
    Events.emit('rootBroken', { x: x, y: y, drops: drops });
    return drops;
  };

  /* ==================================================================== */
  /* ИНВЕНТАРНЫЕ ХЕЛПЕРЫ МАШИН                                            */
  /* ==================================================================== */

  /**
   * Кладёт предмет в массив слотов (стаки или пустые ячейки).
   * @param {Array} slots Массив {id,count}|null.
   * @param {string} id Предмет.
   * @param {number} count Количество.
   * @returns {number} Остаток, который не влез.
   */
  function insertIntoSlots(slots, id, count) {
    var maxStack = DATA.ITEMS[id] ? DATA.ITEMS[id].stack : 99;
    var remaining = count;
    var i;
    for (i = 0; i < slots.length && remaining > 0; i++) {
      var slot = slots[i];
      if (slot && slot.id === id && slot.count < maxStack) {
        var add = Math.min(maxStack - slot.count, remaining);
        slot.count += add;
        remaining -= add;
      }
    }
    for (i = 0; i < slots.length && remaining > 0; i++) {
      if (!slots[i]) {
        var put = Math.min(maxStack, remaining);
        slots[i] = { id: id, count: put };
        remaining -= put;
      }
    }
    return remaining;
  }

  /**
   * Ищет рецепт плавки для входного предмета печи.
   * @param {string} inputId Предмет на входе.
   * @returns {Object|null} Рецепт станции furnace.
   */
  function findSmeltRecipe(inputId) {
    var recipeIds = Object.keys(DATA.RECIPES);
    for (var r = 0; r < recipeIds.length; r++) {
      var recipe = DATA.RECIPES[recipeIds[r]];
      if (recipe.station !== 'furnace') {
        continue;
      }
      var inputs = [];
      for (var c = 0; c < recipe.grid.length; c++) {
        var ing = recipe.grid[c];
        if (ing !== null && !DATA.FUEL_SECONDS[ing]) {
          inputs.push(ing);
        }
      }
      if (inputs.length === 1 && inputs[0] === inputId) {
        return recipe;
      }
    }
    return null;
  }

  /* ==================================================================== */
  /* ТИКОВАЯ СИМУЛЯЦИЯ                                                    */
  /* ==================================================================== */

  /**
   * Главная симуляция: посевы, корни, печи, буры, конвейеры,
   * манипуляторы и TNT. Фиксированный шаг TICK_SECONDS.
   * @param {number} dt Прошедшее время в секундах.
   */
  World.updateTick = function (dt) {
    if (!this.ready) {
      return;
    }
    this.accumulator += Math.min(dt, 1.0);
    var steps = 0;
    while (this.accumulator >= TICK_SECONDS && steps < MAX_STEPS_PER_UPDATE) {
      this.accumulator -= TICK_SECONDS;
      steps += 1;
      this.simTime += TICK_SECONDS;
      stepSimulation(this);
    }
  };

  /**
   * Один фиксированный шаг симуляции всех объектов.
   * @param {Object} world Состояние мира.
   */
  function stepSimulation(world) {
    var entries = Array.from(world.objects.values());
    for (var i = 0; i < entries.length; i++) {
      var obj = entries[i];
      if (world.getObject(obj.x, obj.y) !== obj) {
        continue;
      }
      if (obj.type === 'crop') { stepCrop(world, obj); }
      else if (obj.type === 'root') { stepRoot(world, obj); }
      else if (obj.type === 'root_stump') { stepStump(world, obj); }
      else if (obj.type === 'furnace') { stepFurnace(world, obj); }
      else if (obj.type === 'drill') { stepDrill(world, obj); }
      else if (obj.type === 'conveyor') { stepConveyor(world, obj); }
      else if (obj.type === 'manipulator') { stepManipulator(world, obj); }
      else if (obj.type === 'tnt') { stepTnt(world, obj); }
    }
  }

  /**
   * Рост посева: политая грядка ускоряет вдвое.
   * @param {Object} world Состояние мира.
   * @param {Object} crop Объект посева.
   */
  function stepCrop(world, crop) {
    var def = DATA.CROP_DEFS[crop.crop];
    if (!def || crop.stage >= def.stages - 1) {
      return;
    }
    var rate = crop.watered ? 2 : 1;
    crop.timer += TICK_SECONDS * rate;
    var stageSeconds = def.growSeconds / (def.stages - 1);
    if (crop.timer >= stageSeconds) {
      crop.timer = 0;
      crop.stage += 1;
      if (crop.watered) {
        crop.watered = false;
        if (world.getTile(crop.x, crop.y) === 'watered') {
          world.setTile(crop.x, crop.y, 'tilled');
        }
      }
      Events.emit('cropGrown', { x: crop.x, y: crop.y, stage: crop.stage, crop: crop.crop });
    }
  }

  /**
   * Разрастание дикого корня на соседний свободный тайл.
   * @param {Object} world Состояние мира.
   * @param {Object} root Объект корня.
   */
  function stepRoot(world, root) {
    root.spreadTimer += TICK_SECONDS;
    if (root.spreadTimer < DATA.ROOT_DEFS.spreadSeconds) {
      return;
    }
    root.spreadTimer = 0;
    if (world.rootCount >= DATA.ROOT_DEFS.maxRoots || world.rand() >= DATA.ROOT_DEFS.spreadChance) {
      return;
    }
    var dir = Math.floor(world.rand() * 4);
    var nx = root.x + DIR_DX[dir];
    var ny = root.y + DIR_DY[dir];
    var tileId = world.getTile(nx, ny);
    if ((tileId === 'dirt' || tileId === 'grass') && !world.getObject(nx, ny)) {
      world.placeObject(nx, ny, { type: 'root', hp: DATA.ROOT_DEFS.hp, wild: true, spreadTimer: 0 });
      Events.emit('rootSpread', { x: nx, y: ny });
    }
  }

  /**
   * Регенерация пенька обратно в корень.
   * @param {Object} world Состояние мира.
   * @param {Object} stump Пенёк.
   */
  function stepStump(world, stump) {
    stump.timer -= TICK_SECONDS;
    if (stump.timer <= 0) {
      var wasWild = stump.wild;
      world.removeObject(stump.x, stump.y);
      world.placeObject(stump.x, stump.y, { type: 'root', hp: DATA.ROOT_DEFS.hp, wild: wasWild, spreadTimer: 0 });
      Events.emit('rootRegrown', { x: stump.x, y: stump.y });
    }
  }

  /**
   * Печь: топливо, прогресс плавки, выход слитков.
   * @param {Object} world Состояние мира.
   * @param {Object} furnace Объект печи.
   */
  function stepFurnace(world, furnace) {
    if (!furnace.input || furnace.input.count <= 0) {
      furnace.progress = 0;
      return;
    }
    var recipe = findSmeltRecipe(furnace.input.id);
    if (!recipe) {
      furnace.progress = 0;
      return;
    }
    if (furnace.burn <= 0) {
      if (!furnace.fuel || furnace.fuel.count <= 0 || !DATA.FUEL_SECONDS[furnace.fuel.id]) {
        furnace.progress = 0;
        return;
      }
      furnace.burn = DATA.FUEL_SECONDS[furnace.fuel.id];
      furnace.fuel.count -= 1;
      if (furnace.fuel.count <= 0) {
        furnace.fuel = null;
      }
    }
    furnace.burn -= TICK_SECONDS;
    furnace.progress += TICK_SECONDS;
    if (furnace.progress >= DATA.SMELT_SECONDS) {
      furnace.progress = 0;
      furnace.input.count -= 1;
      if (furnace.input.count <= 0) {
        furnace.input = null;
      }
      if (!furnace.output) {
        furnace.output = { id: recipe.result, count: recipe.count };
      } else if (furnace.output.id === recipe.result) {
        furnace.output.count += recipe.count;
      }
      if (recipe.result === 'copper_bar') { world.stats.copperSmelted += 1; }
      if (recipe.result === 'iron_bar') { world.stats.ironSmelted += 1; }
      if (recipe.result === 'gold_bar') { world.stats.goldSmelted += 1; }
      if (recipe.result === 'scarlet_bar') { world.stats.scarletSmelted += 1; }
      Events.emit('smeltDone', { x: furnace.x, y: furnace.y, result: recipe.result });
    }
  }

  /**
   * Авто-бур: adjacent-валун 2x2 -> руда в сундук или буфер.
   * @param {Object} world Состояние мира.
   * @param {Object} drill Объект бура.
   */
  function stepDrill(world, drill) {
    if (!drill.buffer) {
      drill.buffer = [];
    }
    var targetTile = null;
    for (var d = 0; d < 4; d++) {
      var tid = world.getTile(drill.x + DIR_DX[d], drill.y + DIR_DY[d]);
      if (DATA.TILES[tid] && DATA.TILES[tid].drillable) {
        targetTile = tid;
        break;
      }
    }
    if (!targetTile) {
      drill.progress = 0;
      drill.active = false;
      return;
    }
    drill.active = true;
    drill.progress = (drill.progress || 0) + TICK_SECONDS;
    if (drill.progress < DATA.MACHINE_DEFS.drillSeconds) {
      return;
    }
    drill.progress = 0;
    var oreId = DATA.BOULDER_YIELD[targetTile];
    var delivered = false;
    for (var c = 0; c < 4 && !delivered; c++) {
      var chest = world.getObject(drill.x + DIR_DX[c], drill.y + DIR_DY[c]);
      if (chest && chest.type === 'chest') {
        delivered = insertIntoSlots(chest.inventory, oreId, 1) === 0;
      }
    }
    if (!delivered && drill.buffer.length < DATA.MACHINE_DEFS.drillBufferSize) {
      drill.buffer.push(oreId);
    }
    Events.emit('drillMined', { x: drill.x, y: drill.y, ore: oreId });
  }

  /**
   * Конвейер: перемещение предмета на 1 тайл за conveyorSeconds.
   * @param {Object} world Состояние мира.
   * @param {Object} belt Объект конвейера.
   */
  function stepConveyor(world, belt) {
    if (!belt.item) {
      belt.progress = 0;
      return;
    }
    belt.progress = (belt.progress || 0) + TICK_SECONDS;
    if (belt.progress < DATA.MACHINE_DEFS.conveyorSeconds) {
      return;
    }
    belt.progress = 0;
    var dir = belt.dir || 0;
    var nx = belt.x + DIR_DX[dir];
    var ny = belt.y + DIR_DY[dir];
    var next = world.getObject(nx, ny);
    if (next && next.type === 'conveyor' && !next.item) {
      next.item = belt.item;
      next.progress = 0;
      belt.item = null;
      Events.emit('itemMoved', { from: [belt.x, belt.y], to: [nx, ny] });
      return;
    }
    if (next && next.type === 'chest') {
      if (insertIntoSlots(next.inventory, belt.item.id, belt.item.count) === 0) {
        belt.item = null;
      }
      return;
    }
    if (next && next.type === 'furnace') {
      if (DATA.FUEL_SECONDS[belt.item.id]) {
        if (!next.fuel) {
          next.fuel = belt.item;
          belt.item = null;
        } else if (next.fuel.id === belt.item.id) {
          next.fuel.count += belt.item.count;
          belt.item = null;
        }
      } else if (!next.input) {
        next.input = belt.item;
        belt.item = null;
      } else if (next.input.id === belt.item.id) {
        next.input.count += belt.item.count;
        belt.item = null;
      }
      return;
    }
    if (!next && world.isWalkable(nx, ny)) {
      world.placeObject(nx, ny, { type: 'ground', item: belt.item });
      belt.item = null;
    }
  }

  /**
   * Манипулятор: берёт из объекта сзади, кладёт в объект впереди.
   * @param {Object} world Состояние мира.
   * @param {Object} arm Объект манипулятора.
   */
  function stepManipulator(world, arm) {
    arm.cooldown = (arm.cooldown || 0) + TICK_SECONDS;
    if (arm.cooldown < DATA.MACHINE_DEFS.manipulatorSeconds) {
      return;
    }
    arm.cooldown = 0;
    var dir = arm.dir || 0;
    var backDir = (dir + 2) % 4;
    var source = world.getObject(arm.x + DIR_DX[backDir], arm.y + DIR_DY[backDir]);
    var target = world.getObject(arm.x + DIR_DX[dir], arm.y + DIR_DY[dir]);
    if (!source || !target) {
      return;
    }
    var taken = null;
    var takenIndex = -1;
    if (source.type === 'chest') {
      for (var s = 0; s < source.inventory.length; s++) {
        if (source.inventory[s]) {
          taken = { id: source.inventory[s].id, count: 1 };
          takenIndex = s;
          break;
        }
      }
    } else if (source.type === 'furnace' && source.output) {
      taken = { id: source.output.id, count: 1 };
    } else if (source.type === 'drill' && source.buffer && source.buffer.length > 0) {
      taken = { id: source.buffer[0], count: 1 };
    }
    if (!taken) {
      return;
    }
    var accepted = false;
    if (target.type === 'chest') {
      accepted = insertIntoSlots(target.inventory, taken.id, 1) === 0;
    } else if (target.type === 'furnace') {
      if (DATA.FUEL_SECONDS[taken.id]) {
        if (!target.fuel) {
          target.fuel = taken;
          accepted = true;
        } else if (target.fuel.id === taken.id) {
          target.fuel.count += 1;
          accepted = true;
        }
      } else if (!target.input) {
        target.input = taken;
        accepted = true;
      } else if (target.input.id === taken.id) {
        target.input.count += 1;
        accepted = true;
      }
    } else if (target.type === 'conveyor' && !target.item) {
      target.item = taken;
      accepted = true;
    }
    if (!accepted) {
      return;
    }
    if (source.type === 'chest') {
      source.inventory[takenIndex].count -= 1;
      if (source.inventory[takenIndex].count <= 0) {
        source.inventory[takenIndex] = null;
      }
    } else if (source.type === 'furnace') {
      source.output.count -= 1;
      if (source.output.count <= 0) {
        source.output = null;
      }
    } else if (source.type === 'drill') {
      source.buffer.shift();
    }
    Events.emit('manipulatorMoved', { x: arm.x, y: arm.y, item: taken.id });
  }

  /**
   * TNT: фитиль, взрыв, цепная детонация.
   * @param {Object} world Состояние мира.
   * @param {Object} tnt Объект динамита.
   */
  function stepTnt(world, tnt) {
    tnt.fuse -= TICK_SECONDS;
    if (tnt.fuse <= 0) {
      explode(world, tnt.x, tnt.y, tnt.radius || TNT_RADIUS);
    }
  }

  /**
   * Взрыв: рушит разрушаемые стены (кроме взрывостойких), уничтожает
   * растения и машины, поджигает соседний TNT. Валун/Ядро/статуи целы.
   * @param {Object} world Состояние мира.
   * @param {number} cx Центр X.
   * @param {number} cy Центр Y.
   * @param {number} radius Радиус в тайлах.
   */
  function explode(world, cx, cy, radius) {
    world.removeObject(cx, cy);
    for (var dy = -radius; dy <= radius; dy++) {
      for (var dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius + 1) {
          continue;
        }
        var tx = cx + dx;
        var ty = cy + dy;
        if (!inBounds(tx, ty)) {
          continue;
        }
        var def = world.getTileDef(tx, ty);
        if (def.breakable && !def.blastProof && def.solid) {
          world.setTile(tx, ty, world.ringOf(tx, ty) >= 2 ? 'stone_floor' : 'dirt');
        }
        var obj = world.getObject(tx, ty);
        if (!obj) {
          continue;
        }
        if (obj.type === 'tnt') {
          obj.fuse = Math.min(obj.fuse, 0.3);
        } else if (obj.type === 'chest') {
          for (var s = 0; s < obj.inventory.length; s++) {
            var slot = obj.inventory[s];
            if (slot && world.isWalkable(tx, ty)) {
              world.placeObject(tx + (s % 3) - 1, ty + Math.floor(s / 3) % 3 - 1, { type: 'ground', item: slot });
            }
          }
          world.removeObject(tx, ty);
        } else if (obj.type !== 'station') {
          world.removeObject(tx, ty);
        }
      }
    }
    world.stats.tntDetonated += 1;
    Events.emit('explosion', { x: cx, y: cy, radius: radius });
  }

  /**
   * Поджигает TNT на тайле (от игрока, факела или искры).
   * @param {number} x Координата X.
   * @param {number} y Координата Y.
   * @param {number} [fuseSeconds] Длина фитиля.
   * @returns {boolean} Успех.
   */
  World.igniteTnt = function (x, y, fuseSeconds) {
    var obj = this.getObject(x, y);
    if (!obj || obj.type !== 'tnt') {
      return false;
    }
    obj.fuse = fuseSeconds || 3.0;
    Events.emit('tntIgnited', { x: x, y: y, fuse: obj.fuse });
    return true;
  };

  /**
   * Фабрика объекта по предмету-поставляшке ('object:...' / 'station:...').
   * @param {string} itemId Предмет.
   * @returns {Object|null} Готовый объект для placeObject.
   */
  World.makePlaceable = function (itemId) {
    var item = DATA.ITEMS[itemId];
    if (!item || !item.place) {
      return null;
    }
    var parts = item.place.split(':');
    var kind = parts[0];
    var value = parts[1];
    if (kind === 'tile') {
      return { tile: value };
    }
    if (kind === 'station') {
      return { type: 'station', station: value, sprite: value };
    }
    if (value === 'chest') {
      return { type: 'chest', inventory: new Array(DATA.MACHINE_DEFS.chestSlots).fill(null) };
    }
    if (value === 'furnace') {
      return { type: 'furnace', input: null, fuel: null, output: null, burn: 0, progress: 0 };
    }
    if (value === 'drill') {
      return { type: 'drill', progress: 0, buffer: [], active: false };
    }
    if (value === 'conveyor') {
      return { type: 'conveyor', dir: 0, item: null, progress: 0 };
    }
    if (value === 'manipulator') {
      return { type: 'manipulator', dir: 0, cooldown: 0 };
    }
    if (value === 'tnt') {
      return { type: 'tnt', fuse: 3.0, radius: TNT_RADIUS };
    }
    if (value === 'bomb') {
      return { type: 'tnt', fuse: 2.0, radius: BOMB_RADIUS };
    }
    if (value === 'torch') {
      return { type: 'torch', light: 0.8 };
    }
    if (value === 'lamp') {
      return { type: 'lamp', light: 1.0 };
    }
    if (value === 'sign' || value === 'scarecrow' || value === 'creeper_head') {
      return { type: 'decor', sprite: value === 'creeper_head' ? 'creeper_head' : 'wood', pick: value, text: '' };
    }
    return null;
  };

  /* ==================================================================== */
  /* РЕНДЕР                                                               */
  /* ==================================================================== */

  /**
   * Перерисовывает грязный чанк в его offscreen-canvas 256x256.
   * @param {Object} world Состояние мира.
   * @param {number} cx Индекс чанка X.
   * @param {number} cy Индекс чанка Y.
   */
  function repaintChunk(world, cx, cy) {
    var chunkIndex = cy * CHUNKS_PER_SIDE + cx;
    var canvas = world.chunkCanvas[chunkIndex];
    if (!canvas) {
      canvas = makeCanvas(CHUNK_SIZE * TILE_PIXELS, CHUNK_SIZE * TILE_PIXELS);
      world.chunkCanvas[chunkIndex] = canvas;
    }
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    for (var ty = 0; ty < CHUNK_SIZE; ty++) {
      for (var tx = 0; tx < CHUNK_SIZE; tx++) {
        var wx = cx * CHUNK_SIZE + tx;
        var wy = cy * CHUNK_SIZE + ty;
        var tileId = world.getTile(wx, wy);
        var variant = hash2i(wx, wy, world.seed) % 4;
        var quadX = 0;
        var quadY = 0;
        if (tileId.indexOf('boulder_') === 0) {
          var leftSame = world.getTile(wx - 1, wy) === tileId;
          var upSame = world.getTile(wx, wy - 1) === tileId;
          quadX = leftSame ? 1 : 0;
          quadY = upSame ? 1 : 0;
        }
        var pattern = GFX.getTilePattern(tileId, variant, quadX, quadY);
        ctx.drawImage(pattern, tx * TILE_PIXELS, ty * TILE_PIXELS);
      }
    }
    world.chunkDirty[chunkIndex] = 0;
  }

  /**
   * Рендер видимой области мира и объектов.
   * @param {CanvasRenderingContext2D} ctx Контекст экрана.
   * @param {number} camX Левый край камеры в пикселях мира.
   * @param {number} camY Верхний край камеры в пикселях мира.
   * @param {number} viewW Ширина вида в пикселях.
   * @param {number} viewH Высота вида в пикселях.
   * @param {number} timeSeconds Время для анимаций.
   */
  World.render = function (ctx, camX, camY, viewW, viewH, timeSeconds) {
    if (!this.ready) {
      return;
    }
    ctx.imageSmoothingEnabled = false;
    var chunkPx = CHUNK_SIZE * TILE_PIXELS;
    var firstCx = Math.max(0, Math.floor(camX / chunkPx));
    var firstCy = Math.max(0, Math.floor(camY / chunkPx));
    var lastCx = Math.min(CHUNKS_PER_SIDE - 1, Math.floor((camX + viewW) / chunkPx));
    var lastCy = Math.min(CHUNKS_PER_SIDE - 1, Math.floor((camY + viewH) / chunkPx));
    for (var cy = firstCy; cy <= lastCy; cy++) {
      for (var cx = firstCx; cx <= lastCx; cx++) {
        var chunkIndex = cy * CHUNKS_PER_SIDE + cx;
        if (this.chunkDirty[chunkIndex] || !this.chunkCanvas[chunkIndex]) {
          repaintChunk(this, cx, cy);
        }
        ctx.drawImage(this.chunkCanvas[chunkIndex], cx * chunkPx - camX, cy * chunkPx - camY);
      }
    }
    var minTx = Math.max(0, Math.floor(camX / TILE_PIXELS) - 1);
    var minTy = Math.max(0, Math.floor(camY / TILE_PIXELS) - 1);
    var maxTx = Math.min(MAP_SIZE - 1, Math.ceil((camX + viewW) / TILE_PIXELS) + 1);
    var maxTy = Math.min(MAP_SIZE - 1, Math.ceil((camY + viewH) / TILE_PIXELS) + 1);
    for (var oy = minTy; oy <= maxTy; oy++) {
      for (var ox = minTx; ox <= maxTx; ox++) {
        var obj = this.getObject(ox, oy);
        if (obj) {
          renderObject(this, ctx, obj, ox * TILE_PIXELS - camX, oy * TILE_PIXELS - camY, timeSeconds);
        }
      }
    }
    var pulse = 0.06 + 0.04 * Math.sin(timeSeconds * 3);
    ctx.fillStyle = 'rgba(255, 138, 42, ' + pulse.toFixed(3) + ')';
    this.emissive.forEach(function (flat) {
      var ex = flat % MAP_SIZE;
      var ey = Math.floor(flat / MAP_SIZE);
      if (ex >= minTx && ex <= maxTx && ey >= minTy && ey <= maxTy) {
        if (DATA.TILES[DATA.TILE_IDS[World.tiles[flat]]].pattern.style === 'lava') {
          ctx.fillRect(ex * TILE_PIXELS - camX, ey * TILE_PIXELS - camY, TILE_PIXELS, TILE_PIXELS);
        }
      }
    });
  };

  /**
   * Рисует один объект мира поверх тайлов.
   * @param {Object} world Состояние мира.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {Object} obj Объект.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   * @param {number} timeSeconds Время анимаций.
   */
  function renderObject(world, ctx, obj, px, py, timeSeconds) {
    var spriteId = null;
    if (obj.type === 'root') { spriteId = 'root_plant'; }
    else if (obj.type === 'root_stump') { spriteId = 'root_seed'; }
    else if (obj.type === 'station') { spriteId = obj.sprite; }
    else if (obj.type === 'chest') { spriteId = 'chest'; }
    else if (obj.type === 'furnace') { spriteId = 'furnace'; }
    else if (obj.type === 'drill') { spriteId = 'drill'; }
    else if (obj.type === 'conveyor') { spriteId = 'conveyor'; }
    else if (obj.type === 'manipulator') { spriteId = 'manipulator'; }
    else if (obj.type === 'tnt') { spriteId = 'tnt'; }
    else if (obj.type === 'torch') { spriteId = 'torch'; }
    else if (obj.type === 'lamp') { spriteId = 'lamp'; }
    else if (obj.type === 'decor') { spriteId = obj.sprite; }
    else if (obj.type === 'ground') { spriteId = DATA.ITEMS[obj.item.id] ? DATA.ITEMS[obj.item.id].sprite : 'stone'; }
    else if (obj.type === 'crop') {
      var def = DATA.CROP_DEFS[obj.crop];
      var mature = obj.stage >= def.stages - 1;
      spriteId = mature ? DATA.ITEMS[def.fruit].sprite : (obj.stage === 0 ? 'root_seed' : 'fiber');
      if (!mature) {
        var scale = 6 + obj.stage * 3;
        ctx.drawImage(GFX.getSprite(spriteId), px + (16 - scale) / 2, py + 16 - scale, scale, scale);
        return;
      }
    }
    if (!spriteId) {
      return;
    }
    if (obj.type === 'ground') {
      var bob = Math.sin(timeSeconds * 4 + obj.x) * 1.5;
      ctx.drawImage(GFX.getSprite(spriteId), px + 4, py + 4 + bob, 8, 8);
      return;
    }
    ctx.drawImage(GFX.getSprite(spriteId), px, py);
    if (obj.type === 'tnt' && obj.fuse < 1.2 && Math.floor(timeSeconds * 8) % 2 === 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fillRect(px, py, TILE_PIXELS, TILE_PIXELS);
    }
    if (obj.type === 'furnace' && obj.burn > 0) {
      ctx.fillStyle = 'rgba(255, 138, 42, ' + (0.2 + 0.1 * Math.sin(timeSeconds * 6)).toFixed(3) + ')';
      ctx.fillRect(px + 4, py + 5, 8, 4);
    }
    if (obj.type === 'drill' && obj.active) {
      ctx.fillStyle = '#7fe7ff';
      var barWidth = Math.floor((obj.progress / DATA.MACHINE_DEFS.drillSeconds) * 12);
      ctx.fillRect(px + 2, py - 3, barWidth, 2);
    }
    if (obj.type === 'conveyor' && obj.item) {
      var itemSprite = DATA.ITEMS[obj.item.id] ? DATA.ITEMS[obj.item.id].sprite : 'stone';
      var t = (obj.progress || 0) / DATA.MACHINE_DEFS.conveyorSeconds;
      var ix = px + 4 + DIR_DX[obj.dir || 0] * t * 8;
      var iy = py + 4 + DIR_DY[obj.dir || 0] * t * 8;
      ctx.drawImage(GFX.getSprite(itemSprite), ix, iy, 8, 8);
    }
  }

  /**
   * Миникарта 256x256: цвет тайла + точки объектов.
   * @returns {HTMLCanvasElement} Холст миникарты.
   */
  World.renderMinimap = function () {
    var canvas = makeCanvas(MAP_SIZE, MAP_SIZE);
    var ctx = canvas.getContext('2d');
    for (var y = 0; y < MAP_SIZE; y++) {
      for (var x = 0; x < MAP_SIZE; x++) {
        var tileId = DATA.TILE_IDS[this.tiles[idx(x, y)]];
        ctx.fillStyle = DATA.TILES[tileId].pattern.base;
        ctx.fillRect(x, y, 1, 1);
      }
    }
    this.objects.forEach(function (obj) {
      if (obj.type === 'root') {
        ctx.fillStyle = '#4caf50';
        ctx.fillRect(obj.x, obj.y, 1, 1);
      } else if (obj.type === 'chest') {
        ctx.fillStyle = '#f5c542';
        ctx.fillRect(obj.x, obj.y, 1, 1);
      } else if (obj.type === 'torch' || obj.type === 'lamp') {
        ctx.fillStyle = '#ffc04a';
        ctx.fillRect(obj.x, obj.y, 1, 1);
      }
    });
    return canvas;
  };

  /**
   * Источники света для lighting.js: тайлы и объекты-светильники.
   * @returns {Array<{x:number,y:number,intensity:number}>} Список источников.
   */
  World.getLightSources = function () {
    var sources = [];
    this.emissive.forEach(function (flat) {
      var x = flat % MAP_SIZE;
      var y = Math.floor(flat / MAP_SIZE);
      var def = DATA.TILES[DATA.TILE_IDS[World.tiles[flat]]];
      sources.push({ x: x, y: y, intensity: def.light || 0.5 });
    });
    this.objects.forEach(function (obj) {
      if (obj.light) {
        sources.push({ x: obj.x, y: obj.y, intensity: obj.light });
      }
    });
    return sources;
  };

  /**
   * Точка спавна игрока: свободный тайл южнее Зала Ядра.
   * @returns {{x:number,y:number}} Координаты спавна.
   */
  World.findSpawn = function () {
    for (var radius = 12; radius < RING1_RADIUS; radius++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dx = -radius; dx <= radius; dx++) {
          var x = CENTER + dx;
          var y = CENTER + radius + Math.abs(dy) % 3;
          if (this.isWalkable(x, y) && !this.getObject(x, y)) {
            return { x: x, y: y };
          }
        }
      }
    }
    return { x: CENTER, y: CENTER + CORE_RADIUS + 2 };
  };

  /* ==================================================================== */
  /* СОХРАНЕНИЕ / ЗАГРУЗКА                                                */
  /* ==================================================================== */

  /**
   * Сериализация мира в простой объект (localStorage на шаге 5).
   * @returns {Object} Снимок состояния.
   */
  World.saveState = function () {
    var damaged = {};
    for (var i = 0; i < this.tileHp.length; i++) {
      var def = DATA.TILES[DATA.TILE_IDS[this.tiles[i]]];
      if (def.breakable && this.tileHp[i] < def.hardness) {
        damaged[i] = this.tileHp[i];
      }
    }
    return {
      version: DATA.VERSION,
      seed: this.seed,
      tiles: Array.from(this.tiles),
      damaged: damaged,
      objects: Array.from(this.objects.values()),
      stats: this.stats,
      simTime: this.simTime,
      rootCount: this.rootCount,
    };
  };

  /**
   * Восстановление мира из снимка saveState.
   * @param {Object} snapshot Снимок состояния.
   * @returns {boolean} Успех загрузки.
   */
  World.loadState = function (snapshot) {
    if (!snapshot || !snapshot.tiles || snapshot.tiles.length !== MAP_SIZE * MAP_SIZE) {
      return false;
    }
    this.init(snapshot.seed || 1);
    this.objects.clear();
    this.emissive.clear();
    for (var i = 0; i < snapshot.tiles.length; i++) {
      this.tiles[i] = snapshot.tiles[i];
      var def = DATA.TILES[DATA.TILE_IDS[this.tiles[i]]];
      this.tileHp[i] = def.breakable ? def.hardness : 0;
      if (def.light) {
        this.emissive.add(i);
      }
    }
    var damagedKeys = Object.keys(snapshot.damaged || {});
    for (var d = 0; d < damagedKeys.length; d++) {
      this.tileHp[Number(damagedKeys[d])] = snapshot.damaged[damagedKeys[d]];
    }
    this.rootCount = 0;
    for (var o = 0; o < snapshot.objects.length; o++) {
      var obj = snapshot.objects[o];
      this.objects.set(idx(obj.x, obj.y), obj);
      if (obj.type === 'root') {
        this.rootCount += 1;
      }
    }
    this.stats = snapshot.stats || this.stats;
    this.simTime = snapshot.simTime || 0;
    for (var c = 0; c < this.chunkDirty.length; c++) {
      this.chunkDirty[c] = 1;
    }
    Events.emit('worldLoaded', { seed: this.seed });
    return true;
  };
})();