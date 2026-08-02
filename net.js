/* net.js — WebRTC P2P via PeerJS.
 * 당구는 "호스트 1명 + 상대 1명 + 관람자 N명"이 같은 게임을 보는 구조라
 * 호스트는 여러 연결을 동시에 받는다(테트리스와 다른 점).
 *   host   : 방 코드 생성, 여러 conn 수락, broadcast/sendTo
 *   client : 호스트에 연결(상대 또는 관람자), sendHost
 * 전역 `Net` 제공.
 */
(function (global) {
  'use strict';

  function makeRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  const PREFIX = 'okmk-billiards-'; // Peer id 충돌 방지용 네임스페이스

  const ICE = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
      { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
    ],
  };

  class Net {
    constructor() {
      this.peer = null;
      this.role = null;       // 'host' | 'client'
      this.roomCode = null;
      this.conns = new Map(); // host: connId -> DataConnection
      this.host = null;       // client: DataConnection to host
      this.handlers = {};
    }

    on(event, fn) { this.handlers[event] = fn; return this; }
    _emit(event, data) { if (this.handlers[event]) this.handlers[event](data); }

    _makePeer(id) { return new global.Peer(id, { debug: 1, config: ICE }); }

    // ── 호스트: 방 생성 ──
    createRoom() {
      return new Promise((resolve, reject) => {
        this.role = 'host';
        this.roomCode = makeRoomCode();
        this.peer = this._makePeer(PREFIX + this.roomCode);

        this.peer.on('open', () => resolve(this.roomCode));
        this.peer.on('error', (err) => {
          if (err.type === 'unavailable-id') {         // 코드 충돌 → 재시도
            this.peer.destroy();
            this.createRoom().then(resolve, reject);
          } else { this._emit('error', err); reject(err); }
        });
        this.peer.on('connection', (conn) => {
          conn.on('open', () => { this.conns.set(conn.peer, conn); this._emit('peerjoin', conn.peer); });
          conn.on('data', (msg) => this._emit('message', { from: conn.peer, data: msg }));
          conn.on('close', () => { this.conns.delete(conn.peer); this._emit('peerleave', conn.peer); });
          conn.on('error', () => { this.conns.delete(conn.peer); this._emit('peerleave', conn.peer); });
        });
      });
    }

    // ── 클라이언트: 방 참가(상대 or 관람) ──
    joinRoom(code) {
      return new Promise((resolve, reject) => {
        this.role = 'client';
        this.roomCode = String(code).trim().toUpperCase();
        this.peer = this._makePeer();
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return; settled = true;
          const e = { type: 'connect-timeout' };
          this._emit('error', e); reject(e);
        }, 20000);

        this.peer.on('open', () => {
          const conn = this.peer.connect(PREFIX + this.roomCode, { reliable: true });
          this.host = conn;
          conn.on('open', () => {
            if (settled) return; settled = true; clearTimeout(timer);
            this._emit('connected'); resolve();
          });
          conn.on('data', (msg) => this._emit('message', { from: 'host', data: msg }));
          conn.on('close', () => this._emit('disconnected'));
          conn.on('error', (err) => {
            this._emit('error', err);
            if (!settled) { settled = true; clearTimeout(timer); reject(err); }
          });
        });
        this.peer.on('error', (err) => {
          this._emit('error', err);
          if (!settled) { settled = true; clearTimeout(timer); reject(err); }
        });
      });
    }

    broadcast(msg) { for (const c of this.conns.values()) if (c.open) { try { c.send(msg); } catch (e) {} } }
    sendTo(id, msg) { const c = this.conns.get(id); if (c && c.open) { try { c.send(msg); } catch (e) {} } }
    sendHost(msg) { if (this.host && this.host.open) { try { this.host.send(msg); } catch (e) {} } }

    peerCount() { return this.conns.size; }

    destroy() {
      try { if (this.host) this.host.close(); } catch (e) {}
      for (const c of this.conns.values()) { try { c.close(); } catch (e) {} }
      try { if (this.peer) this.peer.destroy(); } catch (e) {}
      this.conns.clear(); this.peer = null; this.host = null;
    }
  }

  global.Net = Net;
})(window);
