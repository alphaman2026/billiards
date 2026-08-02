'use strict';

/* =========================================================
   🎱 캐롬 당구 (3구 / 4구)  —  순수 JS 물리 엔진
   포켓 없는 캐롬 테이블. 마우스로 당겨서 발사.
   ========================================================= */

// ---------- 설정 ----------
const W = 900;              // 논리 캔버스 너비
const H = 500;              // 논리 캔버스 높이
const RAIL = 40;            // 쿠션(레일) 두께
const R = 13;               // 공 반지름
const FRICTION = 0.988;     // 매 프레임 감속
const STOP = 0.05;          // 정지 판정 속도
const MAX_SPEED = 22;       // 최대 발사 속도
const MAX_PULL = 150;       // 최대 당김 거리(px, 논리좌표)
const WALL_LOSS = 0.80;     // 쿠션 반사 감쇠
const BALL_LOSS = 0.96;     // 공-공 충돌 감쇠

// 놀이 영역(쿠션 안쪽) 경계
const L = RAIL + R, RT = W - RAIL - R, T = RAIL + R, B = H - RAIL - R;

// ---------- 상태 ----------
const State = {
  mode: '3',          // '3' | '4'
  opp: 'human',       // 'human' | 'cpu'
  goal: 5,
  names: ['플레이어 1', '플레이어 2'],
  scores: [0, 0],
  turn: 0,            // 0 = P1(흰), 1 = P2(노랑)
  balls: [],
  cueBall: null,      // 현재 차례 큐볼
  moving: false,
  aiming: false,
  aimVec: { x: 0, y: 0 }, // 발사 방향 * 파워(0~1)
  power: 0,
  contacted: new Set(), // 이번 샷에서 큐볼이 접촉한 공 id
  hitOpponent: false,
  gameOver: false,
};

// ---------- 공 정의 ----------
// type: 'white'(P1 큐), 'yellow'(P2 큐), 'red'
function makeBalls() {
  const cx = W * 0.5, cy = H * 0.5;
  const balls = [];
  const add = (x, y, color, type, id) =>
    balls.push({ x, y, vx: 0, vy: 0, color, type, id });

  if (State.mode === '3') {
    // 3구: 흰(P1), 노랑(P2), 빨강 1개
    add(W * 0.28, cy,        '#f8fafc', 'white',  'white');
    add(W * 0.28, cy - 60,   '#facc15', 'yellow', 'yellow');
    add(W * 0.72, cy,        '#ef4444', 'red',    'red1');
  } else {
    // 4구: 흰(P1), 노랑(P2), 빨강 2개
    add(W * 0.26, cy,        '#f8fafc', 'white',  'white');
    add(W * 0.26, cy - 70,   '#facc15', 'yellow', 'yellow');
    add(W * 0.74, cy - 55,   '#ef4444', 'red',    'red1');
    add(W * 0.74, cy + 55,   '#ef4444', 'red',    'red2');
  }
  return balls;
}

function cueTypeFor(turn) { return turn === 0 ? 'white' : 'yellow'; }
function objectBallsFor(turn) {
  // 이번 샷에서 "맞혀야 하는" 대상 공 id 목록
  if (State.mode === '3') {
    // 큐볼을 제외한 나머지 두 공 모두
    return State.balls.filter(b => b.type !== cueTypeFor(turn)).map(b => b.id);
  } else {
    // 4구: 빨강 두 개
    return State.balls.filter(b => b.type === 'red').map(b => b.id);
  }
}

// =========================================================
//  DOM
// =========================================================
const $ = (s) => document.querySelector(s);
const menu = $('#menu'), game = $('#game');
const canvas = $('#board'), ctx = canvas.getContext('2d');
const powerFill = $('#powerFill'), msg = $('#msg');

// HiDPI 대응: 논리 크기 W×H, 물리 픽셀은 devicePixelRatio 반영
function sizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.aspectRatio = W + ' / ' + H;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// 화면 좌표 → 논리 좌표
function toLogical(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (clientX - rect.left) / rect.width * W,
    y: (clientY - rect.top) / rect.height * H,
  };
}

// =========================================================
//  메뉴 조작
// =========================================================
$('#modeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn'); if (!b) return;
  $('#modeSeg').querySelectorAll('.seg-btn').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  State.mode = b.dataset.mode;
});
$('#oppSeg').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn'); if (!b) return;
  $('#oppSeg').querySelectorAll('.seg-btn').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  State.opp = b.dataset.opp;
  $('#p2name').value = State.opp === 'cpu' ? '컴퓨터' : '플레이어 2';
});
$('#goal').addEventListener('input', (e) => { $('#goalLabel').textContent = e.target.value; });

$('#startBtn').addEventListener('click', startGame);
$('#rematchBtn').addEventListener('click', () => { setupRound(true); });
$('#menuBtn').addEventListener('click', () => {
  game.classList.add('hidden'); menu.classList.remove('hidden');
});

function startGame() {
  State.names[0] = ($('#p1name').value.trim() || '플레이어 1').slice(0, 10);
  State.names[1] = ($('#p2name').value.trim() || (State.opp === 'cpu' ? '컴퓨터' : '플레이어 2')).slice(0, 10);
  State.goal = parseInt($('#goal').value, 10);
  $('#name1').textContent = State.names[0];
  $('#name2').textContent = State.names[1];
  menu.classList.add('hidden');
  game.classList.remove('hidden');
  sizeCanvas();
  setupRound(true);
}

function setupRound(resetScore) {
  if (resetScore) { State.scores = [0, 0]; State.turn = 0; State.gameOver = false; }
  State.balls = makeBalls();
  State.moving = false; State.aiming = false; State.power = 0;
  hideMsg();
  beginTurn();
  updateHUD();
}

// =========================================================
//  턴 진행
// =========================================================
function beginTurn() {
  State.cueBall = State.balls.find(b => b.type === cueTypeFor(State.turn));
  State.contacted = new Set();
  State.hitOpponent = false;
  powerFill.style.width = '0%';
  updateHUD();
  if (State.opp === 'cpu' && State.turn === 1 && !State.gameOver) {
    setTimeout(cpuShoot, 700);
  }
}

function updateHUD() {
  $('#score1').textContent = State.scores[0];
  $('#score2').textContent = State.scores[1];
  $('#turnName').textContent = State.names[State.turn];
  $('#ps1').classList.toggle('active', State.turn === 0);
  $('#ps2').classList.toggle('active', State.turn === 1);
}

// 큐볼 발사
function shoot(vx, vy) {
  if (State.moving || State.gameOver) return;
  State.cueBall.vx = vx;
  State.cueBall.vy = vy;
  State.moving = true;
  State.contacted = new Set();
  State.hitOpponent = false;
}

// 샷 종료 후 판정
function resolveShot() {
  const need = objectBallsFor(State.turn);
  const scored = need.every(id => State.contacted.has(id));
  // 4구에서 상대 큐볼을 맞히면 실점(파울)로 처리
  const foul = (State.mode === '4') && State.hitOpponent;

  let point = 0;
  if (scored && !foul) point = 1;

  if (point > 0) {
    State.scores[State.turn] += point;
    if (State.scores[State.turn] >= State.goal) {
      updateHUD();
      endGame(State.turn);
      return;
    }
    flash(`${State.names[State.turn]} 득점! +1`, '#34d399');
    updateHUD();
    // 득점하면 같은 사람이 계속
    setTimeout(beginTurn, 650);
  } else {
    let reason = '';
    if (State.mode === '4' && foul) reason = '상대 공을 맞혔어요 (파울)';
    else reason = '두 공을 다 맞히지 못했어요';
    flash(`${reason} — 차례 넘어감`, '#f59e0b');
    State.turn = 1 - State.turn;
    setTimeout(beginTurn, 650);
  }
}

function endGame(winner) {
  State.gameOver = true;
  showMsg(
    `🏆 ${State.names[winner]} 승리!`,
    `${State.scores[0]} : ${State.scores[1]}`,
    '다시하기',
    () => setupRound(true)
  );
}

// =========================================================
//  물리 시뮬레이션
// =========================================================
function step() {
  const balls = State.balls;

  // 이동 + 마찰
  for (const b of balls) {
    b.x += b.vx; b.y += b.vy;
    b.vx *= FRICTION; b.vy *= FRICTION;

    // 쿠션 반사
    if (b.x < L) { b.x = L; b.vx = Math.abs(b.vx) * WALL_LOSS; }
    else if (b.x > RT) { b.x = RT; b.vx = -Math.abs(b.vx) * WALL_LOSS; }
    if (b.y < T) { b.y = T; b.vy = Math.abs(b.vy) * WALL_LOSS; }
    else if (b.y > B) { b.y = B; b.vy = -Math.abs(b.vy) * WALL_LOSS; }
  }

  // 공-공 충돌 (동일 질량 탄성 충돌)
  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], c = balls[j];
      let dx = c.x - a.x, dy = c.y - a.y;
      let dist = Math.hypot(dx, dy);
      const min = R * 2;
      if (dist === 0) { dx = 0.01; dy = 0; dist = 0.01; }
      if (dist < min) {
        // 겹침 분리
        const nx = dx / dist, ny = dy / dist;
        const overlap = (min - dist) / 2;
        a.x -= nx * overlap; a.y -= ny * overlap;
        c.x += nx * overlap; c.y += ny * overlap;

        // 법선 방향 속도 교환
        const va = a.vx * nx + a.vy * ny;
        const vc = c.vx * nx + c.vy * ny;
        const diff = (vc - va);
        a.vx += nx * diff * BALL_LOSS; a.vy += ny * diff * BALL_LOSS;
        c.vx -= nx * diff * BALL_LOSS; c.vy -= ny * diff * BALL_LOSS;

        // 큐볼 접촉 기록
        registerContact(a, c);
      }
    }
  }

  // 정지 판정
  let anyMoving = false;
  for (const b of balls) {
    if (Math.hypot(b.vx, b.vy) > STOP) anyMoving = true;
    else { b.vx = 0; b.vy = 0; }
  }
  if (!anyMoving && State.moving) {
    State.moving = false;
    resolveShot();
  }
}

function registerContact(a, c) {
  const cue = State.cueBall;
  let other = null;
  if (a === cue) other = c;
  else if (c === cue) other = a;
  else return;
  State.contacted.add(other.id);
  if (other.type === cueTypeFor(1 - State.turn)) State.hitOpponent = true;
}

// =========================================================
//  렌더링
// =========================================================
function draw() {
  // 레일(나무 테두리)
  ctx.fillStyle = '#3f2410';
  roundRect(0, 0, W, H, 16); ctx.fill();
  ctx.fillStyle = '#5a3413';
  roundRect(6, 6, W - 12, H - 12, 12); ctx.fill();

  // 펠트
  const grd = ctx.createLinearGradient(0, RAIL, 0, H - RAIL);
  grd.addColorStop(0, '#0b7a41');
  grd.addColorStop(1, '#0a5f33');
  ctx.fillStyle = grd;
  ctx.fillRect(RAIL, RAIL, W - RAIL * 2, H - RAIL * 2);

  // 펠트 내부 미세 라인 & 조준점
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.strokeRect(RAIL, RAIL, W - RAIL * 2, H - RAIL * 2);
  drawDiamonds();

  // 조준 가이드 (내 차례 & 대기 중)
  if (State.aiming && !State.moving) drawAim();

  // 공
  for (const b of State.balls) drawBall(b);

  // 큐볼 강조 링
  if (!State.moving && !State.gameOver && State.cueBall) {
    const b = State.cueBall;
    ctx.strokeStyle = 'rgba(52,211,153,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(b.x, b.y, R + 5, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawDiamonds() {
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  const inset = RAIL / 2;
  const put = (x, y) => { ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill(); };
  for (let i = 1; i < 8; i++) { const x = RAIL + (W - 2 * RAIL) * i / 8; put(x, inset); put(x, H - inset); }
  for (let i = 1; i < 4; i++) { const y = RAIL + (H - 2 * RAIL) * i / 4; put(inset, y); put(W - inset, y); }
}

function drawBall(b) {
  // 그림자
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath(); ctx.ellipse(b.x + 3, b.y + 4, R, R * 0.9, 0, 0, Math.PI * 2); ctx.fill();

  // 본체
  const g = ctx.createRadialGradient(b.x - R * 0.35, b.y - R * 0.4, R * 0.15, b.x, b.y, R);
  g.addColorStop(0, lighten(b.color, 60));
  g.addColorStop(0.5, b.color);
  g.addColorStop(1, darken(b.color, 40));
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(b.x, b.y, R, 0, Math.PI * 2); ctx.fill();

  // 흰 공 테두리(펠트에서 잘 보이도록)
  if (b.type === 'white') {
    ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(b.x, b.y, R, 0, Math.PI * 2); ctx.stroke();
  }
  // 하이라이트
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath(); ctx.ellipse(b.x - R * 0.35, b.y - R * 0.4, R * 0.28, R * 0.2, -0.6, 0, Math.PI * 2); ctx.fill();
}

function drawAim() {
  const b = State.cueBall;
  const v = State.aimVec;
  const mag = Math.hypot(v.x, v.y);
  if (mag < 0.01) return;
  const dx = v.x / mag, dy = v.y / mag;

  // 발사 방향 예측선
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x + dx * 260, b.y + dy * 260);
  ctx.stroke();
  ctx.setLineDash([]);

  // 당김 표시(반대 방향 큐대 느낌)
  ctx.strokeStyle = 'rgba(251,191,36,0.9)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - dx * State.power * 90, b.y - dy * State.power * 90);
  ctx.stroke();

  // 방향 화살촉
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  const hx = b.x + dx * 260, hy = b.y + dy * 260;
  const a1 = Math.atan2(dy, dx);
  ctx.beginPath();
  ctx.moveTo(hx, hy);
  ctx.lineTo(hx - 12 * Math.cos(a1 - 0.4), hy - 12 * Math.sin(a1 - 0.4));
  ctx.lineTo(hx - 12 * Math.cos(a1 + 0.4), hy - 12 * Math.sin(a1 + 0.4));
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---------- 색 유틸 ----------
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function clamp(v) { return Math.max(0, Math.min(255, v)); }
function lighten(h, a) { const [r, g, b] = hexToRgb(h); return `rgb(${clamp(r + a)},${clamp(g + a)},${clamp(b + a)})`; }
function darken(h, a) { const [r, g, b] = hexToRgb(h); return `rgb(${clamp(r - a)},${clamp(g - a)},${clamp(b - a)})`; }

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// =========================================================
//  입력 (마우스 / 터치) — 큐볼을 당겨서 발사
// =========================================================
let dragging = false;

function canAim() {
  return !State.moving && !State.gameOver &&
         !(State.opp === 'cpu' && State.turn === 1);
}

function onDown(e) {
  if (!canAim()) return;
  const p = toLogical(e.clientX ?? e.touches[0].clientX, e.clientY ?? e.touches[0].clientY);
  // 큐볼 근처를 잡아야 조준 시작 (넉넉하게)
  const b = State.cueBall;
  if (Math.hypot(p.x - b.x, p.y - b.y) > R * 6) return;
  dragging = true;
  State.aiming = true;
  updateAim(p);
  e.preventDefault();
}

function onMove(e) {
  if (!dragging) return;
  const p = toLogical(e.clientX ?? e.touches[0].clientX, e.clientY ?? e.touches[0].clientY);
  updateAim(p);
  e.preventDefault();
}

function updateAim(p) {
  const b = State.cueBall;
  // 당김 벡터: 포인터에서 공을 향하는 방향으로 발사 (슬링샷)
  let dx = b.x - p.x, dy = b.y - p.y;
  const pull = Math.min(Math.hypot(dx, dy), MAX_PULL);
  const power = pull / MAX_PULL;
  const mag = Math.hypot(dx, dy) || 1;
  State.aimVec = { x: dx / mag * power, y: dy / mag * power };
  State.power = power;
  powerFill.style.width = (power * 100).toFixed(0) + '%';
}

function onUp(e) {
  if (!dragging) return;
  dragging = false;
  State.aiming = false;
  const power = State.power;
  powerFill.style.width = '0%';
  if (power > 0.06) {
    const v = State.aimVec, mag = Math.hypot(v.x, v.y) || 1;
    shoot(v.x / mag * power * MAX_SPEED, v.y / mag * power * MAX_SPEED);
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
//  간단한 컴퓨터 AI
// =========================================================
function cpuShoot() {
  if (State.gameOver || State.moving) return;
  const cue = State.cueBall;
  const targets = objectBallsFor(1).map(id => State.balls.find(b => b.id === id));
  // 가장 가까운 대상 공을 노림 + 약간의 오차
  let best = targets[0], bestD = Infinity;
  for (const t of targets) {
    const d = Math.hypot(t.x - cue.x, t.y - cue.y);
    if (d < bestD) { bestD = d; best = t; }
  }
  let ang = Math.atan2(best.y - cue.y, best.x - cue.x);
  ang += (Math.random() - 0.5) * 0.28;            // 조준 오차
  const power = 0.55 + Math.random() * 0.4;        // 파워
  const sp = power * MAX_SPEED;
  // 조준 애니메이션 살짝 보여주고 발사
  State.aiming = true;
  State.aimVec = { x: Math.cos(ang) * power, y: Math.sin(ang) * power };
  State.power = power;
  powerFill.style.width = (power * 100).toFixed(0) + '%';
  setTimeout(() => {
    State.aiming = false;
    shoot(Math.cos(ang) * sp, Math.sin(ang) * sp);
  }, 500);
}

// =========================================================
//  메시지 오버레이
// =========================================================
let flashTimer = null;
function flash(text, color) {
  msg.innerHTML = `<h3 style="color:${color};margin:0;font-size:1.1rem">${text}</h3>`;
  msg.classList.remove('hidden');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => msg.classList.add('hidden'), 1400);
}
function showMsg(title, sub, btnText, onClick) {
  msg.innerHTML = `<h3>${title}</h3><p>${sub}</p><button id="msgBtn">${btnText}</button>`;
  msg.classList.remove('hidden');
  $('#msgBtn').addEventListener('click', onClick);
}
function hideMsg() { msg.classList.add('hidden'); }

// =========================================================
//  메인 루프
// =========================================================
function loop() {
  if (State.moving) step();
  ctx.clearRect(0, 0, W, H);
  draw();
  requestAnimationFrame(loop);
}

// ---------- 편집 가능한 제목 (localStorage 저장) ----------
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
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); el.blur(); }   // 줄바꿈 대신 저장
  });
})();

window.addEventListener('resize', () => { if (!game.classList.contains('hidden')) sizeCanvas(); });
sizeCanvas();
requestAnimationFrame(loop);
