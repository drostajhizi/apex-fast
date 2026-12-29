import type { CarId, TrackId } from './types';

export interface RemotePlayerState {
  id: string;
  room: string;
  name: string;
  carId: CarId;
  paintHex: string;
  trackId: TrackId;
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  drifting: boolean;
  nosActive: boolean;
  health: number;
  kills: number;
}

export interface MultiplayerCallbacks {
  onStatusChange: (connected: boolean, count: number, selfId: string, room: string) => void;
  onPeerSnapshot: (peers: RemotePlayerState[]) => void;
  onPeerUpsert: (peer: RemotePlayerState) => void;
  onPeerLeave: (id: string) => void;
  onTakedownEvent: (attackerName: string, targetId: string) => void;
}

export class MultiplayerClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private shouldStayConnected = false;
  private selfId = `racer_${Math.random().toString(36).slice(2, 10)}`;
  private room = 'APEX1';
  private name = 'Racer';
  private carId: CarId = 'valkyrie';
  private paintHex = '#ff1f4b';
  private trackId: TrackId = 'alpine';
  private peerCount = 1;
  private connected = false;
  private cb: MultiplayerCallbacks;

  constructor(callbacks: MultiplayerCallbacks) {
    this.cb = callbacks;
  }

  public getSelfId() {
    return this.selfId;
  }

  public isConnected() {
    return this.connected;
  }

  public getOnlineCount() {
    return this.peerCount;
  }

  public getRoom() {
    return this.room;
  }

  public connect(params: { room: string; name: string; carId: CarId; paintHex: string; trackId: TrackId }) {
    this.room = (params.room || 'APEX1').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || 'APEX1';
    this.name = (params.name || 'Racer').trim().slice(0, 16) || 'Racer';
    this.carId = params.carId;
    this.paintHex = params.paintHex;
    this.trackId = params.trackId;
    this.shouldStayConnected = true;
    this.openSocket();
  }

  public updateProfile(carId: CarId, paintHex: string, trackId: TrackId, name?: string) {
    this.carId = carId;
    this.paintHex = paintHex;
    this.trackId = trackId;
    if (name) this.name = name.trim().slice(0, 16) || 'Racer';
  }

  private openSocket() {
    this.clearReconnect();
    if (this.socket) {
      try {
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }

    const configuredUrl = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_MULTIPLAYER_WS_URL;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = configuredUrl && configuredUrl.trim().length > 0
      ? configuredUrl.trim()
      : `${proto}//${window.location.host}/ws`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.connected = true;
      ws.send(
        JSON.stringify({
          type: 'join',
          id: this.selfId,
          room: this.room,
          name: this.name,
          carId: this.carId,
          paintHex: this.paintHex,
          trackId: this.trackId,
        })
      );
      this.cb.onStatusChange(true, this.peerCount, this.selfId, this.room);
    };

    ws.onmessage = (evt) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(evt.data));
      } catch {
        return;
      }
      const type = String(msg.type || '');
      if (type === 'welcome') {
        this.selfId = String(msg.id || this.selfId);
        this.room = String(msg.room || this.room);
        const peers = Array.isArray(msg.peers) ? (msg.peers as RemotePlayerState[]) : [];
        this.peerCount = Number(msg.count) || peers.length + 1;
        this.cb.onPeerSnapshot(peers);
        this.cb.onStatusChange(true, this.peerCount, this.selfId, this.room);
      } else if (type === 'player:joined') {
        const player = msg.player as RemotePlayerState | undefined;
        if (player && player.id !== this.selfId) {
          this.cb.onPeerUpsert(player);
        }
        if (typeof msg.count === 'number') this.peerCount = msg.count;
        this.cb.onStatusChange(true, this.peerCount, this.selfId, this.room);
      } else if (type === 'player:state') {
        const state = msg.state as RemotePlayerState | undefined;
        if (state && state.id !== this.selfId) {
          this.cb.onPeerUpsert(state);
        }
      } else if (type === 'player:left') {
        const id = String(msg.id || '');
        if (id) this.cb.onPeerLeave(id);
        if (typeof msg.count === 'number') this.peerCount = msg.count;
        this.cb.onStatusChange(true, Math.max(1, this.peerCount), this.selfId, this.room);
      } else if (type === 'player:takedown') {
        this.cb.onTakedownEvent(String(msg.attackerName || 'Rival'), String(msg.targetId || ''));
      }
    };

    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null;
        this.connected = false;
        this.cb.onStatusChange(false, 1, this.selfId, this.room);
        if (this.shouldStayConnected) this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }

  public sendState(payload: {
    x: number;
    y: number;
    z: number;
    heading: number;
    speed: number;
    drifting: boolean;
    nosActive: boolean;
    health: number;
    kills: number;
    trackId: TrackId;
  }) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'state', ...payload }));
  }

  public sendTakedown(targetId: string) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'takedown', targetId }));
  }

  public disconnect() {
    this.shouldStayConnected = false;
    this.clearReconnect();
    this.connected = false;
    this.peerCount = 1;
    if (this.socket) {
      try {
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.cb.onStatusChange(false, 1, this.selfId, this.room);
  }

  private clearReconnect() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null || !this.shouldStayConnected) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldStayConnected) this.openSocket();
    }, 2400);
  }
}
