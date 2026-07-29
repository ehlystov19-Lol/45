// 80x80 Kingdom Strategy Client Engine
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const loginOverlay = document.getElementById('loginOverlay');
const hud = document.getElementById('hud');
const joinBtn = document.getElementById('joinBtn');
const playerNameInput = document.getElementById('playerName');
const slotStatus = document.getElementById('slotStatus');
const goldCountEl = document.getElementById('goldCount');
const slotsBar = document.getElementById('slotsBar');
const readyBtn = document.getElementById('readyBtn');
const readyCountEl = document.getElementById('readyCount');
const phaseBanner = document.getElementById('phaseBanner');
const phaseText = document.getElementById('phaseText');

let GRID_SIZE = 80;
let cellSize = 18;
let cameraX = 0;
let cameraY = 0;

let socket = null;
let myId = null;
let mySlot = null;

let slotsConfig = [
  { slot: 0, name: 'Северо-Запад', color: '#00f3ff', base_x: 3, base_y: 3 },
  { slot: 1, name: 'Северо-Восток', color: '#ff0055', base_x: 76, base_y: 3 },
  { slot: 2, name: 'Юго-Запад', color: '#00ff66', base_x: 3, base_y: 76 },
  { slot: 3, name: 'Юго-Восток', color: '#ffe600', base_x: 76, base_y: 76 }
];

let upgradeCosts = {
  'wall': [0, 50, 100, 200, 400],
  'miner': [0, 80, 150, 300, 600],
  'barracks': [0, 150, 300, 500, 1000]
};

let players = [];
let buildings = [];
let warriors = [];
let floatingTexts = [];

let battlePhase = false;
let readyCount = 0;
let totalPlayers = 0;
let selectedBuilding = 'wall';

let localGold = 200;
let lastMineTime = 0;

// Continuous LKM Drag Building
let isLeftMouseDown = false;
let lastBuildCell = { gx: -1, gy: -1 };

// Pan & Drag State
let isDragging = false;
let dragStartX = 0;
let dragStartY = 0;
let camStartX = 0;
let camStartY = 0;

// Resize Handler
function resizeCanvas() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  centerCameraOnBase();
}
window.addEventListener('resize', resizeCanvas);

function centerCameraOnBase() {
  const targetSlot = (mySlot !== null && mySlot >= 0 && mySlot < 4) ? mySlot : 0;
  const cfg = slotsConfig[targetSlot] || slotsConfig[0];
  cameraX = canvas.width / 2 - (cfg.base_x * cellSize);
  cameraY = canvas.height / 2 - (cfg.base_y * cellSize);
}

// Mouse Wheel Zoom
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
  const newCellSize = Math.max(10, Math.min(45, Math.floor(cellSize * zoomFactor)));

  if (newCellSize !== cellSize) {
    const mouseX = e.clientX;
    const mouseY = e.clientY;
    cameraX = mouseX - (mouseX - cameraX) * (newCellSize / cellSize);
    cameraY = mouseY - (mouseY - cameraY) * (newCellSize / cellSize);
    cellSize = newCellSize;
  }
}, { passive: false });

// Mouse Down (LKM to build, PKM/Middle to drag camera)
canvas.addEventListener('mousedown', (e) => {
  if (e.button === 0 && !e.shiftKey) {
    isLeftMouseDown = true;
    handleGridAction(e.clientX, e.clientY);
  } else if (e.button === 2 || e.button === 1 || e.shiftKey) {
    isDragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    camStartX = cameraX;
    camStartY = cameraY;
  }
});

canvas.addEventListener('mousemove', (e) => {
  if (isDragging) {
    cameraX = camStartX + (e.clientX - dragStartX);
    cameraY = camStartY + (e.clientY - dragStartY);
  } else if (isLeftMouseDown) {
    handleGridAction(e.clientX, e.clientY);
  }
});

window.addEventListener('mouseup', () => { 
  isDragging = false; 
  isLeftMouseDown = false;
  lastBuildCell = { gx: -1, gy: -1 };
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function handleGridAction(clientX, clientY) {
  if (!socket || socket.readyState !== WebSocket.OPEN || mySlot === null) return;

  const rect = canvas.getBoundingClientRect();
  const clickX = clientX - rect.left - cameraX;
  const clickY = clientY - rect.top - cameraY;

  const gx = Math.floor(clickX / cellSize);
  const gy = Math.floor(clickY / cellSize);

  if (gx >= 0 && gx < GRID_SIZE && gy >= 0 && gy < GRID_SIZE) {
    if (lastBuildCell.gx !== gx || lastBuildCell.gy !== gy) {
      lastBuildCell = { gx, gy };
      socket.send(JSON.stringify({
        type: 'build',
        building_type: selectedBuilding,
        x: gx,
        y: gy
      }));
    }
  }
}

// Gold Mining Helper Function (+3 Gold per 0.35s)
function mineGold(x, y) {
  const now = Date.now();
  if (now - lastMineTime >= 350) {
    lastMineTime = now;
    if (typeof localGold !== 'number' || isNaN(localGold)) localGold = 200;
    localGold += 3;
    
    const pList = Array.isArray(players) ? players : [];
    const me = pList.find(p => p.id === myId);
    if (me && typeof me.gold === 'number') {
      me.gold = localGold;
    }
    
    if (goldCountEl) {
      goldCountEl.innerText = localGold;
    }

    spawnFloatingText('+3 💰', x || window.innerWidth / 2, y || 100, '#ffe600');

    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'click_gold_mine' }));
    }
  }
}

// Bind HUD Buttons
document.addEventListener('DOMContentLoaded', () => {
  const mineGoldBtn = document.getElementById('mineGoldBtn');
  const navBaseBtn = document.getElementById('navBaseBtn');

  if (mineGoldBtn) {
    mineGoldBtn.addEventListener('click', (e) => mineGold(e.clientX, e.clientY));
  }
  if (navBaseBtn) {
    navBaseBtn.addEventListener('click', centerCameraOnBase);
  }

  // Upgrades Buttons
  ['wall', 'miner', 'barracks'].forEach(btype => {
    const btnName = `upg${btype.charAt(0).toUpperCase() + btype.slice(1)}Btn`;
    const btn = document.getElementById(btnName);
    if (btn) {
      btn.addEventListener('click', () => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({
            type: 'upgrade_building',
            building_type: btype
          }));
        }
      });
    }
  });
});

// Build Toolbar Selection
document.querySelectorAll('.build-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.build-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedBuilding = btn.dataset.type;
  });
});

// Ready Button Toggle
readyBtn.addEventListener('click', () => {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'toggle_ready' }));
  }
});

// Join Game
joinBtn.addEventListener('click', () => {
  const name = playerNameInput.value.trim() || 'Лорд';
  connectWebSocket(name);
});

// WebSocket Connection Setup
function connectWebSocket(name) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    loginOverlay.classList.add('hidden');
    hud.classList.remove('hidden');
    return;
  }

  slotStatus.innerText = 'Подключение к серверу...';
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${protocol}//${location.host}/ws`);

  socket.onopen = () => {
    slotStatus.innerText = 'Подключено! Входим в игру...';
    socket.send(JSON.stringify({
      type: 'join',
      name
    }));
    loginOverlay.classList.add('hidden');
    hud.classList.remove('hidden');
  };

  socket.onerror = (err) => {
    console.error('WebSocket Error:', err);
    slotStatus.innerText = '❌ Ошибка подключения! Запустите start.bat в папке проекта.';
    slotStatus.style.color = '#ff0055';
  };

  socket.onclose = () => {
    console.log('Socket closed');
    slotStatus.innerText = '⚠️ Соединение разорвано. Перезагрузите страницу.';
    slotStatus.style.color = '#ffe600';
  };

  socket.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.type === 'init') {
      myId = data.id;
      mySlot = data.slot;
      if (Array.isArray(data.slots_config)) slotsConfig = data.slots_config;
      GRID_SIZE = data.grid_size || 80;
      if (data.upgrade_costs) upgradeCosts = data.upgrade_costs;
      resizeCanvas();
      centerCameraOnBase();
    } else if (data.type === 'state') {
      battlePhase = Boolean(data.battle_phase);
      readyCount = data.ready_count || 0;
      totalPlayers = data.total_players || 0;
      players = Array.isArray(data.players) ? data.players : [];
      buildings = Array.isArray(data.buildings) ? data.buildings : [];
      warriors = Array.isArray(data.warriors) ? data.warriors : [];
      updateHUD();
    } else if (data.type === 'error') {
      alert(data.message);
    }
  };
}

// Floating Text Feedback Animation
function spawnFloatingText(text, x, y, color) {
  floatingTexts.push({
    text,
    x,
    y,
    color,
    alpha: 1.0,
    vy: -1.5
  });
}

// Update HUD Overlay & Upgrade Buttons
function updateHUD() {
  const pList = Array.isArray(players) ? players : [];
  const me = pList.find(p => p.id === myId);

  if (me && typeof me.gold === 'number') {
    localGold = me.gold;
  }
  if (typeof localGold !== 'number' || isNaN(localGold)) {
    localGold = 200;
  }

  if (goldCountEl) {
    goldCountEl.innerText = localGold;
  }

  if (me) {
    if (me.ready) {
      readyBtn.classList.add('is-ready');
    } else {
      readyBtn.classList.remove('is-ready');
    }

    const upg = me.upgrades || { 'wall': 1, 'miner': 1, 'barracks': 1 };

    ['wall', 'miner', 'barracks'].forEach(btype => {
      const capName = btype.charAt(0).toUpperCase() + btype.slice(1);
      const lvlEl = document.getElementById(`lvl${capName}`);
      const costEl = document.getElementById(`cost${capName}`);

      const curLvl = upg[btype] || 1;
      if (lvlEl) lvlEl.innerText = curLvl;

      if (costEl) {
        if (curLvl >= 5) {
          costEl.innerText = 'МАКС. (5/5)';
          costEl.style.color = '#00ff66';
        } else if (upgradeCosts[btype]) {
          const nextCost = upgradeCosts[btype][curLvl] || 100;
          costEl.innerText = `${nextCost} 💰`;
          costEl.style.color = '#ffe600';
        }
      }
    });
  }

  readyCountEl.innerText = `(${readyCount || 0}/${totalPlayers || 0})`;

  if (battlePhase) {
    phaseBanner.className = 'phase-banner battle-phase';
    phaseText.innerText = '⚔️ ФАЗА СРАЖЕНИЯ! ВОЙНА НАЧАЛАСЬ!';
  } else {
    phaseBanner.className = 'phase-banner build-phase';
    phaseText.innerText = 'ФАЗА СТРОИТЕЛЬСТВА: Стройте и прокачивайте здания до 5 ур.!';
  }

  slotsBar.innerHTML = [0, 1, 2, 3].map(slotIdx => {
    const p = pList.find(player => player.slot === slotIdx);
    if (p) {
      return `
        <div class="slot-badge">
          <div class="slot-dot" style="background: ${p.color || '#00f3ff'}; box-shadow: 0 0 8px ${p.color || '#00f3ff'};"></div>
          <span>${escapeHTML(p.name || 'Игрок')}</span>
          <span class="${p.ready ? 'slot-ready' : ''}">${p.ready ? '✔' : '⏳'}</span>
        </div>
      `;
    } else {
      return `
        <div class="slot-badge" style="opacity: 0.4;">
          <div class="slot-dot" style="background: #444;"></div>
          <span>Пусто</span>
        </div>
      `;
    }
  }).join('');
}

function escapeHTML(str) {
  if (!str) return 'Игрок';
  return String(str).replace(/[&<>'"]/g, 
    tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag)
  );
}

// 60 FPS Render Loop
function render() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.translate(cameraX, cameraY);

  // 1. Draw 4 Territory Quadrants Tint (40x40 each)
  drawQuadrants();

  // 2. Draw Grid Lines
  drawGrid();

  // 3. Draw Default Castles for 4 Corners (guarantees base castles are always rendered!)
  drawDefaultCastles();

  // 4. Draw Buildings & Dynamic Castles
  const bList = Array.isArray(buildings) ? buildings : [];
  bList.forEach(b => drawBuilding(b));

  // 5. Draw Warriors
  const wList = Array.isArray(warriors) ? warriors : [];
  wList.forEach(w => drawWarrior(w));

  ctx.restore();

  // 6. Draw Floating Visual Text Indicators (+3 Gold)
  for (let i = floatingTexts.length - 1; i >= 0; i--) {
    const ft = floatingTexts[i];
    ft.y += ft.vy;
    ft.alpha -= 0.02;

    if (ft.alpha <= 0) {
      floatingTexts.splice(i, 1);
      continue;
    }

    ctx.save();
    ctx.globalAlpha = Math.max(0, ft.alpha);
    ctx.font = 'bold 16px Outfit, sans-serif';
    ctx.fillStyle = ft.color;
    ctx.textAlign = 'center';
    ctx.shadowColor = '#000000';
    ctx.shadowBlur = 4;
    ctx.fillText(ft.text, ft.x, ft.y);
    ctx.restore();
  }

  requestAnimationFrame(render);
}

// Draw 4 Quadrants Background Tint (40x40)
function drawQuadrants() {
  const quadSize = 40 * cellSize;

  const colors = [
    'rgba(0, 243, 255, 0.05)',  // Top-Left
    'rgba(255, 0, 85, 0.05)',   // Top-Right
    'rgba(0, 255, 102, 0.05)',  // Bottom-Left
    'rgba(255, 230, 0, 0.05)'   // Bottom-Right
  ];

  ctx.fillStyle = colors[0]; ctx.fillRect(0, 0, quadSize, quadSize);
  ctx.fillStyle = colors[1]; ctx.fillRect(quadSize, 0, quadSize, quadSize);
  ctx.fillStyle = colors[2]; ctx.fillRect(0, quadSize, quadSize, quadSize);
  ctx.fillStyle = colors[3]; ctx.fillRect(quadSize, quadSize, quadSize, quadSize);
}

// Draw Grid Lines
function drawGrid() {
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;

  for (let c = 0; c <= GRID_SIZE; c++) {
    const pos = c * cellSize;
    ctx.beginPath(); ctx.moveTo(pos, 0); ctx.lineTo(pos, GRID_SIZE * cellSize); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, pos); ctx.lineTo(GRID_SIZE * cellSize, pos); ctx.stroke();
  }

  // Quadrant Dividers
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 2;
  const midPos = 40 * cellSize;
  ctx.beginPath(); ctx.moveTo(midPos, 0); ctx.lineTo(midPos, GRID_SIZE * cellSize); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, midPos); ctx.lineTo(GRID_SIZE * cellSize, midPos); ctx.stroke();

  // Outer Map Border
  ctx.strokeStyle = '#00f3ff';
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, GRID_SIZE * cellSize, GRID_SIZE * cellSize);
}

// Draw Default Base Castles in 4 Corners (guaranteed visual!)
function drawDefaultCastles() {
  const bList = Array.isArray(buildings) ? buildings : [];
  slotsConfig.forEach(cfg => {
    const hasCastleInState = bList.some(b => b.type === 'castle' && b.slot === cfg.slot);
    if (!hasCastleInState) {
      const px = cfg.base_x * cellSize;
      const py = cfg.base_y * cellSize;
      ctx.save();
      ctx.fillStyle = cfg.color || '#00f3ff';
      ctx.fillRect(px, py, cellSize * 2, cellSize * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.strokeRect(px, py, cellSize * 2, cellSize * 2);
      ctx.restore();
    }
  });
}

// Level Tier Palette (Levels 1..5)
const TIER_COLORS = [
  null,        // Lvl 1: Standard Player Color
  '#cd7f32',   // Lvl 2: Bronze
  '#e0e0e0',   // Lvl 3: Silver
  '#ffd700',   // Lvl 4: Gold
  '#ff00ff'    // Lvl 5: Master Diamond Purple
];

// Draw Building Vector Graphics with Tier Upgrades
function drawBuilding(b) {
  if (!b) return;
  const px = b.x * cellSize;
  const py = b.y * cellSize;
  const lvl = Math.max(1, Math.min(5, b.level || 1));
  const tierColor = TIER_COLORS[lvl] || b.color || '#00f3ff';

  ctx.save();

  if (b.type === 'castle') {
    ctx.fillStyle = b.color || '#00f3ff';
    ctx.fillRect(px, py, cellSize * 2, cellSize * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.strokeRect(px, py, cellSize * 2, cellSize * 2);

    // Label on Castle
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px Outfit, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🏰 ЗАМОК', px + cellSize, py - 4);
  } else if (b.type === 'wall') {
    ctx.fillStyle = lvl >= 4 ? '#331a00' : (lvl >= 2 ? '#3d485e' : '#667799');
    ctx.fillRect(px + 1, py + 1, cellSize - 2, cellSize - 2);

    ctx.strokeStyle = lvl > 1 ? tierColor : (b.color || '#00f3ff');
    ctx.lineWidth = lvl >= 4 ? 2.5 : 1.5;
    ctx.strokeRect(px + 1, py + 1, cellSize - 2, cellSize - 2);
  } else if (b.type === 'miner') {
    ctx.fillStyle = lvl > 1 ? tierColor : (b.color || '#00f3ff');
    ctx.fillRect(px + 2, py + 2, cellSize - 4, cellSize - 4);

    ctx.fillStyle = '#ffe600';
    ctx.beginPath();
    ctx.arc(px + cellSize / 2, py + cellSize / 2, 4 + (lvl - 1), 0, Math.PI * 2);
    ctx.fill();
  } else if (b.type === 'barracks') {
    ctx.fillStyle = lvl > 1 ? tierColor : (b.color || '#00f3ff');
    ctx.beginPath();
    ctx.arc(px + cellSize / 2, py + cellSize / 2, cellSize / 2 - 1, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5 + (lvl * 0.5);
    ctx.stroke();
  }

  // Level Dots / Star Badges on Building
  if (lvl > 1) {
    ctx.fillStyle = tierColor;
    ctx.shadowColor = tierColor;
    ctx.shadowBlur = 6;
    for (let k = 0; k < lvl; k++) {
      ctx.beginPath();
      ctx.arc(px + 4 + (k * 4), py + 4, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Health Bar
  if (typeof b.hp === 'number' && typeof b.max_hp === 'number' && b.hp < b.max_hp) {
    const hpRatio = Math.max(0, b.hp / b.max_hp);
    const bW = b.type === 'castle' ? cellSize * 2 : cellSize;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fillRect(px, py - 6, bW, 4);
    ctx.fillStyle = hpRatio > 0.5 ? '#00ff66' : '#ff0055';
    ctx.fillRect(px, py - 6, bW * hpRatio, 4);
  }

  ctx.restore();
}

// Draw Warrior Vector Graphics & 4-Cell Aggro Sensor Ring
function drawWarrior(w) {
  if (!w) return;
  const px = w.x * cellSize + cellSize / 2;
  const py = w.y * cellSize + cellSize / 2;
  const lvl = Math.max(1, Math.min(5, w.level || 1));
  const tierColor = TIER_COLORS[lvl] || w.color || '#00f3ff';

  ctx.save();

  // 4-Cell Aggro Radius Aura Ring (during Battle Phase)
  if (battlePhase) {
    ctx.strokeStyle = tierColor;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.arc(px, py, 4 * cellSize, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1.0;
  }

  // Warrior Body
  ctx.fillStyle = lvl > 1 ? tierColor : (w.color || '#00f3ff');
  ctx.beginPath();
  ctx.arc(px, py, Math.max(4, cellSize / 3) + (lvl * 0.5), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

// Start Render Loop
resizeCanvas();
requestAnimationFrame(render);
