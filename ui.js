/**
 * @file ui.js
 * @description CORE CREEPER — шаг 5. Полностью Canvas-интерфейс CK.UI:
 * HUD (HP с белым шлейфом, мана, сытость, выносливость, баффы, хотбар,
 * миникарта 170x170, босс-бар, рыбалка, тосты), окно персонажа с сеткой
 * крафта 3x3 и Книгой рецептов, навыки, энциклопедия/бестиарий, достижения,
 * окна сундука/печи/машин/Ядра, карта, пауза, главное меню, тултипы.
 * Координаты — внутренние пиксели холста. Зависимости: шаги 1–4.
 */
window.CK = window.CK || {};

(function defineUIModule() {
  'use strict';

  var DATA = window.CK.DATA;
  var World = window.CK.World;
  var Events = window.CK.Events;
  var Time = window.CK.Time;
  var GFX = window.CK.GFX;
  var Player = window.CK.Player;
  var Entities = window.CK.Entities;
  var Crafting = window.CK.CraftingSystem;
  var Fishing = window.CK.FishingSystem;
  var Input = window.CK.Input;
  var Camera = window.CK.Camera;
  var Audio = window.CK.Audio;
  var Particles = window.CK.Particles;

  /* ====================================================================== */
  /* КОНСТАНТЫ СТИЛЯ                                                         */
  /* ====================================================================== */

  var COLOR_BG = '#07080c';
  var COLOR_PANEL = 'rgba(12,14,20,0.96)';
  var COLOR_PANEL_LIGHT = 'rgba(20,23,32,0.96)';
  var COLOR_BORDER = '#3e4248';
  var COLOR_BORDER_LIGHT = '#55636f';
  var COLOR_TEXT = '#cfd6e4';
  var COLOR_TEXT_DIM = '#7a8fa3';
  var COLOR_TEXT_FAINT = '#55636f';
  var COLOR_ACCENT = '#7fe7ff';
  var COLOR_GOLD = '#f5c542';
  var COLOR_GREEN = '#4caf50';
  var COLOR_RED = '#e03a4e';
  var COLOR_HP = '#e03a4e';
  var COLOR_HP_TRAIL = '#f5f0e5';
  var COLOR_MANA = '#3fb9d9';
  var COLOR_HUNGER = '#e07a3a';
  var COLOR_STAMINA = '#4caf50';
  var COLOR_SLOT = '#12141c';
  var COLOR_SLOT_HOVER = '#1a1d28';
  var COLOR_SLOT_LOCKED = '#0a0c12';

  var FONT_SMALL = '11px "Courier New", monospace';
  var FONT_NORMAL = '13px "Courier New", monospace';
  var FONT_BOLD = 'bold 13px "Courier New", monospace';
  var FONT_TITLE = 'bold 16px "Courier New", monospace';
  var FONT_LOGO = 'bold 38px "Courier New", monospace';

  var HUD_SLOT = 42;
  var PANEL_SLOT = 16;
  var PANEL_GAP = 2;
  var CRAFT_SLOT = 22;
  var MINIMAP_SIZE = 170;
  var PANEL_W = 470;
  var PANEL_H = 316;
  var BOOK_ROW_H = 17;
  var TOAST_LIFE = 4.2;
  var MAX_TOASTS = 5;
  var FISH_ZONE_LOW = 30;
  var FISH_ZONE_HIGH = 75;
  var FISH_STAMINA_MAX = 165;

  var BUFF_ICONS = {
    regen: { sprite: 'golden_apple', palette: null },
    speed: { sprite: 'stew', palette: 'ender' },
    mining: { sprite: 'stew', palette: 'gold' },
    glow: { sprite: 'stew', palette: 'glow' },
  };

  var RECIPE_CATEGORIES = ['Все', 'Инструменты', 'Оружие', 'Броня', 'База', 'Автоматизация', 'Еда', 'Пасхалки'];

  var EGG_RESULTS = {
    diamond_pickaxe: true, diamond_sword: true, diamond_helmet: true,
    diamond_chestplate: true, diamond_leggings: true, diamond_boots: true,
    diamond_block: true, golden_apple: true, enchanted_golden_apple: true,
    golden_carrot: true, ender_pearl: true, tnt: true, creeper_head: true,
    music_disc: true, lantern: true, compass: true, creeper_gunpowder: true,
    root_seed: true,
  };

  /* ====================================================================== */
  /* СОСТОЯНИЕ UI                                                            */
  /* ====================================================================== */

  var UI = {
    cursorStack: null,
    toasts: [],
    hpTrail: 100,
    damageFlash: 0,
    activeTab: 'craft',
    encycloTab: 'items',
    encycloPage: 0,
    bookCategory: 0,
    bookSearch: '',
    searchFocused: false,
    bookScroll: 0,
    hoverTooltip: null,
    uiScale: 1,
    panelOffsetX: 0,
    panelOffsetY: 0,
    minimapCanvas: null,
    minimapTimer: 0,
    fogMaskCanvas: null,
    fogMaskTimer: 0,
    landmarkCache: null,
    menuTipIndex: 0,
    menuTipTimer: 0,
    menuParticlesTimer: 0,
    victoryShown: false,
    sliderDrag: null,
    lastHoverButton: '',
    pauseOpen: false,
    frameButtons: [],
    hoverTooltip: null,
    uiScale: 1,
    hotbarSizePx: 42,
  };
  window.CK.UI = UI;

  /* ====================================================================== */
  /* БАЗОВЫЕ ПРИМИТИВЫ РИСОВАНИЯ                                             */
  /* ====================================================================== */

  function clamp(value, min, max) {
    if (value < min) {
      return min;
    }
    if (value > max) {
      return max;
    }
    return value;
  }

  function pointInRect(px, py, rect) {
    return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
  }

  function drawRect(ctx, x, y, w, h, fill, border) {
    ctx.fillStyle = fill;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w) - 1, Math.round(h) - 1);
    }
  }

  function drawText(ctx, text, x, y, color, font, align) {
    ctx.font = font || FONT_NORMAL;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = color || COLOR_TEXT;
    ctx.fillText(text, Math.round(x), Math.round(y));
  }

  function drawTextShadow(ctx, text, x, y, color, font, align) {
    ctx.font = font || FONT_NORMAL;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(7,8,12,0.9)';
    ctx.fillText(text, Math.round(x) + 1, Math.round(y) + 1);
    ctx.fillStyle = color || COLOR_TEXT;
    ctx.fillText(text, Math.round(x), Math.round(y));
  }

  function truncateText(ctx, text, maxWidth, font) {
    ctx.font = font || FONT_NORMAL;
    if (ctx.measureText(text).width <= maxWidth) {
      return text;
    }
    var result = text;
    while (result.length > 1 && ctx.measureText(result + '…').width > maxWidth) {
      result = result.slice(0, -1);
    }
    return result + '…';
  }

  function drawPanelBox(ctx, x, y, w, h, title) {
    drawRect(ctx, x, y, w, h, COLOR_PANEL, COLOR_BORDER);
    drawRect(ctx, x + 1, y + 1, w - 2, 12, COLOR_PANEL_LIGHT, null);
    if (title) {
      drawText(ctx, title, x + 5, y + 3, COLOR_ACCENT, FONT_BOLD);
    }
  }

  function drawBar(ctx, x, y, w, h, ratio, color, trailRatio) {
    drawRect(ctx, x, y, w, h, '#0a0c12', COLOR_BORDER);
    if (trailRatio !== undefined && trailRatio > ratio) {
      ctx.fillStyle = COLOR_HP_TRAIL;
      ctx.fillRect(Math.round(x + 1), Math.round(y + 1),
        Math.round((w - 2) * clamp(trailRatio, 0, 1)), Math.round(h - 2));
    }
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x + 1), Math.round(y + 1),
      Math.round((w - 2) * clamp(ratio, 0, 1)), Math.round(h - 2));
  }

  function itemDef(itemId) {
    return Entities.getItemDef(itemId);
  }

  function drawItemIcon(ctx, stack, x, y, size) {
    if (!stack) {
      return;
    }
    var def = itemDef(stack.id);
    if (!def) {
      return;
    }
    var sprite = GFX.getSprite(def.sprite, def.palette);
    ctx.drawImage(sprite, Math.round(x), Math.round(y), size, size);
  }

  function drawSlot(ctx, rect, stack, opts) {
    var options = opts || {};
    var fill = COLOR_SLOT;
    if (options.locked) {
      fill = COLOR_SLOT_LOCKED;
    } else if (options.hover) {
      fill = COLOR_SLOT_HOVER;
    }
    drawRect(ctx, rect.x, rect.y, rect.w, rect.h, fill,
      options.selected ? COLOR_ACCENT : (options.hover ? COLOR_BORDER_LIGHT : COLOR_BORDER));
    if (options.locked) {
      ctx.strokeStyle = 'rgba(62,66,72,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (var d = -rect.h; d < rect.w; d += 4) {
        ctx.moveTo(rect.x + d, rect.y + rect.h);
        ctx.lineTo(rect.x + d + rect.h, rect.y);
      }
      ctx.stroke();
      return;
    }
    if (stack) {
      drawItemIcon(ctx, stack, rect.x + 2, rect.y + 2, rect.w - 4);
      if (stack.count > 1) {
        drawTextShadow(ctx, String(stack.count), rect.x + rect.w - 2, rect.y + rect.h - 8,
          '#e8ecf1', FONT_SMALL, 'right');
      }
    }
    if (options.label) {
      drawText(ctx, options.label, rect.x + rect.w / 2, rect.y + rect.h / 2 - 3,
        COLOR_TEXT_FAINT, FONT_SMALL, 'center');
    }
  }

  function registerButton(id, rect, onClick, enabled) {
    UI.frameButtons.push({ id: id, rect: rect, onClick: onClick, enabled: enabled !== false });
  }

  function drawButton(ctx, id, rect, label, onClick, opts) {
    var options = opts || {};
    var mx = Input.mouse.canvasX;
    var my = Input.mouse.canvasY;
    var local = options.localMouse || { x: mx, y: my };
    var hover = pointInRect(local.x, local.y, rect);
    var enabled = options.enabled !== false;
    var fill = !enabled ? '#0c0e14' : (hover ? '#1e2230' : '#141722');
    var border = !enabled ? '#2a2d33' : (hover ? COLOR_ACCENT : COLOR_BORDER_LIGHT);
    var textColor = !enabled ? COLOR_TEXT_FAINT : (options.color || COLOR_TEXT);
    drawRect(ctx, rect.x, rect.y, rect.w, rect.h, fill, border);
    drawText(ctx, label, rect.x + rect.w / 2, rect.y + rect.h / 2 - 4, textColor, FONT_BOLD, 'center');
    registerButton(id, rect, onClick, enabled);
    if (hover && enabled && UI.lastHoverButton !== id) {
      UI.lastHoverButton = id;
      Audio.play('ui_hover');
    }
    return hover;
  }

  /* ====================================================================== */
  /* ТОСТЫ И СОБЫТИЯ                                                         */
  /* ====================================================================== */

  function pushToast(text, kind) {
    UI.toasts.push({ text: text, kind: kind || 'info', life: TOAST_LIFE, maxLife: TOAST_LIFE });
    if (UI.toasts.length > MAX_TOASTS + 3) {
      UI.toasts.shift();
    }
  }

  Events.on('toast', function (payload) {
    pushToast(payload.text, payload.kind);
  });

  Events.on('achievementUnlocked', function (payload) {
    pushToast('ДОСТИЖЕНИЕ: ' + payload.def.name, 'achievement');
  });

  Events.on('bossDefeated', function (payload) {
    pushToast('ПОБЕДА: ' + payload.name, 'achievement');
  });

  Events.on('soulCollected', function (payload) {
    var def = itemDef(payload.id);
    if (def) {
      pushToast('Трофей: ' + def.name, 'achievement');
    }
  });

  Events.on('playerDamaged', function () {
    UI.damageFlash = 0.35;
  });

  Events.on('gameWon', function () {
    UI.victoryShown = true;
  });

  Events.on('panelChanged', function (payload) {
    if (!payload.panel) {
      returnCursorToInventory();
      UI.searchFocused = false;
    } else {
      UI.bookScroll = 0;
    }
  });

  Events.on('worldReady', function () {
    UI.landmarkCache = null;
    UI.minimapCanvas = null;
    UI.fogMaskCanvas = null;
    UI.hpTrail = Player.maxHp;
    UI.victoryShown = false;
  });

  function returnCursorToInventory() {
    if (!UI.cursorStack) {
      return;
    }
    var remainder = Player.addItem(UI.cursorStack.id, UI.cursorStack.count);
    if (remainder > 0) {
      Player.dropGround(UI.cursorStack.id, remainder,
        Math.floor(Player.x / 16), Math.floor(Player.y / 16));
    }
    UI.cursorStack = null;
  }

  /* ====================================================================== */
  /* ТУЛТИПЫ                                                                 */
  /* ====================================================================== */

  function setTooltip(tooltip) {
    UI.hoverTooltip = tooltip;
  }

  function buildItemTooltip(stack) {
    var def = itemDef(stack.id);
    if (!def) {
      return null;
    }
    var lines = [];
    lines.push({ text: def.name, color: COLOR_GOLD, font: FONT_BOLD });
    lines.push({ text: kindName(def.kind), color: COLOR_TEXT_DIM });
    if (def.damage) {
      lines.push({ text: 'Урон: ' + def.damage, color: COLOR_RED });
    }
    if (def.power) {
      lines.push({ text: 'Сила: ' + def.power + '  Тир: ' + def.tier, color: COLOR_ACCENT });
    }
    if (def.defense) {
      lines.push({ text: 'Защита: ' + def.defense, color: COLOR_ACCENT });
    }
    if (def.heal) {
      lines.push({ text: 'Лечит: ' + def.heal + ' HP', color: COLOR_GREEN });
    }
    lines.push({ text: def.desc, color: COLOR_TEXT_DIM, wrap: 34 });
    if (stack.count > 1) {
      lines.push({ text: 'В стаке: ' + stack.count, color: COLOR_TEXT });
    }
    return { lines: lines };
  }

  function kindName(kind) {
    var names = {
      material: 'Материал', tool: 'Инструмент', weapon: 'Оружие', armor: 'Броня',
      food: 'Еда', seed: 'Семя', potion: 'Зелье', placeable: 'Постройка', special: 'Особое',
    };
    return names[kind] || kind;
  }

  function buildRecipeTooltip(recipeId) {
    var recipe = DATA.RECIPES[recipeId];
    var def = itemDef(recipe.result);
    var lines = [];
    lines.push({ text: def.name + ' ×' + recipe.count, color: COLOR_GOLD, font: FONT_BOLD });
    lines.push({ text: 'Станок: ' + stationName(recipe.station), color: COLOR_TEXT_DIM });
    lines.push({ text: recipe.shapeless ? 'Без формы (набор)' : 'Точный шаблон', color: COLOR_TEXT_FAINT });
    lines.push({ text: 'Клик — выложить · Shift — всё сразу', color: COLOR_ACCENT });
    return { lines: lines, grid: recipe.grid };
  }

  function stationName(station) {
    var names = {
      hand: 'Карман 2×2', workbench1: 'Дерев. верстак', workbench2: 'Медный верстак',
      furnace: 'Печь', anvil: 'Наковальня', alchemy_table: 'Алхим. стол', cooking_pot: 'Котелок',
    };
    return names[station] || station;
  }

  function renderTooltip(ctx) {
    var tooltip = UI.hoverTooltip;
    if (!tooltip) {
      return;
    }
    var width = 150;
    var lineCount = 0;
    var i;
    for (i = 0; i < tooltip.lines.length; i++) {
      var line = tooltip.lines[i];
      lineCount += line.wrap ? Math.ceil(line.text.length / line.wrap) : 1;
    }
    var height = lineCount * 9 + 8;
    if (tooltip.grid) {
      height += 40;
    }
    var x = clamp(Input.mouse.canvasX + 10, 2, Camera.viewW - width - 2);
    var y = clamp(Input.mouse.canvasY + 10, 2, Camera.viewH - height - 2);
    drawRect(ctx, x, y, width, height, 'rgba(7,8,12,0.95)', COLOR_BORDER_LIGHT);
    var cursorY = y + 4;
    for (i = 0; i < tooltip.lines.length; i++) {
      var entry = tooltip.lines[i];
      if (entry.wrap) {
        var words = entry.text.split(' ');
        var current = '';
        for (var w = 0; w < words.length; w++) {
          if ((current + ' ' + words[w]).length > entry.wrap) {
            drawText(ctx, current, x + 5, cursorY, entry.color, FONT_SMALL);
            cursorY += 9;
            current = words[w];
          } else {
            current = current ? current + ' ' + words[w] : words[w];
          }
        }
        if (current) {
          drawText(ctx, current, x + 5, cursorY, entry.color, FONT_SMALL);
          cursorY += 9;
        }
      } else {
        drawText(ctx, truncateText(ctx, entry.text, width - 10, entry.font || FONT_NORMAL),
          x + 5, cursorY, entry.color, entry.font || FONT_NORMAL);
        cursorY += 9;
      }
    }
    if (tooltip.grid) {
      for (var cell = 0; cell < 9; cell++) {
        var gx = x + 5 + (cell % 3) * 12;
        var gy = cursorY + Math.floor(cell / 3) * 12;
        drawRect(ctx, gx, gy, 11, 11, COLOR_SLOT, COLOR_BORDER);
        var ingredient = tooltip.grid[cell];
        if (ingredient) {
          drawItemIcon(ctx, { id: ingredient, count: 1 }, gx + 1, gy + 1, 9);
        }
      }
    }
  }

  /* ====================================================================== */
  /* КУРСОРНЫЙ СТАК И ОБЩИЕ КЛИКИ ПО СЛОТАМ                                  */
  /* ====================================================================== */

  function clickContainerSlot(slots, index, opts) {
    var options = opts || {};
    var slot = slots[index];
    var shift = Input.actionDown('sprint');
    if (shift && slot && !UI.cursorStack && options.quickMove) {
      options.quickMove(slot, index);
      return;
    }
    if (Input.mouse.leftPressed) {
      if (!UI.cursorStack) {
        if (slot) {
          UI.cursorStack = slot;
          slots[index] = null;
          Audio.play('ui_click');
        }
      } else if (!slot && !options.takeOnly) {
        slots[index] = UI.cursorStack;
        UI.cursorStack = null;
        Audio.play('ui_click');
      } else if (slot && slot.id === UI.cursorStack.id && !options.takeOnly) {
        var def = itemDef(slot.id);
        var space = def.stack - slot.count;
        var add = Math.min(space, UI.cursorStack.count);
        slot.count += add;
        UI.cursorStack.count -= add;
        if (UI.cursorStack.count <= 0) {
          UI.cursorStack = null;
        }
        Audio.play('ui_click');
      } else if (slot && !options.takeOnly) {
        slots[index] = UI.cursorStack;
        UI.cursorStack = slot;
        Audio.play('ui_click');
      }
    }
    if (Input.mouse.rightPressed) {
      if (!UI.cursorStack && slot) {
        var half = Math.ceil(slot.count / 2);
        UI.cursorStack = { id: slot.id, count: half };
        slot.count -= half;
        if (slot.count <= 0) {
          slots[index] = null;
        }
        Audio.play('ui_click');
      } else if (UI.cursorStack && !options.takeOnly) {
        if (!slot) {
          slots[index] = { id: UI.cursorStack.id, count: 1 };
          UI.cursorStack.count -= 1;
        } else if (slot.id === UI.cursorStack.id && slot.count < itemDef(slot.id).stack) {
          slot.count += 1;
          UI.cursorStack.count -= 1;
        }
        if (UI.cursorStack && UI.cursorStack.count <= 0) {
          UI.cursorStack = null;
        }
        Audio.play('ui_click');
      }
    }
  }

  function hoverSlotTooltip(rect, stack, localMouse) {
    if (pointInRect(localMouse.x, localMouse.y, rect) && stack && !UI.cursorStack) {
      setTooltip(buildItemTooltip(stack));
      return true;
    }
    return false;
  }

  /* ====================================================================== */
  /* ЛЭЙАУТ ОКНА ПЕРСОНАЖА                                                   */
  /* ====================================================================== */

  function computePanelTransform() {
    UI.uiScale = Math.min(2.2, (Camera.viewW - 24) / PANEL_W, (Camera.viewH - 24) / PANEL_H);
    UI.panelOffsetX = Math.round((Camera.viewW - PANEL_W * UI.uiScale) / 2);
    UI.panelOffsetY = Math.round((Camera.viewH - PANEL_H * UI.uiScale) / 2);
  }

  function panelLocalMouse() {
    return {
      x: (Input.mouse.canvasX - UI.panelOffsetX) / UI.uiScale,
      y: (Input.mouse.canvasY - UI.panelOffsetY) / UI.uiScale,
    };
  }

  function inventorySlotRect(index) {
    if (index < 10) {
      return { x: 10 + index * (PANEL_SLOT + PANEL_GAP), y: 288, w: PANEL_SLOT, h: PANEL_SLOT };
    }
    var bagIndex = index - 10;
    return {
      x: 10 + (bagIndex % 10) * (PANEL_SLOT + PANEL_GAP),
      y: 216 + Math.floor(bagIndex / 10) * (PANEL_SLOT + PANEL_GAP),
      w: PANEL_SLOT, h: PANEL_SLOT,
    };
  }

  var EQUIP_SLOT_DEFS = [
    { slot: 'head', label: 'Гол', y: 24 },
    { slot: 'chest', label: 'Тор', y: 46 },
    { slot: 'legs', label: 'Ноги', y: 68 },
    { slot: 'feet', label: 'Ступ', y: 90 },
    { slot: 'trinket0', label: 'Арт1', y: 112 },
    { slot: 'trinket1', label: 'Арт2', y: 134 },
  ];

  function equipSlotRect(defIndex) {
    return { x: 96, y: EQUIP_SLOT_DEFS[defIndex].y, w: PANEL_SLOT + 2, h: PANEL_SLOT + 2 };
  }

  function getEquipStack(slotKey) {
    if (slotKey === 'trinket0') {
      return Player.trinkets ? Player.trinkets[0] : null;
    }
    if (slotKey === 'trinket1') {
      return Player.trinkets ? Player.trinkets[1] : null;
    }
    var id = Player.equipment[slotKey];
    return id ? { id: id, count: 1 } : null;
  }

  function setEquipStack(slotKey, stack) {
    if (slotKey === 'trinket0' || slotKey === 'trinket1') {
      var index = slotKey === 'trinket0' ? 0 : 1;
      Player.trinkets[index] = stack;
      return;
    }
    Player.equipment[slotKey] = stack ? stack.id : null;
    Events.emit('equipmentChanged', { slot: slotKey, id: stack ? stack.id : null });
  }

  function canEquipInSlot(slotKey, stack) {
    if (!stack) {
      return true;
    }
    var def = itemDef(stack.id);
    if (!def) {
      return false;
    }
    if (slotKey === 'trinket0' || slotKey === 'trinket1') {
      return def.kind === 'special' || stack.id === 'compass' || stack.id === 'music_disc';
    }
    if (slotKey === 'head') {
      return (def.kind === 'armor' && def.slot === 'head') || stack.id === 'creeper_head';
    }
    return def.kind === 'armor' && def.slot === slotKey;
  }

  function clickEquipSlot(slotKey) {
    var current = getEquipStack(slotKey);
    if (Input.mouse.leftPressed) {
      if (UI.cursorStack && canEquipInSlot(slotKey, UI.cursorStack)) {
        if (UI.cursorStack.count > 1) {
          return;
        }
        setEquipStack(slotKey, UI.cursorStack);
        UI.cursorStack = current;
        Audio.play('place');
      } else if (!UI.cursorStack && current) {
        setEquipStack(slotKey, null);
        UI.cursorStack = current;
        Audio.play('ui_click');
      }
    }
  }

  /* ====================================================================== */
  /* ОКНО ПЕРСОНАЖА: ЛЕВАЯ КОЛОНКА                                           */
  /* ====================================================================== */

  function updateCharacterLeft(local) {
    var i;
    for (i = 0; i < EQUIP_SLOT_DEFS.length; i++) {
      var rect = equipSlotRect(i);
      if (pointInRect(local.x, local.y, rect)) {
        clickEquipSlot(EQUIP_SLOT_DEFS[i].slot);
        var stack = getEquipStack(EQUIP_SLOT_DEFS[i].slot);
        if (stack && !UI.cursorStack) {
          setTooltip(buildItemTooltip(stack));
        }
      }
    }
    for (i = 0; i < Player.inventory.length; i++) {
      var invRect = inventorySlotRect(i);
      if (pointInRect(local.x, local.y, invRect)) {
        clickContainerSlot(Player.inventory, i, {
          quickMove: function (slot, index) {
            var def = itemDef(slot.id);
            if (def.kind === 'armor' && def.slot) {
              Player.inventory[index] = null;
              var old = Player.equipment[def.slot];
              Player.equipment[def.slot] = slot.id;
              if (old) {
                Player.addItem(old, 1);
              }
              Events.emit('equipmentChanged', { slot: def.slot, id: slot.id });
            } else {
              var target = index < 10 ? 10 : 0;
              var moved = { id: slot.id, count: slot.count };
              Player.inventory[index] = null;
              var remainder = quickMoveInto(moved, target);
              if (remainder > 0) {
                Player.inventory[index] = { id: moved.id, count: remainder };
              }
            }
            Audio.play('ui_click');
          },
        });
        hoverSlotTooltip(invRect, Player.inventory[i], local);
      }
    }
  }

  function quickMoveInto(stack, startIndex) {
    var def = itemDef(stack.id);
    var remaining = stack.count;
    var i;
    for (i = startIndex; i < Player.inventory.length && remaining > 0; i++) {
      var slot = Player.inventory[i];
      if (slot && slot.id === stack.id && slot.count < def.stack) {
        var add = Math.min(def.stack - slot.count, remaining);
        slot.count += add;
        remaining -= add;
      }
    }
    for (i = startIndex; i < Player.inventory.length && remaining > 0; i++) {
      if (!Player.inventory[i]) {
        var put = Math.min(def.stack, remaining);
        Player.inventory[i] = { id: stack.id, count: put };
        remaining -= put;
      }
    }
    Events.emit('inventoryChanged', {});
    return remaining;
  }

  function renderCharacterLeft(ctx, local) {
    drawPanelBox(ctx, 6, 18, 190, 190, 'Персонаж');
    drawMannequin(ctx, 20, 34);
    var i;
    for (i = 0; i < EQUIP_SLOT_DEFS.length; i++) {
      var rect = equipSlotRect(i);
      var stack = getEquipStack(EQUIP_SLOT_DEFS[i].slot);
      drawSlot(ctx, rect, stack, {
        hover: pointInRect(local.x, local.y, rect),
        label: stack ? null : EQUIP_SLOT_DEFS[i].label,
      });
    }
    drawText(ctx, 'Защита: ' + Player.getArmorDefense(), 122, 26, COLOR_ACCENT, FONT_SMALL);
    drawText(ctx, 'Урон: ' + (Player.getHeldDef() && Player.getHeldDef().damage ?
      Player.getHeldDef().damage : 2), 122, 36, COLOR_RED, FONT_SMALL);
    drawText(ctx, 'HP ' + Math.ceil(Player.hp) + '/' + Player.maxHp, 122, 48, COLOR_HP, FONT_SMALL);
    drawText(ctx, 'Голод ' + Math.ceil(Player.hunger), 122, 58, COLOR_HUNGER, FONT_SMALL);
    drawText(ctx, 'Мана ' + Math.ceil(Player.mana || 0), 122, 68, COLOR_MANA, FONT_SMALL);
    drawText(ctx, 'Силы ' + Math.ceil(Player.stamina || 0), 122, 78, COLOR_STAMINA, FONT_SMALL);
    if (Player.wearingCreeperHead()) {
      drawText(ctx, 'Криперы не трогают', 122, 92, COLOR_GREEN, FONT_SMALL);
    }
    drawText(ctx, 'Рюкзак (30)', 10, 206, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Хотбар (10)', 10, 278, COLOR_TEXT_DIM, FONT_SMALL);
    for (i = 0; i < Player.inventory.length; i++) {
      var rect = inventorySlotRect(i);
      drawSlot(ctx, rect, Player.inventory[i], {
        hover: pointInRect(local.x, local.y, rect),
        selected: i === Player.selectedHotbar && i < 10,
      });
    }
  }

  function drawMannequin(ctx, x, y) {
    drawRect(ctx, x, y, 66, 150, '#0a0c12', COLOR_BORDER);
    var cx = x + 33;
    var cy = y + 30;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(cx, y + 138, 16, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#5a3a1a';
    ctx.fillRect(cx - 8, cy + 42, 6, 22);
    ctx.fillRect(cx + 2, cy + 42, 6, 22);
    ctx.fillStyle = '#2a6a6e';
    ctx.fillRect(cx - 10, cy + 12, 20, 32);
    ctx.fillStyle = '#e8b898';
    ctx.fillRect(cx - 13, cy + 14, 4, 24);
    ctx.fillRect(cx + 9, cy + 14, 4, 24);
    ctx.fillRect(cx - 8, cy - 8, 16, 18);
    ctx.fillStyle = '#1a2238';
    ctx.fillRect(cx - 4, cy - 2, 3, 3);
    ctx.fillRect(cx + 2, cy - 2, 3, 3);
    if (Player.equipment.head === 'creeper_head') {
      ctx.drawImage(GFX.getSprite('creeper_head'), cx - 10, cy - 12, 20, 20);
    } else if (Player.equipment.head) {
      ctx.drawImage(GFX.getSprite(itemDef(Player.equipment.head).sprite), cx - 10, cy - 14, 20, 20);
    }
    if (Player.equipment.chest) {
      ctx.drawImage(GFX.getSprite(itemDef(Player.equipment.chest).sprite), cx - 11, cy + 12, 22, 22);
    }
    if (Player.equipment.legs) {
      ctx.drawImage(GFX.getSprite(itemDef(Player.equipment.legs).sprite), cx - 10, cy + 36, 20, 20);
    }
    if (Player.equipment.feet) {
      ctx.drawImage(GFX.getSprite(itemDef(Player.equipment.feet).sprite), cx - 10, cy + 58, 20, 20);
    }
  }

  /* ====================================================================== */
  /* ВКЛАДКА КРАФТА: СЕТКА 3x3 + КНИГА РЕЦЕПТОВ                              */
  /* ====================================================================== */

  function craftGridRect(cell) {
    if (Crafting.gridMode === '2x2') {
      var map2x2 = { 0: 0, 1: 1, 3: 2, 4: 3 };
      var idx2 = map2x2[cell];
      if (idx2 === undefined) {
        return { x: -999, y: -999, w: 0, h: 0 };
      }
      return {
        x: 224 + (idx2 % 2) * (CRAFT_SLOT + 4),
        y: 42 + Math.floor(idx2 / 2) * (CRAFT_SLOT + 4),
        w: CRAFT_SLOT + 2, h: CRAFT_SLOT + 2,
      };
    }
    return {
      x: 214 + (cell % 3) * (CRAFT_SLOT + 2),
      y: 34 + Math.floor(cell / 3) * (CRAFT_SLOT + 2),
      w: CRAFT_SLOT, h: CRAFT_SLOT,
    };
  }

  function craftResultRect() {
    return { x: 332, y: 56, w: 30, h: 30 };
  }

  function craftClearRect() {
    return { x: 294, y: 34, w: 18, h: 18 };
  }
  function recipeCategory(recipe) {
    if (EGG_RESULTS[recipe.result]) {
      return 7;
    }
    var def = itemDef(recipe.result);
    if (!def) {
      return 0;
    }
    if (def.kind === 'tool') {
      return 1;
    }
    if (def.kind === 'weapon') {
      return 2;
    }
    if (def.kind === 'armor') {
      return 3;
    }
    if (recipe.result === 'drill' || recipe.result === 'conveyor' ||
        recipe.result === 'manipulator' || recipe.result === 'drill_bit' ||
        recipe.result === 'copper_gear' || recipe.result === 'iron_plate') {
      return 5;
    }
    if (def.kind === 'food' || def.kind === 'potion' || def.kind === 'seed') {
      return 6;
    }
    if (def.kind === 'placeable') {
      return 4;
    }
    return 4;
  }

  function filteredRecipeList() {
    var book = Crafting.getRecipeBook();
    var search = UI.bookSearch.toLowerCase();
    var result = [];
    for (var i = 0; i < book.length; i++) {
      var entry = book[i];
      if (UI.bookCategory !== 0 && recipeCategory(entry.recipe) !== UI.bookCategory) {
        continue;
      }
      if (search) {
        var def = itemDef(entry.recipe.result);
        if (def.name.toLowerCase().indexOf(search) < 0) {
          continue;
        }
      }
      result.push(entry);
    }
    return result;
  }

  function updateCraftTab(local) {
    var cell;
    for (cell = 0; cell < 9; cell++) {
      var rect = craftGridRect(cell);
      if (!pointInRect(local.x, local.y, rect)) {
        continue;
      }
      if (!Crafting.isCellActive(cell)) {
        continue;
      }
      if (Input.mouse.leftPressed) {
        if (!UI.cursorStack) {
          var existing = Crafting.craftGrid[cell];
          if (existing) {
            UI.cursorStack = existing;
            Crafting.setGridSlot(cell, null);
          }
        } else {
          var current = Crafting.craftGrid[cell];
          if (!current) {
            Crafting.setGridSlot(cell, UI.cursorStack);
            UI.cursorStack = null;
          } else if (current.id === UI.cursorStack.id) {
            current.count += UI.cursorStack.count;
            UI.cursorStack = null;
            Crafting.matchRecipe();
            Events.emit('craftGridChanged', { grid: Crafting.craftGrid });
          } else {
            Crafting.setGridSlot(cell, UI.cursorStack);
            UI.cursorStack = current;
          }
        }
        Audio.play('ui_click');
      }
      if (Input.mouse.rightPressed) {
        if (UI.cursorStack) {
          var cellStack = Crafting.craftGrid[cell];
          if (!cellStack) {
            Crafting.setGridSlot(cell, { id: UI.cursorStack.id, count: 1 });
            UI.cursorStack.count -= 1;
          } else if (cellStack.id === UI.cursorStack.id) {
            cellStack.count += 1;
            UI.cursorStack.count -= 1;
            Crafting.matchRecipe();
          }
          if (UI.cursorStack && UI.cursorStack.count <= 0) {
            UI.cursorStack = null;
          }
          Audio.play('ui_click');
        } else if (Crafting.craftGrid[cell]) {
          Crafting.clearGridSlot(cell);
        }
      }
      if (Crafting.craftGrid[cell] && !UI.cursorStack) {
        setTooltip(buildItemTooltip(Crafting.craftGrid[cell]));
      }
    }
    var resultRect = craftResultRect();
    if (pointInRect(local.x, local.y, resultRect)) {
      if (Crafting.craftResult) {
        setTooltip(buildItemTooltip({ id: Crafting.craftResult.id, count: Crafting.craftResult.count }));
        if (Input.mouse.leftPressed) {
          Crafting.takeCraftResult(Input.actionDown('sprint'));
        }
      }
    }
    var clearRect = craftClearRect();
    if (pointInRect(local.x, local.y, clearRect) && Input.mouse.leftPressed) {
      Crafting.returnGridToInventory();
      Audio.play('ui_click');
    }
    updateRecipeBook(local);
  }

  function bookListRect() {
    return { x: 208, y: 152, w: 252, h: 148 };
  }

  function updateRecipeBook(local) {
    var i;
    for (i = 0; i < RECIPE_CATEGORIES.length; i++) {
      var catRect = { x: 208 + i * 31.5, y: 112, w: 30, h: 12 };
      if (pointInRect(local.x, local.y, catRect) && Input.mouse.leftPressed) {
        UI.bookCategory = i;
        UI.bookScroll = 0;
        Audio.play('ui_click');
      }
    }
    var searchRect = { x: 208, y: 128, w: 200, h: 14 };
    if (pointInRect(local.x, local.y, searchRect) && Input.mouse.leftPressed) {
      UI.searchFocused = true;
      Audio.play('ui_click');
    } else if (Input.mouse.leftPressed && !pointInRect(local.x, local.y, searchRect)) {
      UI.searchFocused = false;
    }
    if (UI.searchFocused) {
      handleSearchTyping();
    }
    var listRect = bookListRect();
    var recipes = filteredRecipeList();
    var visibleRows = Math.floor(listRect.h / BOOK_ROW_H);
    var maxScroll = Math.max(0, recipes.length - visibleRows);
    if (pointInRect(local.x, local.y, listRect)) {
      if (Input.mouse.wheelDelta !== 0) {
        UI.bookScroll = clamp(UI.bookScroll + Input.mouse.wheelDelta, 0, maxScroll);
        Input.mouse.wheelDelta = 0;
      }
      for (i = 0; i < visibleRows; i++) {
        var index = UI.bookScroll + i;
        if (index >= recipes.length) {
          break;
        }
        var rowRect = { x: listRect.x, y: listRect.y + i * BOOK_ROW_H, w: listRect.w - 8, h: BOOK_ROW_H - 1 };
        if (pointInRect(local.x, local.y, rowRect)) {
          setTooltip(buildRecipeTooltip(recipes[index].id));
          if (Input.mouse.leftPressed) {
            var shift = Input.actionDown('sprint');
            var filled = Crafting.fillGridFromRecipe(recipes[index].id, shift);
            if (filled && shift) {
              Crafting.takeCraftResult(true);
            }
          }
        }
      }
    }
    var upRect = { x: 452, y: 152, w: 8, h: 12 };
    var downRect = { x: 452, y: 288, w: 8, h: 12 };
    if (pointInRect(local.x, local.y, upRect) && Input.mouse.leftPressed) {
      UI.bookScroll = Math.max(0, UI.bookScroll - 3);
    }
    if (pointInRect(local.x, local.y, downRect) && Input.mouse.leftPressed) {
      UI.bookScroll = Math.min(maxScroll, UI.bookScroll + 3);
    }
  }

  function handleSearchTyping() {
    var codes = Object.keys(Input.keysPressed);
    for (var i = 0; i < codes.length; i++) {
      var code = codes[i];
      if (code === 'Escape') {
        UI.searchFocused = false;
        delete Input.keysPressed[code];
        continue;
      }
      if (code === 'Backspace') {
        UI.bookSearch = UI.bookSearch.slice(0, -1);
      } else if (code === 'Space') {
        UI.bookSearch += ' ';
      } else if (code.indexOf('Key') === 0 && code.length === 4) {
        var letter = code.charAt(3).toLowerCase();
        UI.bookSearch += Input.actionDown('sprint') ? letter.toUpperCase() : letter;
      } else if (code.indexOf('Digit') === 0) {
        UI.bookSearch += code.charAt(5);
      }
      delete Input.keysPressed[code];
    }
    UI.bookSearch = UI.bookSearch.slice(0, 24);
    UI.bookScroll = 0;
  }

  function renderCraftTab(ctx, local) {
    drawText(ctx, 'Крафт ' + (Crafting.gridMode === '3x3' ? '3×3 (верстак рядом)' : '2×2 (карман)'),
      208, 22, COLOR_ACCENT, FONT_BOLD);
    var cell;
    for (cell = 0; cell < 9; cell++) {
      if (!Crafting.isCellActive(cell)) {
        continue;
      }
      var rect = craftGridRect(cell);
      drawSlot(ctx, rect, Crafting.craftGrid[cell], {
        locked: false,
        hover: pointInRect(local.x, local.y, rect),
      });
    }
    var clearRect = craftClearRect();
    drawButton(ctx, 'craft_clear', clearRect, '×', function () {
      Crafting.returnGridToInventory();
    }, { localMouse: local });
    drawText(ctx, '→', 306, 66, Crafting.craftResult ? COLOR_GOLD : COLOR_TEXT_FAINT, FONT_TITLE);
    var resultRect = craftResultRect();
    var resultStack = Crafting.craftResult ?
      { id: Crafting.craftResult.id, count: Crafting.craftResult.count } : null;
    drawSlot(ctx, resultRect, resultStack, {
      hover: pointInRect(local.x, local.y, resultRect),
      selected: !!Crafting.craftResult,
    });
    drawText(ctx, 'ЛКМ: 1 крафт', 364, 56, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Shift: всё', 364, 66, COLOR_TEXT_DIM, FONT_SMALL);
    var i;
    for (i = 0; i < RECIPE_CATEGORIES.length; i++) {
      var catRect = { x: 208 + i * 31.5, y: 112, w: 30, h: 12 };
      drawRect(ctx, catRect.x, catRect.y, catRect.w, catRect.h,
        UI.bookCategory === i ? '#1e2230' : '#10131c',
        UI.bookCategory === i ? COLOR_ACCENT : COLOR_BORDER);
      drawText(ctx, RECIPE_CATEGORIES[i].slice(0, 5), catRect.x + 2, catRect.y + 3,
        UI.bookCategory === i ? COLOR_ACCENT : COLOR_TEXT_DIM, FONT_SMALL);
    }
    var searchRect = { x: 208, y: 128, w: 200, h: 14 };
    drawRect(ctx, searchRect.x, searchRect.y, searchRect.w, searchRect.h, '#0a0c12',
      UI.searchFocused ? COLOR_ACCENT : COLOR_BORDER);
    var caret = UI.searchFocused && Math.floor(Time.unscaledTime * 2) % 2 === 0 ? '|' : '';
    drawText(ctx, (UI.bookSearch || 'поиск рецепта...') + caret, searchRect.x + 3, searchRect.y + 4,
      UI.bookSearch ? COLOR_TEXT : COLOR_TEXT_FAINT, FONT_SMALL);
    var listRect = bookListRect();
    drawRect(ctx, listRect.x, listRect.y, listRect.w, listRect.h, '#0a0c12', COLOR_BORDER);
    var recipes = filteredRecipeList();
    var visibleRows = Math.floor(listRect.h / BOOK_ROW_H);
    for (i = 0; i < visibleRows; i++) {
      var index = UI.bookScroll + i;
      if (index >= recipes.length) {
        break;
      }
      var entry = recipes[index];
      var def = itemDef(entry.recipe.result);
      var rowY = listRect.y + i * BOOK_ROW_H;
      var rowRect = { x: listRect.x, y: rowY, w: listRect.w - 8, h: BOOK_ROW_H - 1 };
      var hover = pointInRect(local.x, local.y, rowRect);
      if (hover) {
        drawRect(ctx, rowRect.x, rowRect.y, rowRect.w, rowRect.h, '#141824', null);
      }
      drawItemIcon(ctx, { id: entry.recipe.result, count: 1 }, rowRect.x + 2, rowY + 1, 14);
      drawText(ctx, truncateText(ctx, def.name, 130, FONT_NORMAL), rowRect.x + 20, rowY + 4,
        entry.craftable ? COLOR_TEXT : COLOR_TEXT_FAINT, FONT_NORMAL);
      drawText(ctx, '×' + entry.recipe.count, rowRect.x + 158, rowY + 4, COLOR_GOLD, FONT_SMALL);
      drawText(ctx, stationName(entry.recipe.station).slice(0, 10), rowRect.x + 180, rowY + 4,
        entry.available ? COLOR_TEXT_DIM : COLOR_RED, FONT_SMALL);
      if (entry.craftable) {
        ctx.fillStyle = COLOR_GREEN;
        ctx.fillRect(rowRect.x + rowRect.w - 6, rowY + 6, 3, 3);
      }
    }
    drawText(ctx, '▲', 452, 152, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, '▼', 452, 288, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, recipes.length + ' рец.', 414, 130, COLOR_TEXT_FAINT, FONT_SMALL);
  }

  /* ====================================================================== */
  /* ВКЛАДКИ: НАВЫКИ / ЭНЦИКЛОПЕДИЯ / ДОСТИЖЕНИЯ                             */
  /* ====================================================================== */

  function xpForLevel(level) {
    return 40 + level * 25;
  }

  function renderSkillsTab(ctx, local) {
    var skillIds = Object.keys(DATA.SKILLS);
    for (var i = 0; i < skillIds.length; i++) {
      var id = skillIds[i];
      var def = DATA.SKILLS[id];
      var state = Player.skills[id];
      var col = i % 2;
      var row = Math.floor(i / 2);
      var x = 208 + col * 128;
      var y = 24 + row * 72;
      drawPanelBox(ctx, x, y, 122, 66, null);
      ctx.drawImage(GFX.getSprite(def.sprite), x + 4, y + 4, 16, 16);
      drawText(ctx, def.name, x + 24, y + 4, COLOR_TEXT, FONT_BOLD);
      drawText(ctx, 'Ур. ' + state.level + '/' + def.maxLevel, x + 24, y + 13, COLOR_GOLD, FONT_SMALL);
      drawBar(ctx, x + 4, y + 24, 114, 5, state.xp / xpForLevel(state.level), COLOR_ACCENT);
      for (var p = 0; p < def.perks.length; p++) {
        var perk = def.perks[p];
        var unlocked = state.level >= perk.level;
        drawText(ctx, (unlocked ? '✓ ' : '· ') + perk.level + ': ' + truncateText(ctx, perk.name, 96, FONT_SMALL),
          x + 4, y + 33 + p * 10, unlocked ? COLOR_GREEN : COLOR_TEXT_FAINT, FONT_SMALL);
        if (pointInRect(local.x, local.y, { x: x + 4, y: y + 33 + p * 10, w: 114, h: 9 })) {
          setTooltip({ lines: [
            { text: perk.name, color: COLOR_GOLD, font: FONT_BOLD },
            { text: perk.desc, color: COLOR_TEXT_DIM, wrap: 34 },
          ] });
        }
      }
    }
  }

  function statValue(stat) {
    if (World.stats && World.stats[stat] !== undefined) {
      return World.stats[stat];
    }
    if (Player.stats[stat] !== undefined) {
      return Player.stats[stat];
    }
    return 0;
  }

  function renderAchievementsTab(ctx, local) {
    var ids = Object.keys(DATA.ACHIEVEMENTS);
    for (var i = 0; i < ids.length; i++) {
      var def = DATA.ACHIEVEMENTS[ids[i]];
      var unlocked = !!Player.achievementsUnlocked[ids[i]];
      var col = i % 5;
      var row = Math.floor(i / 5);
      var x = 208 + col * 51;
      var y = 24 + row * 57;
      drawRect(ctx, x, y, 48, 54, unlocked ? '#12201a' : '#0c0e14',
        unlocked ? COLOR_GREEN : COLOR_BORDER);
      ctx.save();
      if (!unlocked) {
        ctx.globalAlpha = 0.4;
      }
      ctx.drawImage(GFX.getSprite(def.icon), x + 14, y + 3, 20, 20);
      ctx.restore();
      drawText(ctx, truncateText(ctx, def.name, 44, FONT_SMALL), x + 2, y + 26,
        unlocked ? COLOR_GREEN : COLOR_TEXT_DIM, FONT_SMALL);
      var progress = Math.min(statValue(def.stat), def.target);
      drawBar(ctx, x + 3, y + 40, 42, 4, progress / def.target, unlocked ? COLOR_GREEN : COLOR_TEXT_FAINT);
      drawText(ctx, progress + '/' + def.target, x + 2, y + 46, COLOR_TEXT_FAINT, FONT_SMALL);
      if (pointInRect(local.x, local.y, { x: x, y: y, w: 48, h: 54 })) {
        setTooltip({ lines: [
          { text: def.name, color: unlocked ? COLOR_GREEN : COLOR_GOLD, font: FONT_BOLD },
          { text: def.desc, color: COLOR_TEXT_DIM, wrap: 34 },
          { text: unlocked ? 'ПОЛУЧЕНО' : 'Прогресс: ' + progress + '/' + def.target, color: COLOR_ACCENT },
        ] });
      }
    }
  }

  function encyclopediaList() {
    if (UI.encycloTab === 'items') {
      return Object.keys(DATA.ITEMS);
    }
    if (UI.encycloTab === 'fish') {
      return ['fish_cave', 'fish_glow', 'fish_lava', 'fish_king', 'cooked_fish'];
    }
    if (UI.encycloTab === 'recipes') {
      return Object.keys(DATA.RECIPES);
    }
    return Entities.getBestiary();
  }

  function updateEncyclopediaTab(local) {
    var tabs = ['items', 'fish', 'recipes', 'mobs'];
    var labels = ['Предметы', 'Рыба', 'Рецепты', 'Мобы'];
    for (var t = 0; t < tabs.length; t++) {
      var rect = { x: 208 + t * 63, y: 22, w: 60, h: 12 };
      if (pointInRect(local.x, local.y, rect) && Input.mouse.leftPressed) {
        UI.encycloTab = tabs[t];
        UI.encycloPage = 0;
        Audio.play('ui_click');
      }
    }
    var list = encyclopediaList();
    var perPage = UI.encycloTab === 'mobs' ? 8 : 40;
    var maxPage = Math.max(0, Math.ceil(list.length / perPage) - 1);
    var prevRect = { x: 208, y: 296, w: 30, h: 12 };
    var nextRect = { x: 430, y: 296, w: 30, h: 12 };
    if (pointInRect(local.x, local.y, prevRect) && Input.mouse.leftPressed) {
      UI.encycloPage = Math.max(0, UI.encycloPage - 1);
    }
    if (pointInRect(local.x, local.y, nextRect) && Input.mouse.leftPressed) {
      UI.encycloPage = Math.min(maxPage, UI.encycloPage + 1);
    }
    var start = UI.encycloPage * perPage;
    var i;
    if (UI.encycloTab === 'mobs') {
      for (i = 0; i < perPage; i++) {
        var entry = list[start + i];
        if (!entry) {
          break;
        }
        var rowRect = { x: 208, y: 40 + i * 31, w: 252, h: 29 };
        if (pointInRect(local.x, local.y, rowRect)) {
          setTooltip({ lines: [
            { text: entry.name + (entry.boss ? ' (БОСС)' : ''), color: entry.boss ? COLOR_RED : COLOR_GOLD, font: FONT_BOLD },
            { text: entry.ring + ' · Убито: ' + entry.kills, color: COLOR_TEXT_DIM },
            { text: entry.discovered ? entry.desc : 'Ещё не встречен...', color: COLOR_TEXT_DIM, wrap: 36 },
          ] });
        }
      }
    } else if (UI.encycloTab === 'recipes') {
      for (i = 0; i < perPage; i++) {
        var recipeId = list[start + i];
        if (!recipeId) {
          break;
        }
        var gx = 210 + (i % 10) * 25;
        var gy = 42 + Math.floor(i / 10) * 25;
        var iconRect = { x: gx, y: gy, w: 22, h: 22 };
        if (pointInRect(local.x, local.y, iconRect)) {
          setTooltip(buildRecipeTooltip(recipeId));
        }
      }
    } else {
      for (i = 0; i < perPage; i++) {
        var itemId = list[start + i];
        if (!itemId) {
          break;
        }
        var ix = 210 + (i % 10) * 25;
        var iy = 42 + Math.floor(i / 10) * 25;
        var itemRect = { x: ix, y: iy, w: 22, h: 22 };
        if (pointInRect(local.x, local.y, itemRect)) {
          setTooltip(buildItemTooltip({ id: itemId, count: 1 }));
        }
      }
    }
  }

  function renderEncyclopediaTab(ctx, local) {
    var tabs = ['items', 'fish', 'recipes', 'mobs'];
    var labels = ['Предметы', 'Рыба', 'Рецепты', 'Мобы'];
    var t;
    for (t = 0; t < tabs.length; t++) {
      var rect = { x: 208 + t * 63, y: 22, w: 60, h: 12 };
      drawRect(ctx, rect.x, rect.y, rect.w, rect.h,
        UI.encycloTab === tabs[t] ? '#1e2230' : '#10131c',
        UI.encycloTab === tabs[t] ? COLOR_ACCENT : COLOR_BORDER);
      drawText(ctx, labels[t], rect.x + 4, rect.y + 3,
        UI.encycloTab === tabs[t] ? COLOR_ACCENT : COLOR_TEXT_DIM, FONT_SMALL);
    }
    var list = encyclopediaList();
    var perPage = UI.encycloTab === 'mobs' ? 8 : 40;
    var start = UI.encycloPage * perPage;
    var i;
    if (UI.encycloTab === 'mobs') {
      for (i = 0; i < perPage; i++) {
        var entry = list[start + i];
        if (!entry) {
          break;
        }
        var y = 40 + i * 31;
        drawRect(ctx, 208, y, 252, 29, '#0c0e14', COLOR_BORDER);
        var icon = entry.boss ? 'ancient_core' :
          (entry.id === 'creeper' ? 'creeper_head' :
          (entry.id === 'slime' ? 'slime' :
          (entry.id === 'enderman_wisp' ? 'ender_pearl' :
          (entry.id === 'crystal_ghost' ? 'diamond' :
          (entry.id === 'obsidian_golem' ? 'stone' :
          (entry.id === 'lava_imp' ? 'coal' : 'chitin'))))));
        ctx.save();
        if (!entry.discovered) {
          ctx.globalAlpha = 0.35;
        }
        ctx.drawImage(GFX.getSprite(icon), 212, y + 4, 20, 20);
        ctx.restore();
        drawText(ctx, entry.discovered ? entry.name : '???', 238, y + 4,
          entry.boss ? COLOR_RED : COLOR_TEXT, FONT_BOLD);
        drawText(ctx, entry.ring + ' · Убито: ' + entry.kills, 238, y + 15, COLOR_TEXT_DIM, FONT_SMALL);
      }
    } else if (UI.encycloTab === 'recipes') {
      for (i = 0; i < perPage; i++) {
        var recipeId = list[start + i];
        if (!recipeId) {
          break;
        }
        var recipe = DATA.RECIPES[recipeId];
        var gx = 210 + (i % 10) * 25;
        var gy = 42 + Math.floor(i / 10) * 25;
        drawSlot(ctx, { x: gx, y: gy, w: 22, h: 22 }, { id: recipe.result, count: recipe.count }, {});
      }
    } else {
      for (i = 0; i < perPage; i++) {
        var itemId = list[start + i];
        if (!itemId) {
          break;
        }
        var ix = 210 + (i % 10) * 25;
        var iy = 42 + Math.floor(i / 10) * 25;
        drawSlot(ctx, { x: ix, y: iy, w: 22, h: 22 }, { id: itemId, count: 1 }, {});
      }
    }
    var maxPage = Math.max(0, Math.ceil(list.length / perPage) - 1);
    drawButton(ctx, 'enc_prev', { x: 208, y: 296, w: 30, h: 12 }, '<', function () {
      UI.encycloPage = Math.max(0, UI.encycloPage - 1);
    }, { localMouse: local, enabled: UI.encycloPage > 0 });
    drawButton(ctx, 'enc_next', { x: 430, y: 296, w: 30, h: 12 }, '>', function () {
      UI.encycloPage = Math.min(maxPage, UI.encycloPage + 1);
    }, { localMouse: local, enabled: UI.encycloPage < maxPage });
    drawText(ctx, 'Стр. ' + (UI.encycloPage + 1) + '/' + (maxPage + 1) + ' · всего ' + list.length,
      250, 299, COLOR_TEXT_DIM, FONT_SMALL);
  }

  /* ====================================================================== */
  /* ОКНО ПЕРСОНАЖА: СБОРКА                                                  */
  /* ====================================================================== */

  var CHARACTER_TABS = [
    { id: 'craft', label: 'Крафт' },
    { id: 'skills', label: 'Навыки' },
    { id: 'encyclo', label: 'Энциклопедия' },
    { id: 'achieve', label: 'Достижения' },
  ];

  function updateCharacterPanel(local) {
    var i;
    for (i = 0; i < CHARACTER_TABS.length; i++) {
      var tabRect = { x: 208 + i * 63, y: 4, w: 60, h: 12 };
      if (pointInRect(local.x, local.y, tabRect) && Input.mouse.leftPressed) {
        UI.activeTab = CHARACTER_TABS[i].id;
        Audio.play('ui_click');
      }
    }
    var autoRect = { x: 356, y: 300, w: 104, h: 12 };
    if (pointInRect(local.x, local.y, autoRect) && Input.mouse.leftPressed) {
      Player.setAutoPause(!Player.autoPause);
      Audio.play('ui_click');
    }
    updateCharacterLeft(local);
    if (UI.activeTab === 'craft') {
      updateCraftTab(local);
    } else if (UI.activeTab === 'encyclo') {
      updateEncyclopediaTab(local);
    }
  }

  function renderCharacterPanel(ctx, local) {
    drawRect(ctx, 0, 0, PANEL_W, PANEL_H, COLOR_PANEL, COLOR_BORDER_LIGHT);
    drawText(ctx, 'ПЕРСОНАЖ  ·  Tab/I закрыть', 8, 4, COLOR_ACCENT, FONT_BOLD);
    var i;
    for (i = 0; i < CHARACTER_TABS.length; i++) {
      var tabRect = { x: 208 + i * 63, y: 4, w: 60, h: 12 };
      drawRect(ctx, tabRect.x, tabRect.y, tabRect.w, tabRect.h,
        UI.activeTab === CHARACTER_TABS[i].id ? '#1e2230' : '#10131c',
        UI.activeTab === CHARACTER_TABS[i].id ? COLOR_ACCENT : COLOR_BORDER);
      drawText(ctx, CHARACTER_TABS[i].label, tabRect.x + 3, tabRect.y + 3,
        UI.activeTab === CHARACTER_TABS[i].id ? COLOR_ACCENT : COLOR_TEXT_DIM, FONT_SMALL);
    }
    renderCharacterLeft(ctx, local);
    if (UI.activeTab === 'craft') {
      renderCraftTab(ctx, local);
    } else if (UI.activeTab === 'skills') {
      renderSkillsTab(ctx, local);
    } else if (UI.activeTab === 'encyclo') {
      renderEncyclopediaTab(ctx, local);
    } else if (UI.activeTab === 'achieve') {
      renderAchievementsTab(ctx, local);
    }
    var autoRect = { x: 356, y: 300, w: 104, h: 12 };
    drawRect(ctx, autoRect.x, autoRect.y, autoRect.w, autoRect.h, '#10131c',
      Player.autoPause ? COLOR_GREEN : COLOR_BORDER);
    drawText(ctx, 'Автопауза: ' + (Player.autoPause ? 'ВКЛ' : 'ВЫКЛ'), autoRect.x + 4, autoRect.y + 3,
      Player.autoPause ? COLOR_GREEN : COLOR_TEXT_DIM, FONT_SMALL);
  }

  /* ====================================================================== */
  /* ОКНА МИРА: СУНДУК / ПЕЧЬ / МАШИНЫ / ЯДРО                                */
  /* ====================================================================== */

  function chestSlotRect(index) {
    return {
      x: 214 + (index % 9) * 26,
      y: 44 + Math.floor(index / 9) * 26,
      w: 24,
      h: 24,
    };
  }

  function updateChestPanel(local, chest) {
    var i;
    for (i = 0; i < chest.inventory.length; i++) {
      var rect = chestSlotRect(i);
      if (pointInRect(local.x, local.y, rect)) {
        clickContainerSlot(chest.inventory, i, {
          quickMove: function (slot, index) {
            chest.inventory[index] = null;
            var remainder = Player.addItem(slot.id, slot.count);
            if (remainder > 0) {
              chest.inventory[index] = { id: slot.id, count: remainder };
            }
            Audio.play('ui_click');
          },
        });
        hoverSlotTooltip(rect, chest.inventory[i], local);
      }
    }
    updateCharacterLeft(local);
  }

  function renderChestPanel(ctx, local, chest) {
    drawRect(ctx, 0, 0, PANEL_W, PANEL_H, COLOR_PANEL, COLOR_BORDER_LIGHT);
    drawText(ctx, 'СУНДУК (27) · Shift+ЛКМ — быстро · E/Esc закрыть', 8, 4, COLOR_ACCENT, FONT_BOLD);
    renderCharacterLeft(ctx, local);
    drawPanelBox(ctx, 206, 20, 256, 150, 'Содержимое сундука');
    var i;
    for (i = 0; i < chest.inventory.length; i++) {
      var rect = chestSlotRect(i);
      drawSlot(ctx, rect, chest.inventory[i], { hover: pointInRect(local.x, local.y, rect) });
    }
    drawText(ctx, 'ЛКМ — взять стак · ПКМ — по 1 предмету', 208, 180, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Shift + ЛКМ — мгновенно переложить', 208, 196, COLOR_TEXT_FAINT, FONT_SMALL);
  }

  var FURNACE_SLOTS = {
    input: { x: 240, y: 86, w: 28, h: 28 },
    fuel: { x: 240, y: 152, w: 28, h: 28 },
    output: { x: 356, y: 118, w: 32, h: 32 },
  };

  function updateFurnacePanel(local, furnace) {
    var keys = ['input', 'fuel', 'output'];
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      var rect = FURNACE_SLOTS[key];
      if (!pointInRect(local.x, local.y, rect)) {
        continue;
      }
      var wrapper = [furnace[key]];
      clickContainerSlot(wrapper, 0, { takeOnly: key === 'output' });
      furnace[key] = wrapper[0];
      if (furnace[key] && !UI.cursorStack) {
        setTooltip(buildItemTooltip(furnace[key]));
      }
    }
    updateCharacterLeft(local);
  }

  function renderFurnacePanel(ctx, local, furnace) {
    drawRect(ctx, 0, 0, PANEL_W, PANEL_H, COLOR_PANEL, COLOR_BORDER_LIGHT);
    drawText(ctx, 'ПЕЧЬ · плавка руды и готовка', 8, 4, COLOR_ACCENT, FONT_BOLD);
    renderCharacterLeft(ctx, local);

    drawPanelBox(ctx, 206, 20, 256, 200, 'Плавка');
    drawText(ctx, 'Руда / Еда', 222, 70, COLOR_TEXT_DIM, FONT_SMALL);
    drawSlot(ctx, FURNACE_SLOTS.input, furnace.input, {
      hover: pointInRect(local.x, local.y, FURNACE_SLOTS.input), label: 'руд',
    });
    drawText(ctx, 'Топливо', 228, 138, COLOR_TEXT_DIM, FONT_SMALL);
    drawSlot(ctx, FURNACE_SLOTS.fuel, furnace.fuel, {
      hover: pointInRect(local.x, local.y, FURNACE_SLOTS.fuel), label: 'топ',
    });
    drawText(ctx, 'Готово', 352, 102, COLOR_GOLD, FONT_SMALL);
    drawSlot(ctx, FURNACE_SLOTS.output, furnace.output, {
      hover: pointInRect(local.x, local.y, FURNACE_SLOTS.output), selected: !!furnace.output,
    });

    drawText(ctx, '→', 316, 124, furnace.burn > 0 ? COLOR_GOLD : COLOR_TEXT_FAINT, FONT_TITLE);
    var burnRatio = furnace.fuel && DATA.FUEL_SECONDS[furnace.fuel.id] ?
      furnace.burn / DATA.FUEL_SECONDS[furnace.fuel.id] : 0;
    drawBar(ctx, 282, 158, 54, 8, clamp(burnRatio, 0, 1), COLOR_HUNGER);
    drawText(ctx, 'Огонь', 282, 170, COLOR_TEXT_DIM, FONT_SMALL);
    drawBar(ctx, 282, 102, 54, 8, furnace.progress / DATA.SMELT_SECONDS, COLOR_ACCENT);
    drawText(ctx, 'Прогресс', 282, 90, COLOR_TEXT_DIM, FONT_SMALL);

    drawText(ctx, 'Топливо: дерево 6с · уголь 24с · волокно 3с', 208, 232, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Положи руду и уголь/дерево в слоты выше.', 208, 248, COLOR_TEXT_FAINT, FONT_SMALL);
  }
  function renderFurnacePanel(ctx, local, furnace) {
    drawRect(ctx, 0, 0, PANEL_W, PANEL_H, COLOR_PANEL, COLOR_BORDER_LIGHT);
    drawText(ctx, 'ПЕЧЬ · плавка руды и готовка', 8, 4, COLOR_ACCENT, FONT_BOLD);
    drawSlot(ctx, FURNACE_SLOTS.input, furnace.input, {
      hover: pointInRect(local.x, local.y, FURNACE_SLOTS.input), label: 'руд',
    });
    drawSlot(ctx, FURNACE_SLOTS.fuel, furnace.fuel, {
      hover: pointInRect(local.x, local.y, FURNACE_SLOTS.fuel), label: 'топ',
    });
    drawSlot(ctx, FURNACE_SLOTS.output, furnace.output, {
      hover: pointInRect(local.x, local.y, FURNACE_SLOTS.output), selected: !!furnace.output,
    });
    drawText(ctx, '→', 82, 70, furnace.burn > 0 ? COLOR_GOLD : COLOR_TEXT_FAINT, FONT_TITLE);
    var burnRatio = furnace.fuel && DATA.FUEL_SECONDS[furnace.fuel.id] ?
      furnace.burn / DATA.FUEL_SECONDS[furnace.fuel.id] : 0;
    drawBar(ctx, 58, 96, 20, 6, clamp(burnRatio, 0, 1), COLOR_HUNGER);
    drawBar(ctx, 60, 52, 40, 6, furnace.progress / DATA.SMELT_SECONDS, COLOR_ACCENT);
    drawText(ctx, 'Огонь', 58, 104, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Плавка', 60, 42, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Топливо: дерево 6с · уголь 24с · волокно 3с', 208, 26, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Рецепт: руда + уголь → слиток (4с)', 208, 38, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Конвейер кладёт руду сверху, уголь — в топливо.', 208, 50, COLOR_TEXT_FAINT, FONT_SMALL);
    renderCharacterLeft(ctx, local);
  }

  function updateMachinePanel(local, obj) {
    var rotateRect = { x: 210, y: 60, w: 90, h: 14 };
    if (pointInRect(local.x, local.y, rotateRect) && Input.mouse.leftPressed) {
      Player.rotateMachine(obj.x, obj.y);
    }
    if (obj.type === 'drill' && obj.buffer) {
      for (var i = 0; i < obj.buffer.length; i++) {
        var rect = { x: 210 + (i % 8) * 18, y: 90 + Math.floor(i / 8) * 18, w: 16, h: 16 };
        if (pointInRect(local.x, local.y, rect) && Input.mouse.leftPressed) {
          var id = obj.buffer.splice(i, 1)[0];
          var remainder = Player.addItem(id, 1);
          if (remainder > 0) {
            Player.dropGround(id, 1, obj.x, obj.y);
          }
          Audio.play('pickup');
        }
      }
    }
    updateCharacterLeft(local);
  }

  function renderMachinePanel(ctx, local, obj) {
    drawRect(ctx, 0, 0, PANEL_W, PANEL_H, COLOR_PANEL, COLOR_BORDER_LIGHT);
    var names = { drill: 'АВТО-БУР', conveyor: 'КОНВЕЙЕР', manipulator: 'МАНИПУЛЯТОР' };
    drawText(ctx, names[obj.type] || 'МАШИНА', 8, 4, COLOR_ACCENT, FONT_BOLD);
    var arrows = ['→ Вправо', '↓ Вниз', '← Влево', '↑ Вверх'];
    drawText(ctx, 'Направление: ' + arrows[obj.dir || 0], 210, 30, COLOR_TEXT, FONT_NORMAL);
    drawButton(ctx, 'machine_rotate', { x: 210, y: 60, w: 90, h: 14 }, 'Повернуть (R)', function () {
      Player.rotateMachine(obj.x, obj.y);
    }, { localMouse: local });
    if (obj.type === 'drill') {
      drawText(ctx, obj.active ? 'Бурит валун 2x2...' : 'Нет валуна рядом!', 210, 44,
        obj.active ? COLOR_GREEN : COLOR_RED, FONT_SMALL);
      drawBar(ctx, 210, 80, 120, 5, (obj.progress || 0) / DATA.MACHINE_DEFS.drillSeconds, COLOR_ACCENT);
      drawText(ctx, 'Буфер (' + (obj.buffer ? obj.buffer.length : 0) + '/24) — клик забрать:',
        210, 84, COLOR_TEXT_DIM, FONT_SMALL);
      if (obj.buffer) {
        for (var i = 0; i < obj.buffer.length; i++) {
          var rect = { x: 210 + (i % 8) * 18, y: 90 + Math.floor(i / 8) * 18, w: 16, h: 16 };
          drawSlot(ctx, rect, { id: obj.buffer[i], count: 1 }, {});
        }
      }
    } else if (obj.type === 'conveyor') {
      drawText(ctx, 'Предмет на ленте:', 210, 90, COLOR_TEXT_DIM, FONT_SMALL);
      drawSlot(ctx, { x: 210, y: 100, w: 22, h: 22 }, obj.item, {});
    } else {
      drawText(ctx, 'Берёт сзади → кладёт вперёд каждые 0.8с', 210, 90, COLOR_TEXT_DIM, FONT_SMALL);
      drawBar(ctx, 210, 104, 120, 5, (obj.cooldown || 0) / DATA.MACHINE_DEFS.manipulatorSeconds, COLOR_ACCENT);
    }
    renderCharacterLeft(ctx, local);
  }

  function hasSoul(soulId) {
    var trophies = Entities.getTrophies();
    for (var i = 0; i < trophies.length; i++) {
      if (trophies[i].id === soulId) {
        return true;
      }
    }
    return false;
  }

  function updateCorePanel(local) {
    var ritualRect = { x: 210, y: 150, w: 130, h: 16 };
    var ready = hasSoul('soul_glurch') && hasSoul('soul_devourer') && hasSoul('soul_malugaz');
    if (pointInRect(local.x, local.y, ritualRect) && Input.mouse.leftPressed && ready) {
      World.stats.coreTouched = 1;
      Audio.play('core_pulse');
      Particles.levelUpColumn(Player.x, Player.y - 10);
      Events.emit('gameWon', {});
      Player.closePanel();
    }
  }

  function renderCorePanel(ctx, local) {
    drawRect(ctx, 0, 0, PANEL_W, PANEL_H, COLOR_PANEL, COLOR_BORDER_LIGHT);
    drawText(ctx, 'ДРЕВНЕЕ ЯДРО · Ритуал Трёх Душ', 8, 4, COLOR_ACCENT, FONT_BOLD);
    ctx.drawImage(GFX.getSprite('ancient_core'), 30, 40, 64, 64);
    drawText(ctx, '«Три стража. Три осколка. Один ключ».', 20, 116, COLOR_TEXT_DIM, FONT_SMALL);
    var souls = ['soul_glurch', 'soul_devourer', 'soul_malugaz'];
    var names = ['Душа Глурча', 'Душа Пожирателя', 'Душа Малугаза'];
    for (var i = 0; i < souls.length; i++) {
      var rect = { x: 210 + i * 46, y: 50, w: 36, h: 36 };
      var owned = hasSoul(souls[i]);
      drawSlot(ctx, rect, owned ? { id: souls[i], count: 1 } : null, { selected: owned });
      drawText(ctx, names[i].split(' ')[1], rect.x, rect.y + 40,
        owned ? COLOR_GREEN : COLOR_TEXT_FAINT, FONT_SMALL);
      drawText(ctx, owned ? '✓' : '—', rect.x + 14, rect.y + 50,
        owned ? COLOR_GREEN : COLOR_TEXT_FAINT, FONT_BOLD);
    }
    var ready = hasSoul('soul_glurch') && hasSoul('soul_devourer') && hasSoul('soul_malugaz');
    drawButton(ctx, 'core_ritual', { x: 210, y: 150, w: 130, h: 16 },
      ready ? 'ПРОБУДИТЬ ЯДРО' : 'Нужны 3 души боссов', function () {
      World.stats.coreTouched = 1;
      Audio.play('core_pulse');
      Events.emit('gameWon', {});
      Player.closePanel();
    }, { localMouse: local, enabled: ready, color: COLOR_GOLD });
    drawText(ctx, 'Или используй Древний ключ у Ядра (ПКМ).', 210, 176, COLOR_TEXT_DIM, FONT_SMALL);
    drawText(ctx, 'Боссы: Слизень у статуи короны, Пожиратель — маяк,', 210, 196, COLOR_TEXT_FAINT, FONT_SMALL);
    drawText(ctx, 'Малугаз — сканер улья. Статуи в Зале Ядра.', 210, 206, COLOR_TEXT_FAINT, FONT_SMALL);
  }

  /* ====================================================================== */
  /* КАРТА (M)                                                               */
  /* ====================================================================== */

  function rebuildLandmarks() {
    UI.landmarkCache = { core: null, statues: [] };
    for (var y = 0; y < World.SIZE; y += 1) {
      for (var x = 0; x < World.SIZE; x += 1) {
        var tileId = World.getTile(x, y);
        if (tileId === 'core') {
          UI.landmarkCache.core = { x: x, y: y };
        } else if (tileId.indexOf('statue_') === 0) {
          UI.landmarkCache.statues.push({ x: x, y: y, type: tileId });
        }
      }
    }
  }

  function refreshFogMask() {
    if (!UI.fogMaskCanvas) {
      UI.fogMaskCanvas = document.createElement('canvas');
      UI.fogMaskCanvas.width = World.SIZE;
      UI.fogMaskCanvas.height = World.SIZE;
    }
    var ctx = UI.fogMaskCanvas.getContext('2d');
    var image = ctx.createImageData(World.SIZE, World.SIZE);
    for (var i = 0; i < World.SIZE * World.SIZE; i++) {
      var explored = World.explored && World.explored[i] === 1;
      image.data[i * 4] = 4;
      image.data[i * 4 + 1] = 5;
      image.data[i * 4 + 2] = 10;
      image.data[i * 4 + 3] = explored ? 0 : 255;
    }
    ctx.putImageData(image, 0, 0);
  }

  function refreshMinimap() {
    UI.minimapCanvas = World.renderMinimap();
    if (!UI.landmarkCache) {
      rebuildLandmarks();
    }
    refreshFogMask();
  }

  function renderMapPanel(ctx) {
    ctx.fillStyle = 'rgba(4,5,10,0.92)';
    ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);
    var size = Math.min(Camera.viewW, Camera.viewH) - 36;
    var x = Math.round((Camera.viewW - size) / 2);
    var y = Math.round((Camera.viewH - size) / 2);
    drawRect(ctx, x - 2, y - 2, size + 4, size + 4, COLOR_PANEL, COLOR_BORDER_LIGHT);
    if (!UI.minimapCanvas) {
      refreshMinimap();
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(UI.minimapCanvas, x, y, size, size);
    ctx.drawImage(UI.fogMaskCanvas, x, y, size, size);
    var scale = size / World.SIZE;
    if (UI.landmarkCache && UI.landmarkCache.core) {
      ctx.fillStyle = COLOR_ACCENT;
      ctx.fillRect(x + UI.landmarkCache.core.x * scale - 2, y + UI.landmarkCache.core.y * scale - 2, 4, 4);
      for (var s = 0; s < UI.landmarkCache.statues.length; s++) {
        var statue = UI.landmarkCache.statues[s];
        ctx.fillStyle = COLOR_GOLD;
        ctx.fillRect(x + statue.x * scale - 1, y + statue.y * scale - 1, 3, 3);
      }
    }
    var pulse = 2 + Math.sin(Time.unscaledTime * 4) * 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x + (Player.x / 16) * scale - pulse / 2, y + (Player.y / 16) * scale - pulse / 2, pulse, pulse);
    if (Entities.boss) {
      ctx.fillStyle = COLOR_RED;
      ctx.fillRect(x + (Entities.boss.x / 16) * scale - 2, y + (Entities.boss.y / 16) * scale - 2, 5, 5);
    }
    drawTextShadow(ctx, 'КАРТА МИРА · M/Esc закрыть', x, y - 12, COLOR_ACCENT, FONT_BOLD);
    drawTextShadow(ctx, '□ ты  ◆ Ядро  ■ босс  · жёлтое — статуи', x, y + size + 5, COLOR_TEXT_DIM, FONT_SMALL);
  }

  /* ====================================================================== */
  /* МЕНЮ ПАУЗЫ                                                              */
  /* ====================================================================== */

  function sliderRect(index) {
    return { x: 60, y: 60 + index * 24, w: 140, h: 8 };
  }

  function updatePausePanel(local) {
    var sliders = [
      { get: function () { return Audio.masterVolume; }, set: function (v) { Audio.setMasterVolume(v); } },
      { get: function () { return Audio.sfxVolume; }, set: function (v) { Audio.setSfxVolume(v); } },
      { get: function () { return Audio.musicVolume; }, set: function (v) { Audio.setMusicVolume(v); } },
    ];
    for (var i = 0; i < sliders.length; i++) {
      var rect = sliderRect(i);
      var expanded = { x: rect.x - 4, y: rect.y - 4, w: rect.w + 8, h: rect.h + 8 };
      if (Input.mouse.leftPressed && pointInRect(local.x, local.y, expanded)) {
        UI.sliderDrag = i;
      }
      if (UI.sliderDrag === i && Input.mouse.leftDown) {
        sliders[i].set(clamp((local.x - rect.x) / rect.w, 0, 1));
      }
    }
    if (!Input.mouse.leftDown) {
      UI.sliderDrag = null;
    }
  }

  function renderPausePanel(ctx, local) {
    ctx.fillStyle = 'rgba(4,5,10,0.7)';
    ctx.fillRect(-UI.panelOffsetX / UI.uiScale, -UI.panelOffsetY / UI.uiScale,
      Camera.viewW / UI.uiScale, Camera.viewH / UI.uiScale);
    var w = 240;
    var h = 268;
    var x = (PANEL_W - w) / 2;
    var y = (PANEL_H - h) / 2;
    drawPanelBox(ctx, x, y, w, h, 'ПАУЗА · CORE CREEPER');
    var labels = ['Мастер', 'SFX', 'Музыка'];
    var values = [Audio.masterVolume, Audio.sfxVolume, Audio.musicVolume];
    for (var i = 0; i < 3; i++) {
      var rect = sliderRect(i);
      rect = { x: x + rect.x - 30, y: y + rect.y, w: rect.w, h: rect.h };
      drawText(ctx, labels[i], x + 10, rect.y, COLOR_TEXT_DIM, FONT_SMALL);
      drawRect(ctx, rect.x, rect.y, rect.w, rect.h, '#0a0c12', COLOR_BORDER);
      ctx.fillStyle = COLOR_ACCENT;
      ctx.fillRect(rect.x + 1, rect.y + 1, Math.round((rect.w - 2) * values[i]), rect.h - 2);
      drawText(ctx, Math.round(values[i] * 100) + '%', rect.x + rect.w + 4, rect.y, COLOR_TEXT, FONT_SMALL);
    }
    var rowY = y + 136;
    drawButton(ctx, 'pause_zoom_out', { x: x + 10, y: rowY, w: 24, h: 14 }, '−', function () {
      Camera.setScale(Camera.scale - 1);
    }, { localMouse: local });
    drawText(ctx, 'Зум ×' + Camera.scale, x + 44, rowY + 3, COLOR_TEXT, FONT_NORMAL);
    drawButton(ctx, 'pause_zoom_in', { x: x + 110, y: rowY, w: 24, h: 14 }, '+', function () {
      Camera.setScale(Camera.scale + 1);
    }, { localMouse: local });
    drawButton(ctx, 'pause_hb_out', { x: x + 10, y: rowY - 18, w: 24, h: 14 }, '−', function () {
      UI.hotbarSizePx = clamp((UI.hotbarSizePx || 42) - 4, 28, 64);
    }, { localMouse: local });
    drawText(ctx, 'Хотбар ' + (UI.hotbarSizePx || 42) + 'px', x + 42, rowY - 15, COLOR_TEXT, FONT_SMALL);
    drawButton(ctx, 'pause_hb_in', { x: x + 130, y: rowY - 18, w: 24, h: 14 }, '+', function () {
      UI.hotbarSizePx = clamp((UI.hotbarSizePx || 42) + 4, 28, 64);
    }, { localMouse: local });
    drawButton(ctx, 'pause_mute', { x: x + 144, y: rowY, w: 86, h: 14 },
      Audio.muted ? 'Звук: ВЫКЛ' : 'Звук: ВКЛ', function () {
        Audio.toggleMute();
      }, { localMouse: local });
    drawButton(ctx, 'pause_autopause', { x: x + 10, y: rowY + 20, w: 220, h: 14 },
      'Автопауза окон: ' + (Player.autoPause ? 'ВКЛ' : 'ВЫКЛ'), function () {
        Player.setAutoPause(!Player.autoPause);
      }, { localMouse: local, color: Player.autoPause ? COLOR_GREEN : COLOR_TEXT_DIM });
    drawButton(ctx, 'pause_save', { x: x + 10, y: rowY + 40, w: 106, h: 16 }, 'Сохранить', function () {
      window.CK.Main.saveGame();
    }, { localMouse: local });
    drawButton(ctx, 'pause_load', { x: x + 124, y: rowY + 40, w: 106, h: 16 }, 'Загрузить', function () {
      window.CK.Main.loadGame();
    }, { localMouse: local, enabled: window.CK.Main.hasSave() });
    drawButton(ctx, 'pause_continue', { x: x + 10, y: rowY + 62, w: 220, h: 16 }, 'Продолжить (Esc)', function () {
      Player.closePanel();
    }, { localMouse: local, color: COLOR_ACCENT });
    drawButton(ctx, 'pause_menu', { x: x + 10, y: rowY + 84, w: 220, h: 16 }, 'В главное меню', function () {
      window.CK.Main.returnToMenu();
    }, { localMouse: local, color: COLOR_RED });
  }

  /* ====================================================================== */
  /* ГЛАВНОЕ МЕНЮ                                                            */
  /* ====================================================================== */

  function updateMainMenu() {
    UI.menuTipTimer += Time.lastRealDt;
    if (UI.menuTipTimer > 5) {
      UI.menuTipTimer = 0;
      UI.menuTipIndex = (UI.menuTipIndex + 1) % DATA.LOADING_TIPS.length;
    }
    UI.menuParticlesTimer += Time.lastRealDt;
    if (UI.menuParticlesTimer > 0.15) {
      UI.menuParticlesTimer = 0;
      Particles.spawn({
        kind: 'dust',
        x: Camera.x + Math.random() * Camera.viewW,
        y: Camera.y + Math.random() * Camera.viewH,
        vx: (Math.random() - 0.5) * 6, vy: -4 - Math.random() * 6,
        life: 4, size: 1, r: 127, g: 231, b: 255,
      });
    }
  }

  function renderMainMenu(ctx) {
    ctx.fillStyle = COLOR_BG;
    ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);
    var cx = Camera.viewW / 2;
    var gradient = ctx.createRadialGradient(cx, Camera.viewH * 0.25, 20, cx, Camera.viewH * 0.25, Camera.viewW * 0.55);
    gradient.addColorStop(0, 'rgba(47,185,160,0.12)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);
    Particles.render(ctx, Camera.x, Camera.y, Camera.viewW, Camera.viewH);
    var bob = Math.sin(Time.unscaledTime * 1.6) * 4;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(GFX.getSprite('creeper_head'), cx - 40, 40 + bob, 80, 80);
    drawTextShadow(ctx, 'CORE', cx - 8, 134 + bob, '#e8ecf1', FONT_LOGO, 'right');
    drawTextShadow(ctx, 'CREEPER', cx + 8, 134 + bob, COLOR_GREEN, FONT_LOGO, 'left');
    drawText(ctx, 'Подземелья · Крафт 3×3 · Автоматизация · 3 Босса', cx, 184, COLOR_TEXT_DIM, FONT_NORMAL, 'center');
    var btnW = 280;
    var btnX = cx - btnW / 2;
    var Main = window.CK.Main;
    drawButton(ctx, 'menu_new', { x: btnX, y: 220, w: btnW, h: 36 }, 'НОВАЯ ИГРА', function () {
      Main.newGame();
    }, { color: COLOR_ACCENT });
    drawButton(ctx, 'menu_continue', { x: btnX, y: 268, w: btnW, h: 36 }, 'ПРОДОЛЖИТЬ', function () {
      Main.loadGame();
    }, { enabled: Main.hasSave(), color: COLOR_GOLD });
    drawButton(ctx, 'menu_mute', { x: btnX, y: 316, w: btnW, h: 28 },
      Audio.muted ? 'Звук: ВЫКЛ (клик включить)' : 'Звук: ВКЛ', function () {
        Audio.toggleMute();
      }, {});
    drawText(ctx, 'Совет: ' + DATA.LOADING_TIPS[UI.menuTipIndex], cx, 366, COLOR_GOLD, FONT_SMALL, 'center');
    drawText(ctx, 'WASD — движение · ЛКМ — добыча/атака · ПКМ — использование', cx, 400, COLOR_TEXT_DIM, FONT_SMALL, 'center');
    drawText(ctx, 'E — взаимодействие · Tab/I — персонаж и крафт 3×3 · C — книга', cx, 418, COLOR_TEXT_DIM, FONT_SMALL, 'center');
    drawText(ctx, 'M — карта · R — поворот (ключ) · Q — выброс · Space — перекат', cx, 436, COLOR_TEXT_DIM, FONT_SMALL, 'center');
    drawText(ctx, 'Shift — спринт/масс-крафт · Esc — пауза · Ctrl+колесо — зум', cx, 454, COLOR_TEXT_DIM, FONT_SMALL, 'center');
    drawText(ctx, 'v' + DATA.VERSION + ' · 100% процедурно · двойной клик по index.html', cx, Camera.viewH - 22, COLOR_TEXT_FAINT, FONT_SMALL, 'center');
  }

  /* ====================================================================== */
  /* HUD                                                                     */
  /* ====================================================================== */

  function hotbarRect(index) {
    var slotSize = UI.hotbarSizePx || 42;
    var gap = 4;
    var totalW = 10 * (slotSize + gap);
    var startX = Math.round((Camera.viewW - totalW) / 2);
    return { x: startX + index * (slotSize + gap), y: Camera.viewH - slotSize - 10, w: slotSize, h: slotSize };
  }
  function minimapRect() {
    return { x: Camera.viewW - MINIMAP_SIZE - 6, y: 6, w: MINIMAP_SIZE, h: MINIMAP_SIZE };
  }

  function pointerOverHud() {
    var mx = Input.mouse.canvasX;
    var my = Input.mouse.canvasY;
    var i;
    for (i = 0; i < 10; i++) {
      if (pointInRect(mx, my, hotbarRect(i))) {
        return true;
      }
    }
    if (pointInRect(mx, my, minimapRect())) {
      return true;
    }
    if (mx < 130 && my < 78) {
      return true;
    }
    return false;
  }

  function updateHud() {
    var mx = Input.mouse.canvasX;
    var my = Input.mouse.canvasY;
    for (var i = 0; i < 10; i++) {
      var rect = hotbarRect(i);
      if (pointInRect(mx, my, rect)) {
        if (Input.mouse.leftPressed) {
          Player.selectedHotbar = i;
          Events.emit('hotbarChanged', { index: i });
          Audio.play('ui_click');
          Input.mouse.leftPressed = false;
        }
        if (Player.inventory[i] && !UI.cursorStack) {
          setTooltip(buildItemTooltip(Player.inventory[i]));
        }
      }
    }
    var mapRect = minimapRect();
    if (pointInRect(mx, my, mapRect) && Input.mouse.leftPressed) {
      Player.setPanel('map', null);
      Input.mouse.leftPressed = false;
      Audio.play('ui_click');
    }
  }

  function renderHud(ctx) {
    var x = 8;
    var y = 8;
    UI.hpTrail = Math.max(Player.hp, UI.hpTrail - Time.lastRealDt * 22);
    drawBar(ctx, x, y, 110, 9, Player.hp / Player.maxHp, COLOR_HP, UI.hpTrail / Player.maxHp);
    drawTextShadow(ctx, Math.ceil(Player.hp) + '/' + Player.maxHp, x + 55, y + 1, '#fff', FONT_SMALL, 'center');
    if (Player.absorption > 0) {
      drawBar(ctx, x, y - 3, 110, 2, Player.absorption / 40, COLOR_GOLD);
    }
    drawBar(ctx, x, y + 13, 110, 6, (Player.mana || 0) / (Player.maxMana || 50), COLOR_MANA);
    drawBar(ctx, x, y + 22, 110, 6, Player.hunger / 100, COLOR_HUNGER);
    drawBar(ctx, x, y + 31, 110, 6, (Player.stamina || 0) / (Player.maxStamina || 100), COLOR_STAMINA);
    drawTextShadow(ctx, 'Мана', x + 114, y + 12, COLOR_MANA, FONT_SMALL);
    drawTextShadow(ctx, 'Сытость', x + 114, y + 21, COLOR_HUNGER, FONT_SMALL);
    drawTextShadow(ctx, 'Силы', x + 114, y + 30, COLOR_STAMINA, FONT_SMALL);
    var buffIds = Object.keys(Player.buffs);
    for (var b = 0; b < buffIds.length; b++) {
      var buff = Player.buffs[buffIds[b]];
      var icon = BUFF_ICONS[buffIds[b]] || { sprite: 'glowberry', palette: null };
      var bx = x + b * 18;
      var by = y + 42;
      drawRect(ctx, bx, by, 16, 16, COLOR_SLOT, COLOR_BORDER);
      ctx.drawImage(GFX.getSprite(icon.sprite, icon.palette), bx + 1, by + 1, 14, 14);
      drawTextShadow(ctx, Math.ceil(buff.remaining) + '', bx + 8, by + 17, COLOR_TEXT, FONT_SMALL, 'center');
    }
    for (var i = 0; i < 10; i++) {
      var rect = hotbarRect(i);
      drawSlot(ctx, rect, Player.inventory[i], {
        selected: i === Player.selectedHotbar,
        hover: pointInRect(Input.mouse.canvasX, Input.mouse.canvasY, rect),
      });
      drawTextShadow(ctx, String((i + 1) % 10), rect.x + 1, rect.y + 1, COLOR_TEXT_FAINT, FONT_SMALL);
    }
    var held = Player.getHeldDef();
    if (held) {
      var hbSize = UI.hotbarSizePx || 42;
      drawTextShadow(ctx, held.name, Camera.viewW / 2, Camera.viewH - hbSize - 28,
        COLOR_GOLD, FONT_BOLD, 'center');
    }
    renderMinimapHud(ctx);
    renderBossBar(ctx);
    renderFishingHud(ctx);
    renderToasts(ctx);
    renderPauseBanner(ctx);
    if (UI.damageFlash > 0) {
      ctx.fillStyle = 'rgba(224,58,78,' + (UI.damageFlash * 0.35).toFixed(3) + ')';
      ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);
    }
  }

  function renderMinimapHud(ctx) {
    var rect = minimapRect();
    if (!UI.minimapCanvas) {
      refreshMinimap();
    }
    drawRect(ctx, rect.x - 2, rect.y - 2, rect.w + 4, rect.h + 4, COLOR_PANEL, COLOR_BORDER);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(UI.minimapCanvas, rect.x, rect.y, rect.w, rect.h);
    ctx.drawImage(UI.fogMaskCanvas, rect.x, rect.y, rect.w, rect.h);
    var scale = rect.w / World.SIZE;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rect.x + (Player.x / 16) * scale - 1, rect.y + (Player.y / 16) * scale - 1, 3, 3);
    if (Entities.boss) {
      ctx.fillStyle = COLOR_RED;
      ctx.fillRect(rect.x + (Entities.boss.x / 16) * scale - 1, rect.y + (Entities.boss.y / 16) * scale - 1, 3, 3);
    }
    drawTextShadow(ctx, 'M — карта', rect.x + 2, rect.y + rect.h - 9, COLOR_TEXT_DIM, FONT_SMALL);
  }

  function renderBossBar(ctx) {
    var boss = Entities.getActiveBoss();
    if (!boss) {
      return;
    }
    var w = 220;
    var x = (Camera.viewW - w) / 2;
    var y = 8;
    drawTextShadow(ctx, boss.name, x + w / 2, y, COLOR_RED, FONT_BOLD, 'center');
    drawBar(ctx, x, y + 11, w, 8, boss.hp / boss.maxHp, COLOR_RED);
    drawTextShadow(ctx, boss.phaseName + ' (' + (boss.phase + 1) + '/' + boss.phaseCount + ')',
      x + w / 2, y + 21, COLOR_TEXT_DIM, FONT_SMALL, 'center');
  }

  function renderFishingHud(ctx) {
    if (!Fishing.isActive()) {
      return;
    }
    var w = 140;
    var x = (Camera.viewW - w) / 2;
    var y = Camera.viewH - HUD_SLOT - 40;
    var stateNames = {
      cast: 'Заброс...', wait: 'Жди поклёвку... (ЛКМ рано = испуг)',
      bite: 'ПОДСЕКАЙ! (ЛКМ)', reel: 'Держи натяжение в зелёной зоне!',
    };
    drawTextShadow(ctx, stateNames[Fishing.state] || '', x + w / 2, y - 10,
      Fishing.state === 'bite' ? COLOR_GOLD : COLOR_TEXT, FONT_NORMAL, 'center');
    if (Fishing.state === 'reel') {
      drawRect(ctx, x, y, w, 8, '#0a0c12', COLOR_BORDER);
      ctx.fillStyle = '#2e8a2e';
      ctx.fillRect(x + w * (FISH_ZONE_LOW / 100), y + 1, w * ((FISH_ZONE_HIGH - FISH_ZONE_LOW) / 100), 6);
      ctx.fillStyle = Fishing.tension >= 95 ? COLOR_RED : COLOR_GOLD;
      ctx.fillRect(x + w * (Fishing.tension / 100) - 1, y - 1, 2, 10);
      drawBar(ctx, x, y + 11, w, 4, Fishing.fishStamina / FISH_STAMINA_MAX, COLOR_MANA);
      drawTextShadow(ctx, 'ЛКМ держать = тянуть · отпустить = слабина', x + w / 2, y + 18, COLOR_TEXT_DIM, FONT_SMALL, 'center');
    }
  }

  function renderToasts(ctx) {
    var y = 40;
    var shown = 0;
    for (var i = UI.toasts.length - 1; i >= 0 && shown < MAX_TOASTS; i--) {
      var toast = UI.toasts[i];
      var alpha = clamp(toast.life / 0.5, 0, 1);
      var color = COLOR_TEXT;
      if (toast.kind === 'achievement') {
        color = COLOR_GOLD;
      } else if (toast.kind === 'warn') {
        color = '#ff9a8a';
      } else if (toast.kind === 'egg') {
        color = COLOR_GREEN;
      } else if (toast.kind === 'skill') {
        color = COLOR_ACCENT;
      }
      ctx.globalAlpha = alpha;
      var width = Math.min(260, toast.text.length * 4.6 + 14);
      var x = (Camera.viewW - width) / 2;
      drawRect(ctx, x, y, width, 13, 'rgba(7,8,12,0.9)',
        toast.kind === 'achievement' ? COLOR_GOLD : COLOR_BORDER);
      drawText(ctx, truncateText(ctx, toast.text, width - 10, FONT_SMALL), x + width / 2, y + 3, color, FONT_SMALL, 'center');
      ctx.globalAlpha = 1;
      y += 16;
      shown += 1;
    }
  }

  function renderPauseBanner(ctx) {
    if (!Time.paused || !Player.openPanel) {
      return;
    }
    var label = Player.openPanel.type === 'pause' ? 'ИГРА НА ПАУЗЕ' : 'ИГРА НА ПАУЗЕ (Автопауза)';
    var w = label.length * 5 + 16;
    drawRect(ctx, (Camera.viewW - w) / 2, 0, w, 12, 'rgba(224,58,78,0.2)', COLOR_RED);
    drawTextShadow(ctx, label, Camera.viewW / 2, 3, '#ff9a8a', FONT_BOLD, 'center');
  }

  function renderVictory(ctx) {
    ctx.fillStyle = 'rgba(4,5,10,0.85)';
    ctx.fillRect(0, 0, Camera.viewW, Camera.viewH);
    var cx = Camera.viewW / 2;
    drawTextShadow(ctx, 'ЯДРО ПРОБУЖДЕНО!', cx, 60, COLOR_GOLD, FONT_LOGO, 'center');
    drawText(ctx, 'Три души собраны. CORE CREEPER пройден.', cx, 96, COLOR_ACCENT, FONT_NORMAL, 'center');
    drawText(ctx, 'Убийств: ' + Entities.stats.totalKills + ' · Смертей: ' + Player.stats.deaths +
      ' · Крафтов: ' + World.stats.itemsCrafted, cx, 116, COLOR_TEXT_DIM, FONT_NORMAL, 'center');
    drawText(ctx, 'Алмазов: ' + World.stats.diamondsMined + ' · Рыб: ' + World.stats.fishCaught +
      ' · TNT: ' + World.stats.tntDetonated, cx, 128, COLOR_TEXT_DIM, FONT_NORMAL, 'center');
    drawText(ctx, 'Notch бы гордился. Спасибо за игру!', cx, 148, COLOR_GREEN, FONT_NORMAL, 'center');
    drawButton(ctx, 'victory_continue', { x: cx - 90, y: 176, w: 180, h: 18 }, 'Продолжить исследование', function () {
      UI.victoryShown = false;
    }, { color: COLOR_ACCENT });
    drawButton(ctx, 'victory_menu', { x: cx - 90, y: 200, w: 180, h: 16 }, 'В главное меню', function () {
      window.CK.Main.returnToMenu();
    }, {});
  }

  /* ====================================================================== */
  /* ГЛАВНЫЙ UPDATE / RENDER UI                                              */
  /* ====================================================================== */

  UI.update = function (rawDt) {
    UI.hoverTooltip = null;
    UI.damageFlash = Math.max(0, UI.damageFlash - rawDt);
    UI.pauseOpen = !!(Player.openPanel && Player.openPanel.type === 'pause');
    for (var t = UI.toasts.length - 1; t >= 0; t--) {
      UI.toasts[t].life -= rawDt;
      if (UI.toasts[t].life <= 0) {
        UI.toasts.splice(t, 1);
      }
    }
    UI.minimapTimer += rawDt;
    if (UI.minimapTimer > 1.0 && World.ready) {
      UI.minimapTimer = 0;
      refreshMinimap();
    }
    var Main = window.CK.Main;
    if (!Main || Main.mode === 'menu') {
      updateMainMenu();
      var cx = Camera.viewW / 2;
      var btnW = 280;
      var btnX = cx - btnW / 2;
      registerButton('menu_new', { x: btnX, y: 220, w: btnW, h: 36 }, function () {
        Main.newGame();
      }, true);
      registerButton('menu_continue', { x: btnX, y: 268, w: btnW, h: 36 }, function () {
        Main.loadGame();
      }, Main.hasSave());
      registerButton('menu_mute', { x: btnX, y: 316, w: btnW, h: 28 }, function () {
        Audio.toggleMute();
      }, true);
      processFrameButtons({ x: Input.mouse.canvasX, y: Input.mouse.canvasY });
      consumeUiClicksIfHandled();
      return;
    }
    if (UI.victoryShown) {
      processFrameButtons({ x: Input.mouse.canvasX, y: Input.mouse.canvasY });
      Input.mouse.leftPressed = false;
      Input.mouse.rightPressed = false;
      return;
    }
    if (!Player.openPanel) {
      updateHud();
      if (pointerOverHud()) {
        Input.mouse.leftDown = false;
        Input.mouse.rightDown = false;
        Input.mouse.leftPressed = false;
        Input.mouse.rightPressed = false;
      }
      if (Input.actionPressed('interact')) {
        var target = Player.getInteractTarget();
        if (target.inReach && World.getTile(target.tx, target.ty) === 'core') {
          Player.setPanel('core', null);
          delete Input.keysPressed['KeyE'];
          Audio.play('rune_hum');
        }
      }
      return;
    }
    computePanelTransform();
    var local = panelLocalMouse();
    var panel = Player.openPanel;
    if (panel.type === 'inventory') {
      updateCharacterPanel(local);
    } else if (panel.type === 'chest') {
      updateChestPanel(local, panel.obj);
    } else if (panel.type === 'furnace') {
      updateFurnacePanel(local, panel.obj);
    } else if (panel.type === 'machine') {
      updateMachinePanel(local, panel.obj);
    } else if (panel.type === 'core') {
      updateCorePanel(local);
    } else if (panel.type === 'pause') {
      updatePausePanel(local);
    }
    processFrameButtons(local);
    Input.mouse.leftPressed = false;
    Input.mouse.rightPressed = false;
    Input.mouse.leftDown = false;
    Input.mouse.rightDown = false;
    Input.mouse.wheelDelta = 0;
  };

  function processFrameButtons(local) {
    if (!Input.mouse.leftPressed) {
      return;
    }
    for (var i = 0; i < UI.frameButtons.length; i++) {
      var button = UI.frameButtons[i];
      if (button.enabled && pointInRect(local.x, local.y, button.rect)) {
        Audio.play('ui_click');
        button.onClick();
        Input.mouse.leftPressed = false;
        return;
      }
    }
  }

  function consumeUiClicksIfHandled() {
    if (!Input.mouse.leftPressed) {
      return;
    }
  }

  UI.render = function (ctx) {
   UI.frameButtons.length = 0;
    ctx.imageSmoothingEnabled = false;
    var Main = window.CK.Main;
    if (!Main || Main.mode === 'menu') {
      renderMainMenu(ctx);
      renderTooltip(ctx);
      renderCursorStack(ctx);
      return;
    }
    renderHud(ctx);
    if (UI.victoryShown) {
      renderVictory(ctx);
      renderTooltip(ctx);
      return;
    }
    var panel = Player.openPanel;
    if (panel) {
      if (panel.type === 'map') {
        renderMapPanel(ctx);
      } else {
        computePanelTransform();
        var local = panelLocalMouse();
        ctx.save();
        ctx.translate(UI.panelOffsetX, UI.panelOffsetY);
        ctx.scale(UI.uiScale, UI.uiScale);
        if (panel.type === 'inventory') {
          renderCharacterPanel(ctx, local);
        } else if (panel.type === 'chest') {
          renderChestPanel(ctx, local, panel.obj);
        } else if (panel.type === 'furnace') {
          renderFurnacePanel(ctx, local, panel.obj);
        } else if (panel.type === 'machine') {
          renderMachinePanel(ctx, local, panel.obj);
        } else if (panel.type === 'core') {
          renderCorePanel(ctx, local);
        } else if (panel.type === 'pause') {
          renderPausePanel(ctx, local);
        }
        ctx.restore();
      }
    }
    renderTooltip(ctx);
    renderCursorStack(ctx);
  };

  function renderCursorStack(ctx) {
    if (!UI.cursorStack) {
      return;
    }
    drawItemIcon(ctx, UI.cursorStack, Input.mouse.canvasX - 7, Input.mouse.canvasY - 7, 14);
    if (UI.cursorStack.count > 1) {
      drawTextShadow(ctx, String(UI.cursorStack.count), Input.mouse.canvasX + 7, Input.mouse.canvasY + 2,
        '#fff', FONT_SMALL, 'right');
    }
  }

  UI.returnCursor = returnCursorToInventory;
})();