const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const WORLD_WIDTH = 2000;
const WORLD_HEIGHT = 2000;
const TICK_RATE = 60; // 60 updates per sec
const MAX_ORBS = 60;
const BASE_RADIUS = 22;
const MAX_RADIUS = 50;

app.use(express.static(path.join(__dirname, 'public')));

// Game State
const players = new Map(); // socketId -> Player
const orbs = [];

function randomRange(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function spawnOrb() {
  return {
    id: Math.random().toString(36).substr(2, 9),
    x: randomRange(50, WORLD_WIDTH - 50),
    y: randomRange(50, WORLD_HEIGHT - 50),
    color: ['#00f3ff', '#ff0055', '#ffe600', '#00ff66', '#b000ff'][randomRange(0, 4)],
    value: 10
  };
}

// Populate initial orbs
for (let i = 0; i < MAX_ORBS; i++) {
  orbs.push(spawnOrb());
}

let currentItPlayerId = null;

function assignItPlayer() {
  if (players.size === 0) {
    currentItPlayerId = null;
    return;
  }
  const playerIds = Array.from(players.keys());
  currentItPlayerId = playerIds[Math.floor(Math.random() * playerIds.length)];
  const p = players.get(currentItPlayerId);
  if (p) p.isIt = true;
}

// WebSocket Connection
wss.on('connection', (ws) => {
  const id = Math.random().toString(36).substr(2, 9);
  
  // Default player state
  const player = {
    id,
    name: `Player_${id.slice(0, 4)}`,
    color: '#00f3ff',
    x: randomRange(100, WORLD_WIDTH - 100),
    y: randomRange(100, WORLD_HEIGHT - 100),
    targetX: 0,
    targetY: 0,
    radius: BASE_RADIUS,
    score: 0,
    isIt: false,
    lastTagTime: 0,
    speed: 5
  };

  players.set(id, player);

  if (players.size === 1 || !currentItPlayerId) {
    assignItPlayer();
  }

  // Send init message
  ws.send(JSON.stringify({
    type: 'init',
    id,
    world: { width: WORLD_WIDTH, height: WORLD_HEIGHT }
  }));

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      const p = players.get(id);
      if (!p) return;

      if (data.type === 'join') {
        if (data.name) p.name = data.name.substring(0, 15);
        if (data.color) p.color = data.color;
      } else if (data.type === 'input') {
        // Direct position or direction input
        const dx = data.dx || 0;
        const dy = data.dy || 0;
        
        if (dx !== 0 || dy !== 0) {
          const len = Math.hypot(dx, dy);
          const currentSpeed = Math.max(3.5, p.speed - (p.radius - BASE_RADIUS) * 0.05);
          p.x = Math.max(p.radius, Math.min(WORLD_WIDTH - p.radius, p.x + (dx / len) * currentSpeed));
          p.y = Math.max(p.radius, Math.min(WORLD_HEIGHT - p.radius, p.y + (dy / len) * currentSpeed));
        }
      } else if (data.type === 'reaction') {
        // Broadcast emoji reaction to all
        broadcast({
          type: 'reaction',
          playerId: id,
          emoji: data.emoji
        });
      }
    } catch (e) {
      console.error('Error handling message:', e);
    }
  });

  ws.on('close', () => {
    players.delete(id);
    if (currentItPlayerId === id) {
      assignItPlayer();
    }
  });
});

function broadcast(data) {
  const payload = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

// Game Physics Loop
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = (now - lastTick) / 1000;
  lastTick = now;

  const playerList = Array.from(players.values());

  // 1. Orb collection
  playerList.forEach((p) => {
    for (let i = orbs.length - 1; i >= 0; i--) {
      const orb = orbs[i];
      const dist = Math.hypot(p.x - orb.x, p.y - orb.y);
      if (dist < p.radius + 8) {
        // Eat orb
        p.score += orb.value;
        p.radius = Math.min(MAX_RADIUS, BASE_RADIUS + Math.floor(p.score / 50));
        orbs.splice(i, 1);
        orbs.push(spawnOrb());

        // Notify eating event for particles
        broadcast({
          type: 'orbEaten',
          orbId: orb.id,
          x: orb.x,
          y: orb.y,
          color: orb.color,
          playerId: p.id
        });
      }
    }
  });

  // 2. Tag Transfer Logic (Collision between IT and others)
  if (currentItPlayerId && players.has(currentItPlayerId)) {
    const itPlayer = players.get(currentItPlayerId);
    
    // Reward IT player with passive points
    itPlayer.score += 1;

    playerList.forEach((other) => {
      if (other.id !== itPlayer.id && now - itPlayer.lastTagTime > 2000 && now - other.lastTagTime > 2000) {
        const dist = Math.hypot(itPlayer.x - other.x, itPlayer.y - other.y);
        if (dist < itPlayer.radius + other.radius) {
          // Transfer IT status!
          itPlayer.isIt = false;
          itPlayer.lastTagTime = now;
          
          other.isIt = true;
          other.lastTagTime = now;
          currentItPlayerId = other.id;

          broadcast({
            type: 'tagTransfer',
            fromId: itPlayer.id,
            toId: other.id
          });
        }
      }
    });
  }

  // 3. Broadcast Snapshot
  broadcast({
    type: 'state',
    players: playerList.map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      x: p.x,
      y: p.y,
      radius: p.radius,
      score: p.score,
      isIt: p.id === currentItPlayerId
    })),
    orbs
  });

}, 1000 / TICK_RATE);

server.listen(PORT, () => {
  console.log(`🎮 Neon Orbs Server running at http://localhost:${PORT}`);
});
