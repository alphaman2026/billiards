/* lobby.js — 공개 방 목록(백엔드/가입 없이 MQTT로 발견).
 * 호스트가 "열린 방"을 알리고, 다른 사람은 실시간 목록에서 골라 참가/관람한다.
 * 실제 게임은 PeerJS P2P로 흐르고, 이 채널은 "지금 어떤 방이 열려있나"만 공유.
 * 테트리스와 달리 게임이 시작돼도 방을 계속 광고한다(관람자가 도중에 들어올 수 있게).
 * 전역 `Lobby` 제공.
 */
(function (global) {
  'use strict';

  const BROKER = 'wss://broker.emqx.io:8084/mqtt';
  const BASE = 'okmk-billiards/v1/rooms'; // <BASE>/<code> — 방마다 retained 메시지 1개
  const STALE_MS = 30000;
  const REANNOUNCE_MS = 8000;

  class Lobby {
    constructor() {
      this.client = null;
      this.rooms = new Map();   // code -> { code, name, playing, watchers, _seen }
      this.onChange = null;
      this.myCode = null;
      this._payload = null;
      this._reTimer = null;
      this._pruneTimer = null;
    }

    connect() {
      return new Promise((resolve, reject) => {
        if (!global.mqtt) { reject(new Error('mqtt-missing')); return; }
        if (this.client && this.client.connected) { resolve(); return; }
        const clientId = 'okmk-bill-' + Math.random().toString(16).slice(2, 10);
        const client = global.mqtt.connect(BROKER, {
          clientId, clean: true, connectTimeout: 8000, reconnectPeriod: 4000,
        });
        this.client = client;
        let settled = false;
        client.on('connect', () => {
          client.subscribe(BASE + '/+', { qos: 0 });
          if (!settled) { settled = true; resolve(); }
        });
        client.on('message', (topic, payload) => this._onMessage(topic, payload));
        client.on('error', (err) => { if (!settled) { settled = true; reject(err); } });
        this._pruneTimer = setInterval(() => this._prune(), 5000);
      });
    }

    _onMessage(topic, payload) {
      const code = topic.slice((BASE + '/').length);
      const text = payload && payload.length ? payload.toString() : '';
      if (!text) { if (this.rooms.delete(code)) this._emit(); return; }
      try {
        const room = JSON.parse(text);
        room.code = code; room._seen = Date.now();
        this.rooms.set(code, room);
        this._emit();
      } catch (e) { /* 무시 */ }
    }

    _prune() {
      const now = Date.now();
      let changed = false;
      for (const [code, r] of this.rooms) {
        if (now - (r._seen || 0) > STALE_MS) { this.rooms.delete(code); changed = true; }
      }
      if (changed) this._emit();
    }

    _emit() { if (this.onChange) this.onChange(this.list()); }

    list() {
      return Array.from(this.rooms.values())
        .filter((r) => r.code !== this.myCode)
        .sort((a, b) => (b._seen || 0) - (a._seen || 0));
    }

    // 호스트: 내 방을 알리고 계속 신선하게 유지. payload = {name, playing, watchers}
    announce(code, payload) {
      this.myCode = code;
      this._payload = Object.assign({ name: '누군가의 방', playing: false, watchers: 0 }, payload || {});
      this._publish();
      clearInterval(this._reTimer);
      this._reTimer = setInterval(() => this._publish(), REANNOUNCE_MS);
    }

    // 상태만 갱신(참가자/관람자 수 변동 등)
    update(patch) {
      if (!this.myCode) return;
      this._payload = Object.assign(this._payload || {}, patch);
      this._publish();
    }

    _publish() {
      if (!this.client || !this.client.connected || !this.myCode) return;
      this.client.publish(BASE + '/' + this.myCode, JSON.stringify(this._payload),
        { qos: 0, retain: true });
    }

    closeRoom() {
      clearInterval(this._reTimer);
      this._reTimer = null;
      const code = this.myCode;
      this.myCode = null; this._payload = null;
      if (code && this.client && this.client.connected) {
        this.client.publish(BASE + '/' + code, '', { qos: 0, retain: true });
      }
    }

    isConnected() { return !!(this.client && this.client.connected); }
  }

  global.Lobby = Lobby;
})(window);
