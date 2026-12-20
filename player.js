/**
 * @file player.js
 * @description CORE CREEPER — шаг 3. Пять подсистем в одном файле:
 *
 *   1. CK.Input          — клавиатура/мышь/колесо, экшены, edge-детекция,
 *                          Konami-код (пасхалка Minecraft).
 *   2. CK.Camera         — пиксельный зум, плавное следование, тряска.
 *   3. CK.CraftingSystem — сетка 3x3 как в Minecraft: 1 слот = 1 предмет
 *                          за крафт, карман 2x2 (0,1,3,4), сдвиг шаблонов,
 *                          shapeless, Shift-крафт всего, книга рецептов.
 *   4. CK.FishingSystem  — поплавок, поклёвки, шкала натяжения, улов.
 *   5. CK.Player         — движение, голод, баффы, 8 навыков, 25 достижений,
 *                          разрушение построек киркой/лопатой, ключ R/ПКМ,
 *                          жемчуг Эндера, золотое яблоко, TNT, автопауза.
 *
 * ПОРЯДОК КАДРА (main.js, шаг 5):
 *   CK.Particles.update(rawDt);          // единственный драйвер CK.Time
 *   CK.Player.update(rawDt);
 *   CK.World.updateTick(CK.Time.lastScaledDt);
 *   CK.Lighting.update(rawDt, cam...); CK.WeatherEffects.update(...);
 *   CK.Audio.update(rawDt); CK.Camera.update();
 *   render: World -> Entities -> Player -> Fishing -> Particles -> Lighting.
 *   В конце кадра main вызывает CK.Input.endFrame().
 *
 * Координаты игрока/камеры — ПИКСЕЛИ мира; тайловые API World — тайлы.
 * Зависимости: data.js, world.js, lighting.js. Без import/export/fetch.
 */
window.CK = window.CK || {};

(function definePlayerModule() {
  'use strict';

  var DATA = window.CK.DATA;
  var World = window.CK.World;
  var Events = window.CK.Events;
  var Time = window.CK.Time;
  var GFX = window.CK.GFX;
  var Particles = window.CK.Particles;
  var Lighting = window.CK.Lighting;
  var Audio = window.CK.Audio;

  /* ====================================================================== */
  /* ОБЩИЕ КОНСТАНТЫ И УТИЛИТЫ                                               */
  /* ====================================================================== */

  /** @const {number} Пикселей на тайл. */
  var TILE = 16;

  /** @const {number} half-ширина коллизионного AABB игрока, px. */
  var PLAYER_HALF_SIZE = 5;

  /** @const {number} Базовая скорость игрока, px/s. */
  var BASE_MOVE_SPEED = 86;

  /** @const {number} Множитель спринта (Shift). */
  var SPRINT_MULTIPLIER = 1.35;

  /** @const {number} Дальность взаимодействия, тайлов. */
  var REACH_TILES = 4.5;

  /** @const {number} Дальность поиска станков/сундуков, тайлов. */
  var STATION_SCAN_RADIUS = 5;

  /** @const {number} Базовый интервал удара инструментом, секунд. */
  var BASE_SWING_SECONDS = 0.42;

  /** @const {number} Сила удара голой рукой. */
  var FIST_POWER = 2;

  /** @const {number} Урон кулаком. */
  var FIST_DAMAGE = 2;

  /** @const {number} Интервал автоподбора предметов, секунд. */
  var PICKUP_SCAN_INTERVAL = 0.12;

  /** @const {number} Радиус автоподбора, px. */
  var PICKUP_RADIUS = 13;

  /** @const {number} Интервал проверки достижений, секунд. */
  var ACHIEVEMENT_CHECK_INTERVAL = 0.5;

  /** @const {number} Базовое максимальное HP. */
  var BASE_MAX_HP = 100;

  /** @const {number} Максимальный голод. */
  var MAX_HUNGER = 100;

  /** @const {number} Скорость голода в покое, ед/с. */
  var HUNGER_DRAIN_IDLE = 0.08;

  /** @const {number} Скорость голода при ходьбе, ед/с. */
  var HUNGER_DRAIN_WALK = 0.32;

  /** @const {number} Скорость голода при спринте, ед/с. */
  var HUNGER_DRAIN_SPRINT = 0.6;

  /** @const {number} Урон от голода за тик, HP. */
  var STARVE_DAMAGE = 1;

  /** @const {number} Интервал урона от голода, секунд. */
  var STARVE_INTERVAL = 2;

  /** @const {number} Длительность неуязвимости после удара, секунд. */
  var INVULN_SECONDS = 0.6;

  /** @const {number} Кулдаун переката, секунд. */
  var DODGE_COOLDOWN = 1.2;

  /** @const {number} Длительность переката, секунд. */
  var DODGE_DURATION = 0.18;

  /** @const {number} Скорость переката, px/s. */
  var DODGE_SPEED = 265;

  /** @const {number} Кулдаун жемчуга Эндера, секунд. */
  var PEARL_COOLDOWN = 1.0;

  /** @const {number} Максимальная дальность броска жемчуга, тайлов. */
  var PEARL_MAX_RANGE = 12;

  /** @const {number} Самоурон при телепорте жемчугом (как в Minecraft). */
  var PEARL_SELF_DAMAGE = 2;

  /** @const {number} Гравитация снарядов, px/s^2. */
  var PROJECTILE_GRAVITY = 320;

  /** @const {number} Интервал шагов (звук), px пройденного пути. */
  var FOOTSTEP_DISTANCE = 26;

  /** @const {number} Путь для 1 XP бега, px. */
  var RUNNING_XP_DISTANCE = 48;

  /** @const {number} Кулдаун поедания, секунд. */
  var EAT_COOLDOWN = 0.8;

  /** @const {number} Лимит итераций массового крафта (защита от циклов). */
  var CRAFT_ALL_SAFETY_CAP = 999;

  /** @const {number} Интервал проверки Херобрина, секунд. */
  var HEROBRINE_ROLL_INTERVAL = 1.0;

  /** @const {number} Интервал буста корней друидом (перк фермерства 80). */
  var DRUID_BOOST_INTERVAL = 20;

  /** @const {string} Ключ localStorage для настроек игрока. */
  var PLAYER_SETTINGS_KEY = 'ck_player_settings_v1';

  /** @const {number[]} Индексы карманной сетки 2x2. */
  var HAND_GRID_INDICES = [0, 1, 3, 4];

  /** @const {number[]} Индексы полной сетки 3x3. */
  var FULL_GRID_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8];

  /** @const {Object.<string, number>} Прочность разборки построек. */
  var DISMANTLE_HARDNESS = {
    chest: 20,
    station: 15,
    furnace: 26,
    drill: 32,
    conveyor: 10,
    manipulator: 16,
    torch: 4,
    lamp: 8,
    decor: 6,
    tnt: 6,
  };

  /** @const {Object.<string, string>} Обратный дроп построек (объект -> предмет). */
  var DISMANTLE_ITEM = {
    chest: 'chest',
    furnace: 'furnace',
    drill: 'drill',
    conveyor: 'conveyor',
    manipulator: 'manipulator',
    torch: 'torch',
    lamp: 'lamp',
    tnt: 'tnt',
  };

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
   * @returns {number} Евклидово расстояние.
   */
  function distance(ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /**
   * Целочисленный хэш координат (для процедурных трещин).
   * @param {number} x X.
   * @param {number} y Y.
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
   * Пиксельный центр тайла.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {{x:number,y:number}} Центр в пикселях.
   */
  function tileCenter(tx, ty) {
    return { x: tx * TILE + TILE / 2, y: ty * TILE + TILE / 2 };
  }

  /* ====================================================================== */
  /* CK.INPUT — КЛАВИАТУРА, МЫШЬ, ЭКШЕНЫ, KONAMI                             */
  /* ====================================================================== */

  /**
   * Карта экшенов -> коды клавиш.
   * @const {Object.<string, string[]>}
   */
  var ACTION_BINDINGS = {
    moveUp: ['KeyW', 'ArrowUp'],
    moveDown: ['KeyS', 'ArrowDown'],
    moveLeft: ['KeyA', 'ArrowLeft'],
    moveRight: ['KeyD', 'ArrowRight'],
    sprint: ['ShiftLeft', 'ShiftRight'],
    dodge: ['Space'],
    interact: ['KeyE'],
    inventory: ['KeyI', 'Tab'],
    recipeBook: ['KeyC'],
    map: ['KeyM'],
    pause: ['Escape'],
    rotate: ['KeyR'],
    drop: ['KeyQ'],
    zoomIn: ['Equal', 'NumpadAdd'],
    zoomOut: ['Minus', 'NumpadSubtract'],
    hotbar1: ['Digit1'],
    hotbar2: ['Digit2'],
    hotbar3: ['Digit3'],
    hotbar4: ['Digit4'],
    hotbar5: ['Digit5'],
    hotbar6: ['Digit6'],
    hotbar7: ['Digit7'],
    hotbar8: ['Digit8'],
    hotbar9: ['Digit9'],
    hotbar0: ['Digit0'],
  };

  /**
   * Подсистема ввода.
   * @namespace
   */
  var Input = {
    keysDown: {},
    keysPressed: {},
    mouse: {
      canvasX: 0,
      canvasY: 0,
      worldX: 0,
      worldY: 0,
      leftDown: false,
      rightDown: false,
      leftPressed: false,
      rightPressed: false,
      wheelDelta: 0,
      ctrlWheelDelta: 0,
    },
    canvas: null,
    enabled: true,
    konamiBuffer: [],
    konamiFired: false,
  };
  window.CK.Input = Input;

  /**
   * Инициализация ввода: слушатели окна и холста.
   * @param {HTMLCanvasElement} canvas Игровой холст.
   */
  Input.init = function (canvas) {
    this.canvas = canvas;
    var self = this;
    window.addEventListener('keydown', function onKeyDown(event) {
      self.handleKeyDown(event);
    });
    window.addEventListener('keyup', function onKeyUp(event) {
      self.handleKeyUp(event);
    });
    window.addEventListener('blur', function onBlur() {
      self.releaseAll();
    });
    canvas.addEventListener('mousemove', function onMouseMove(event) {
      self.handleMouseMove(event);
    });
    canvas.addEventListener('mousedown', function onMouseDown(event) {
      self.handleMouseDown(event);
    });
    window.addEventListener('mouseup', function onMouseUp(event) {
      self.handleMouseUp(event);
    });
    canvas.addEventListener('contextmenu', function onContextMenu(event) {
      event.preventDefault();
    });
    canvas.addEventListener('wheel', function onWheel(event) {
      self.handleWheel(event);
    }, { passive: false });
  };

  /**
   * Обработка нажатия клавиши с защитой полей ввода и скролла страницы.
   * @param {KeyboardEvent} event Событие.
   */
  Input.handleKeyDown = function (event) {
    if (!this.enabled) {
      return;
    }
    var tag = event.target ? event.target.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      return;
    }
    if (event.code === 'Space' || event.code === 'Tab' ||
        event.code === 'ArrowUp' || event.code === 'ArrowDown' ||
        event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
      event.preventDefault();
    }
    if (!this.keysDown[event.code]) {
      this.keysPressed[event.code] = true;
    }
    this.keysDown[event.code] = true;
    this.trackKonami(event.code);
  };

  /**
   * Обработка отпускания клавиши.
   * @param {KeyboardEvent} event Событие.
   */
  Input.handleKeyUp = function (event) {
    this.keysDown[event.code] = false;
  };

  /**
   * Сброс всех зажатых кнопок (потеря фокуса).
   */
  Input.releaseAll = function () {
    this.keysDown = {};
    this.mouse.leftDown = false;
    this.mouse.rightDown = false;
  };

  /**
   * Обновление координат мыши относительно холста.
   * @param {MouseEvent} event Событие.
   */
  Input.handleMouseMove = function (event) {
    if (!this.canvas) {
      return;
    }
    var rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    this.mouse.canvasX = (event.clientX - rect.left) * (this.canvas.width / rect.width);
    this.mouse.canvasY = (event.clientY - rect.top) * (this.canvas.height / rect.height);
  };

  /**
   * Нажатие кнопки мыши.
   * @param {MouseEvent} event Событие.
   */
  Input.handleMouseDown = function (event) {
    if (!this.enabled) {
      return;
    }
    this.handleMouseMove(event);
    if (event.button === 0) {
      if (!this.mouse.leftDown) {
        this.mouse.leftPressed = true;
      }
      this.mouse.leftDown = true;
    }
    if (event.button === 2) {
      if (!this.mouse.rightDown) {
        this.mouse.rightPressed = true;
      }
      this.mouse.rightDown = true;
    }
  };

  /**
   * Отпускание кнопки мыши.
   * @param {MouseEvent} event Событие.
   */
  Input.handleMouseUp = function (event) {
    if (event.button === 0) {
      this.mouse.leftDown = false;
    }
    if (event.button === 2) {
      this.mouse.rightDown = false;
    }
  };

  /**
   * Колесо: обычное — хотбар, Ctrl+колесо — зум камеры.
   * @param {WheelEvent} event Событие.
   */
  Input.handleWheel = function (event) {
    event.preventDefault();
    var direction = event.deltaY > 0 ? 1 : -1;
    if (event.ctrlKey) {
      this.mouse.ctrlWheelDelta += direction;
    } else {
      this.mouse.wheelDelta += direction;
    }
  };

  /**
   * Отслеживание Konami-кода из DATA.EASTER_EGGS.
   * @param {string} code Код клавиши.
   */
  Input.trackKonami = function (code) {
    var sequence = DATA.EASTER_EGGS.konamiCode;
    this.konamiBuffer.push(code);
    if (this.konamiBuffer.length > sequence.length) {
      this.konamiBuffer.shift();
    }
    if (this.konamiBuffer.length !== sequence.length) {
      return;
    }
    for (var i = 0; i < sequence.length; i++) {
      if (this.konamiBuffer[i] !== sequence[i]) {
        return;
      }
    }
    this.konamiBuffer.length = 0;
    Events.emit('konamiCode', {});
  };

  /**
   * Зажата ли конкретная клавиша.
   * @param {string} code Код клавиши.
   * @returns {boolean} Зажата.
   */
  Input.isDown = function (code) {
    return this.keysDown[code] === true;
  };

  /**
   * Зажат ли экшен (любая из привязанных клавиш).
   * @param {string} action Имя экшена.
   * @returns {boolean} Зажат.
   */
  Input.actionDown = function (action) {
    var codes = ACTION_BINDINGS[action];
    if (!codes) {
      return false;
    }
    for (var i = 0; i < codes.length; i++) {
      if (this.keysDown[codes[i]] === true) {
        return true;
      }
    }
    return false;
  };

  /**
   * Нажат ли экшен именно в этом кадре (edge).
   * @param {string} action Имя экшена.
   * @returns {boolean} Нажат.
   */
  Input.actionPressed = function (action) {
    var codes = ACTION_BINDINGS[action];
    if (!codes) {
      return false;
    }
    for (var i = 0; i < codes.length; i++) {
      if (this.keysPressed[codes[i]] === true) {
        return true;
      }
    }
    return false;
  };

  /**
   * Пересчёт мировых координат мыши через камеру.
   */
  Input.updateWorldMouse = function () {
    var camera = window.CK.Camera;
    var player = window.CK.Player;
    if (!camera) {
      return;
    }
    if (player && player.ready) {
      var z = camera.scale;
      var worldViewW = Math.ceil(camera.viewW / z);
      var worldViewH = Math.ceil(camera.viewH / z);
      var camX = Math.round(player.x - worldViewW / 2);
      var camY = Math.round(player.y - worldViewH / 2);
      camera.x = camX;
      camera.y = camY;
      this.mouse.worldX = camX + this.mouse.canvasX / z;
      this.mouse.worldY = camY + this.mouse.canvasY / z;
    } else {
      this.mouse.worldX = camera.x + this.mouse.canvasX;
      this.mouse.worldY = camera.y + this.mouse.canvasY;
    }
  };


  /**
   * Сброс edge-состояний в конце кадра.
   */
  Input.endFrame = function () {
    this.keysPressed = {};
    this.mouse.leftPressed = false;
    this.mouse.rightPressed = false;
    this.mouse.wheelDelta = 0;
    this.mouse.ctrlWheelDelta = 0;
  };

  /* ====================================================================== */
  /* CK.CAMERA — ЗУМ, СЛЕЖЕНИЕ, ТРЯСКА                                       */
  /* ====================================================================== */

  /** @const {number} Минимальный пиксельный зум. */
  var CAMERA_MIN_SCALE = 2;

  /** @const {number} Максимальный пиксельный зум. */
  var CAMERA_MAX_SCALE = 8;

  /** @const {number} Зум по умолчанию. */
  var CAMERA_DEFAULT_SCALE = 5;


  /** @const {number} Скорость сглаживания следования (1/с). */
  var CAMERA_FOLLOW_RATE = 8;

  /** @const {number} Доля взгляда в сторону мыши. */
  var CAMERA_LOOKAHEAD_FACTOR = 0.12;

  /**
   * Подсистема камеры.
   * @namespace
   */
   var Camera = {
    x: 0,
    y: 0,
    viewW: 960,
    viewH: 540,
    scale: CAMERA_DEFAULT_SCALE,
    canvas: null,
    ctx: null,
    targetX: 0,
    targetY: 0,
    shakeX: 0,
    shakeY: 0,
  };
  window.CK.Camera = Camera;

  Camera.init = function (canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    var self = this;
    window.addEventListener('resize', function onResize() {
      self.resize();
    });
    this.resize();
  };

  Camera.resize = function () {
    if (!this.canvas) {
      return;
    }
    var width = Math.max(640, window.innerWidth);
    var height = Math.max(480, window.innerHeight);
    this.canvas.width = width;
    this.canvas.height = height;
    this.canvas.style.width = width + 'px';
    this.canvas.style.height = height + 'px';
    this.viewW = width;
    this.viewH = height;
    if (this.ctx) {
      this.ctx.imageSmoothingEnabled = false;
    }
    Events.emit('cameraResized', { viewW: this.viewW, viewH: this.viewH, scale: this.scale });
  };


  /**
   * Установка зума с сохранением настройки.
   * @param {number} scale Новый зум.
   */
  Camera.setScale = function (scale) {
    var next = clamp(Math.round(scale), CAMERA_MIN_SCALE, CAMERA_MAX_SCALE);
    if (next === this.scale) {
      return;
    }
    this.scale = next;
    this.resize();
    savePlayerSettings();
  };

  /**
   * Мгновенная привязка камеры к точке (телепорт жемчугом).
   * @param {number} px Пиксель X цели.
   * @param {number} py Пиксель Y цели.
   */
  Camera.snapTo = function (px, py) {
    this.targetX = px;
    this.targetY = py;
    this.x = px - this.viewW / 2;
    this.y = py - this.viewH / 2;
    this.clampToWorld();
  };

  /**
   * Ограничение камеры границами мира.
   */
  Camera.clampToWorld = function () {
    var worldPx = World.SIZE * TILE;
    this.x = clamp(this.x, 0, Math.max(0, worldPx - this.viewW));
    this.y = clamp(this.y, 0, Math.max(0, worldPx - this.viewH));
  };

  /**
   * Кадровое обновление следования и тряски.
   */
  Camera.update = function () {
    var dt = Time.lastScaledDt;
    if (dt > 0) {
      var lookX = (Input.mouse.canvasX - this.viewW / 2) * CAMERA_LOOKAHEAD_FACTOR;
      var lookY = (Input.mouse.canvasY - this.viewH / 2) * CAMERA_LOOKAHEAD_FACTOR;
      var desiredX = this.targetX + lookX - this.viewW / 2;
      var desiredY = this.targetY + lookY - this.viewH / 2;
      var blend = clamp(CAMERA_FOLLOW_RATE * dt, 0, 1);
      this.x = lerp(this.x, desiredX, blend);
      this.y = lerp(this.y, desiredY, blend);
      this.clampToWorld();
    }
    var offset = Particles.getCameraOffset();
    this.shakeX = Math.round(offset.x);
    this.shakeY = Math.round(offset.y);
  };

  /**
   * Камера для рендера: позиция + тряска, snapped к пикселям.
   * @returns {{x:number,y:number}} Левый верхний угол вида.
   */
  Camera.getRenderPosition = function () {
    return {
      x: Math.round(this.x) + this.shakeX,
      y: Math.round(this.y) + this.shakeY,
    };
  };

  /**
   * Экранные координаты -> мировые пиксели.
   * @param {number} canvasX X на холсте.
   * @param {number} canvasY Y на холсте.
   * @returns {{x:number,y:number}} Мировые пиксели.
   */
  Camera.canvasToWorld = function (canvasX, canvasY) {
    return { x: this.x + canvasX, y: this.y + canvasY };
  };

  /* ====================================================================== */
  /* CK.CRAFTINGSYSTEM — СЕТКА 3x3 КАК В MINECRAFT                           */
  /* ====================================================================== */

  /**
   * Подсистема крафта.
   * @namespace
   */
  var CraftingSystem = {
    craftGrid: new Array(9).fill(null),
    craftResult: null,
    stationsNearby: {},
    gridMode: '2x2',
    preferredRecipeId: null,
    lastMatchSignature: '',
  };
  window.CK.CraftingSystem = CraftingSystem;

  /**
   * Активные индексы сетки в текущем режиме.
   * @returns {number[]} Индексы ячеек.
   */
  CraftingSystem.activeIndices = function () {
    return this.gridMode === '3x3' ? FULL_GRID_INDICES : HAND_GRID_INDICES;
  };

  /**
   * Активна ли ячейка в текущем режиме.
   * @param {number} index Индекс 0..8.
   * @returns {boolean} Активна.
   */
  CraftingSystem.isCellActive = function (index) {
    var indices = this.activeIndices();
    return indices.indexOf(index) >= 0;
  };

  /**
   * Сканирует станки вокруг игрока и переключает режим сетки.
   * Вызывается каждый кадр из Player.update.
   */
  CraftingSystem.updateStationContext = function () {
    var player = window.CK.Player;
    if (!player || !World.ready) {
      return;
    }
    var ptx = Math.floor(player.x / TILE);
    var pty = Math.floor(player.y / TILE);
    var found = {};
    for (var dy = -STATION_SCAN_RADIUS; dy <= STATION_SCAN_RADIUS; dy++) {
      for (var dx = -STATION_SCAN_RADIUS; dx <= STATION_SCAN_RADIUS; dx++) {
        var obj = World.getObject(ptx + dx, pty + dy);
        if (obj && obj.type === 'station') {
          found[obj.station] = true;
        }
      }
    }
    this.stationsNearby = found;
    var anyTable = found.workbench1 || found.workbench2 || found.anvil ||
                   found.alchemy_table || found.cooking_pot;
    var nextMode = anyTable ? '3x3' : '2x2';
    if (nextMode !== this.gridMode) {
      this.gridMode = nextMode;
      this.returnInactiveCells();
      this.matchRecipe();
      Events.emit('craftModeChanged', { mode: nextMode });
    }
  };

  /**
   * Доступен ли станок рецепта (workbench2 включает рецепты workbench1).
   * @param {string} station Станок рецепта.
   * @returns {boolean} Доступен.
   */
  CraftingSystem.isStationAvailable = function (station) {
    if (station === 'hand') {
      return true;
    }
    if (station === 'workbench1') {
      return !!(this.stationsNearby.workbench1 || this.stationsNearby.workbench2);
    }
    if (station === 'furnace') {
      return false;
    }
    return !!this.stationsNearby[station];
  };

  /**
   * Возвращает предметы из неактивных ячеек в рюкзак (при уходе от верстака).
   */
  CraftingSystem.returnInactiveCells = function () {
    for (var i = 0; i < 9; i++) {
      if (!this.isCellActive(i) && this.craftGrid[i]) {
        var stack = this.craftGrid[i];
        this.craftGrid[i] = null;
        giveOrDrop(stack.id, stack.count);
      }
    }
  };

  /**
   * Обрезает паттерн до ограничивающего прямоугольника (сдвиг шаблонов).
   * @param {Array} cells Массив 9 элементов id|null.
   * @returns {Object|null} {w,h,cells} или null для пустой сетки.
   */
  function trimmedPattern(cells) {
    var minRow = 3;
    var maxRow = -1;
    var minCol = 3;
    var maxCol = -1;
    var i;
    for (i = 0; i < 9; i++) {
      if (cells[i] !== null && cells[i] !== undefined) {
        var row = Math.floor(i / 3);
        var col = i % 3;
        if (row < minRow) {
          minRow = row;
        }
        if (row > maxRow) {
          maxRow = row;
        }
        if (col < minCol) {
          minCol = col;
        }
        if (col > maxCol) {
          maxCol = col;
        }
      }
    }
    if (maxRow < 0) {
      return null;
    }
    var trimmed = [];
    for (var r = minRow; r <= maxRow; r++) {
      for (var c = minCol; c <= maxCol; c++) {
        var value = cells[r * 3 + c];
        trimmed.push(value === undefined ? null : value);
      }
    }
    return {
      w: maxCol - minCol + 1,
      h: maxRow - minRow + 1,
      cells: trimmed,
    };
  }

  /**
   * Сравнивает два обрезанных паттерна посимвольно.
   * @param {Object} a Паттерн игрока.
   * @param {Object} b Паттерн рецепта.
   * @returns {boolean} Совпадают.
   */
  function patternsEqual(a, b) {
    if (a.w !== b.w || a.h !== b.h) {
      return false;
    }
    for (var i = 0; i < a.cells.length; i++) {
      if (a.cells[i] !== b.cells[i]) {
        return false;
      }
    }
    return true;
  }

  /**
   * Строит мультимножество ингредиентов.
   * @param {Array} cells Массив id|null.
   * @returns {Object} Карта id -> количество.
   */
  function ingredientCounts(cells) {
    var counts = {};
    for (var i = 0; i < cells.length; i++) {
      var value = cells[i];
      if (value !== null && value !== undefined) {
        counts[value] = (counts[value] || 0) + 1;
      }
    }
    return counts;
  }

  /**
   * Сравнивает мультимножества для shapeless-рецептов.
   * @param {Object} a Набор игрока.
   * @param {Object} b Набор рецепта.
   * @returns {boolean} Совпадают.
   */
  function countsEqual(a, b) {
    var aKeys = Object.keys(a);
    var bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length || aKeys.length === 0) {
      return false;
    }
    for (var i = 0; i < aKeys.length; i++) {
      if (a[aKeys[i]] !== b[aKeys[i]]) {
        return false;
      }
    }
    return true;
  }

  /**
   * Текущая сетка как массив id|null.
   * @returns {Array} Массив 9 элементов.
   */
  CraftingSystem.gridAsIds = function () {
    var ids = [];
    for (var i = 0; i < 9; i++) {
      ids.push(this.craftGrid[i] ? this.craftGrid[i].id : null);
    }
    return ids;
  };

  /**
   * Оценка приоритета рецепта: подсказка книги > конкретный станок > hand,
   * затем shaped > shapeless. Разрешает конфликты вроде 4 дерева
   * (верстак shaped против моста shapeless).
   * @param {string} recipeId Ключ рецепта.
   * @param {Object} recipe Рецепт.
   * @returns {number} Чем больше, тем приоритетнее.
   */
  CraftingSystem.recipePriority = function (recipeId, recipe) {
    var score = 0;
    if (this.preferredRecipeId === recipeId) {
      score += 100;
    }
    if (recipe.station !== 'hand') {
      score += 10;
    }
    if (!recipe.shapeless) {
      score += 1;
    }
    return score;
  };

  /**
   * Главный матчер: вызывается при ЛЮБОМ изменении сетки.
   * Shaped — точное совпадение с учётом сдвига; shapeless — набор.
   */
  CraftingSystem.matchRecipe = function () {
    var ids = this.gridAsIds();
    var playerPattern = trimmedPattern(ids);
    var playerCounts = ingredientCounts(ids);
    var bestRecipe = null;
    var bestRecipeId = null;
    var bestScore = -1;
    var recipeIds = Object.keys(DATA.RECIPES);
    for (var i = 0; i < recipeIds.length; i++) {
      var recipeId = recipeIds[i];
      var recipe = DATA.RECIPES[recipeId];
      if (!this.isStationAvailable(recipe.station)) {
        continue;
      }
      var matched = false;
      if (recipe.shapeless) {
        matched = countsEqual(playerCounts, ingredientCounts(recipe.grid));
      } else if (playerPattern) {
        var recipePattern = trimmedPattern(recipe.grid);
        if (recipePattern) {
          matched = patternsEqual(playerPattern, recipePattern);
        }
      }
      if (!matched) {
        continue;
      }
      var score = this.recipePriority(recipeId, recipe);
      if (score > bestScore) {
        bestScore = score;
        bestRecipe = recipe;
        bestRecipeId = recipeId;
      }
    }
    if (bestRecipe) {
      this.craftResult = {
        id: bestRecipe.result,
        count: bestRecipe.count,
        recipeId: bestRecipeId,
      };
    } else {
      this.craftResult = null;
    }
    var signature = this.craftResult ? this.craftResult.recipeId : '';
    if (signature !== this.lastMatchSignature) {
      this.lastMatchSignature = signature;
      Events.emit('craftResultChanged', { result: this.craftResult });
    }
  };

  /**
   * Кладёт стак в ячейку (UI передаёт уже снятый из рюкзака стак).
   * В ячейке может лежать стак, но крафт списывает по 1 за раз.
   * @param {number} index Индекс ячейки.
   * @param {Object|null} stack {id,count} или null.
   * @returns {boolean} Успех.
   */
  CraftingSystem.setGridSlot = function (index, stack) {
    if (index < 0 || index > 8 || !this.isCellActive(index)) {
      return false;
    }
    if (stack && (!DATA.ITEMS[stack.id] || stack.count <= 0)) {
      return false;
    }
    this.craftGrid[index] = stack;
    this.preferredRecipeId = null;
    this.matchRecipe();
    Events.emit('craftGridChanged', { grid: this.craftGrid });
    return true;
  };

  /**
   * Перекладывает предмет из рюкзака в ячейку сетки.
   * @param {number} cellIndex Индекс ячейки.
   * @param {string} itemId Предмет.
   * @param {number} count Сколько единиц выложить (>=1).
   * @returns {boolean} Успех.
   */
  CraftingSystem.placeFromInventory = function (cellIndex, itemId, count) {
    var player = window.CK.Player;
    if (!this.isCellActive(cellIndex)) {
      return false;
    }
    var existing = this.craftGrid[cellIndex];
    if (existing && existing.id !== itemId) {
      return false;
    }
    var removed = player.removeItems(itemId, count);
    if (removed <= 0) {
      return false;
    }
    if (existing) {
      existing.count += removed;
    } else {
      this.craftGrid[cellIndex] = { id: itemId, count: removed };
    }
    this.preferredRecipeId = null;
    this.matchRecipe();
    Events.emit('craftGridChanged', { grid: this.craftGrid });
    return true;
  };

  /**
   * Забирает содержимое ячейки обратно в рюкзак.
   * @param {number} cellIndex Индекс ячейки.
   * @returns {boolean} Успех.
   */
  CraftingSystem.clearGridSlot = function (cellIndex) {
    var stack = this.craftGrid[cellIndex];
    if (!stack) {
      return false;
    }
    this.craftGrid[cellIndex] = null;
    giveOrDrop(stack.id, stack.count);
    this.preferredRecipeId = null;
    this.matchRecipe();
    Events.emit('craftGridChanged', { grid: this.craftGrid });
    return true;
  };

  /**
   * Списывает ровно 1 единицу из каждой занятой ячейки (один крафт).
   */
  CraftingSystem.consumeOnePerCell = function () {
    for (var i = 0; i < 9; i++) {
      var stack = this.craftGrid[i];
      if (stack) {
        stack.count -= 1;
        if (stack.count <= 0) {
          this.craftGrid[i] = null;
        }
      }
    }
  };

  /**
   * Максимальное число крафтов по выложенным стакам.
   * @returns {number} Число доступных крафтов.
   */
  CraftingSystem.maxCraftsFromGrid = function () {
    var minimum = Infinity;
    var occupied = 0;
    for (var i = 0; i < 9; i++) {
      if (this.craftGrid[i]) {
        occupied += 1;
        if (this.craftGrid[i].count < minimum) {
          minimum = this.craftGrid[i].count;
        }
      }
    }
    if (occupied === 0) {
      return 0;
    }
    return minimum;
  };

  /**
   * Бонус перка крафта: шанс двойного результата.
   * @returns {number} Вероятность 0..1.
   */
  function craftingDoubleChance() {
    var level = window.CK.Player.skills.crafting.level;
    if (level >= 80) {
      return 0.15;
    }
    if (level >= 40) {
      return 0.10;
    }
    return 0;
  }

  /**
   * Взятие результата: обычный клик — 1 порция; craftAll (Shift+ЛКМ) —
   * максимум, пока хватает стаков и места в рюкзаке.
   * @param {boolean} craftAll Массовый крафт.
   * @returns {Object|null} {id,count,crafted} или null.
   */
  CraftingSystem.takeCraftResult = function (craftAll) {
    var player = window.CK.Player;
    if (!this.craftResult) {
      return null;
    }
    var resultId = this.craftResult.id;
    var perCraft = this.craftResult.count;
    var totalCrafted = 0;
    var totalItems = 0;
    var iterations = craftAll ? CRAFT_ALL_SAFETY_CAP : 1;
    for (var attempt = 0; attempt < iterations; attempt++) {
      if (!this.craftResult || this.craftResult.id !== resultId) {
        break;
      }
      if (!player.hasSpaceFor(resultId, perCraft)) {
        if (totalCrafted === 0) {
          player.toast('Рюкзак полон!', 'warn');
        }
        break;
      }
      this.consumeOnePerCell();
      var bonus = Math.random() < craftingDoubleChance() ? perCraft : 0;
      player.addItem(resultId, perCraft + bonus);
      totalCrafted += 1;
      totalItems += perCraft + bonus;
      World.stats.itemsCrafted += 1;
      player.addXp('crafting', 5);
      if (resultId === 'creeper_head') {
        World.stats.creeperHeadCrafted += 1;
        player.toast('Sssalute. Криперы теперь свои.', 'egg');
      }
      var resultDef = DATA.ITEMS[resultId];
      if (resultDef && resultDef.kind === 'food' &&
          this.craftResult && DATA.RECIPES[this.craftResult.recipeId] &&
          DATA.RECIPES[this.craftResult.recipeId].station === 'cooking_pot') {
        World.stats.mealsCooked += 1;
        player.addXp('cooking', 6);
      }
      this.matchRecipe();
    }
    if (totalCrafted === 0) {
      return null;
    }
    Audio.play('craft');
    var center = tileCenter(Math.floor(player.x / TILE), Math.floor(player.y / TILE));
    Particles.pickupSparkle(center.x, center.y - 8);
    Particles.addLootLabel(center.x, center.y - 14, DATA.ITEMS[resultId].name, totalItems);
    Events.emit('itemCrafted', { id: resultId, count: totalItems, crafted: totalCrafted });
    player.checkAchievementsSoon();
    return { id: resultId, count: totalItems, crafted: totalCrafted };
  };

  /**
   * Считает доступные ресурсы: рюкзак + прилегающие сундуки.
   * @returns {Object} Карта id -> количество.
   */
  CraftingSystem.availableResources = function () {
    var player = window.CK.Player;
    var counts = {};
    var i;
    for (i = 0; i < player.inventory.length; i++) {
      var slot = player.inventory[i];
      if (slot) {
        counts[slot.id] = (counts[slot.id] || 0) + slot.count;
      }
    }
    var ptx = Math.floor(player.x / TILE);
    var pty = Math.floor(player.y / TILE);
    for (var dy = -STATION_SCAN_RADIUS; dy <= STATION_SCAN_RADIUS; dy++) {
      for (var dx = -STATION_SCAN_RADIUS; dx <= STATION_SCAN_RADIUS; dx++) {
        var obj = World.getObject(ptx + dx, pty + dy);
        if (obj && obj.type === 'chest') {
          for (i = 0; i < obj.inventory.length; i++) {
            var chestSlot = obj.inventory[i];
            if (chestSlot) {
              counts[chestSlot.id] = (counts[chestSlot.id] || 0) + chestSlot.count;
            }
          }
        }
      }
    }
    return counts;
  };

  /**
   * Списывает ресурсы: сначала рюкзак, затем прилегающие сундуки.
   * @param {string} itemId Предмет.
   * @param {number} count Количество.
   * @returns {number} Фактически списано.
   */
  CraftingSystem.consumeResources = function (itemId, count) {
    var player = window.CK.Player;
    var taken = player.removeItems(itemId, count);
    var remaining = count - taken;
    if (remaining <= 0) {
      return count;
    }
    var ptx = Math.floor(player.x / TILE);
    var pty = Math.floor(player.y / TILE);
    for (var dy = -STATION_SCAN_RADIUS; dy <= STATION_SCAN_RADIUS && remaining > 0; dy++) {
      for (var dx = -STATION_SCAN_RADIUS; dx <= STATION_SCAN_RADIUS && remaining > 0; dx++) {
        var obj = World.getObject(ptx + dx, pty + dy);
        if (!obj || obj.type !== 'chest') {
          continue;
        }
        for (var i = 0; i < obj.inventory.length && remaining > 0; i++) {
          var slot = obj.inventory[i];
          if (slot && slot.id === itemId) {
            var take = Math.min(slot.count, remaining);
            slot.count -= take;
            remaining -= take;
            if (slot.count <= 0) {
              obj.inventory[i] = null;
            }
          }
        }
      }
    }
    return count - remaining;
  };

  /**
   * Возвращает всю сетку в рюкзак (излишки падают под ноги).
   */
  CraftingSystem.returnGridToInventory = function () {
    for (var i = 0; i < 9; i++) {
      var stack = this.craftGrid[i];
      if (stack) {
        this.craftGrid[i] = null;
        giveOrDrop(stack.id, stack.count);
      }
    }
    this.craftResult = null;
    this.preferredRecipeId = null;
    this.lastMatchSignature = '';
    Events.emit('craftGridChanged', { grid: this.craftGrid });
  };

  /**
   * Авто-выкладка из Книги рецептов: очищает сетку, раскладывает по 1
   * предмету по шаблону; shift — равномерно максимумом для масс-крафта.
   * @param {string} recipeId Ключ рецепта.
   * @param {boolean} shift Зажат Shift.
   * @returns {boolean} Успех выкладки.
   */
  CraftingSystem.fillGridFromRecipe = function (recipeId, shift) {
    var recipe = DATA.RECIPES[recipeId];
    var player = window.CK.Player;
    if (!recipe) {
      return false;
    }
    if (!this.isStationAvailable(recipe.station)) {
      player.toast('Нужен станок: ' + stationDisplayName(recipe.station), 'warn');
      Audio.play('ui_hover');
      return false;
    }
    if (recipe.station === 'furnace') {
      player.toast('Плавка — в печи: руда + топливо.', 'info');
      return false;
    }
    this.returnGridToInventory();
    var needed = ingredientCounts(recipe.grid);
    var available = this.availableResources();
    var perCell = Infinity;
    var missing = [];
    var ids = Object.keys(needed);
    for (var i = 0; i < ids.length; i++) {
      var have = available[ids[i]] || 0;
      var perIngredient = Math.floor(have / needed[ids[i]]);
      if (perIngredient < perCell) {
        perCell = perIngredient;
      }
      if (have < needed[ids[i]]) {
        missing.push(DATA.ITEMS[ids[i]].name);
      }
    }
    if (!shift) {
      perCell = Math.min(perCell, 1);
    }
    if (perCell < 1) {
      perCell = 0;
    }
    var laidAny = false;
    for (var cell = 0; cell < 9; cell++) {
      var ingredient = recipe.grid[cell];
      if (ingredient === null) {
        continue;
      }
      if (!this.isCellActive(cell)) {
        continue;
      }
      var want = perCell >= 1 ? perCell : 1;
      var got = this.consumeResources(ingredient, want);
      if (got > 0) {
        this.craftGrid[cell] = { id: ingredient, count: got };
        laidAny = true;
      }
    }
    if (!laidAny) {
      player.toast('Не хватает: ' + missing.join(', '), 'warn');
      return false;
    }
    if (missing.length > 0) {
      player.toast('Частичная выкладка. Не хватает: ' + missing.join(', '), 'info');
    }
    this.preferredRecipeId = recipeId;
    this.matchRecipe();
    Audio.play('ui_click');
    Events.emit('craftGridChanged', { grid: this.craftGrid });
    return true;
  };

  /**
   * Человекочитаемое имя станка.
   * @param {string} station Ключ станка.
   * @returns {string} Имя.
   */
  function stationDisplayName(station) {
    var names = {
      hand: 'Карман 2x2',
      workbench1: 'Деревянный верстак',
      workbench2: 'Медный верстак',
      furnace: 'Печь',
      anvil: 'Наковальня',
      alchemy_table: 'Алхимический стол',
      cooking_pot: 'Котелок',
    };
    return names[station] || station;
  }

  /**
   * Может ли рецепт быть выложен прямо сейчас (для подсветки книги).
   * @param {string} recipeId Ключ рецепта.
   * @returns {boolean} Хватает ресурсов и станка.
   */
  CraftingSystem.canCraftNow = function (recipeId) {
    var recipe = DATA.RECIPES[recipeId];
    if (!recipe || !this.isStationAvailable(recipe.station)) {
      return false;
    }
    var needed = ingredientCounts(recipe.grid);
    var available = this.availableResources();
    var ids = Object.keys(needed);
    for (var i = 0; i < ids.length; i++) {
      if ((available[ids[i]] || 0) < needed[ids[i]]) {
        return false;
      }
    }
    return true;
  };

  /**
   * Список рецептов для Книги рецептов (печь — справочно).
   * @returns {Object[]} [{id, recipe, available, craftable}].
   */
  CraftingSystem.getRecipeBook = function () {
    var book = [];
    var recipeIds = Object.keys(DATA.RECIPES);
    for (var i = 0; i < recipeIds.length; i++) {
      var recipe = DATA.RECIPES[recipeIds[i]];
      book.push({
        id: recipeIds[i],
        recipe: recipe,
        available: recipe.station === 'furnace' ? true : this.isStationAvailable(recipe.station),
        craftable: this.canCraftNow(recipeIds[i]),
      });
    }
    return book;
  };

  /**
   * Выдаёт предметы в рюкзак; излишек роняет под ноги ground-объектами.
   * @param {string} itemId Предмет.
   * @param {number} count Количество.
   */
  function giveOrDrop(itemId, count) {
    var player = window.CK.Player;
    var remainder = player.addItem(itemId, count);
    if (remainder > 0) {
      player.dropGround(itemId, remainder, Math.floor(player.x / TILE), Math.floor(player.y / TILE));
    }
  }

  /* ====================================================================== */
  /* CK.FISHINGSYSTEM — ПОПЛАВОК, ПОКЛЁВКА, НАТЯЖЕНИЕ                        */
  /* ====================================================================== */

  /** @const {number} Дальность заброса, тайлов. */
  var FISH_CAST_RANGE = 6;

  /** @const {number} Длительность полёта поплавка, секунд. */
  var FISH_CAST_DURATION = 0.5;

  /** @const {number} Минимальное ожидание поклёвки, секунд. */
  var FISH_WAIT_MIN = 3;

  /** @const {number} Максимальное ожидание поклёвки, секунд. */
  var FISH_WAIT_MAX = 10;

  /** @const {number} Окно подсечки, секунд. */
  var FISH_BITE_WINDOW = 0.9;

  /** @const {number} Скорость роста натяжения при удержании, ед/с. */
  var FISH_TENSION_HOLD_RATE = 55;

  /** @const {number} Скорость спада натяжения при отпускании, ед/с. */
  var FISH_TENSION_RELEASE_RATE = 48;

  /** @const {number} Нижняя граница зелёной зоны натяжения. */
  var FISH_ZONE_LOW = 30;

  /** @const {number} Верхняя граница зелёной зоны натяжения. */
  var FISH_ZONE_HIGH = 75;

  /** @const {number} Критическое натяжение (обрыв). */
  var FISH_TENSION_BREAK = 95;

  /** @const {number} Время в критике до обрыва, секунд. */
  var FISH_BREAK_TIME = 0.7;

  /** @const {number} Скорость усталости рыбы в зелёной зоне, ед/с. */
  var FISH_STAMINA_DRAIN_GOOD = 24;

  /** @const {number} Скорость усталости рыбы вне зоны, ед/с. */
  var FISH_STAMINA_DRAIN_BAD = 6;

  /** @const {number} Стартовая выносливость рыбы. */
  var FISH_STAMINA_BASE = 100;

  /** @const {number} Выносливость Короля рыб. */
  var FISH_STAMINA_KING = 165;

  /** @const {number} Интервал тиков катушки, секунд. */
  var FISH_REEL_TICK_INTERVAL = 0.12;

  /**
   * Подсистема рыбалки.
   * @namespace
   */
  var FishingSystem = {
    state: 'idle',
    bobberX: 0,
    bobberY: 0,
    bobberZ: 0,
    targetTileX: 0,
    targetTileY: 0,
    castFromX: 0,
    castFromY: 0,
    castTimer: 0,
    waitTimer: 0,
    biteTimer: 0,
    nibbleTimes: [],
    nibbleDip: 0,
    tension: 50,
    fishStamina: FISH_STAMINA_BASE,
    overTimer: 0,
    slackTimer: 0,
    surgeTimer: 0,
    surgeActive: false,
    reelTickTimer: 0,
    caughtId: null,
    dipPhase: 0,
  };
  window.CK.FishingSystem = FishingSystem;

  /**
   * Активна ли рыбалка (любая фаза кроме idle).
   * @returns {boolean} Активна.
   */
  FishingSystem.isActive = function () {
    return this.state !== 'idle';
  };

  /**
   * Заброс удочки в тайл воды под курсором.
   * @param {number} tileX Тайл X цели.
   * @param {number} tileY Тайл Y цели.
   * @returns {boolean} Успех заброса.
   */
  FishingSystem.start = function (tileX, tileY) {
    var player = window.CK.Player;
    if (this.isActive()) {
      this.cancel('Перезаброс');
      return false;
    }
    var targetTile = World.getTile(tileX, tileY);
    if (targetTile !== 'water' && targetTile !== 'deep_water') {
      player.toast('Нужна вода для рыбалки.', 'info');
      return false;
    }
    var ptx = player.x / TILE;
    var pty = player.y / TILE;
    if (distance(ptx, pty, tileX, tileY) > FISH_CAST_RANGE) {
      player.toast('Слишком далеко для заброса.', 'info');
      return false;
    }
    var target = tileCenter(tileX, tileY);
    this.state = 'cast';
    this.castFromX = player.x;
    this.castFromY = player.y - 8;
    this.targetTileX = tileX;
    this.targetTileY = tileY;
    this.bobberX = this.castFromX;
    this.bobberY = this.castFromY;
    this.bobberZ = 0;
    this.castTimer = 0;
    this.targetX = target.x;
    this.targetY = target.y;
    this.caughtId = null;
    Audio.play('fishing_cast');
    Events.emit('fishingStateChanged', { state: 'cast' });
    return true;
  };

  /**
   * Отмена рыбалки в любой фазе.
   * @param {string} reason Причина (для тоста, может быть пустой).
   */
  FishingSystem.cancel = function (reason) {
    if (!this.isActive()) {
      return;
    }
    this.state = 'idle';
    this.nibbleTimes.length = 0;
    if (reason) {
      window.CK.Player.toast(reason, 'info');
    }
    Events.emit('fishingStateChanged', { state: 'idle' });
  };

  /**
   * Планирует ожидание и ложные поклёвки с учётом перка рыбалки 10.
   */
  FishingSystem.scheduleBite = function () {
    var level = window.CK.Player.skills.fishing.level;
    var speedFactor = level >= 10 ? 0.85 : 1;
    this.waitTimer = (FISH_WAIT_MIN + Math.random() * (FISH_WAIT_MAX - FISH_WAIT_MIN)) * speedFactor;
    this.nibbleTimes.length = 0;
    var nibbleCount = Math.floor(Math.random() * 3);
    for (var i = 0; i < nibbleCount; i++) {
      this.nibbleTimes.push(this.waitTimer * (0.25 + Math.random() * 0.55));
    }
    this.nibbleTimes.sort(function (a, b) {
      return b - a;
    });
  };

  /**
   * Выбирает улов по таблице кольца с перками редкости.
   * @returns {string} id предмета-улова.
   */
  FishingSystem.rollCatch = function () {
    var ring = World.ringOf(this.targetTileX, this.targetTileY);
    var tableName = ring >= 3 ? 'ring3' : (ring === 2 ? 'ring2' : 'ring1');
    var table = DATA.FISHING_TABLES[tableName];
    var level = window.CK.Player.skills.fishing.level;
    var weights = {};
    var total = 0;
    var ids = Object.keys(table);
    for (var i = 0; i < ids.length; i++) {
      var weight = table[ids[i]];
      if (ids[i] === 'fish_king') {
        if (level >= 80) {
          weight *= 2;
        } else if (level >= 40) {
          weight *= 1.1;
        }
      }
      weights[ids[i]] = weight;
      total += weight;
    }
    var roll = Math.random() * total;
    for (var j = 0; j < ids.length; j++) {
      roll -= weights[ids[j]];
      if (roll <= 0) {
        return ids[j];
      }
    }
    return ids[0];
  };

  /**
   * Успешная поимка: лут, XP, статистика, эффекты.
   */
  FishingSystem.catchFish = function () {
    var player = window.CK.Player;
    var catchId = this.rollCatch();
    var def = DATA.ITEMS[catchId];
    var remainder = player.addItem(catchId, 1);
    if (remainder > 0) {
      player.dropGround(catchId, 1, this.targetTileX, this.targetTileY);
    }
    World.stats.fishCaught += 1;
    var isKing = catchId === 'fish_king';
    if (isKing) {
      World.stats.fishKingCaught += 1;
      player.toast('КОРОЛЬ РЫБ пойман! Корона твоя.', 'egg');
      Audio.play('achievement');
    }
    player.addXp('fishing', isKing ? 25 : 8);
    Particles.waterSplash(this.bobberX, this.bobberY);
    Particles.addLootLabel(this.bobberX, this.bobberY - 12, def.name, 1);
    Audio.play('fishing_splash');
    Audio.play('pickup');
    this.state = 'idle';
    Events.emit('fishingStateChanged', { state: 'idle', caught: catchId });
    player.checkAchievementsSoon();
  };

  /**
   * Обрыв лески при перетяжении.
   */
  FishingSystem.snapLine = function () {
    var player = window.CK.Player;
    player.toast('Леска лопнула! Держи натяжение в зелёной зоне.', 'warn');
    Audio.play('tile_break');
    Particles.waterSplash(this.bobberX, this.bobberY);
    this.state = 'idle';
    Events.emit('fishingStateChanged', { state: 'idle', failed: 'snap' });
  };

  /**
   * Рыба сорвалась при слабом натяжении.
   */
  FishingSystem.fishEscaped = function () {
    var player = window.CK.Player;
    player.toast('Рыба сорвалась... Не отпускай надолго.', 'warn');
    Particles.waterSplash(this.bobberX, this.bobberY);
    this.state = 'idle';
    Events.emit('fishingStateChanged', { state: 'idle', failed: 'escape' });
  };

  /**
   * Подсечка в окно поклёвки: переход к вываживанию.
   */
  FishingSystem.hook = function () {
    this.state = 'reel';
    this.tension = 50;
    this.overTimer = 0;
    this.slackTimer = 0;
    this.surgeTimer = 1 + Math.random() * 1.5;
    this.surgeActive = false;
    var ring = World.ringOf(this.targetTileX, this.targetTileY);
    this.fishStamina = ring >= 3 ? FISH_STAMINA_BASE * 1.2 : FISH_STAMINA_BASE;
    if (Math.random() < 0.12 && ring >= 3) {
      this.fishStamina = FISH_STAMINA_KING;
    }
    Audio.play('fishing_reel');
    Particles.waterSplash(this.bobberX, this.bobberY);
    Events.emit('fishingStateChanged', { state: 'reel' });
  };

  /**
   * Фаза полёта поплавка.
   * @param {number} dt Масштабированный шаг.
   */
  FishingSystem.updateCast = function (dt) {
    this.castTimer += dt;
    var t = clamp(this.castTimer / FISH_CAST_DURATION, 0, 1);
    this.bobberX = lerp(this.castFromX, this.targetX, t);
    this.bobberY = lerp(this.castFromY, this.targetY, t);
    this.bobberZ = Math.sin(t * Math.PI) * 22;
    if (t >= 1) {
      this.bobberZ = 0;
      this.state = 'wait';
      this.scheduleBite();
      Audio.play('fishing_splash');
      Particles.waterSplash(this.bobberX, this.bobberY);
      Events.emit('fishingStateChanged', { state: 'wait' });
    }
  };

  /**
   * Фаза ожидания: ложные поклёвки и настоящая.
   * @param {number} dt Масштабированный шаг.
   */
  FishingSystem.updateWait = function (dt) {
    this.waitTimer -= dt;
    this.nibbleDip = Math.max(0, this.nibbleDip - dt * 6);
    while (this.nibbleTimes.length > 0 && this.waitTimer <= this.nibbleTimes[this.nibbleTimes.length - 1]) {
      this.nibbleTimes.pop();
      this.nibbleDip = 1;
      Audio.play('fishing_bite');
      Particles.spawn({
        kind: 'ripple',
        x: this.bobberX, y: this.bobberY,
        size: 2, growRate: 12, life: 0.5,
        r: 160, g: 210, b: 235,
      });
    }
    if (this.waitTimer <= 0) {
      this.state = 'bite';
      this.biteTimer = FISH_BITE_WINDOW + window.CK.Player.skills.fishing.level * 0.003;
      this.nibbleDip = 2;
      Audio.play('fishing_bite');
      Particles.waterSplash(this.bobberX, this.bobberY);
      Events.emit('fishingStateChanged', { state: 'bite' });
    }
    if (Input.mouse.leftPressed) {
      this.cancel('Рано подсёк — рыба испугалась.');
      Audio.play('fishing_splash');
    }
  };

  /**
   * Фаза окна поклёвки.
   * @param {number} dt Масштабированный шаг.
   */
  FishingSystem.updateBite = function (dt) {
    this.biteTimer -= dt;
    this.dipPhase += dt * 18;
    if (Input.mouse.leftPressed || Input.actionPressed('interact')) {
      this.hook();
      return;
    }
    if (this.biteTimer <= 0) {
      this.state = 'wait';
      this.scheduleBite();
      this.nibbleDip = 0;
      Events.emit('fishingStateChanged', { state: 'wait' });
    }
  };

  /**
   * Фаза вываживания: шкала натяжения и усталость рыбы.
   * @param {number} dt Масштабированный шаг.
   */
  FishingSystem.updateReel = function (dt) {
    var holding = Input.mouse.leftDown;
    if (holding) {
      this.tension += FISH_TENSION_HOLD_RATE * dt;
      this.reelTickTimer += dt;
      if (this.reelTickTimer >= FISH_REEL_TICK_INTERVAL) {
        this.reelTickTimer = 0;
        Audio.play('fishing_reel');
      }
    } else {
      this.tension -= FISH_TENSION_RELEASE_RATE * dt;
    }
    this.surgeTimer -= dt;
    if (this.surgeTimer <= 0) {
      this.surgeActive = !this.surgeActive;
      this.surgeTimer = this.surgeActive ? 0.5 + Math.random() * 0.5 : 1 + Math.random() * 1.6;
      if (this.surgeActive) {
        Audio.play('fish_flop');
      }
    }
    if (this.surgeActive) {
      this.tension += 20 * dt;
    }
    this.tension = clamp(this.tension, 0, 100);
    var inZone = this.tension >= FISH_ZONE_LOW && this.tension <= FISH_ZONE_HIGH;
    this.fishStamina -= (inZone ? FISH_STAMINA_DRAIN_GOOD : FISH_STAMINA_DRAIN_BAD) * dt;
    if (this.tension >= FISH_TENSION_BREAK) {
      this.overTimer += dt;
      if (this.overTimer >= FISH_BREAK_TIME) {
        this.snapLine();
        return;
      }
    } else {
      this.overTimer = Math.max(0, this.overTimer - dt * 2);
    }
    if (this.tension <= 5) {
      this.slackTimer += dt;
      if (this.slackTimer >= 2.5) {
        this.fishEscaped();
        return;
      }
    } else {
      this.slackTimer = 0;
    }
    this.dipPhase += dt * (6 + this.tension * 0.1);
    this.bobberX = this.targetX + Math.sin(this.dipPhase) * (this.tension * 0.03);
    if (this.fishStamina <= 0) {
      this.catchFish();
    }
  };

  /**
   * Кадровое обновление рыбалки (стоит на паузе через scaledDt).
   * @param {number} dt Масштабированный шаг.
   */
  FishingSystem.update = function (dt) {
    if (!this.isActive() || dt <= 0) {
      return;
    }
    var player = window.CK.Player;
    if (distance(player.x, player.y, this.bobberX, this.bobberY) > (FISH_CAST_RANGE + 2) * TILE) {
      this.cancel('Слишком далеко от поплавка.');
      return;
    }
    if (Input.mouse.rightPressed) {
      this.cancel('');
      return;
    }
    if (this.state === 'cast') {
      this.updateCast(dt);
    } else if (this.state === 'wait') {
      this.updateWait(dt);
    } else if (this.state === 'bite') {
      this.updateBite(dt);
    } else if (this.state === 'reel') {
      this.updateReel(dt);
    }
  };

  /**
   * Рисует леску, поплавок, восклицание и шкалу натяжения.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  FishingSystem.render = function (ctx, camX, camY) {
    if (!this.isActive()) {
      return;
    }
    var player = window.CK.Player;
    var rodX = player.x - camX + 5;
    var rodY = player.y - camY - 10;
    var bobX = this.bobberX - camX;
    var bobY = this.bobberY - camY - this.bobberZ;
    var dip = this.nibbleDip * 2 + (this.state === 'bite' ? 3 + Math.sin(this.dipPhase) * 2 : 0);
    ctx.strokeStyle = 'rgba(232,224,208,0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rodX, rodY);
    ctx.quadraticCurveTo((rodX + bobX) / 2, Math.max(rodY, bobY) + 10, bobX, bobY + dip);
    ctx.stroke();
    ctx.fillStyle = '#e8ecf1';
    ctx.fillRect(bobX - 1, bobY + dip - 3, 3, 3);
    ctx.fillStyle = '#e03a4e';
    ctx.fillRect(bobX - 1, bobY + dip - 6, 3, 3);
    if (this.state === 'bite') {
      ctx.font = 'bold 10px "Courier New", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffe066';
      ctx.fillText('!', bobX, bobY - 12 + Math.sin(this.dipPhase * 2) * 2);
    }
    if (this.state === 'reel') {
      var barX = bobX - 14;
      var barY = bobY - 16;
      ctx.fillStyle = 'rgba(7,8,12,0.85)';
      ctx.fillRect(barX - 1, barY - 1, 30, 6);
      ctx.fillStyle = '#2a2d33';
      ctx.fillRect(barX, barY, 28, 4);
      ctx.fillStyle = '#2e8a2e';
      ctx.fillRect(barX + 28 * (FISH_ZONE_LOW / 100), barY, 28 * ((FISH_ZONE_HIGH - FISH_ZONE_LOW) / 100), 4);
      var tensionColor = this.tension >= FISH_TENSION_BREAK ? '#ff6a7a' : '#ffe066';
      ctx.fillStyle = tensionColor;
      ctx.fillRect(barX + 28 * (this.tension / 100) - 1, barY - 1, 2, 6);
      ctx.fillStyle = '#7fe7ff';
      ctx.fillRect(barX, barY + 6, 28 * clamp(this.fishStamina / FISH_STAMINA_KING, 0, 1), 2);
    }
  };

  /* ====================================================================== */
  /* CK.PLAYER — СОСТОЯНИЕ, ИНВЕНТАРЬ, НАВЫКИ, ДОСТИЖЕНИЯ                    */
  /* ====================================================================== */

  /**
   * Подсистема игрока.
   * @namespace
   */
  var Player = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    facing: 1,
    aimAngle: 0,
    walkPhase: 0,
    hp: BASE_MAX_HP,
    maxHp: BASE_MAX_HP,
    hunger: MAX_HUNGER,
    inventory: new Array(40).fill(null),
    hotbarSize: 10,
    selectedHotbar: 0,
    equipment: { head: null, chest: null, legs: null, feet: null },
    buffs: {},
    absorption: 0,
    skills: {},
    stats: {
      damageDealt: 0, damageTaken: 0, deaths: 0, pearlsThrown: 0,
      rollsPerformed: 0, itemsEaten: 0, potionsDrunk: 0, chestsOpened: 0,
      machinesRotated: 0, meleeHits: 0, distanceWalked: 0,
    },
    achievementsUnlocked: {},
    autoPause: true,
    openPanel: null,
    recipeBookOpen: false,
    pausedByPanel: false,
    ready: false,
    swingTimer: 0,
    swingCooldown: 0,
    eatCooldown: 0,
    pearlCooldown: 0,
    dodgeCooldown: 0,
    dodgeTimer: 0,
    dodgeDirX: 0,
    dodgeDirY: 0,
    invulnTimer: 0,
    starveTimer: 0,
    pickupTimer: 0,
    achievementTimer: 0,
    footstepAccumulator: 0,
    runningXpAccumulator: 0,
    herobrineTimer: 0,
    druidTimer: 0,
    projectiles: [],
    dismantleTarget: null,
    dismantleProgress: 0,
    blockedToastTimer: 0,
    herobrineSeen: false,
  };
  window.CK.Player = Player;

  /**
   * Инициализация навыков из DATA.SKILLS.
   */
  function initSkills() {
    var skillIds = Object.keys(DATA.SKILLS);
    for (var i = 0; i < skillIds.length; i++) {
      Player.skills[skillIds[i]] = { level: 1, xp: 0 };
    }
  }

  /**
   * Загрузка настроек игрока из localStorage.
   */
  function loadPlayerSettings() {
    try {
      var raw = window.localStorage.getItem(PLAYER_SETTINGS_KEY);
      if (!raw) {
        return;
      }
      var parsed = JSON.parse(raw);
      if (typeof parsed.autoPause === 'boolean') {
        Player.autoPause = parsed.autoPause;
      }
      if (typeof parsed.cameraScale === 'number') {
        Camera.scale = clamp(Math.round(parsed.cameraScale), CAMERA_MIN_SCALE, CAMERA_MAX_SCALE);
      }
    } catch (err) {
      console.warn('[CK.Player] Настройки не загружены:', err.message);
    }
  }

  /**
   * Сохранение настроек игрока.
   */
  function savePlayerSettings() {
    try {
      window.localStorage.setItem(PLAYER_SETTINGS_KEY, JSON.stringify({
        autoPause: Player.autoPause,
        cameraScale: Camera.scale,
      }));
    } catch (err) {
      console.warn('[CK.Player] Настройки не сохранены:', err.message);
    }
  }

  /**
   * Установка автопаузы (меню настроек + сейвы).
   * @param {boolean} value Включена ли автопауза.
   */
  Player.setAutoPause = function (value) {
    this.autoPause = !!value;
    savePlayerSettings();
    Events.emit('autoPauseChanged', { value: this.autoPause });
  };

  /**
   * Сброс игрока при новом мире: позиция, стартовый набор.
   */
  Player.resetForNewWorld = function () {
    var spawn = World.findSpawn();
    var center = tileCenter(spawn.x, spawn.y);
    this.x = center.x;
    this.y = center.y;
    this.vx = 0;
    this.vy = 0;
    this.hp = BASE_MAX_HP;
    this.maxHp = BASE_MAX_HP;
    this.hunger = MAX_HUNGER;
    this.inventory = new Array(40).fill(null);
    this.equipment = { head: null, chest: null, legs: null, feet: null };
    this.buffs = {};
    this.absorption = 0;
    this.projectiles.length = 0;
    this.openPanel = null;
    this.achievementsUnlocked = {};
    initSkills();
    this.addItem('wood_pickaxe', 1);
    this.addItem('torch', 6);
    this.addItem('glowberry', 3);
    this.addItem('root_seed', 2);
    Camera.snapTo(this.x, this.y);
    Audio.setListener(spawn.x, spawn.y);
    this.ready = true;
    Events.emit('playerReady', { x: this.x, y: this.y });
  };

  /* ---------------------------------------------------------------------- */
  /* ИНВЕНТАРЬ                                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * Добавляет предметы в инвентарь с учётом стаков.
   * @param {string} itemId Предмет.
   * @param {number} count Количество.
   * @returns {number} Остаток, который не влез.
   */
  Player.addItem = function (itemId, count) {
    var def = DATA.ITEMS[itemId];
    if (!def || count <= 0) {
      return count;
    }
    var remaining = count;
    var i;
    for (i = 0; i < this.inventory.length && remaining > 0; i++) {
      var slot = this.inventory[i];
      if (slot && slot.id === itemId && slot.count < def.stack) {
        var add = Math.min(def.stack - slot.count, remaining);
        slot.count += add;
        remaining -= add;
      }
    }
    for (i = 0; i < this.inventory.length && remaining > 0; i++) {
      if (!this.inventory[i]) {
        var put = Math.min(def.stack, remaining);
        this.inventory[i] = { id: itemId, count: put };
        remaining -= put;
      }
    }
    if (remaining < count) {
      Events.emit('inventoryChanged', {});
    }
    return remaining;
  };

  /**
   * Считает предметы во всём инвентаре.
   * @param {string} itemId Предмет.
   * @returns {number} Количество.
   */
  Player.countItems = function (itemId) {
    var total = 0;
    for (var i = 0; i < this.inventory.length; i++) {
      var slot = this.inventory[i];
      if (slot && slot.id === itemId) {
        total += slot.count;
      }
    }
    return total;
  };

  /**
   * Списывает предметы из инвентаря.
   * @param {string} itemId Предмет.
   * @param {number} count Количество.
   * @returns {number} Фактически списано.
   */
  Player.removeItems = function (itemId, count) {
    var remaining = count;
    for (var i = this.inventory.length - 1; i >= 0 && remaining > 0; i--) {
      var slot = this.inventory[i];
      if (slot && slot.id === itemId) {
        var take = Math.min(slot.count, remaining);
        slot.count -= take;
        remaining -= take;
        if (slot.count <= 0) {
          this.inventory[i] = null;
        }
      }
    }
    if (remaining < count) {
      Events.emit('inventoryChanged', {});
    }
    return count - remaining;
  };

  /**
   * Поместится ли количество предметов (с учётом дозаполнения стаков).
   * @param {string} itemId Предмет.
   * @param {number} count Количество.
   * @returns {boolean} Поместится.
   */
  Player.hasSpaceFor = function (itemId, count) {
    var def = DATA.ITEMS[itemId];
    if (!def) {
      return false;
    }
    var capacity = 0;
    for (var i = 0; i < this.inventory.length; i++) {
      var slot = this.inventory[i];
      if (!slot) {
        capacity += def.stack;
      } else if (slot.id === itemId) {
        capacity += def.stack - slot.count;
      }
      if (capacity >= count) {
        return true;
      }
    }
    return capacity >= count;
  };

  /**
   * Предмет в выбранном слоте хотбара.
   * @returns {Object|null} Стак или null.
   */
  Player.getHeldItem = function () {
    return this.inventory[this.selectedHotbar] || null;
  };

  /**
   * Определение предмета в руке.
   * @returns {Object|null} Определение из DATA.ITEMS.
   */
  Player.getHeldDef = function () {
    var held = this.getHeldItem();
    return held ? DATA.ITEMS[held.id] : null;
  };

  /**
   * Списывает 1 единицу выбранного предмета.
   */
  Player.consumeHeldItem = function () {
    var slot = this.inventory[this.selectedHotbar];
    if (!slot) {
      return;
    }
    slot.count -= 1;
    if (slot.count <= 0) {
      this.inventory[this.selectedHotbar] = null;
    }
    Events.emit('inventoryChanged', {});
  };

  /**
   * Роняет предметы ground-объектом рядом с тайлом (спираль поиска).
   * @param {string} itemId Предмет.
   * @param {number} count Количество.
   * @param {number} tileX Тайл X.
   * @param {number} tileY Тайл Y.
   */
  Player.dropGround = function (itemId, count, tileX, tileY) {
    for (var radius = 0; radius <= 3; radius++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dx = -radius; dx <= radius; dx++) {
          var tx = tileX + dx;
          var ty = tileY + dy;
          if (World.isWalkable(tx, ty) && !World.getObject(tx, ty)) {
            World.placeObject(tx, ty, { type: 'ground', item: { id: itemId, count: count } });
            return;
          }
        }
      }
    }
  };

  /**
   * Экипирует броню/голову крипера/корону из рюкзака.
   * @param {string} itemId Предмет.
   * @returns {boolean} Успех.
   */
  Player.equipItem = function (itemId) {
    var def = DATA.ITEMS[itemId];
    if (!def) {
      return false;
    }
    var slot = null;
    if (def.kind === 'armor' && def.slot) {
      slot = def.slot;
    } else if (itemId === 'creeper_head') {
      slot = 'head';
    }
    if (!slot) {
      return false;
    }
    if (this.removeItems(itemId, 1) <= 0) {
      return false;
    }
    if (this.equipment[slot]) {
      giveOrDrop(this.equipment[slot], 1);
    }
    this.equipment[slot] = itemId;
    Audio.play('place');
    Events.emit('equipmentChanged', { slot: slot, id: itemId });
    return true;
  };

  /**
   * Снимает экипировку в рюкзак.
   * @param {string} slot Слот head/chest/legs/feet.
   * @returns {boolean} Успех.
   */
  Player.unequipSlot = function (slot) {
    var itemId = this.equipment[slot];
    if (!itemId) {
      return false;
    }
    this.equipment[slot] = null;
    giveOrDrop(itemId, 1);
    Events.emit('equipmentChanged', { slot: slot, id: null });
    return true;
  };

  /**
   * Суммарная защита брони.
   * @returns {number} Очки защиты.
   */
  Player.getArmorDefense = function () {
    var total = 0;
    var slots = Object.keys(this.equipment);
    for (var i = 0; i < slots.length; i++) {
      var itemId = this.equipment[slots[i]];
      if (itemId && DATA.ITEMS[itemId]) {
        total += DATA.ITEMS[itemId].defense || 0;
      }
    }
    return total;
  };

  /**
   * Надета ли голова крипера (пасхалка: криперы не взрываются).
   * @returns {boolean} Надета.
   */
  Player.wearingCreeperHead = function () {
    return this.equipment.head === 'creeper_head';
  };

  /* ---------------------------------------------------------------------- */
  /* НАВЫКИ И ДОСТИЖЕНИЯ                                                     */
  /* ---------------------------------------------------------------------- */

  /**
   * XP до следующего уровня навыка.
   * @param {number} level Текущий уровень.
   * @returns {number} Порог XP.
   */
  function xpForLevel(level) {
    return 40 + level * 25;
  }

  /**
   * Начисляет XP навыку с левелапами и эффектами.
   * @param {string} skillId Навык.
   * @param {number} amount XP.
   */
  Player.addXp = function (skillId, amount) {
    var skill = this.skills[skillId];
    var def = DATA.SKILLS[skillId];
    if (!skill || !def || amount <= 0) {
      return;
    }
    skill.xp += amount;
    var leveled = false;
    while (skill.level < def.maxLevel && skill.xp >= xpForLevel(skill.level)) {
      skill.xp -= xpForLevel(skill.level);
      skill.level += 1;
      leveled = true;
    }
    if (leveled) {
      this.recalculateMaxHp();
      Audio.play('level_up');
      Particles.levelUpColumn(this.x, this.y - 6);
      Particles.addFloatingText(def.name + ' ' + skill.level + '!', this.x, this.y - 22, {
        r: 255, g: 225, b: 120, fontSize: 11, life: 1.6,
      });
      Events.emit('skillLevelUp', { skill: skillId, level: skill.level });
      this.toast(def.name + ': уровень ' + skill.level + '!', 'skill');
    }
    Events.emit('skillXp', { skill: skillId, amount: amount });
  };

  /**
   * Пересчёт максимального HP от перков живучести.
   */
  Player.recalculateMaxHp = function () {
    var level = this.skills.vitality.level;
    var bonus = 0;
    if (level >= 10) {
      bonus += 10;
    }
    if (level >= 40) {
      bonus += 20;
    }
    if (level >= 80) {
      bonus += 40;
    }
    var next = BASE_MAX_HP + bonus;
    if (next > this.maxHp) {
      this.hp += next - this.maxHp;
    }
    this.maxHp = next;
    this.hp = Math.min(this.hp, this.maxHp);
  };

  /**
   * Читает счётчик достижения из World.stats или Player.stats.
   * @param {string} stat Имя счётчика.
   * @returns {number} Значение.
   */
  function statValue(stat) {
    if (World.stats && World.stats[stat] !== undefined) {
      return World.stats[stat];
    }
    if (Player.stats[stat] !== undefined) {
      return Player.stats[stat];
    }
    return 0;
  }

  /**
   * Помечает достижения на проверку в ближайшем тике.
   */
  Player.checkAchievementsSoon = function () {
    this.achievementTimer = ACHIEVEMENT_CHECK_INTERVAL;
  };

  /**
   * Проверяет и выдаёт новые достижения.
   */
  Player.checkAchievements = function () {
    var ids = Object.keys(DATA.ACHIEVEMENTS);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      if (this.achievementsUnlocked[id]) {
        continue;
      }
      var def = DATA.ACHIEVEMENTS[id];
      if (statValue(def.stat) >= def.target) {
        this.achievementsUnlocked[id] = true;
        Audio.play('achievement');
        Particles.levelUpColumn(this.x, this.y - 8);
        this.toast('Достижение: ' + def.name, 'achievement');
        Events.emit('achievementUnlocked', { id: id, def: def });
      }
    }
  };

  /**
   * Тост для UI (ui.js шаг 4 отрисует DOM).
   * @param {string} text Текст.
   * @param {string} kind Тип: info/warn/skill/achievement/egg.
   */
  Player.toast = function (text, kind) {
    Events.emit('toast', { text: text, kind: kind || 'info' });
  };

  /* ---------------------------------------------------------------------- */
  /* БАФФЫ, УРОН, ЕДА                                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Накладывает бафф с таймером.
   * @param {string} buffId Ключ баффа.
   * @param {number} seconds Длительность.
   * @param {Object} [data] Доп. данные баффа.
   */
  Player.applyBuff = function (buffId, seconds, data) {
    this.buffs[buffId] = {
      remaining: seconds,
      duration: seconds,
      data: data || {},
    };
    Events.emit('buffChanged', { id: buffId, active: true });
  };

  /**
   * Активен ли бафф.
   * @param {string} buffId Ключ.
   * @returns {boolean} Активен.
   */
  Player.hasBuff = function (buffId) {
    return !!this.buffs[buffId];
  };

  /**
   * Тик таймеров баффов.
   * @param {number} dt Масштабированный шаг.
   */
  function updateBuffs(dt) {
    var ids = Object.keys(Player.buffs);
    for (var i = 0; i < ids.length; i++) {
      var buff = Player.buffs[ids[i]];
      buff.remaining -= dt;
      if (ids[i] === 'regen' && buff.remaining > 0) {
        Player.hp = Math.min(Player.maxHp, Player.hp + 2 * dt);
      }
      if (buff.remaining <= 0) {
        delete Player.buffs[ids[i]];
        Events.emit('buffChanged', { id: ids[i], active: false });
      }
    }
  }

  /**
   * Урон игроку: броня, поглощение, i-frames, эффекты, смерть.
   * @param {number} amount Урон.
   * @param {number} [sourceX] Пиксель X источника.
   * @param {number} [sourceY] Пиксель Y источника.
   */
  Player.takeDamage = function (amount, sourceX, sourceY) {
    if (!this.ready || this.invulnTimer > 0 || this.dodgeTimer > 0 || this.hp <= 0) {
      return;
    }
    var reduced = Math.max(1, amount - this.getArmorDefense() * 0.5);
    if (this.absorption > 0) {
      var absorbed = Math.min(this.absorption, reduced);
      this.absorption -= absorbed;
      reduced -= absorbed;
      Particles.addFloatingText('-' + Math.round(absorbed), this.x, this.y - 18, {
        r: 255, g: 220, b: 120, fontSize: 9,
      });
    }
    if (reduced <= 0) {
      return;
    }
    this.hp -= reduced;
    this.invulnTimer = INVULN_SECONDS;
    this.stats.damageTaken += reduced;
    this.addXp('vitality', Math.ceil(reduced * 0.5));
    Audio.play('hurt');
    Particles.addDamageNumber(this.x, this.y - 14, reduced, false);
    Particles.addScreenShake(4, 0.2);
    Events.emit('playerDamaged', { amount: reduced, sourceX: sourceX, sourceY: sourceY });
    if (this.hp <= 0) {
      this.die();
    }
  };

  /**
   * Смерть и возрождение у Ядра.
   */
  Player.die = function () {
    this.stats.deaths += 1;
    this.hp = this.maxHp;
    this.hunger = Math.max(40, this.hunger);
    this.absorption = 0;
    this.buffs = {};
    var spawn = World.findSpawn();
    var center = tileCenter(spawn.x, spawn.y);
    this.x = center.x;
    this.y = center.y;
    Camera.snapTo(this.x, this.y);
    Particles.enderTeleportAtTiles(Math.floor(this.x / TILE), Math.floor(this.y / TILE), spawn.x, spawn.y);
    this.toast('Ты пал... Древнее Ядро вернуло тебя.', 'warn');
    Audio.play('boss_roar', { gain: 0.4 });
    Events.emit('playerDied', { deaths: this.stats.deaths });
  };

  /**
   * Поедание еды: HP, голод, баффы золотого яблока, перки кулинарии.
   * @param {string} itemId Предмет-еда.
   */
  Player.eatFood = function (itemId) {
    var def = DATA.ITEMS[itemId];
    if (!def || def.kind !== 'food' || this.eatCooldown > 0) {
      return;
    }
    var isGolden = itemId === 'golden_apple' || itemId === 'enchanted_golden_apple';
    if (this.hunger >= MAX_HUNGER && this.hp >= this.maxHp && !isGolden) {
      this.toast('Ты сыт.', 'info');
      return;
    }
    this.consumeHeldItem();
    this.eatCooldown = EAT_COOLDOWN;
    var cookLevel = this.skills.cooking.level;
    var healMultiplier = cookLevel >= 40 ? 1.2 : (cookLevel >= 10 ? 1.1 : 1);
    var heal = (def.heal || 0) * healMultiplier;
    this.hp = Math.min(this.maxHp, this.hp + heal);
    this.hunger = Math.min(MAX_HUNGER, this.hunger + heal * 0.8 + 6);
    this.stats.itemsEaten += 1;
    this.addXp('vitality', 2);
    Particles.addHealText(this.x, this.y - 16, heal);
    Audio.play('eat');
    if (itemId === 'golden_apple') {
      this.applyBuff('regen', 8);
      this.absorption += 20;
      World.stats.goldenApplesEaten += 1;
      Audio.play('golden_apple');
      this.toast(DATA.EASTER_EGGS.notchAppleLine, 'egg');
    } else if (itemId === 'enchanted_golden_apple') {
      this.applyBuff('regen', 12);
      this.absorption += 40;
      World.stats.goldenApplesEaten += 1;
      Audio.play('golden_apple');
      Particles.levelUpColumn(this.x, this.y - 6);
      this.toast('Зачарованное яблоко! Notch бы прослезился.', 'egg');
    }
    if (cookLevel >= 80 && Math.random() < 0.3) {
      this.applyBuff('speed', 5);
    }
    this.checkAchievementsSoon();
  };

  /**
   * Выпивание зелья/бинта.
   * @param {string} itemId Предмет.
   */
  Player.drinkPotion = function (itemId) {
    var def = DATA.ITEMS[itemId];
    if (!def || def.kind !== 'potion' || this.eatCooldown > 0) {
      return;
    }
    this.consumeHeldItem();
    this.eatCooldown = EAT_COOLDOWN;
    this.stats.potionsDrunk += 1;
    if (def.heal) {
      this.hp = Math.min(this.maxHp, this.hp + def.heal);
      Particles.addHealText(this.x, this.y - 16, def.heal);
    }
    if (itemId === 'health_potion' || itemId === 'bandage') {
      Audio.play('drink');
    } else {
      Audio.play('potion_gulp');
    }
    if (def.buff === 'speed') {
      this.applyBuff('speed', 12);
    } else if (def.buff === 'mining') {
      this.applyBuff('mining', 15);
    } else if (def.buff === 'glow') {
      this.applyBuff('glow', 20);
    }
    Particles.healBurst(this.x, this.y - 8);
  };

  /* ---------------------------------------------------------------------- */
  /* ЦЕЛЬ, ДОБЫЧА, РАЗБОРКА ПОСТРОЕК                                         */
  /* ---------------------------------------------------------------------- */

  /**
   * Тайл под курсором и досягаемость.
   * @returns {{tx:number,ty:number,inReach:boolean}} Цель.
   */
  Player.getInteractTarget = function () {
    var ptx = this.x / TILE;
    var pty = this.y / TILE;
    var endX = Input.mouse.worldX / TILE;
    var endY = Input.mouse.worldY / TILE;

    var dx = endX - ptx;
    var dy = endY - pty;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var clampedDist = Math.min(dist, REACH_TILES);
    if (dist > 0.001) {
      endX = ptx + (dx / dist) * clampedDist;
      endY = pty + (dy / dist) * clampedDist;
    }

    var steps = Math.ceil(clampedDist * 6);
    var startTileX = Math.floor(ptx);
    var startTileY = Math.floor(pty);
    var hitTx = Math.floor(endX);
    var hitTy = Math.floor(endY);

    for (var s = 1; s <= steps; s++) {
      var t = s / steps;
      var cx = Math.floor(lerp(ptx, endX, t));
      var cy = Math.floor(lerp(pty, endY, t));
      if (cx === startTileX && cy === startTileY) {
        continue;
      }
      var tileDef = World.getTileDef(cx, cy);
      var obj = World.getObject(cx, cy);
      if ((tileDef && tileDef.solid) || (obj && obj.type !== 'ground' && obj.type !== 'root_stump')) {
        hitTx = cx;
        hitTy = cy;
        break;
      }
    }

    return {
      tx: hitTx,
      ty: hitTy,
      inReach: distance(ptx, pty, hitTx + 0.5, hitTy + 0.5) <= REACH_TILES + 0.4,
    };
  };

  /**
   * Блокирует ли объект движение.
   * @param {Object|null} obj Объект мира.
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
   * Сила и тип текущего инструмента для добычи.
   * @returns {{power:number,toolType:string,tier:number,speed:number}}
   */
  Player.getMiningTool = function () {
    var def = this.getHeldDef();
    if (def && def.kind === 'tool' && def.power > 0) {
      var power = def.power;
      if (this.hasBuff('mining')) {
        power *= 2;
      }
      if (this.skills.mining.level >= 10) {
        power *= 1.1;
      }
      return { power: power, toolType: def.toolType, tier: def.tier, speed: def.speed || 1 };
    }
    return { power: FIST_POWER, toolType: 'hand', tier: 0, speed: 1 };
  };

  /**
   * Один удар по тайлу/объекту/корню в цели.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  Player.performMiningHit = function (tx, ty) {
    var tool = this.getMiningTool();
    var obj = World.getObject(tx, ty);
    Audio.play('swing');
    if (obj) {
      this.hitObject(tx, ty, obj, tool);
      return;
    }
    var result = World.damageTile(tx, ty, tool.power, tool.toolType, tool.tier);
    if (result.blocked) {
      this.showBlockedToast(tx, ty);
      return;
    }
    this.addXp('mining', 1);
    if (result.broken) {
      this.collectDrops(result.drops, tx, ty);
      this.addXp('mining', 4);
    }
  };

  /**
   * Тост о нехватке тира/инструмента (троттлинг).
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  Player.showBlockedToast = function (tx, ty) {
    if (this.blockedToastTimer > 0) {
      return;
    }
    this.blockedToastTimer = 1.2;
    var def = World.getTileDef(tx, ty);
    var center = tileCenter(tx, ty);
    if (def.minTier !== undefined) {
      Particles.addFloatingText('Нужен инструмент тира ' + def.minTier, center.x, center.y - 10, {
        r: 255, g: 140, b: 130, fontSize: 8,
      });
    }
    Audio.play('dig_stone');
    Particles.hitSparksAtTile(tx, ty, true);
  };

  /**
   * Удар по объекту: корни, урожай, разборка построек киркой/лопатой.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @param {Object} obj Объект.
   * @param {Object} tool Инструмент.
   */
  Player.hitObject = function (tx, ty, obj, tool) {
    if (obj.type === 'root') {
      var power = tool.power;
      if (tool.toolType === 'axe') {
        power *= 2;
      }
      var drops = World.hitRoot(tx, ty, power);
      if (drops) {
        this.collectDrops(drops, tx, ty);
        this.addXp('farming', 3);
      } else {
        this.addXp('farming', 1);
      }
      return;
    }
    if (obj.type === 'crop') {
      var harvested = World.harvestCrop(tx, ty);
      if (harvested) {
        this.collectDrops(harvested, tx, ty);
        this.addXp('farming', 6);
        if (this.skills.farming.level >= 40 && Math.random() < 0.15) {
          var fruit = DATA.CROP_DEFS[obj.crop].fruit;
          this.addItem(fruit, 1);
          Particles.addLootLabel(this.x, this.y - 20, DATA.ITEMS[fruit].name, 1);
        }
      } else {
        Particles.addFloatingText('Ещё растёт...', tx * TILE + 8, ty * TILE - 4, {
          r: 150, g: 220, b: 140, fontSize: 8,
        });
      }
      return;
    }
    if (obj.type === 'ground') {
      this.pickupGround(tx, ty, obj);
      return;
    }
    if (obj.type === 'root_stump') {
      Particles.addFloatingText('Отрастает...', tx * TILE + 8, ty * TILE - 4, {
        r: 180, g: 160, b: 130, fontSize: 8,
      });
      return;
    }
    var canDismantle = tool.toolType === 'pickaxe' || tool.toolType === 'shovel' ||
                       obj.type === 'torch' || obj.type === 'lamp' || obj.type === 'decor';
    if (!canDismantle) {
      this.showBlockedToast(tx, ty);
      return;
    }
    var hardness = DISMANTLE_HARDNESS[obj.type] || 12;
    if (this.dismantleTarget !== tx + ',' + ty) {
      this.dismantleTarget = tx + ',' + ty;
      this.dismantleProgress = 0;
    }
    this.dismantleProgress += tool.power;
    Particles.hitSparksAtTile(tx, ty, true);
    Audio.play('dig_wood');
    if (this.dismantleProgress >= hardness) {
      this.dismantleObject(tx, ty, obj);
      this.dismantleTarget = null;
      this.dismantleProgress = 0;
    }
  };

  /**
   * Полная разборка постройки: дроп предмета и содержимого.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @param {Object} obj Объект.
   */
  Player.dismantleObject = function (tx, ty, obj) {
    var itemId = null;
    if (obj.type === 'station') {
      itemId = obj.station;
    } else if (obj.type === 'decor') {
      itemId = obj.pick || 'sign';
    } else {
      itemId = DISMANTLE_ITEM[obj.type] || null;
    }
    World.removeObject(tx, ty);
    if (itemId && DATA.ITEMS[itemId]) {
      this.collectDrops([{ id: itemId, count: 1 }], tx, ty);
    }
    if (obj.type === 'chest') {
      for (var i = 0; i < obj.inventory.length; i++) {
        var slot = obj.inventory[i];
        if (slot) {
          this.collectDrops([slot], tx, ty);
        }
      }
    }
    if (obj.type === 'furnace') {
      var parts = [obj.input, obj.fuel, obj.output];
      for (var p = 0; p < parts.length; p++) {
        if (parts[p]) {
          this.collectDrops([parts[p]], tx, ty);
        }
      }
    }
    if (obj.type === 'drill' && obj.buffer) {
      for (var b = 0; b < obj.buffer.length; b++) {
        this.collectDrops([{ id: obj.buffer[b], count: 1 }], tx, ty);
      }
    }
    if (obj.type === 'conveyor' && obj.item) {
      this.collectDrops([obj.item], tx, ty);
    }
    Particles.burstTileDebrisAtTile(tx, ty, 'wood_wall');
    Audio.play('tile_break');
    this.addXp('crafting', 2);
    if (this.openPanel && this.openPanel.obj === obj) {
      this.closePanel();
    }
  };

  /**
   * Подбирает дроп: в рюкзак, излишек — обратно на землю.
   * @param {Array} drops [{id,count}].
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  Player.collectDrops = function (drops, tx, ty) {
    var center = tileCenter(tx, ty);
    for (var i = 0; i < drops.length; i++) {
      var drop = drops[i];
      if (!drop || !DATA.ITEMS[drop.id]) {
        continue;
      }
      var finalCount = drop.count;
      if (drop.id.indexOf('_ore') > 0 && this.skills.mining.level >= 40 && Math.random() < 0.15) {
        finalCount += 1;
        Particles.addFloatingText('Жила чует! x2', center.x, center.y - 18, {
          r: 200, g: 230, b: 255, fontSize: 8,
        });
      }
      var remainder = this.addItem(drop.id, finalCount);
      var collected = finalCount - remainder;
      if (collected > 0) {
        Audio.play('pickup');
        Particles.pickupSparkle(center.x, center.y);
        Particles.addLootLabel(center.x, center.y - 10 - i * 8, DATA.ITEMS[drop.id].name, collected);
      }
      if (remainder > 0) {
        this.dropGround(drop.id, remainder, tx, ty);
      }
    }
  };

  /**
   * Подбор ground-объекта.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @param {Object} obj Ground-объект.
   */
  Player.pickupGround = function (tx, ty, obj) {
    var remainder = this.addItem(obj.item.id, obj.item.count);
    var collected = obj.item.count - remainder;
    if (collected > 0) {
      Audio.play('pickup');
      var center = tileCenter(tx, ty);
      Particles.pickupSparkle(center.x, center.y);
      Particles.addLootLabel(center.x, center.y - 10, DATA.ITEMS[obj.item.id].name, collected);
    }
    if (remainder <= 0) {
      World.removeObject(tx, ty);
    } else {
      obj.item.count = remainder;
    }
  };

  /**
   * Автоподбор предметов под ногами.
   * @param {number} dt Масштабированный шаг.
   */
  function updateAutoPickup(dt) {
    Player.pickupTimer += dt;
    if (Player.pickupTimer < PICKUP_SCAN_INTERVAL) {
      return;
    }
    Player.pickupTimer = 0;
    var ptx = Math.floor(Player.x / TILE);
    var pty = Math.floor(Player.y / TILE);
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var obj = World.getObject(ptx + dx, pty + dy);
        if (obj && obj.type === 'ground') {
          var center = tileCenter(ptx + dx, pty + dy);
          if (distance(Player.x, Player.y, center.x, center.y) <= PICKUP_RADIUS) {
            Player.pickupGround(ptx + dx, pty + dy, obj);
          }
        }
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* ПКМ: СТАВКА, ЕДА, СЕМЕНА, ИНСТРУМЕНТЫ, ЖЕМЧУГ, КЛЮЧ                     */
  /* ---------------------------------------------------------------------- */

  /**
   * Ставит постройку/тайл из предмета-поставляшки.
   * @param {string} itemId Предмет.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {boolean} Успех.
   */
  Player.placeItem = function (itemId, tx, ty) {
    var made = World.makePlaceable(itemId);
    if (!made) {
      return false;
    }
    var playerTileX = Math.floor(this.x / TILE);
    var playerTileY = Math.floor(this.y / TILE);
    if (made.tile) {
      var current = World.getTile(tx, ty);
      var isBridge = made.tile === 'bridge_wood' || made.tile === 'bridge_stone';
      if (isBridge) {
        if (current !== 'water' && current !== 'deep_water' && current !== 'void') {
          this.toast('Мост ставится на воду или пропасть.', 'info');
          return false;
        }
      } else {
        if (!World.isWalkable(tx, ty) || World.getObject(tx, ty)) {
          return false;
        }
        if (tx === playerTileX && ty === playerTileY) {
          return false;
        }
      }
      World.setTile(tx, ty, made.tile);
    } else {
      if (tx === playerTileX && ty === playerTileY && isObjectBlocking(made)) {
        return false;
      }
      if (!World.placeObject(tx, ty, made)) {
        return false;
      }
      if (made.type === 'drill') {
        World.stats.drillsPlaced += 1;
      }
      if (made.type === 'conveyor') {
        World.stats.conveyorsPlaced += 1;
      }
    }
    this.consumeHeldItem();
    World.stats.tilesPlaced += 1;
    this.addXp('crafting', 1);
    Particles.smokePuff(tx * TILE + 8, ty * TILE + 8, 3);
    this.checkAchievementsSoon();
    return true;
  };

  /**
   * Поворот машины гаечным ключом (ПКМ или R).
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   * @returns {boolean} Успех.
   */
  Player.rotateMachine = function (tx, ty) {
    var obj = World.getObject(tx, ty);
    if (!obj) {
      return false;
    }
    if (obj.type !== 'conveyor' && obj.type !== 'manipulator' && obj.type !== 'drill') {
      return false;
    }
    obj.dir = ((obj.dir || 0) + 1) % 4;
    this.stats.machinesRotated += 1;
    Audio.play('wrench_turn');
    var arrows = ['→', '↓', '←', '↑'];
    Particles.addFloatingText(arrows[obj.dir], tx * TILE + 8, ty * TILE - 4, {
      r: 127, g: 231, b: 255, fontSize: 10,
    });
    Events.emit('machineRotated', { x: tx, y: ty, dir: obj.dir });
    return true;
  };

  /**
   * Бросок жемчуга Эндера в сторону курсора.
   * @returns {boolean} Успех броска.
   */
  Player.throwEnderPearl = function () {
    if (this.pearlCooldown > 0) {
      return false;
    }
    var dx = Input.mouse.worldX - this.x;
    var dy = Input.mouse.worldY - this.y;
    var distPx = Math.sqrt(dx * dx + dy * dy);
    if (distPx < 4) {
      return false;
    }
    var maxPx = PEARL_MAX_RANGE * TILE;
    var clampedDist = Math.min(distPx, maxPx);
    var dirX = dx / distPx;
    var dirY = dy / distPx;
    var flightTime = clamp(clampedDist / 150, 0.35, 1.1);
    this.consumeHeldItem();
    this.pearlCooldown = PEARL_COOLDOWN;
    this.stats.pearlsThrown += 1;
    this.projectiles.push({
      type: 'pearl',
      x: this.x,
      y: this.y - 8,
      z: 8,
      vx: dirX * clampedDist / flightTime,
      vy: dirY * clampedDist / flightTime,
      vz: PROJECTILE_GRAVITY * flightTime * 0.5,
      trailTimer: 0,
      fromTileX: Math.floor(this.x / TILE),
      fromTileY: Math.floor(this.y / TILE),
    });
    Audio.play('bow_shot');
    return true;
  };

  /**
   * Разрешение приземления жемчуга: телепорт или shattered.
   * @param {Object} pearl Снаряд.
   */
  Player.resolvePearlLanding = function (pearl) {
    var tx = Math.floor(pearl.x / TILE);
    var ty = Math.floor(pearl.y / TILE);
    var blocking = World.getObject(tx, ty);
    if (World.isWalkable(tx, ty) && !isObjectBlocking(blocking)) {
      var center = tileCenter(tx, ty);
      Particles.enderTeleportAtTiles(pearl.fromTileX, pearl.fromTileY, tx, ty);
      Audio.play('ender_teleport');
      this.x = center.x;
      this.y = center.y;
      Camera.snapTo(this.x, this.y);
      Lighting.markExplored(tx, ty, 8);
      this.takeDamage(PEARL_SELF_DAMAGE);
      Events.emit('enderTeleport', { fromX: pearl.fromTileX, fromY: pearl.fromTileY, toX: tx, toY: ty });
    } else {
      Particles.enderTeleportAtTiles(pearl.fromTileX, pearl.fromTileY, tx, ty);
      Audio.play('tile_break');
      this.toast('Жемчуг разбился о преграду.', 'warn');
    }
  };

  /**
   * Обновление снарядов (жемчуг).
   * @param {number} dt Масштабированный шаг.
   */
  function updateProjectiles(dt) {
    for (var i = Player.projectiles.length - 1; i >= 0; i--) {
      var pearl = Player.projectiles[i];
      pearl.vz -= PROJECTILE_GRAVITY * dt;
      pearl.x += pearl.vx * dt;
      pearl.y += pearl.vy * dt;
      pearl.z += pearl.vz * dt;
      pearl.trailTimer += dt;
      if (pearl.trailTimer >= 0.03) {
        pearl.trailTimer = 0;
        Particles.spawn({
          kind: 'ender',
          x: pearl.x, y: pearl.y - pearl.z,
          anchorX: pearl.x, anchorY: pearl.y - pearl.z,
          orbitRadius: 3, orbitAngle: Math.random() * 6.28,
          spin: 6, vz: 6,
          life: 0.4, size: 1.5,
          r: 170, g: 100, b: 255, glow: true,
        });
      }
      if (pearl.z <= 0) {
        Player.resolvePearlLanding(pearl);
        Player.projectiles.splice(i, 1);
      }
    }
  }

  /**
   * Использование ведра: набор/вылив воды (лава -> базальт).
   * @param {string} itemId bucket или water_bucket.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  Player.useBucket = function (itemId, tx, ty) {
    var tileId = World.getTile(tx, ty);
    if (itemId === 'bucket') {
      if (tileId === 'water' || tileId === 'deep_water') {
        this.consumeHeldItem();
        this.addItem('water_bucket', 1);
        Audio.play('fishing_splash');
        Particles.waterSplash(tx * TILE + 8, ty * TILE + 8);
      } else {
        this.toast('Зачерпни воду у берега.', 'info');
      }
      return;
    }
    if (itemId === 'water_bucket') {
      if (tileId === 'lava') {
        World.setTile(tx, ty, 'basalt');
        Particles.smokePuff(tx * TILE + 8, ty * TILE + 8, 6);
        Audio.play('smelt_done');
        this.toast('Шшш! Лава остыла в базальт.', 'egg');
      } else if (World.isWalkable(tx, ty) && !World.getObject(tx, ty)) {
        World.setTile(tx, ty, 'water');
        Audio.play('water_step');
        Particles.waterSplash(tx * TILE + 8, ty * TILE + 8);
      } else {
        return;
      }
      this.consumeHeldItem();
      this.addItem('bucket', 1);
    }
  };

  /**
   * Главный диспетчер ПКМ по предмету в руке.
   * @param {number} tx Тайл X цели.
   * @param {number} ty Тайл Y цели.
   */
  Player.useHeldItem = function (tx, ty) {
    var held = this.getHeldItem();
    if (!held) {
      this.interactWith(tx, ty);
      return;
    }
    var def = DATA.ITEMS[held.id];
    if (!def) {
      return;
    }
    if (def.kind === 'placeable') {
      var obj = World.getObject(tx, ty);
      if (obj && obj.type === 'tnt' && held.id === 'torch') {
        World.igniteTnt(tx, ty);
        return;
      }
      this.placeItem(held.id, tx, ty);
      return;
    }
    if (def.kind === 'food') {
      this.eatFood(held.id);
      return;
    }
    if (def.kind === 'potion') {
      this.drinkPotion(held.id);
      return;
    }
    if (def.kind === 'seed') {
      if (World.plantSeed(tx, ty, held.id)) {
        this.consumeHeldItem();
        this.addXp('farming', 2);
        Audio.play('place');
      } else {
        this.toast('Нужна вспаханная грядка (мотыга).', 'info');
      }
      return;
    }
    if (held.id === 'ender_pearl') {
      this.throwEnderPearl();
      return;
    }
    if (held.id === 'wrench') {
      if (!this.rotateMachine(tx, ty)) {
        this.toast('Ключ поворачивает конвейеры, буры и манипуляторы.', 'info');
      }
      return;
    }
    if (held.id === 'bucket' || held.id === 'water_bucket') {
      this.useBucket(held.id, tx, ty);
      return;
    }
    if (held.id === 'fishing_rod') {
      FishingSystem.start(tx, ty);
      return;
    }
    if (held.id === 'music_disc') {
      Audio.play('music_disc');
      this.toast(DATA.EASTER_EGGS.discName, 'egg');
      return;
    }
    if (held.id === 'compass') {
      var dx = World.SIZE / 2 - this.x / TILE;
      var dy = World.SIZE / 2 - this.y / TILE;
      var dist = Math.round(Math.sqrt(dx * dx + dy * dy));
      Particles.addFloatingText('Ядро: ' + dist + 'м', this.x, this.y - 20, {
        r: 200, g: 220, b: 255, fontSize: 9,
      });
      Audio.play('ui_click');
      return;
    }
    if (def.toolType === 'hoe') {
      if (World.tillSoil(tx, ty)) {
        this.addXp('farming', 1);
        Audio.play('dig_dirt');
        Particles.burstTileDebrisAtTile(tx, ty, 'dirt');
      }
      return;
    }
    if (def.toolType === 'can') {
      if (World.waterSoil(tx, ty)) {
        this.addXp('farming', 1);
        Audio.play('water_step');
        Particles.waterSplash(tx * TILE + 8, ty * TILE + 8);
      }
      return;
    }
    if (def.summon || held.id === 'devourer_beacon' || held.id === 'hive_scanner' || held.id === 'ancient_key') {
      this.trySummonOrKey(held.id, tx, ty);
      return;
    }
    this.interactWith(tx, ty);
  };

  /**
   * Призыв боссов у статуй и ключ Ядра (события для entities.js).
   * @param {string} itemId Предмет.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  Player.trySummonOrKey = function (itemId, tx, ty) {
    var tileId = World.getTile(tx, ty);
    if (itemId === 'slime_crown' && tileId === 'statue_slime') {
      Events.emit('bossSummonRequest', { boss: 'slime', x: tx, y: ty });
      Audio.play('boss_roar');
      this.toast('Статуя Слизня пробуждается...', 'egg');
      return;
    }
    if (itemId === 'devourer_beacon' && tileId === 'statue_devourer') {
      Events.emit('bossSummonRequest', { boss: 'devourer', x: tx, y: ty });
      Audio.play('boss_roar');
      this.consumeHeldItem();
      this.toast('Пожиратель услышал маяк!', 'egg');
      return;
    }
    if (itemId === 'hive_scanner' && tileId === 'statue_hive') {
      Events.emit('bossSummonRequest', { boss: 'hive', x: tx, y: ty });
      Audio.play('hive_buzz');
      Audio.play('boss_roar');
      this.consumeHeldItem();
      this.toast('Улей загудел. Матка идёт.', 'egg');
      return;
    }
    if (itemId === 'ancient_key' && tileId === 'core') {
      var kills = World.stats.slimeBossKilled + World.stats.devourerBossKilled + World.stats.hiveBossKilled;
      if (kills >= 3) {
        this.consumeHeldItem();
        Audio.play('core_pulse');
        Particles.levelUpColumn(tx * TILE + 8, ty * TILE);
        this.toast('ЯДРО ОТКРЫТО. Ты прошёл CORE CREEPER!', 'achievement');
        Events.emit('gameWon', {});
      } else {
        this.toast('Ядро требует трёх павших боссов (' + kills + '/3).', 'info');
        Audio.play('rune_hum');
      }
      return;
    }
    this.toast('Поднеси предмет к нужной статуе в Зале Ядра.', 'info');
  };

  /**
   * Взаимодействие E/пустая ПКМ: панели, урожай, TNT, Ядро, таблички.
   * @param {number} tx Тайл X.
   * @param {number} ty Тайл Y.
   */
  Player.interactWith = function (tx, ty) {
    var obj = World.getObject(tx, ty);
    if (obj) {
      if (obj.type === 'chest') {
        this.stats.chestsOpened += 1;
        Audio.play('chest_open');
        this.setPanel('chest', obj);
        return;
      }
      if (obj.type === 'furnace') {
        Audio.play('ui_click');
        this.setPanel('furnace', obj);
        return;
      }
      if (obj.type === 'station') {
        Audio.play('ui_click');
        this.recipeBookOpen = true;
        this.setPanel('inventory', null);
        return;
      }
      if (obj.type === 'tnt') {
        World.igniteTnt(tx, ty);
        this.toast(DATA.EASTER_EGGS.creeperHiss, 'egg');
        return;
      }
      if (obj.type === 'crop') {
        var harvested = World.harvestCrop(tx, ty);
        if (harvested) {
          this.collectDrops(harvested, tx, ty);
          this.addXp('farming', 6);
        }
        return;
      }
      if (obj.type === 'decor' && obj.pick === 'sign') {
        Events.emit('editSign', { obj: obj });
        return;
      }
      if (obj.type === 'drill' || obj.type === 'manipulator' || obj.type === 'conveyor') {
        Audio.play('ui_click');
        this.setPanel('machine', obj);
        return;
      }
      if (obj.type === 'ground') {
        this.pickupGround(tx, ty, obj);
        return;
      }
    }
    var tileId = World.getTile(tx, ty);
    if (tileId === 'core') {
      World.stats.coreTouched = 1;
      Audio.play('core_pulse');
      Particles.ancientRuneAtTile(tx, ty);
      this.toast('Ядро шепчет: «Три стража. Три осколка. Один ключ».', 'egg');
      this.checkAchievementsSoon();
      return;
    }
    if (tileId === 'statue_slime' && this.equipment.head === 'slime_crown') {
      Events.emit('bossSummonRequest', { boss: 'slime', x: tx, y: ty });
      Audio.play('boss_roar');
      return;
    }
    if (tileId.indexOf('statue_') === 0) {
      Audio.play('rune_hum');
      Particles.ancientRuneAtTile(tx, ty);
      this.toast('Статуя молчит. Нужен призывной предмет.', 'info');
    }
  };

  /* ---------------------------------------------------------------------- */
  /* АТАКА, ПЕРЕКАТ, ДВИЖЕНИЕ                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * Урон и крит текущего оружия с перками ближнего боя.
   * @returns {{damage:number,crit:boolean}}
   */
  Player.rollMeleeDamage = function () {
    var def = this.getHeldDef();
    var base = def && def.kind === 'weapon' ? def.damage : FIST_DAMAGE;
    var level = this.skills.melee.level;
    if (level >= 10) {
      base *= 1.05;
    }
    if (level >= 80 && this.hp < this.maxHp * 0.3) {
      base *= 1.2;
    }
    var critChance = level >= 40 ? 0.10 : 0.03;
    var crit = Math.random() < critChance;
    if (crit) {
      base *= 2;
    }
    return { damage: Math.round(base), crit: crit };
  };

  /**
   * Взмах ближнего боя: дуга перед игроком, запрос к entities.js.
   */
  Player.performMeleeSwing = function () {
    var roll = this.rollMeleeDamage();
    Audio.play('swing');
    var hitX = this.x + Math.cos(this.aimAngle) * 14;
    var hitY = this.y + Math.sin(this.aimAngle) * 14;
    var entities = window.CK.Entities;
    var hits = 0;
    if (entities && typeof entities.damageInArc === 'function') {
      hits = entities.damageInArc(this.x, this.y, this.aimAngle, 22, 1.5, roll.damage, roll.crit);
    }
    if (hits > 0) {
      this.stats.meleeHits += hits;
      this.stats.damageDealt += roll.damage * hits;
      this.addXp('melee', 3 * hits);
      Audio.play(roll.crit ? 'crit' : 'sword_hit');
      if (roll.crit) {
        Particles.hitStop(0.04);
      }
    }
    Events.emit('playerAttack', {
      x: hitX, y: hitY, angle: this.aimAngle, damage: roll.damage, crit: roll.crit, hits: hits,
    });
  };

  /**
   * Перекат с i-frames.
   * @param {number} dirX Направление X.
   * @param {number} dirY Направление Y.
   */
  Player.startDodge = function (dirX, dirY) {
    if (this.dodgeCooldown > 0) {
      return;
    }
    var length = Math.sqrt(dirX * dirX + dirY * dirY);
    if (length < 0.01) {
      dirX = this.facing;
      dirY = 0;
      length = 1;
    }
    this.dodgeDirX = dirX / length;
    this.dodgeDirY = dirY / length;
    this.dodgeTimer = DODGE_DURATION;
    this.dodgeCooldown = DODGE_COOLDOWN;
    this.stats.rollsPerformed += 1;
    Audio.play('swing');
    Particles.smokePuff(this.x, this.y + 4, 3);
    this.addXp('running', 2);
  };

  /**
   * Проверка коллизии AABB игрока в точке.
   * @param {number} px Пиксель X.
   * @param {number} py Пиксель Y.
   * @returns {boolean} Свободно ли.
   */
  Player.isPositionFree = function (px, py) {
    var corners = [
      [px - PLAYER_HALF_SIZE, py - PLAYER_HALF_SIZE],
      [px + PLAYER_HALF_SIZE, py - PLAYER_HALF_SIZE],
      [px - PLAYER_HALF_SIZE, py + PLAYER_HALF_SIZE],
      [px + PLAYER_HALF_SIZE, py + PLAYER_HALF_SIZE],
    ];
    for (var i = 0; i < corners.length; i++) {
      var tx = Math.floor(corners[i][0] / TILE);
      var ty = Math.floor(corners[i][1] / TILE);
      if (!World.isWalkable(tx, ty)) {
        return false;
      }
      if (isObjectBlocking(World.getObject(tx, ty))) {
        return false;
      }
    }
    return true;
  };

  /**
   * Движение с раздельными осями и учётом баффов/спринта/перка бега.
   * @param {number} dt Масштабированный шаг.
   */
  function updateMovement(dt) {
    var dirX = 0;
    var dirY = 0;
    if (Input.actionDown('moveLeft')) {
      dirX -= 1;
    }
    if (Input.actionDown('moveRight')) {
      dirX += 1;
    }
    if (Input.actionDown('moveUp')) {
      dirY -= 1;
    }
    if (Input.actionDown('moveDown')) {
      dirY += 1;
    }
    var length = Math.sqrt(dirX * dirX + dirY * dirY);
    if (length > 0) {
      dirX /= length;
      dirY /= length;
    }
    if (Input.actionPressed('dodge')) {
      Player.startDodge(dirX, dirY);
    }
    var speed = BASE_MOVE_SPEED;
    var runLevel = Player.skills.running.level;
    if (runLevel >= 80) {
      speed *= 1.15;
    } else if (runLevel >= 40) {
      speed *= 1.10;
    } else if (runLevel >= 10) {
      speed *= 1.05;
    }
    var sprinting = Input.actionDown('sprint') && length > 0 && Player.hunger > 5;
    if (sprinting) {
      speed *= SPRINT_MULTIPLIER;
    }
    if (Player.hasBuff('speed')) {
      speed *= 1.5;
    }
    var moveX = dirX * speed;
    var moveY = dirY * speed;
    if (Player.dodgeTimer > 0) {
      moveX = Player.dodgeDirX * DODGE_SPEED;
      moveY = Player.dodgeDirY * DODGE_SPEED;
    }
    var oldX = Player.x;
    var oldY = Player.y;
    var nextX = Player.x + moveX * dt;
    if (Player.isPositionFree(nextX, Player.y)) {
      Player.x = nextX;
    }
    var nextY = Player.y + moveY * dt;
    if (Player.isPositionFree(Player.x, nextY)) {
      Player.y = nextY;
    }
    var moved = distance(oldX, oldY, Player.x, Player.y);
    Player.stats.distanceWalked += moved;
    Player.walkPhase += moved * 0.35;
    Player.footstepAccumulator += moved;
    if (Player.footstepAccumulator >= FOOTSTEP_DISTANCE) {
      Player.footstepAccumulator = 0;
      Audio.play('footstep', { gain: 0.7 });
    }
    Player.runningXpAccumulator += moved;
    if (Player.runningXpAccumulator >= RUNNING_XP_DISTANCE) {
      Player.runningXpAccumulator -= RUNNING_XP_DISTANCE;
      Player.addXp('running', 1);
    }
    if (dirX !== 0) {
      Player.facing = dirX > 0 ? 1 : -1;
    }
    Player.aimAngle = Math.atan2(Input.mouse.worldY - Player.y, Input.mouse.worldX - Player.x);
    if (Math.abs(Input.mouse.worldX - Player.x) > 2) {
      Player.facing = Input.mouse.worldX > Player.x ? 1 : -1;
    }
    var hungerRate = length > 0 ? (sprinting ? HUNGER_DRAIN_SPRINT : HUNGER_DRAIN_WALK) : HUNGER_DRAIN_IDLE;
    Player.hunger = Math.max(0, Player.hunger - hungerRate * dt);
    Camera.targetX = Player.x;
    Camera.targetY = Player.y;
    Audio.setListener(Player.x / TILE, Player.y / TILE);
    var ring = World.ringOf(Math.floor(Player.x / TILE), Math.floor(Player.y / TILE));
    if (ring >= 3 && World.stats.ring3Reached === 0) {
      World.stats.ring3Reached = 1;
      Player.toast('Кольцо 3: руины, лава и... алмазы?', 'info');
      Player.checkAchievementsSoon();
    }
  }

  /**
   * Голод, регенерация, таймеры кулдаунов.
   * @param {number} dt Масштабированный шаг.
   */
  function updateVitals(dt) {
    if (Player.hunger <= 0) {
      Player.starveTimer += dt;
      if (Player.starveTimer >= STARVE_INTERVAL) {
        Player.starveTimer = 0;
        Player.takeDamage(STARVE_DAMAGE);
        Player.toast('Голод грызёт тебя. Поешь!', 'warn');
      }
    } else {
      Player.starveTimer = 0;
    }
    if (Player.skills.vitality.level >= 80 && Player.hunger > 60) {
      Player.hp = Math.min(Player.maxHp, Player.hp + 0.5 * dt);
    }
    Player.invulnTimer = Math.max(0, Player.invulnTimer - dt);
    Player.eatCooldown = Math.max(0, Player.eatCooldown - dt);
    Player.pearlCooldown = Math.max(0, Player.pearlCooldown - dt);
    Player.dodgeCooldown = Math.max(0, Player.dodgeCooldown - dt);
    Player.dodgeTimer = Math.max(0, Player.dodgeTimer - dt);
    Player.blockedToastTimer = Math.max(0, Player.blockedToastTimer - dt);
    Player.swingCooldown = Math.max(0, Player.swingCooldown - dt);
    Player.swingTimer = Math.max(0, Player.swingTimer - dt);
  }

  /**
   * Пассивные ролевые события: Херобрина и друид корней.
   * @param {number} dt Масштабированный шаг.
   */
  function updateRoleplayTimers(dt) {
    Player.herobrineTimer += dt;
    if (Player.herobrineTimer >= HEROBRINE_ROLL_INTERVAL) {
      Player.herobrineTimer = 0;
      var biome = Lighting.biomeAt(Math.floor(Player.x / TILE), Math.floor(Player.y / TILE));
      if (biome === 4 && Math.random() < DATA.EASTER_EGGS.herobrineChance) {
        Player.herobrineSeen = true;
        Player.toast(DATA.EASTER_EGGS.herobrineMessage, 'egg');
        Audio.play('boss_roar', { gain: 0.3 });
        Particles.spawn({
          kind: 'glow',
          x: Player.x + (Math.random() - 0.5) * 120,
          y: Player.y - 40,
          size: 10, life: 1.2,
          r: 255, g: 255, b: 255, glow: true,
        });
        Events.emit('herobrineSighting', {});
      }
    }
    if (Player.skills.farming.level >= 80) {
      Player.druidTimer += dt;
      if (Player.druidTimer >= DRUID_BOOST_INTERVAL) {
        Player.druidTimer = 0;
        druidRootBoost();
      }
    }
  }

  /**
   * Перк «Друид корней»: дополнительный шанс разрастания рядом с игроком.
   */
  function druidRootBoost() {
    if (World.rootCount >= DATA.ROOT_DEFS.maxRoots || Math.random() >= DATA.ROOT_DEFS.spreadChance * 2) {
      return;
    }
    var ptx = Math.floor(Player.x / TILE);
    var pty = Math.floor(Player.y / TILE);
    for (var attempt = 0; attempt < 12; attempt++) {
      var rx = ptx + Math.floor(Math.random() * 11) - 5;
      var ry = pty + Math.floor(Math.random() * 11) - 5;
      var root = World.getObject(rx, ry);
      if (root && root.type === 'root') {
        var dir = Math.floor(Math.random() * 4);
        var nx = rx + [1, 0, -1, 0][dir];
        var ny = ry + [0, 1, 0, -1][dir];
        var tileId = World.getTile(nx, ny);
        if ((tileId === 'dirt' || tileId === 'grass') && !World.getObject(nx, ny)) {
          World.placeObject(nx, ny, { type: 'root', hp: DATA.ROOT_DEFS.hp, wild: true, spreadTimer: 0 });
          Particles.ancientRuneAtTile(nx, ny);
          return;
        }
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* ПАНЕЛИ И АВТОПАУЗА                                                      */
  /* ---------------------------------------------------------------------- */

  /**
   * Открывает панель (inventory/chest/furnace/machine/map/pause).
   * @param {string} type Тип панели.
   * @param {Object|null} obj Объект мира для панели.
   */
  Player.setPanel = function (type, obj) {
    this.openPanel = { type: type, obj: obj || null };
    Events.emit('panelChanged', { panel: this.openPanel });
  };

  /**
   * Закрывает панель с возвратом сетки крафта.
   */
  Player.closePanel = function () {
    if (!this.openPanel) {
      return;
    }
    if (this.openPanel.type === 'chest') {
      Audio.play('chest_close');
    }
    CraftingSystem.returnGridToInventory();
    this.openPanel = null;
    this.recipeBookOpen = false;
    Events.emit('panelChanged', { panel: null });
  };

  /**
   * Применение автопаузы: мир/враги/голод заморожены при открытых панелях.
   * Не конфликтует с автопаузой по visibilitychange из CK.Time.
   */
  function applyAutoPause() {
    var manualPause = Player.openPanel && Player.openPanel.type === 'pause';
    var panelPause = Player.openPanel !== null && Player.autoPause;
    var desired = manualPause || panelPause;
    if (desired && !Time.paused) {
      Time.setPaused(true);
      Player.pausedByPanel = true;
    } else if (!desired && Time.paused && Player.pausedByPanel && !Time.autoPausedNow) {
      Time.setPaused(false);
      Player.pausedByPanel = false;
    }
  }

  /**
   * Обработка UI-клавиш (работает и на паузе).
   */
  function handleInterfaceKeys() {
    if (Input.actionPressed('pause')) {
      if (Player.openPanel) {
        Player.closePanel();
      } else {
        Player.setPanel('pause', null);
        Audio.play('ui_click');
      }
      return;
    }
    if (Input.actionPressed('inventory')) {
      if (Player.openPanel && Player.openPanel.type === 'inventory') {
        Player.closePanel();
      } else if (!Player.openPanel) {
        Player.setPanel('inventory', null);
        Audio.play('ui_click');
      }
    }
    if (Input.actionPressed('map')) {
      if (Player.openPanel && Player.openPanel.type === 'map') {
        Player.closePanel();
      } else if (!Player.openPanel) {
        Player.setPanel('map', null);
        Audio.play('ui_click');
      }
    }
    if (Input.actionPressed('recipeBook') && Player.openPanel && Player.openPanel.type === 'inventory') {
      Player.recipeBookOpen = !Player.recipeBookOpen;
      Audio.play('ui_click');
      Events.emit('recipeBookToggled', { open: Player.recipeBookOpen });
    }
    if (Player.openPanel) {
      return;
    }
    var wheel = Input.mouse.wheelDelta;
    if (wheel !== 0) {
      Player.selectedHotbar = (Player.selectedHotbar + wheel + Player.hotbarSize) % Player.hotbarSize;
      Audio.play('ui_hover');
      Events.emit('hotbarChanged', { index: Player.selectedHotbar });
    }
    for (var digit = 1; digit <= 9; digit++) {
      if (Input.actionPressed('hotbar' + digit)) {
        Player.selectedHotbar = digit - 1;
        Events.emit('hotbarChanged', { index: Player.selectedHotbar });
      }
    }
    if (Input.actionPressed('hotbar0')) {
      Player.selectedHotbar = 9;
      Events.emit('hotbarChanged', { index: 9 });
    }
    if (Input.actionPressed('drop')) {
      var held = Player.getHeldItem();
      if (held) {
        var count = Input.actionDown('sprint') ? held.count : 1;
        var tx = Math.floor(Player.x / TILE) + Player.facing;
        var ty = Math.floor(Player.y / TILE);
        Player.dropGround(held.id, count, tx, ty);
        Player.removeItems(held.id, count);
        Audio.play('swing');
      }
    }
    if (Input.mouse.ctrlWheelDelta !== 0) {
      Camera.setScale(Camera.scale - Input.mouse.ctrlWheelDelta);
    }
    if (Input.actionPressed('zoomIn')) {
      Camera.setScale(Camera.scale + 1);
    }
    if (Input.actionPressed('zoomOut')) {
      Camera.setScale(Camera.scale - 1);
    }
  }

  /**
   * Игровые действия мышью и R (только когда мир не заморожен).
   * @param {number} dt Масштабированный шаг.
   */
  function handleGameActions(dt) {
    var target = Player.getInteractTarget();
    if (Input.actionPressed('rotate')) {
      var heldDef = Player.getHeldDef();
      if (heldDef && heldDef.toolType === 'wrench') {
        if (target.inReach) {
          Player.rotateMachine(target.tx, target.ty);
        }
      } else {
        Player.toast('Возьми гаечный ключ в руку для поворота (R).', 'info');
      }
    }
    if (Input.actionPressed('interact') && target.inReach && !FishingSystem.isActive()) {
      Player.interactWith(target.tx, target.ty);
    }
    if (Input.mouse.rightPressed && target.inReach && !FishingSystem.isActive()) {
      Player.useHeldItem(target.tx, target.ty);
    }
    if (FishingSystem.isActive()) {
      return;
    }
    if (Input.mouse.leftDown && target.inReach) {
      if (Player.swingCooldown <= 0) {
        var heldDef = Player.getHeldDef();
        var isWeapon = heldDef && heldDef.kind === 'weapon';
        var obj = World.getObject(target.tx, target.ty);
        var tileDef = World.getTileDef(target.tx, target.ty);
        if (isWeapon && !obj && !tileDef.breakable) {
          Player.performMeleeSwing();
        } else {
          Player.performMiningHit(target.tx, target.ty);
        }
        var tool = Player.getMiningTool();
        var speedBonus = Player.skills.mining.level >= 80 ? 1.25 : 1;
        Player.swingCooldown = BASE_SWING_SECONDS / (tool.speed * speedBonus);
        Player.swingTimer = 0.22;
      }
    } else if (Input.mouse.leftPressed) {
      Player.performMeleeSwing();
      Player.swingTimer = 0.22;
      Player.swingCooldown = BASE_SWING_SECONDS;
    }
  }

  /**
   * Главный кадровый апдейт игрока.
   * @param {number} rawDt Реальный dt кадра.
   */
  Player.update = function (rawDt) {
    if (!this.ready) {
      if (World.ready) {
        this.resetForNewWorld();
      } else {
        return;
      }
    }
    Input.updateWorldMouse();
    handleInterfaceKeys();
    if (this.openPanel && this.openPanel.obj &&
        World.getObject(this.openPanel.obj.x, this.openPanel.obj.y) !== this.openPanel.obj) {
      this.closePanel();
    }
    applyAutoPause();
    CraftingSystem.updateStationContext();
    var dt = Time.lastScaledDt;
    if (dt > 0 && !this.openPanel) {
      updateMovement(dt);
      updateVitals(dt);
      updateBuffs(dt);
      handleGameActions(dt);
      FishingSystem.update(dt);
      updateProjectiles(dt);
      updateAutoPickup(dt);
      updateRoleplayTimers(dt);
    } else if (dt > 0) {
      updateVitals(0);
    }
    this.achievementTimer += Time.lastRealDt;
    if (this.achievementTimer >= ACHIEVEMENT_CHECK_INTERVAL) {
      this.achievementTimer = 0;
      this.checkAchievements();
    }
    Lighting.playerInfo = {
      x: this.x / TILE,
      y: this.y / TILE,
      lantern: true,
      torchInHand: this.getHeldItem() !== null && this.getHeldItem().id === 'torch',
      buffs: {
        goldenRegen: this.hasBuff('regen'),
        glow: this.hasBuff('glow'),
      },
    };
  };

  /* ---------------------------------------------------------------------- */
  /* РЕНДЕР ИГРОКА                                                           */
  /* ---------------------------------------------------------------------- */

  /**
   * Тень игрока.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   */
  function drawPlayerShadow(ctx, px, py) {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(px, py + 6, 5, 2.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * Ноги с анимацией ходьбы.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   */
  function drawPlayerLegs(ctx, px, py) {
    var phase = Math.sin(Player.walkPhase);
    var legOffset = Math.abs(Player.vx) + Math.abs(Player.vy) > 0 ? phase * 2 : phase * 1.5;
    ctx.fillStyle = '#5a3a1a';
    ctx.fillRect(px - 4, py + 1 + Math.max(0, legOffset), 3, 5 - Math.max(0, legOffset));
    ctx.fillRect(px + 1, py + 1 + Math.max(0, -legOffset), 3, 5 - Math.max(0, -legOffset));
    ctx.fillStyle = '#3e4248';
    ctx.fillRect(px - 4, py + 5, 3, 1);
    ctx.fillRect(px + 1, py + 5, 3, 1);
    if (Player.equipment.feet === 'diamond_boots') {
      ctx.fillStyle = '#4fe3c1';
      ctx.fillRect(px - 4, py + 4, 3, 2);
      ctx.fillRect(px + 1, py + 4, 3, 2);
    }
  }

  /**
   * Торс с бронёй.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   */
  function drawPlayerTorso(ctx, px, py) {
    ctx.fillStyle = '#2a6a6e';
    ctx.fillRect(px - 5, py - 5, 10, 7);
    ctx.fillStyle = '#1e4a4e';
    ctx.fillRect(px - 5, py + 0, 10, 2);
    if (Player.equipment.chest === 'diamond_chestplate') {
      ctx.fillStyle = '#4fe3c1';
      ctx.fillRect(px - 5, py - 5, 10, 6);
      ctx.fillStyle = '#8ffff0';
      ctx.fillRect(px - 3, py - 4, 2, 2);
    }
    if (Player.equipment.legs === 'diamond_leggings') {
      ctx.fillStyle = '#2fb9a0';
      ctx.fillRect(px - 5, py + 0, 10, 2);
    }
    ctx.fillStyle = '#e8b898';
    ctx.fillRect(px - 6 * Player.facing, py - 4, 2, 5);
  }

  /**
   * Голова: обычная, шлем или ГОЛОВА КРИПЕРА.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   */
  function drawPlayerHead(ctx, px, py) {
    if (Player.equipment.head === 'creeper_head') {
      ctx.drawImage(GFX.getSprite('creeper_head'), px - 5, py - 15, 10, 10);
      return;
    }
    ctx.fillStyle = '#e8b898';
    ctx.fillRect(px - 4, py - 13, 8, 8);
    ctx.fillStyle = '#4a2e12';
    ctx.fillRect(px - 4, py - 13, 8, 2);
    ctx.fillStyle = '#ffffff';
    var eyeX = Player.facing > 0 ? px + 0 : px - 3;
    ctx.fillRect(eyeX, py - 10, 2, 2);
    ctx.fillRect(eyeX + 3 * Player.facing, py - 10, 2, 2);
    ctx.fillStyle = '#1a2238';
    ctx.fillRect(eyeX + (Player.facing > 0 ? 1 : 0), py - 10, 1, 2);
    ctx.fillRect(eyeX + 3 * Player.facing + (Player.facing > 0 ? 1 : 0), py - 10, 1, 2);
    if (Player.equipment.head === 'diamond_helmet') {
      ctx.fillStyle = '#4fe3c1';
      ctx.fillRect(px - 5, py - 14, 10, 4);
      ctx.fillRect(px - 5, py - 10, 2, 3);
      ctx.fillRect(px + 3, py - 10, 2, 3);
    } else if (Player.equipment.head === 'slime_crown') {
      ctx.drawImage(GFX.getSprite('slime_crown'), px - 6, py - 19, 12, 12);
    } else if (Player.equipment.head === 'fiber_cap') {
      ctx.fillStyle = '#4caf50';
      ctx.fillRect(px - 5, py - 14, 10, 3);
    } else {
      ctx.fillStyle = '#c99a1e';
      ctx.fillRect(px - 4, py - 14, 8, 2);
      ctx.fillStyle = '#ffe066';
      ctx.fillRect(px - 1 + Player.facing * 2, py - 14, 2, 2);
    }
  }

  /**
   * Предмет в руке с анимацией замаха.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} px Экранный X.
   * @param {number} py Экранный Y.
   */
  function drawHeldItem(ctx, px, py) {
    var held = Player.getHeldItem();
    if (!held) {
      return;
    }
    var def = DATA.ITEMS[held.id];
    var sprite = GFX.getSprite(def.sprite, def.palette);
    var swingProgress = Player.swingTimer > 0 ? (0.22 - Player.swingTimer) / 0.22 : 0;
    var swingAngle = Player.swingTimer > 0 ? Math.sin(swingProgress * Math.PI) * 1.1 - 0.4 : -0.3;
    ctx.save();
    ctx.translate(px + 5 * Player.facing, py - 3);
    ctx.scale(Player.facing, 1);
    ctx.rotate(swingAngle);
    ctx.drawImage(sprite, -2, -10, 11, 11);
    ctx.restore();
  }

  /**
   * Подсветка целевого тайла уголками.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderTargetHighlight(ctx, camX, camY) {
    if (Player.openPanel) {
      return;
    }
    Input.updateWorldMouse();
    var target = Player.getInteractTarget();
    var px = target.tx * TILE - camX;
    var py = target.ty * TILE - camY;
    var alpha = target.inReach ? 0.75 : 0.25;
    ctx.strokeStyle = target.inReach ? 'rgba(232,236,241,' + alpha + ')' : 'rgba(255,106,122,' + alpha + ')';
    ctx.lineWidth = 1;
    var corner = 4;
    ctx.beginPath();
    ctx.moveTo(px, py + corner);
    ctx.lineTo(px, py);
    ctx.lineTo(px + corner, py);
    ctx.moveTo(px + TILE - corner, py);
    ctx.lineTo(px + TILE, py);
    ctx.lineTo(px + TILE, py + corner);
    ctx.moveTo(px + TILE, py + TILE - corner);
    ctx.lineTo(px + TILE, py + TILE);
    ctx.lineTo(px + TILE - corner, py + TILE);
    ctx.moveTo(px + corner, py + TILE);
    ctx.lineTo(px, py + TILE);
    ctx.lineTo(px, py + TILE - corner);
    ctx.stroke();
  }

  /**
   * Процедурные трещины на добываемом тайле.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderTileCracks(ctx, camX, camY) {
    Input.updateWorldMouse();
    var target = Player.getInteractTarget();
    if (!target.inReach || !Input.mouse.leftDown) {
      return;
    }
    var flat = target.ty * World.SIZE + target.tx;
    if (flat < 0 || flat >= World.tileHp.length) {
      return;
    }
    var def = World.getTileDef(target.tx, target.ty);
    var progress = 0;
    if (def.breakable && def.hardness > 0) {
      progress = 1 - World.tileHp[flat] / def.hardness;
    } else if (Player.dismantleTarget === target.tx + ',' + target.ty) {
      var obj = World.getObject(target.tx, target.ty);
      var hardness = obj ? (DISMANTLE_HARDNESS[obj.type] || 12) : 12;
      progress = Player.dismantleProgress / hardness;
    }
    if (progress <= 0.05) {
      return;
    }
    var px = target.tx * TILE - camX;
    var py = target.ty * TILE - camY;
    var seed = hash2i(target.tx, target.ty, 17);
    var crackCount = Math.floor(progress * 5) + 1;
    ctx.strokeStyle = 'rgba(10,10,14,0.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = 0; i < crackCount; i++) {
      var sx = px + 3 + ((seed >> (i * 3)) % 10);
      var sy = py + 3 + ((seed >> (i * 2 + 4)) % 10);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + ((seed >> i) % 7) - 3, sy + ((seed >> (i + 2)) % 7) - 3);
    }
    ctx.stroke();
  }

  /**
   * Рендер снарядов-жемчужин.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X.
   * @param {number} camY Камера Y.
   */
  function renderProjectiles(ctx, camX, camY) {
    for (var i = 0; i < Player.projectiles.length; i++) {
      var pearl = Player.projectiles[i];
      var px = pearl.x - camX;
      var py = pearl.y - pearl.z - camY;
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.ellipse(px, pearl.y - camY + 2, 3, 1.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.drawImage(GFX.getSprite('ender_pearl'), px - 4, py - 4, 8, 8);
    }
  }

  /**
   * Полный рендер игрока и его мировых оверлеев.
   * @param {CanvasRenderingContext2D} ctx Контекст.
   * @param {number} camX Камера X (с тряской).
   * @param {number} camY Камера Y.
   */
  Player.render = function (ctx, camX, camY) {
    if (!this.ready) {
      return;
    }
    renderTargetHighlight(ctx, camX, camY);
    renderTileCracks(ctx, camX, camY);
    var px = Math.round(this.x - camX);
    var py = Math.round(this.y - camY);
    if (this.invulnTimer > 0 && Math.floor(Time.unscaledTime * 12) % 2 === 0) {
      return;
    }
    drawPlayerShadow(ctx, px, py);
    ctx.save();
    if (this.dodgeTimer > 0) {
      ctx.translate(px, py - 4);
      ctx.rotate((DODGE_DURATION - this.dodgeTimer) / DODGE_DURATION * Math.PI * 2 * this.facing);
      ctx.translate(-px, -(py - 4));
    }
    drawPlayerLegs(ctx, px, py);
    drawPlayerTorso(ctx, px, py);
    drawPlayerHead(ctx, px, py);
    drawHeldItem(ctx, px, py);
    ctx.restore();
    if (this.absorption > 0) {
      ctx.strokeStyle = 'rgba(255,220,120,0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py - 5, 10, 0, Math.PI * 2);
      ctx.stroke();
    }
    renderProjectiles(ctx, camX, camY);
  };

  /* ---------------------------------------------------------------------- */
  /* СОХРАНЕНИЕ / ЗАГРУЗКА                                                   */
  /* ---------------------------------------------------------------------- */

  /**
   * Снимок состояния игрока для сейва.
   * @returns {Object} Сериализуемое состояние.
   */
  Player.saveState = function () {
    CraftingSystem.returnGridToInventory();
    return {
      x: this.x,
      y: this.y,
      hp: this.hp,
      maxHp: this.maxHp,
      hunger: this.hunger,
      absorption: this.absorption,
      inventory: this.inventory,
      selectedHotbar: this.selectedHotbar,
      equipment: this.equipment,
      buffs: this.buffs,
      skills: this.skills,
      stats: this.stats,
      achievementsUnlocked: this.achievementsUnlocked,
      autoPause: this.autoPause,
    };
  };

  /**
   * Восстановление игрока из снимка.
   * @param {Object} snapshot Состояние.
   * @returns {boolean} Успех.
   */
  Player.loadState = function (snapshot) {
    if (!snapshot || !snapshot.inventory) {
      return false;
    }
    this.x = snapshot.x;
    this.y = snapshot.y;
    this.hp = snapshot.hp;
    this.maxHp = snapshot.maxHp || BASE_MAX_HP;
    this.hunger = snapshot.hunger;
    this.absorption = snapshot.absorption || 0;
    this.inventory = snapshot.inventory;
    this.selectedHotbar = snapshot.selectedHotbar || 0;
    this.equipment = snapshot.equipment || { head: null, chest: null, legs: null, feet: null };
    this.buffs = snapshot.buffs || {};
    this.skills = snapshot.skills || {};
    var skillIds = Object.keys(DATA.SKILLS);
    for (var i = 0; i < skillIds.length; i++) {
      if (!this.skills[skillIds[i]]) {
        this.skills[skillIds[i]] = { level: 1, xp: 0 };
      }
    }
    this.stats = snapshot.stats || this.stats;
    this.achievementsUnlocked = snapshot.achievementsUnlocked || {};
    this.setAutoPause(snapshot.autoPause !== false);
    this.projectiles.length = 0;
    this.openPanel = null;
    this.ready = true;
    Camera.snapTo(this.x, this.y);
    Audio.setListener(this.x / TILE, this.y / TILE);
    Events.emit('playerLoaded', {});
    return true;
  };

  /* ====================================================================== */
  /* СВЯЗЫВАНИЕ СОБЫТИЙ И АВТОЗАПУСК                                         */
  /* ====================================================================== */

  Events.on('worldReady', function onWorldReadyPlayer() {
    Player.resetForNewWorld();
  });

  Events.on('konamiCode', function onKonami() {
    var reward = DATA.EASTER_EGGS.konamiReward;
    Player.addItem(reward, 1);
    Player.toast('KONAMI! Получено: ' + DATA.ITEMS[reward].name, 'egg');
    Audio.play('achievement');
    Particles.levelUpColumn(Player.x, Player.y - 8);
  });

  Events.on('explosion', function onExplosionDamage(payload) {
    var ptx = Player.x / TILE;
    var pty = Player.y / TILE;
    var dist = distance(ptx, pty, payload.x, payload.y);
    if (dist <= payload.radius + 1) {
      var damage = Math.max(6, Math.round(34 * (1 - dist / (payload.radius + 1))));
      Player.takeDamage(damage, payload.x * TILE, payload.y * TILE);
    }
  });

  Events.on('smeltDone', function onSmeltCooking(payload) {
    if (payload.result === 'cooked_fish') {
      World.stats.mealsCooked += 1;
      Player.addXp('cooking', 4);
      Player.checkAchievementsSoon();
    }
  });

  Events.on('tileBroken', function onTileBrokenXp(payload) {
    if (payload.tileId === 'ore_diamond') {
      Player.toast(DATA.EASTER_EGGS.diamondExclaim, 'egg');
      Audio.play('crystal_chime');
    }
    Player.checkAchievementsSoon();
  });

  Events.on('rootBroken', function onRootBrokenAchievements() {
    Player.checkAchievementsSoon();
  });

  Events.on('cropHarvested', function onCropHarvestedAchievements() {
    Player.checkAchievementsSoon();
  });

  /**
   * Первичная инициализация подсистем ввода/камеры.
   */
  function bootstrapPlayerModule() {
    var canvas = document.getElementById('game-canvas');
    if (!canvas) {
      console.warn('[CK.Player] Холст #game-canvas не найден.');
      return;
    }
    loadPlayerSettings();
    initSkills();
    Input.init(canvas);
    Camera.init(canvas);
    if (World.ready) {
      Player.resetForNewWorld();
    }
  }

  bootstrapPlayerModule();
})();