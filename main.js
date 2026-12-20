/**
 * @file main.js
 * @description CORE CREEPER — шаг 5. Точка входа CK.Main: игровой цикл
 * frame(now) с try/catch и выводом ошибок на экран, главное меню,
 * новая игра, сохранение/загрузка в localStorage (ck_core_creeper_save_v1),
 * автосохранение каждые 60 секунд, автопауза мира в цикле,
 * runtime-ресурсы игрока (мана/выносливость/тринкеты) без правки player.js.
 *
 * СТРОГИЙ ПОРЯДОК КАДРА (аудит всех 7 файлов):
 *   Particles.update(rawDt)   -> единственный драйвер CK.Time.update
 *   UI.update(rawDt)          -> потребляет клики по виджетам
 *   Player.update(rawDt)      -> панели/автопауза через Time.setPaused
 *   Entities.update(rawDt)    -> читает Time.lastScaledDt
 *   World.updateTick(scaled)  -> 0 на паузе: мир полностью заморожен
 *   Lighting/Weather/Audio.update, Camera.update
 *   render: World -> Entities -> Player -> Fishing -> Particles -> Lighting -> UI
 *   Input.endFrame()
 */
window.CK = window.CK || {};

(function defineMainModule() {
  'use strict';

  var DATA = window.CK.DATA;
  var World = window.CK.World;
  var Events = window.CK.Events;
  var Time = window.CK.Time;
  var Player = window.CK.Player;
  var Entities = window.CK.Entities;
  var Lighting = window.CK.Lighting;
  var Particles = window.CK.Particles;
  var Weather = window.CK.WeatherEffects;
  var Audio = window.CK.Audio;
  var Camera = window.CK.Camera;
  var Input = window.CK.Input;
  var UI = window.CK.UI;
  var Fishing = window.CK.FishingSystem;

  /** @const {string} Ключ сохранения. */
  var SAVE_KEY = 'ck_core_creeper_save_v1';

  /** @const {number} Интервал автосохранения, секунд. */
  var AUTOSAVE_INTERVAL = 60;

  /** @const {number} Максимальный rawDt кадра. */
  var MAX_FRAME_DT = 0.1;

  /** @const {number} Версия формата сохранения. */
  var SAVE_VERSION = 1;

  /** @const {number} Стоимость переката в выносливости. */
  var DODGE_STAMINA_COST = 25;

  /** @const {number} Стоимость жемчуга в мане. */
  var PEARL_MANA_COST = 10;

  /** @const {number} Регенерация маны в секунду. */
  var MANA_REGEN = 4;

  /** @const {number} Регенерация выносливости в секунду. */
  var STAMINA_REGEN = 16;

  /**
   * Точка входа игры.
   * @namespace
   */
  var Main = {
    mode: 'menu',
    halted: false,
    lastNow: 0,
    autosaveTimer: 0,
    frameCount: 0,
    fps: 0,
    fpsTimer: 0,
    canvas: null,
    ctx: null,
    prevDodgeCooldown: 0,
    prevPearlCount: 0,
    originalDodge: null,
    originalPearl: null,
    bootSeed: 20261220,
  };
  window.CK.Main = Main;

  /* ====================================================================== */
  /* RUNTIME-РЕСУРСЫ ИГРОКА (расширение без правки player.js)                */
  /* ====================================================================== */

  /**
   * Навешивает ману/выносливость/тринкеты и оборачивает перекат/жемчуг.
   */
  function attachPlayerResources() {
    if (Player.maxMana === undefined) {
      Player.maxMana = 50;
      Player.mana = 50;
    }
    if (Player.maxStamina === undefined) {
      Player.maxStamina = 100;
      Player.stamina = 100;
    }
    if (!Player.trinkets) {
      Player.trinkets = [null, null];
    }
    if (!Main.originalDodge) {
      Main.originalDodge = Player.startDodge;
      Player.startDodge = function (dirX, dirY) {
        if (Player.stamina < DODGE_STAMINA_COST) {
          Player.toast('Мало сил для переката!', 'warn');
          return;
        }
        if (Player.dodgeCooldown > 0) {
          return;
        }
        Player.stamina -= DODGE_STAMINA_COST;
        Main.originalDodge.call(Player, dirX, dirY);
      };
    }
    if (!Main.originalPearl) {
      Main.originalPearl = Player.throwEnderPearl;
      Player.throwEnderPearl = function () {
        if (Player.mana < PEARL_MANA_COST) {
          Player.toast('Мана иссякла. Жемчуг не слушается.', 'warn');
          return false;
        }
        var thrown = Main.originalPearl.call(Player);
        if (thrown) {
          Player.mana -= PEARL_MANA_COST;
        }
        return thrown;
      };
    }
  }

  /**
   * Тик регенерации ресурсов (только когда мир не заморожен).
   * @param {number} dt Масштабированный шаг.
   */
  function updateResources(dt) {
    if (dt <= 0) {
      return;
    }
    Player.mana = Math.min(Player.maxMana, Player.mana + MANA_REGEN * dt);
    var moving = Input.actionDown('moveUp') || Input.actionDown('moveDown') ||
      Input.actionDown('moveLeft') || Input.actionDown('moveRight');
    var sprinting = moving && Input.actionDown('sprint') && !Player.openPanel;
    if (sprinting && Player.stamina > 0) {
      Player.stamina = Math.max(0, Player.stamina - 10 * dt);
    } else {
      Player.stamina = Math.min(Player.maxStamina, Player.stamina + STAMINA_REGEN * dt);
    }
  }

  /* ====================================================================== */
  /* СОХРАНЕНИЕ / ЗАГРУЗКА                                                   */
  /* ====================================================================== */

  /**
   * Есть ли сохранение в localStorage.
   * @returns {boolean} Существует.
   */
  Main.hasSave = function () {
    try {
      return window.localStorage.getItem(SAVE_KEY) !== null;
    } catch (err) {
      return false;
    }
  };

  /**
   * Полное сохранение игры.
   * @returns {boolean} Успех.
   */
  Main.saveGame = function () {
    if (Main.mode !== 'playing' || !World.ready) {
      Player.toast('Сохранять нечего — начни игру.', 'info');
      return false;
    }
    try {
      UI.returnCursor();
      var snapshot = {
        version: SAVE_VERSION,
        timestamp: Date.now(),
        world: World.saveState(),
        player: Player.saveState(),
        entities: Entities.serialize(),
        fog: Lighting.exportFog(),
        resources: {
          mana: Player.mana,
          stamina: Player.stamina,
          trinkets: Player.trinkets,
        },
        cameraScale: Camera.scale,
      };
      window.localStorage.setItem(SAVE_KEY, JSON.stringify(snapshot));
      Player.toast('Игра сохранена.', 'info');
      Audio.play('craft');
      Events.emit('gameSaved', { timestamp: snapshot.timestamp });
      return true;
    } catch (err) {
      console.error('[CK.Main] Ошибка сохранения:', err);
      Player.toast('Ошибка сохранения: ' + err.message, 'warn');
      return false;
    }
  };

  /**
   * Загрузка сохранения.
   * @returns {boolean} Успех.
   */
  Main.loadGame = function () {
    try {
      var raw = window.localStorage.getItem(SAVE_KEY);
      if (!raw) {
        Player.toast('Сохранение не найдено.', 'warn');
        return false;
      }
      var snapshot = JSON.parse(raw);
      if (!snapshot || snapshot.version !== SAVE_VERSION) {
        Player.toast('Сохранение несовместимо.', 'warn');
        return false;
      }
      UI.returnCursor();
      var loaded = World.loadState(snapshot.world);
      if (!loaded) {
        Player.toast('Мир в сохранении повреждён.', 'warn');
        return false;
      }
      Lighting.importFog(snapshot.fog || []);
      Player.loadState(snapshot.player);
      Entities.deserialize(snapshot.entities);
      attachPlayerResources();
      if (snapshot.resources) {
        Player.mana = snapshot.resources.mana !== undefined ? snapshot.resources.mana : Player.maxMana;
        Player.stamina = snapshot.resources.stamina !== undefined ? snapshot.resources.stamina : Player.maxStamina;
        Player.trinkets = snapshot.resources.trinkets || [null, null];
      }
      if (snapshot.cameraScale) {
        Camera.setScale(snapshot.cameraScale);
      }
      Main.mode = 'playing';
      Main.autosaveTimer = 0;
      Player.closePanel();
      Player.toast('Игра загружена. С возвращением!', 'info');
      Audio.play('achievement');
      Events.emit('gameLoaded', {});
      return true;
    } catch (err) {
      console.error('[CK.Main] Ошибка загрузки:', err);
      Player.toast('Ошибка загрузки: ' + err.message, 'warn');
      return false;
    }
  };

  /**
   * Новая игра с случайным сидом.
   */
  Main.newGame = function () {
    UI.returnCursor();
    var seed = (Date.now() ^ Math.floor(Math.random() * 0xFFFFFF)) >>> 0;
    World.init(seed);
    attachPlayerResources();
    Player.mana = Player.maxMana;
    Player.stamina = Player.maxStamina;
    Player.trinkets = [null, null];
    Main.mode = 'playing';
    Main.autosaveTimer = 0;
    Main.prevDodgeCooldown = 0;
    Player.toast('Добро пожаловать в CORE CREEPER! E — Ядро, Tab — крафт.', 'info');
    Player.toast('Совет: 4 дерева в кармане = верстак. Корни = бесконечное дерево.', 'info');
    Audio.play('rune_hum');
    Events.emit('gameStarted', { seed: seed });
  };

  /**
   * Возврат в главное меню (с автосохранением).
   */
  Main.returnToMenu = function () {
    if (Main.mode === 'playing') {
      Main.saveGame();
    }
    Player.closePanel();
    UI.victoryShown = false;
    Main.mode = 'menu';
    Audio.setCombat(false);
  };

  /* ====================================================================== */
  /* ИНИЦИАЛИЗАЦИЯ                                                           */
  /* ====================================================================== */

  /**
   * Скрывает DOM-экран загрузки из index.html.
   */
  function hideLoadingScreen() {
    var screen = document.getElementById('loading-screen');
    if (!screen) {
      return;
    }
    var fill = document.getElementById('loading-bar-fill');
    var status = document.getElementById('loading-status');
    if (fill) {
      fill.style.width = '100%';
    }
    if (status) {
      status.textContent = 'CORE CREEPER готов. Приятной игры!';
    }
    screen.classList.add('loading-done');
    window.setTimeout(function () {
      screen.style.display = 'none';
    }, 700);
  }

  /**
   * Первичная загрузка: холст, ресурсы, события, цикл.
   */
  Main.boot = function () {
    Main.canvas = document.getElementById('game-canvas');
    if (!Main.canvas) {
      console.error('[CK.Main] #game-canvas не найден.');
      return;
    }
    Main.ctx = Main.canvas.getContext('2d');
    Camera.init(Main.canvas);
    attachPlayerResources();
    hideLoadingScreen();
    window.addEventListener('beforeunload', function () {
      if (Main.mode === 'playing') {
        try {
          UI.returnCursor();
          var snapshot = {
            version: SAVE_VERSION,
            timestamp: Date.now(),
            world: World.saveState(),
            player: Player.saveState(),
            entities: Entities.serialize(),
            fog: Lighting.exportFog(),
            resources: { mana: Player.mana, stamina: Player.stamina, trinkets: Player.trinkets },
            cameraScale: Camera.scale,
          };
          window.localStorage.setItem(SAVE_KEY, JSON.stringify(snapshot));
        } catch (err) {
          console.warn('[CK.Main] Автосохранение при выходе не удалось:', err.message);
        }
      }
    });
    Main.lastNow = performance.now();
    window.requestAnimationFrame(Main.frame);
  };

  /* ====================================================================== */
  /* ИГРОВОЙ ЦИКЛ                                                            */
  /* ====================================================================== */

  /**
   * Главный кадр. Весь мир защищён try/catch: ошибка выводится на экран.
   * @param {number} now Метка времени requestAnimationFrame.
   */
  Main.frame = function (now) {
    if (Main.halted) {
      return;
    }
    try {
      var rawDt = (now - Main.lastNow) / 1000;
      Main.lastNow = now;
      if (!isFinite(rawDt) || rawDt < 0) {
        rawDt = 0;
      }
      if (rawDt > MAX_FRAME_DT) {
        rawDt = MAX_FRAME_DT;
      }
      Main.frameCount += 1;
      Main.fpsTimer += rawDt;
      if (Main.fpsTimer >= 1) {
        Main.fps = Main.frameCount;
        Main.frameCount = 0;
        Main.fpsTimer = 0;
      }
      if (Main.mode === 'menu') {
        frameMenu(rawDt);
      } else {
        framePlaying(rawDt);
      }
      Input.endFrame();
    } catch (err) {
      Main.halted = true;
      console.error('[CK.Main] Фатальная ошибка кадра:', err);
      renderFatalError(err);
      return;
    }
    window.requestAnimationFrame(Main.frame);
  };

  /**
   * Кадр главного меню: только частицы, UI и камера.
   * @param {number} rawDt Реальный dt.
   */
  function frameMenu(rawDt) {
    Input.updateWorldMouse();
    Particles.update(rawDt);
    UI.update(rawDt);
    Audio.update(rawDt);
    var ctx = Main.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    UI.render(ctx);
  }

  /**
   * Кадр игры с автопаузой мира.
   * @param {number} rawDt Реальный dt.
   */
  function framePlaying(rawDt) {
    Particles.update(rawDt);
    UI.update(rawDt);
    Player.update(rawDt);
    Entities.update(rawDt);
    var worldPaused = Time.isFrozen() || UI.pauseOpen ||
      (Player.autoPause && Player.openPanel !== null);
    var scaledDt = worldPaused ? 0 : Time.lastScaledDt;
    World.updateTick(scaledDt);
    var worldViewW = Math.ceil(Camera.viewW / Camera.scale);
    var worldViewH = Math.ceil(Camera.viewH / Camera.scale);
    var centerCamX = Math.round(Player.x - worldViewW / 2);
    var centerCamY = Math.round(Player.y - worldViewH / 2);
    Lighting.update(rawDt, centerCamX, centerCamY, worldViewW, worldViewH, Lighting.playerInfo);
    Weather.update(rawDt, centerCamX, centerCamY, worldViewW, worldViewH);
    Audio.update(rawDt);
    updateResources(scaledDt);
    Camera.update();
    Main.autosaveTimer += rawDt;
    if (Main.autosaveTimer >= AUTOSAVE_INTERVAL) {
      Main.autosaveTimer = 0;
      Main.saveGame();
      Player.toast('Автосохранение выполнено.', 'info');
    }
    renderPlaying();
  }

  /**
   * Полный рендер игрового кадра в аудированном порядке слоёв.
   */
  function renderPlaying() {
    var ctx = Main.ctx;
    var z = Camera.scale;
    var worldViewW = Math.ceil(Camera.viewW / z);
    var worldViewH = Math.ceil(Camera.viewH / z);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#07080c';
    ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);

    ctx.save();
    ctx.scale(z, z);
    var centerCamX = Math.round(Player.x - worldViewW / 2) + Camera.shakeX;
    var centerCamY = Math.round(Player.y - worldViewH / 2) + Camera.shakeY;
    World.render(ctx, centerCamX, centerCamY, worldViewW, worldViewH, Time.gameTime);
    Entities.render(ctx, centerCamX, centerCamY);
    Player.render(ctx, centerCamX, centerCamY);
    Fishing.render(ctx, centerCamX, centerCamY);
    Particles.render(ctx, centerCamX, centerCamY, worldViewW, worldViewH);
    Lighting.render(ctx, centerCamX, centerCamY, worldViewW, worldViewH);
    ctx.restore();

    UI.render(ctx);
    ctx.font = '11px "Courier New", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(180,200,220,0.75)';
    ctx.fillText('FPS ' + Main.fps + ' · сид ' + World.seed, 8, Camera.viewH - 18);
  }


  /**
   * Рисует фатальную ошибку прямо на холсте (защита цикла).
   * @param {Error} err Ошибка.
   */
  function renderFatalError(err) {
    try {
      var ctx = Main.ctx;
      ctx.fillStyle = '#07080c';
      ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);
      ctx.font = 'bold 10px "Courier New", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#e03a4e';
      ctx.fillText('CORE CREEPER: ОШИБКА ИГРОВОГО ЦИКЛА', 10, 10);
      ctx.font = '8px "Courier New", monospace';
      ctx.fillStyle = '#cfd6e4';
      var message = String(err && err.message ? err.message : err);
      ctx.fillText(message.slice(0, 90), 10, 28);
      if (err && err.stack) {
        var lines = String(err.stack).split('\n');
        for (var i = 0; i < Math.min(6, lines.length); i++) {
          ctx.fillStyle = '#7a8fa3';
          ctx.fillText(lines[i].slice(0, 100), 10, 44 + i * 11);
        }
      }
      ctx.fillStyle = '#f5c542';
      ctx.fillText('Обнови страницу (F5). Прогресс сохранён автосейвом.', 10, 120);
    } catch (renderErr) {
      console.error('[CK.Main] Не удалось вывести ошибку на экран:', renderErr);
    }
  }

  /* ====================================================================== */
  /* СОБЫТИЯ ЖИЗНЕННОГО ЦИКЛА                                                */
  /* ====================================================================== */

  Events.on('gameWon', function () {
    Audio.setCombat(false);
    if (Main.mode === 'playing') {
      Main.saveGame();
    }
  });

  Events.on('bossSpawned', function () {
    if (Main.mode === 'playing') {
      Main.autosaveTimer = Math.min(Main.autosaveTimer, AUTOSAVE_INTERVAL - 10);
    }
  });

  Events.on('audioUnlocked', function () {
    if (Main.mode === 'menu') {
      Audio.play('rune_hum', { gain: 0.5 });
    }
  });

  /**
   * Запуск после загрузки всех семи скриптов.
   */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      Main.boot();
    });
  } else {
    Main.boot();
  }
})();