'use strict';

/* =========================================================
   🎱 캐롬 당구 (3구 / 4구)
   - 순수 JS Canvas 물리 엔진
   - 온라인 대전(호스트 권위 방식) + 관람(관람자 여러 명)
   호스트가 물리를 계산해 모두에게 중계, 상대는 샷만 전송,
   관람자는 화면만 수신한다.
   ========================================================= */

// ---------- 물리/치수 설정 ----------
const W = 900, H = 500, RAIL = 40, R = 13;
const FRICTION = 0.988, STOP = 0.05;
const MAX_SPEED = 33, MAX_PULL = 150;   // 발사 최대 속도(힘). 22 → 33 (약 50% 강화)
const WALL_LOSS = 0.80, BALL_LOSS = 0.96;
const L = RAIL + R, RT = W - RAIL - R, T = RAIL + R, B = H - RAIL - R;
const now = () => performance.now();

// ---------- 게임 상태 ----------
const State = {
  mode: '3', opp: 'human', goal: 5,
  names: ['플레이어 1', '플레이어 2'],
  scores: [0, 0], turn: 0,
  balls: [], cueBall: null,
  moving: false, aiming: false,
  aimVec: { x: 0, y: 0 }, power: 0,
  contacted: new Set(), hitOpponent: false,
  gameOver: false, winner: null,
};

// ---------- 온라인 상태 ----------
const Online = {
  active: false,       // 온라인 모드인가
  role: null,          // 'host' | 'guest' | 'spectator' | 'pending'
  myIndex: -1,         // 0=흰, 1=노랑, -1=관람
  net: null,
  guestId: null,       // 호스트: 2번 자리를 차지한 연결 id
  guestAim: null,      // 호스트: 상대의 조준 [dx,dy,power]
  snapAim: null,       // 관전자: 스냅샷의 조준
  watchers: 0,
  lastHostMsg: 0, lastGuestMsg: 0,
  lastBcast: 0, hbLast: 0, aimT: 0,
  disconnected: false,
};

// ---------- 공 배치 ----------
function makeBalls() {
  const cy = H * 0.5, balls = [];
  const add = (x, y, color, type, id) => balls.push({ x, y, vx: 0, vy: 0, color, type, id });
  if (State.mode === '3') {
    add(W * 0.28, cy,      '#f8fafc', 'white',  'white');
    add(W * 0.28, cy - 60, '#facc15', 'yellow', 'yellow');
    add(W * 0.72, cy,      '#ef4444', 'red',    'red1');
  } else {
    add(W * 0.26, cy,      '#f8fafc', 'white',  'white');
    add(W * 0.26, cy - 70, '#facc15', 'yellow', 'yellow');
    add(W * 0.74, cy - 55, '#ef4444', 'red',    'red1');
    add(W * 0.74, cy + 55, '#ef4444', 'red',    'red2');
  }
  return balls;
}
function cueTypeFor(turn) { return turn === 0 ? 'white' : 'yellow'; }
function ballOfType(type) { return State.balls.find(b => b.type === type); }
function objectBallsFor(turn) {
  if (State.mode === '3') return State.balls.filter(b => b.type !== cueTypeFor(turn)).map(b => b.id);
  return State.balls.filter(b => b.type === 'red').map(b => b.id);
}

// =========================================================
//  DOM
// =========================================================
const $ = (s) => document.querySelector(s);
const menu = $('#menu'), game = $('#game');
const canvas = $('#board'), ctx = canvas.getContext('2d');
const powerFill = $('#powerFill'), msg = $('#msg');
const roleBadge = $('#roleBadge'), roomBadge = $('#roomBadge'), watchCount = $('#watchCount');
const helpText = $('#helpText'), rematchBtn = $('#rematchBtn');

function sizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.style.aspectRatio = W + ' / ' + H;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function toLogical(cx, cy) {
  const rect = canvas.getBoundingClientRect();
  return { x: (cx - rect.left) / rect.width * W, y: (cy - rect.top) / rect.height * H };
}

// =========================================================
//  닉네임
// =========================================================
const NICK_KEY = 'billiards-nick';
function getNick() {
  const el = $('#nick');
  let n = (el.value || '').trim().slice(0, 10);
  if (!n) n = '플레이어' + Math.floor(Math.random() * 90 + 10);
  el.value = n;
  localStorage.setItem(NICK_KEY, n);
  return n;
}
(function loadNick() {
  const saved = localStorage.getItem(NICK_KEY);
  if (saved) $('#nick').value = saved;
})();

// =========================================================
//  메뉴 조작
// =========================================================
$('#modeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn'); if (!b) return;
  $('#modeSeg').querySelectorAll('.seg-btn').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); State.mode = b.dataset.mode;
});
$('#goal').addEventListener('input', (e) => { $('#goalLabel').textContent = e.target.value; });

$('#cpuBtn').addEventListener('click', startCPU);
$('#hostBtn').addEventListener('click', startHost);
$('#joinPlayBtn').addEventListener('click', () => joinByCode('play'));
$('#joinWatchBtn').addEventListener('click', () => joinByCode('watch'));
$('#joinCode').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });
$('#roomList').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-code]'); if (!btn) return;
  startJoin(btn.dataset.code, btn.dataset.want);
});
rematchBtn.addEventListener('click', () => {
  if (Online.active && Online.role !== 'host') return;
  setupRound(true);
});
$('#menuBtn').addEventListener('click', leaveToMenu);

// =========================================================
//  게임 진입 (모드별 UI 구성)
// =========================================================
function enterGame() {
  menu.classList.add('hidden');
  game.classList.remove('hidden');
  sizeCanvas();
  configureUI();
}

function configureUI() {
  const online = Online.active, role = Online.role;
  // 배지
  roleBadge.classList.toggle('hidden', !online);
  roomBadge.classList.toggle('hidden', !(online && role === 'host'));
  watchCount.classList.toggle('hidden', !online);
  roleBadge.className = 'badge' + (online ? '' : ' hidden');
  if (online) {
    if (role === 'host') { roleBadge.textContent = '🎮 호스트 · 나'; roleBadge.classList.add('you'); }
    else if (role === 'guest') { roleBadge.textContent = '🎮 참가자 · 나'; roleBadge.classList.add('you'); }
    else { roleBadge.textContent = '👁 관람 중'; roleBadge.classList.add('spectator'); }
  }
  if (online && role === 'host') roomBadge.textContent = '방 코드 ' + Online.net.roomCode + ' · 복사';
  updateWatchBadge();

  // 다시하기 버튼: 호스트/로컬만
  const canRestart = !online || role === 'host';
  rematchBtn.style.display = canRestart ? '' : 'none';
  $('#menuBtn').textContent = online ? '나가기' : '메뉴로';

  // 도움말
  if (online && role === 'spectator')
    helpText.innerHTML = '👁 관람 중입니다 — 두 선수의 플레이를 실시간으로 지켜보세요.';
  else
    helpText.innerHTML = '🖱️ 내 공을 잡고 <b>반대 방향으로 당긴 뒤 놓으면</b> 발사됩니다. 세게 당길수록 강하게!';
}

function updateWatchBadge() {
  if (!Online.active) return;
  watchCount.textContent = '👁 ' + Online.watchers;
}

// 방 코드 복사
roomBadge.addEventListener('click', () => {
  if (!Online.net) return;
  const code = Online.net.roomCode;
  if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => flashLocal('방 코드 ' + code + ' 복사됨', '#34d399'));
});

// =========================================================
//  라운드 / 턴
// =========================================================
function setupRound(resetScore) {
  if (resetScore) { State.scores = [0, 0]; State.turn = 0; State.gameOver = false; State.winner = null; }
  State.balls = makeBalls();
  State.moving = false; State.aiming = false; State.power = 0;
  // 내 큐볼(조준/타격 대상) 지정
  if (!Online.active || Online.role === 'host') State.cueBall = ballOfType(cueTypeFor(State.turn));
  else State.cueBall = Online.myIndex >= 0 ? ballOfType(cueTypeFor(Online.myIndex)) : null;
  State.contacted = new Set(); State.hitOpponent = false;
  powerFill.style.width = '0%';
  hideMsg();
  updateHUD();
  if (Online.active && Online.role === 'host') Online.net.broadcast(buildInit());
  if (!Online.active && State.opp === 'cpu' && State.turn === 1) setTimeout(cpuShoot, 700);
}

function beginTurn() {
  State.cueBall = ballOfType(cueTypeFor(State.turn));
  State.contacted = new Set(); State.hitOpponent = false;
  State.aiming = false; Online.guestAim = null;
  powerFill.style.width = '0%';
  updateHUD();
  if (!Online.active && State.opp === 'cpu' && State.turn === 1 && !State.gameOver) setTimeout(cpuShoot, 700);
}

function updateHUD() {
  $('#name1').textContent = State.names[0];
  $('#name2').textContent = State.names[1];
  $('#score1').textContent = State.scores[0];
  $('#score2').textContent = State.scores[1];
  $('#turnName').textContent = State.gameOver ? '—' : State.names[State.turn];
  $('#ps1').classList.toggle('active', !State.gameOver && State.turn === 0);
  $('#ps2').classList.toggle('active', !State.gameOver && State.turn === 1);
}

// 큐볼 발사 (호스트/로컬에서만 실제 물리 시작)
function shoot(vx, vy) {
  if (State.moving || State.gameOver) return;
  const cue = ballOfType(cueTypeFor(State.turn));
  if (!cue) return;
  State.cueBall = cue;
  cue.vx = vx; cue.vy = vy;
  State.moving = true;
  State.contacted = new Set(); State.hitOpponent = false;
}

// 샷 종료 판정 (호스트/로컬)
function resolveShot() {
  const need = objectBallsFor(State.turn);
  const scored = need.every(id => State.contacted.has(id));
  const foul = (State.mode === '4') && State.hitOpponent;
  const point = (scored && !foul) ? 1 : 0;

  if (point > 0) {
    State.scores[State.turn] += point;
    if (State.scores[State.turn] >= State.goal) { updateHUD(); endGame(State.turn); return; }
    flash(`${State.names[State.turn]} 득점! +1`, '#34d399');
    updateHUD();
    setTimeout(beginTurn, 700);
  } else {
    const reason = (State.mode === '4' && foul) ? '상대 공을 맞혔어요 (파울)' : '두 공을 다 맞히지 못했어요';
    flash(`${reason} — 차례 넘어감`, '#f59e0b');
    State.turn = 1 - State.turn;
    setTimeout(beginTurn, 700);
  }
}

function endGame(winner) {
  State.gameOver = true; State.winner = winner;
  const canRestart = !Online.active || Online.role === 'host';
  showWinner(winner, canRestart);
}

// =========================================================
//  물리 시뮬레이션 (호스트/로컬 전용)
// =========================================================
function step() {
  const balls = State.balls;
  // 빠른 공이 한 프레임에 지름 이상 이동하면 충돌을 지나칠 수 있으므로
  // 가장 빠른 공 기준으로 여러 서브스텝으로 나눠 계산한다(터널링 방지).
  let maxV = 0;
  for (const b of balls) { const s = Math.hypot(b.vx, b.vy); if (s > maxV) maxV = s; }
  const sub = Math.max(1, Math.ceil(maxV / (R * 0.8)));

  for (let s = 0; s < sub; s++) {
    for (const b of balls) {
      b.x += b.vx / sub; b.y += b.vy / sub;
      if (b.x < L) { b.x = L; b.vx = Math.abs(b.vx) * WALL_LOSS; }
      else if (b.x > RT) { b.x = RT; b.vx = -Math.abs(b.vx) * WALL_LOSS; }
      if (b.y < T) { b.y = T; b.vy = Math.abs(b.vy) * WALL_LOSS; }
      else if (b.y > B) { b.y = B; b.vy = -Math.abs(b.vy) * WALL_LOSS; }
    }
    for (let i = 0; i < balls.length; i++) {
      for (let j = i + 1; j < balls.length; j++) {
        const a = balls[i], c = balls[j];
        let dx = c.x - a.x, dy = c.y - a.y;
        let dist = Math.hypot(dx, dy);
        const min = R * 2;
        if (dist === 0) { dx = 0.01; dy = 0; dist = 0.01; }
        if (dist < min) {
          const nx = dx / dist, ny = dy / dist, overlap = (min - dist) / 2;
          a.x -= nx * overlap; a.y -= ny * overlap;
          c.x += nx * overlap; c.y += ny * overlap;
          const va = a.vx * nx + a.vy * ny, vc = c.vx * nx + c.vy * ny, diff = vc - va;
          a.vx += nx * diff * BALL_LOSS; a.vy += ny * diff * BALL_LOSS;
          c.vx -= nx * diff * BALL_LOSS; c.vy -= ny * diff * BALL_LOSS;
          registerContact(a, c);
        }
      }
    }
  }
  // 마찰은 프레임당 한 번 적용
  for (const b of balls) { b.vx *= FRICTION; b.vy *= FRICTION; }

  let anyMoving = false;
  for (const b of balls) {
    if (Math.hypot(b.vx, b.vy) > STOP) anyMoving = true;
    else { b.vx = 0; b.vy = 0; }
  }
  if (!anyMoving && State.moving) { State.moving = false; resolveShot(); }
}
function registerContact(a, c) {
  const cue = State.cueBall; let other = null;
  if (a === cue) other = c; else if (c === cue) other = a; else return;
  State.contacted.add(other.id);
  if (other.type === cueTypeFor(1 - State.turn)) State.hitOpponent = true;
}

// =========================================================
//  렌더링
// =========================================================
function draw() {
  ctx.fillStyle = '#3f2410'; roundRect(0, 0, W, H, 16); ctx.fill();
  ctx.fillStyle = '#5a3413'; roundRect(6, 6, W - 12, H - 12, 12); ctx.fill();
  const grd = ctx.createLinearGradient(0, RAIL, 0, H - RAIL);
  grd.addColorStop(0, '#0b7a41'); grd.addColorStop(1, '#0a5f33');
  ctx.fillStyle = grd; ctx.fillRect(RAIL, RAIL, W - RAIL * 2, H - RAIL * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
  ctx.strokeRect(RAIL, RAIL, W - RAIL * 2, H - RAIL * 2);
  drawDiamonds();

  const aim = currentAim();
  if (aim && !State.moving && !State.gameOver) drawAim(aim);

  for (const b of State.balls) drawBall(b);

  // 현재 차례 큐볼 강조
  if (!State.moving && !State.gameOver) {
    const cb = ballOfType(cueTypeFor(State.turn));
    if (cb) {
      const mine = Online.active && Online.myIndex === State.turn;
      ctx.strokeStyle = mine ? 'rgba(52,211,153,0.95)' : 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cb.x, cb.y, R + 5, 0, Math.PI * 2); ctx.stroke();
    }
  }
}

// 현재 화면에 그릴 조준선 (로컬 조준 / 상대 조준 / 관전 스냅샷)
function currentAim() {
  if (State.aiming && State.cueBall) {
    const v = State.aimVec, m = Math.hypot(v.x, v.y) || 1;
    return { x: State.cueBall.x, y: State.cueBall.y, dx: v.x / m, dy: v.y / m, power: State.power };
  }
  if (Online.active) {
    if (Online.role === 'host' && Online.guestAim && State.turn === 1) {
      const yb = ballOfType('yellow');
      if (yb) return { x: yb.x, y: yb.y, dx: Online.guestAim[0], dy: Online.guestAim[1], power: Online.guestAim[2] };
    }
    if (Online.role !== 'host' && Online.snapAim) return Online.snapAim;
  }
  return null;
}

function drawDiamonds() {
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  const inset = RAIL / 2;
  const put = (x, y) => { ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill(); };
  for (let i = 1; i < 8; i++) { const x = RAIL + (W - 2 * RAIL) * i / 8; put(x, inset); put(x, H - inset); }
  for (let i = 1; i < 4; i++) { const y = RAIL + (H - 2 * RAIL) * i / 4; put(inset, y); put(W - inset, y); }
}
function drawBall(b) {
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath(); ctx.ellipse(b.x + 3, b.y + 4, R, R * 0.9, 0, 0, Math.PI * 2); ctx.fill();
  const g = ctx.createRadialGradient(b.x - R * 0.35, b.y - R * 0.4, R * 0.15, b.x, b.y, R);
  g.addColorStop(0, lighten(b.color, 60)); g.addColorStop(0.5, b.color); g.addColorStop(1, darken(b.color, 40));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(b.x, b.y, R, 0, Math.PI * 2); ctx.fill();
  if (b.type === 'white') { ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(b.x, b.y, R, 0, Math.PI * 2); ctx.stroke(); }
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath(); ctx.ellipse(b.x - R * 0.35, b.y - R * 0.4, R * 0.28, R * 0.2, -0.6, 0, Math.PI * 2); ctx.fill();
}
function drawAim(a) {
  const mag = Math.hypot(a.dx, a.dy); if (mag < 0.01) return;
  const dx = a.dx / mag, dy = a.dy / mag;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2; ctx.setLineDash([8, 8]);
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x + dx * 260, a.y + dy * 260); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(251,191,36,0.9)'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x - dx * a.power * 90, a.y - dy * a.power * 90); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  const hx = a.x + dx * 260, hy = a.y + dy * 260, ang = Math.atan2(dy, dx);
  ctx.beginPath(); ctx.moveTo(hx, hy);
  ctx.lineTo(hx - 12 * Math.cos(ang - 0.4), hy - 12 * Math.sin(ang - 0.4));
  ctx.lineTo(hx - 12 * Math.cos(ang + 0.4), hy - 12 * Math.sin(ang + 0.4));
  ctx.closePath(); ctx.fill(); ctx.restore();
}
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function clamp(v) { return Math.max(0, Math.min(255, v)); }
function lighten(h, a) { const [r, g, b] = hexToRgb(h); return `rgb(${clamp(r + a)},${clamp(g + a)},${clamp(b + a)})`; }
function darken(h, a) { const [r, g, b] = hexToRgb(h); return `rgb(${clamp(r - a)},${clamp(g - a)},${clamp(b - a)})`; }
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// =========================================================
//  입력 — 큐볼을 당겨서 발사
// =========================================================
let dragging = false;
function canAim() {
  if (State.moving || State.gameOver) return false;
  if (!Online.active) return !(State.opp === 'cpu' && State.turn === 1);
  if (Online.role === 'host') return State.turn === 0;
  if (Online.role === 'guest') return State.turn === 1;
  return false; // 관람자/대기
}
function onDown(e) {
  if (!canAim()) return;
  const p = toLogical(e.clientX ?? e.touches[0].clientX, e.clientY ?? e.touches[0].clientY);
  const b = State.cueBall; if (!b) return;
  if (Math.hypot(p.x - b.x, p.y - b.y) > R * 6) return;
  dragging = true; State.aiming = true; updateAim(p); e.preventDefault();
}
function onMove(e) {
  if (!dragging) return;
  const p = toLogical(e.clientX ?? e.touches[0].clientX, e.clientY ?? e.touches[0].clientY);
  updateAim(p); e.preventDefault();
}
function updateAim(p) {
  const b = State.cueBall; if (!b) return;
  let dx = b.x - p.x, dy = b.y - p.y;
  const pull = Math.min(Math.hypot(dx, dy), MAX_PULL);
  const power = pull / MAX_PULL, mag = Math.hypot(dx, dy) || 1;
  State.aimVec = { x: dx / mag * power, y: dy / mag * power };
  State.power = power;
  powerFill.style.width = (power * 100).toFixed(0) + '%';
  // 상대(게스트)면 조준을 호스트에 중계
  if (Online.active && Online.role === 'guest') {
    const t = now();
    if (t - Online.aimT > 40) {
      Online.aimT = t;
      Online.net.sendHost({ t: 'aim', a: [+(State.aimVec.x / power || 0).toFixed(3), +(State.aimVec.y / power || 0).toFixed(3), +power.toFixed(3)] });
    }
  }
}
function onUp() {
  if (!dragging) return;
  dragging = false; State.aiming = false;
  const power = State.power; powerFill.style.width = '0%';
  if (power > 0.06) {
    const v = State.aimVec, m = Math.hypot(v.x, v.y) || 1;
    const vx = v.x / m * power * MAX_SPEED, vy = v.y / m * power * MAX_SPEED;
    if (Online.active && Online.role === 'guest') {
      Online.net.sendHost({ t: 'shot', vx, vy });
      Online.net.sendHost({ t: 'aim', a: null });
    } else {
      shoot(vx, vy); // 호스트 / 로컬
    }
  }
  State.power = 0;
}
canvas.addEventListener('mousedown', onDown);
window.addEventListener('mousemove', onMove);
window.addEventListener('mouseup', onUp);
canvas.addEventListener('touchstart', onDown, { passive: false });
canvas.addEventListener('touchmove', onMove, { passive: false });
canvas.addEventListener('touchend', onUp);

// =========================================================
//  컴퓨터 AI (로컬 전용)
// =========================================================
function cpuShoot() {
  if (State.gameOver || State.moving) return;
  const cue = ballOfType(cueTypeFor(1)); State.cueBall = cue;
  const targets = objectBallsFor(1).map(id => State.balls.find(b => b.id === id));
  let best = targets[0], bestD = Infinity;
  for (const t of targets) { const d = Math.hypot(t.x - cue.x, t.y - cue.y); if (d < bestD) { bestD = d; best = t; } }
  let ang = Math.atan2(best.y - cue.y, best.x - cue.x) + (Math.random() - 0.5) * 0.28;
  const power = 0.55 + Math.random() * 0.4, sp = power * MAX_SPEED;
  State.aiming = true; State.aimVec = { x: Math.cos(ang) * power, y: Math.sin(ang) * power }; State.power = power;
  powerFill.style.width = (power * 100).toFixed(0) + '%';
  setTimeout(() => { State.aiming = false; shoot(Math.cos(ang) * sp, Math.sin(ang) * sp); }, 500);
}

// =========================================================
//  메시지 오버레이
// =========================================================
let flashTimer = null;
function flashLocal(text, color) {
  msg.innerHTML = `<h3 style="color:${color};margin:0;font-size:1.1rem">${text}</h3>`;
  msg.classList.remove('hidden');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => msg.classList.add('hidden'), 1400);
}
function flash(text, color) {
  flashLocal(text, color);
  if (Online.active && Online.role === 'host') Online.net.broadcast({ t: 'flash', text, color });
}
function showMsg(title, sub, btnText, onClick) {
  msg.innerHTML = `<h3>${title}</h3><p>${sub}</p><button id="msgBtn">${btnText}</button>`;
  msg.classList.remove('hidden');
  $('#msgBtn').addEventListener('click', onClick);
}
function showMsgNoBtn(title, sub) {
  msg.innerHTML = `<h3>${title}</h3><p>${sub}</p>`;
  msg.classList.remove('hidden');
}
function showWinner(winner, canRestart) {
  const sub = `${State.scores[0]} : ${State.scores[1]}`;
  if (canRestart) showMsg(`🏆 ${State.names[winner]} 승리!`, sub, '다시하기', () => setupRound(true));
  else showMsgNoBtn(`🏆 ${State.names[winner]} 승리!`, sub + ' · 호스트가 다시 시작하면 이어집니다');
}
function hideMsg() { clearTimeout(flashTimer); msg.classList.add('hidden'); }

// =========================================================
//  온라인 — 스냅샷 직렬화
// =========================================================
function ballPositions() { return State.balls.map(b => [Math.round(b.x), Math.round(b.y)]); }
function buildInit() {
  return { t: 'init', names: State.names, mode: State.mode, goal: State.goal,
    sc: State.scores.slice(), tn: State.turn, b: ballPositions(),
    over: State.gameOver ? State.winner : -1 };
}
function hostAimForS() {
  if (State.turn === 0 && State.aiming && State.cueBall) {
    const v = State.aimVec, m = Math.hypot(v.x, v.y) || 1, c = State.cueBall;
    return [Math.round(c.x), Math.round(c.y), +(v.x / m).toFixed(3), +(v.y / m).toFixed(3), +State.power.toFixed(3)];
  }
  if (State.turn === 1 && Online.guestAim) {
    const yb = ballOfType('yellow');
    if (yb) return [Math.round(yb.x), Math.round(yb.y), Online.guestAim[0], Online.guestAim[1], Online.guestAim[2]];
  }
  return null;
}
function buildS() {
  return { t: 'S', b: ballPositions(), mv: State.moving ? 1 : 0, tn: State.turn,
    sc: State.scores.slice(), over: State.gameOver ? State.winner : -1, aim: hostAimForS() };
}

// =========================================================
//  온라인 — 호스트
// =========================================================
function startHost() {
  if (!window.Peer) { alert('연결 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하세요.'); return; }
  const nick = getNick();
  State.goal = parseInt($('#goal').value, 10);
  State.opp = 'human';
  State.names = [nick, '상대 대기 중…'];
  Online.active = true; Online.role = 'host'; Online.myIndex = 0;
  Online.guestId = null; Online.guestAim = null; Online.watchers = 0; Online.disconnected = false;

  Online.net = new Net();
  Online.net
    .on('peerleave', (id) => handlePeerLeave(id))
    .on('message', (m) => routeHostMsg(m.from, m.data))
    .on('error', (err) => onNetError(err));

  Online.net.createRoom().then((code) => {
    enterGame();
    setupRound(true);
    flashLocal('방 코드 ' + code + ' · 상대를 기다리는 중', '#34d399');
    if (lobby && lobby.isConnected()) lobby.announce(code, { name: nick + '의 방', playing: false, watchers: 0 });
    else if (lobby) lobby.connect().then(() => lobby.announce(code, { name: nick + '의 방', playing: false, watchers: 0 })).catch(() => {});
  }).catch((err) => { onNetError(err); leaveToMenu(); });
}

function routeHostMsg(from, data) {
  if (!data || !data.t) return;
  switch (data.t) {
    case 'hello': {
      const wantPlay = data.want === 'play';
      const seatOpen = Online.guestId === null;
      let role, index;
      if (wantPlay && seatOpen) {
        Online.guestId = from; role = 'guest'; index = 1;
        State.names[1] = (data.nick || '상대').slice(0, 10);
        Online.lastGuestMsg = now();
        flashLocal(State.names[1] + ' 님이 참가했습니다!', '#34d399');
      } else { role = 'spectator'; index = -1; }
      Online.net.sendTo(from, { t: 'role', role, index });
      Online.net.sendTo(from, buildInit());
      recountWatchers();
      Online.net.broadcast(buildInit()); // 이름 갱신 전파
      updateHUD();
      break;
    }
    case 'shot':
      if (from === Online.guestId && State.turn === 1 && !State.moving && !State.gameOver) {
        Online.guestAim = null;
        shoot(data.vx, data.vy);
      }
      Online.lastGuestMsg = now();
      break;
    case 'aim':
      if (from === Online.guestId) { Online.guestAim = data.a; Online.lastGuestMsg = now(); }
      break;
    case 'ping':
      if (from === Online.guestId) Online.lastGuestMsg = now();
      break;
    case 'bye':
      handlePeerLeave(from);
      break;
  }
}

function handlePeerLeave(id) {
  if (id === Online.guestId) {
    Online.guestId = null; Online.guestAim = null;
    State.names[1] = '상대 대기 중…';
    flashLocal('상대방이 나갔어요 — 새 상대를 기다립니다', '#f59e0b');
    updateHUD();
    Online.net.broadcast(buildInit());
    if (lobby && lobby.myCode) lobby.update({ playing: false, watchers: Online.watchers });
  }
  recountWatchers();
}

function recountWatchers() {
  if (!Online.net) return;
  const total = Online.net.peerCount();
  Online.watchers = Math.max(0, total - (Online.guestId ? 1 : 0));
  updateWatchBadge();
  if (lobby && lobby.myCode) lobby.update({ playing: Online.guestId !== null, watchers: Online.watchers });
}

// =========================================================
//  온라인 — 참가/관람 (클라이언트)
// =========================================================
function joinByCode(want) {
  const code = ($('#joinCode').value || '').trim().toUpperCase();
  if (code.length < 4) { alert('방 코드 5자리를 입력하세요.'); return; }
  startJoin(code, want);
}
function startJoin(code, want) {
  if (!window.Peer) { alert('연결 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하세요.'); return; }
  getNick();
  Online.active = true; Online.role = 'pending'; Online.myIndex = -1;
  Online.disconnected = false; Online.snapAim = null;
  Online.net = new Net();
  Online.net
    .on('message', (m) => routeClientMsg(m.data))
    .on('disconnected', () => viewerHostGone())
    .on('error', (err) => { onNetError(err); if (Online.role === 'pending') leaveToMenu(); });

  // 연결 대기 표시(메뉴에서 잠깐)
  $('#lobbyState').textContent = (want === 'watch' ? '관람' : '참가') + ' 연결 중…';
  Online.net.joinRoom(code).then(() => {
    Online.net.sendHost({ t: 'hello', nick: getNick(), want });
  }).catch((err) => { onNetError(err); leaveToMenu(); });
}

function routeClientMsg(data) {
  if (!data || !data.t) return;
  Online.lastHostMsg = now();
  switch (data.t) {
    case 'role':
      Online.role = data.role === 'guest' ? 'guest' : 'spectator';
      Online.myIndex = data.index;
      enterGame();
      break;
    case 'init': applyInit(data); break;
    case 'S': applyS(data); break;
    case 'flash': flashLocal(data.text, data.color); break;
  }
}
function applyInit(d) {
  State.names = d.names; State.mode = d.mode; State.goal = d.goal;
  State.balls = makeBalls();
  d.b.forEach((p, i) => { if (State.balls[i]) { State.balls[i].x = p[0]; State.balls[i].y = p[1]; State.balls[i].vx = 0; State.balls[i].vy = 0; } });
  State.scores = d.sc.slice(); State.turn = d.tn;
  State.gameOver = d.over >= 0; State.winner = d.over >= 0 ? d.over : null;
  State.cueBall = Online.myIndex >= 0 ? ballOfType(cueTypeFor(Online.myIndex)) : null;
  Online.snapAim = null;
  updateHUD();
  if (State.gameOver) showWinner(State.winner, false); else hideMsg();
}
function applyS(d) {
  if (State.balls.length !== d.b.length) return; // init 이전 스냅샷 무시
  d.b.forEach((p, i) => { if (State.balls[i]) { State.balls[i].x = p[0]; State.balls[i].y = p[1]; } });
  State.moving = d.mv === 1; State.turn = d.tn; State.scores = d.sc.slice();
  Online.snapAim = d.aim ? { x: d.aim[0], y: d.aim[1], dx: d.aim[2], dy: d.aim[3], power: d.aim[4] } : null;
  if (!dragging) powerFill.style.width = ((Online.snapAim ? Online.snapAim.power : 0) * 100).toFixed(0) + '%';
  if (d.over >= 0 && !State.gameOver) { State.gameOver = true; State.winner = d.over; showWinner(d.over, false); }
  else if (d.over < 0 && State.gameOver) { State.gameOver = false; State.winner = null; hideMsg(); }
  updateHUD();
}
function viewerHostGone() {
  if (Online.disconnected) return;
  Online.disconnected = true;
  showMsg('🔌 연결 끊김', '호스트와의 연결이 끊어졌습니다.', '메뉴로', leaveToMenu);
}

// =========================================================
//  나가기 / 정리
// =========================================================
function leaveToMenu() {
  if (Online.net) {
    try { Online.net.sendHost && Online.net.sendHost({ t: 'bye' }); } catch (e) {}
    try { Online.net.broadcast && Online.net.broadcast({ t: 'bye' }); } catch (e) {}
    Online.net.destroy();
  }
  if (Online.role === 'host' && lobby) lobby.closeRoom();
  Online.active = false; Online.role = null; Online.myIndex = -1;
  Online.net = null; Online.guestId = null; Online.guestAim = null; Online.snapAim = null;
  Online.watchers = 0; Online.disconnected = false;
  State.moving = false; State.aiming = false; dragging = false;
  hideMsg();
  game.classList.add('hidden'); menu.classList.remove('hidden');
}
window.addEventListener('beforeunload', () => {
  if (Online.net) {
    try { Online.net.sendHost && Online.net.sendHost({ t: 'bye' }); } catch (e) {}
    try { Online.net.broadcast && Online.net.broadcast({ t: 'bye' }); } catch (e) {}
  }
  if (Online.role === 'host' && lobby) lobby.closeRoom();
});
function onNetError(err) {
  const type = err && err.type;
  if (type === 'connect-timeout') flashLocal('연결 실패 — 방 코드를 확인하거나 다시 시도하세요', '#f87171');
  else if (type === 'peer-unavailable') flashLocal('해당 방을 찾을 수 없습니다', '#f87171');
}

// =========================================================
//  시작 — 컴퓨터 대전(로컬)
// =========================================================
function startCPU() {
  Online.active = false; Online.role = null; Online.myIndex = 0;
  State.opp = 'cpu';
  State.mode = $('#modeSeg .seg-btn.active').dataset.mode;
  State.goal = parseInt($('#goal').value, 10);
  State.names = [getNick(), '컴퓨터'];
  enterGame();
  setupRound(true);
}

// =========================================================
//  로비(공개 방 목록)
// =========================================================
let lobby = null;
function setLobbyState(txt) { $('#lobbyState').textContent = txt; }
function initLobby() {
  if (!window.Lobby || !window.mqtt) { setLobbyState('오프라인'); return; }
  lobby = new Lobby();
  lobby.onChange = renderRooms;
  setLobbyState('연결 중…');
  lobby.connect().then(() => setLobbyState('실시간')).catch(() => setLobbyState('연결 실패'));
}
function renderRooms(list) {
  const box = $('#roomList');
  if (!list || !list.length) { box.innerHTML = '<div class="room-empty">열린 방이 없습니다. 방을 만들어 보세요.</div>'; return; }
  box.innerHTML = list.map((r) => {
    const playing = !!r.playing;
    const status = playing
      ? `<div class="rstatus playing">게임 중 · 👁 ${r.watchers || 0} 관람</div>`
      : `<div class="rstatus">대기 중 · 참가 가능</div>`;
    const btns = playing
      ? `<button class="ghost" data-code="${r.code}" data-want="watch">👁 관람</button>`
      : `<button class="ghost" data-code="${r.code}" data-want="play">참가</button>
         <button class="ghost" data-code="${r.code}" data-want="watch">👁 관람</button>`;
    return `<div class="room-row"><div class="rinfo"><div class="rname">${escapeHtml(r.name || '방')} <span class="muted-inline">(${r.code})</span></div>${status}</div>${btns}</div>`;
  }).join('');
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// =========================================================
//  편집 가능한 제목 (localStorage 저장)
// =========================================================
(function initTitle() {
  const el = document.getElementById('gameTitle');
  if (!el) return;
  const KEY = 'billiards-title';
  const DEFAULT = '🎱 오권교, 민경국, 김주철의 당구 게임';
  const saved = localStorage.getItem(KEY);
  if (saved && saved.trim()) el.textContent = saved;
  const save = () => {
    const t = el.textContent.trim();
    if (t) localStorage.setItem(KEY, t);
    else { el.textContent = DEFAULT; localStorage.removeItem(KEY); }
  };
  el.addEventListener('blur', save);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } });
})();

// =========================================================
//  메인 루프
// =========================================================
function loop() {
  const t = now();
  if (!Online.active) {
    if (State.moving) step();
  } else if (Online.role === 'host') {
    if (State.moving) step();
    const interval = State.moving ? 16 : 120;
    if (t - Online.lastBcast >= interval) { Online.lastBcast = t; Online.net.broadcast(buildS()); }
    if (Online.guestId && t - Online.lastGuestMsg > 8000) handlePeerLeave(Online.guestId);
  } else if (Online.role === 'guest' || Online.role === 'spectator') {
    if (t - Online.hbLast > 2000) { Online.hbLast = t; Online.net.sendHost({ t: 'ping' }); }
    if (Online.lastHostMsg && t - Online.lastHostMsg > 8000) viewerHostGone();
  }
  ctx.clearRect(0, 0, W, H); draw();
  requestAnimationFrame(loop);
}

window.addEventListener('resize', () => { if (!game.classList.contains('hidden')) sizeCanvas(); });
sizeCanvas();
initLobby();
requestAnimationFrame(loop);
