import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

interface PlayerRecord {
  id: string;
  room: string;
  name: string;
  carId: string;
  paintHex: string;
  trackId: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  drifting: boolean;
  nosActive: boolean;
  health: number;
  kills: number;
  updatedAt: number;
}

interface RoomState {
  players: Map<string, { record: PlayerRecord; socket: WebSocket }>;
}

const rooms = new Map<string, RoomState>();

function sanitizeRoom(raw: unknown): string {
  const s = String(raw || 'APEX1').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return (s || 'APEX1').slice(0, 12);
}

function sanitizeName(raw: unknown): string {
  const s = String(raw || 'Racer').trim();
  return (s || 'Racer').slice(0, 16);
}

function getOrCreateRoom(code: string): RoomState {
  let room = rooms.get(code);
  if (!room) {
    room = { players: new Map() };
    rooms.set(code, room);
  }
  return room;
}

function broadcast(room: RoomState, payload: unknown, exceptId?: string) {
  const msg = JSON.stringify(payload);
  for (const [pid, entry] of room.players) {
    if (pid === exceptId) continue;
    if (entry.socket.readyState === WebSocket.OPEN) {
      try {
        entry.socket.send(msg);
      } catch {
        // ignore closed/backpressured socket errors
      }
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = sanitizeRoom(req.params.code);
    const room = rooms.get(code);
    res.json({
      room: code,
      count: room ? room.players.size : 0,
      players: room
        ? Array.from(room.players.values()).map((p) => ({
            id: p.record.id,
            name: p.record.name,
            carId: p.record.carId,
            paintHex: p.record.paintHex,
            trackId: p.record.trackId,
            kills: p.record.kills,
          }))
        : [],
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (socket) => {
    let clientId = '';
    let currentRoom = '';
    let lastStateMs = 0;
    let lastTakedownMs = 0;

    socket.on('message', (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'join') {
        const nextRoomCode = sanitizeRoom(msg.room);
        const requestedId = String(msg.id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
        const newId = requestedId || `p_${Math.random().toString(36).slice(2, 10)}`;

        // Leave previous room cleanly if switching
        if (currentRoom && clientId) {
          const prev = rooms.get(currentRoom);
          if (prev) {
            prev.players.delete(clientId);
            broadcast(prev, { type: 'player:left', id: clientId, count: prev.players.size });
            if (prev.players.size === 0) rooms.delete(currentRoom);
          }
        }

        clientId = newId;
        currentRoom = nextRoomCode;
        const room = getOrCreateRoom(currentRoom);

        const record: PlayerRecord = {
          id: clientId,
          room: currentRoom,
          name: sanitizeName(msg.name),
          carId: ['valkyrie', 'stradale', 'hyperion'].includes(String(msg.carId)) ? String(msg.carId) : 'valkyrie',
          paintHex: /^#[0-9a-fA-F]{6}$/.test(String(msg.paintHex)) ? String(msg.paintHex) : '#ff1f4b',
          trackId: ['alpine', 'coastal', 'canyon', 'midnight'].includes(String(msg.trackId)) ? String(msg.trackId) : 'alpine',
          x: Number(msg.x) || 0,
          y: Number(msg.y) || 0,
          z: Number(msg.z) || 0,
          heading: Number(msg.heading) || 0,
          speed: 0,
          drifting: false,
          nosActive: false,
          health: 100,
          kills: 0,
          updatedAt: Date.now(),
        };

        room.players.set(clientId, { record, socket });

        const existingPeers = Array.from(room.players.values())
          .filter((p) => p.record.id !== clientId)
          .map((p) => p.record);

        socket.send(
          JSON.stringify({
            type: 'welcome',
            id: clientId,
            room: currentRoom,
            peers: existingPeers,
            count: room.players.size,
          })
        );

        broadcast(room, { type: 'player:joined', player: record, count: room.players.size }, clientId);
        return;
      }

      if (!currentRoom || !clientId) return;
      const room = rooms.get(currentRoom);
      const entry = room?.players.get(clientId);
      if (!room || !entry) return;

      if (type === 'state') {
        const nowMs = Date.now();
        if (nowMs - lastStateMs < 40) return;
        lastStateMs = nowMs;
        const r = entry.record;
        if (typeof msg.x === 'number' && Number.isFinite(msg.x)) r.x = msg.x;
        if (typeof msg.y === 'number' && Number.isFinite(msg.y)) r.y = msg.y;
        if (typeof msg.z === 'number' && Number.isFinite(msg.z)) r.z = msg.z;
        if (typeof msg.heading === 'number' && Number.isFinite(msg.heading)) r.heading = msg.heading;
        if (typeof msg.speed === 'number' && Number.isFinite(msg.speed)) r.speed = msg.speed;
        r.drifting = Boolean(msg.drifting);
        r.nosActive = Boolean(msg.nosActive);
        if (typeof msg.health === 'number' && Number.isFinite(msg.health)) {
          r.health = Math.max(0, Math.min(100, msg.health));
        }
        if (typeof msg.kills === 'number' && Number.isFinite(msg.kills)) {
          r.kills = Math.max(0, Math.floor(msg.kills));
        }
        if (typeof msg.trackId === 'string' && ['alpine', 'coastal', 'canyon', 'midnight'].includes(msg.trackId)) {
          r.trackId = msg.trackId;
        }
        r.updatedAt = nowMs;
        broadcast(room, { type: 'player:state', state: r }, clientId);
        return;
      }

      if (type === 'takedown') {
        const nowMs = Date.now();
        if (nowMs - lastTakedownMs < 1500) return;
        lastTakedownMs = nowMs;
        const targetId = String(msg.targetId || '');
        if (!targetId || targetId === clientId) return;
        broadcast(
          room,
          {
            type: 'player:takedown',
            attackerId: clientId,
            attackerName: entry.record.name,
            targetId,
          },
          clientId
        );
      }
    });

    socket.on('close', () => {
      if (!currentRoom || !clientId) return;
      const room = rooms.get(currentRoom);
      if (!room) return;
      room.players.delete(clientId);
      broadcast(room, { type: 'player:left', id: clientId, count: room.players.size });
      if (room.players.size === 0) rooms.delete(currentRoom);
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Apex Speedstorm server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
