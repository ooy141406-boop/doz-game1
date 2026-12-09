// بازی دوز آنلاین (Tic-Tac-Toe) + اکانت + پروفایل + چت جهانی
// بدون نیاز به هیچ پکیج اضافه (فقط ماژول‌های داخلی Node.js)
// اجرا: node server.js

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');

// --- آماده‌سازی ذخیره‌سازی ---
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(USERS_FILE)) fs.writeFileSync(USERS_FILE, '{}');
if (!fs.existsSync(MESSAGES_FILE)) fs.writeFileSync(MESSAGES_FILE, '[]');

function loadUsers() {
  try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); }
  catch (e) { return {}; }
}
function saveUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}
function loadMessages() {
  try { return JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8')); }
  catch (e) { return []; }
}
function saveMessages(messages) {
  fs.writeFileSync(MESSAGES_FILE, JSON.stringify(messages.slice(-200), null, 2));
}

let users = loadUsers();
let messages = loadMessages();

// --- رمزنگاری پسورد ---
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function verifyPassword(password, salt, hash) {
  const check = hashPassword(password, salt);
  const a = Buffer.from(check, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// --- نشست‌ها (Session) ---
const sessions = new Map(); // token -> username
function newToken() { return crypto.randomBytes(24).toString('hex'); }

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  });
  return out;
}

function getCurrentUsername(req) {
  const cookies = parseCookies(req);
  const token = cookies.session;
  if (!token) return null;
  return sessions.get(token) || null;
}

function setSessionCookie(res, token) {
  const maxAge = 60 * 60 * 24 * 30; // 30 روز
  res.setHeader('Set-Cookie', `session=${token}; Path=/; HttpOnly; Max-Age=${maxAge}; SameSite=Lax`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax`);
}

// --- اعتبارسنجی ---
function isValidUsername(u) {
  return typeof u === 'string' && /^[a-zA-Z0-9_؀-ۿ]{3,20}$/.test(u);
}
function isValidPassword(p) {
  return typeof p === 'string' && p.length >= 4 && p.length <= 100;
}

function publicUser(username) {
  const u = users[username];
  if (!u) return null;
  return {
    username,
    bio: u.bio || '',
    avatarColor: u.avatarColor,
    wins: u.wins || 0,
    losses: u.losses || 0,
    draws: u.draws || 0,
    createdAt: u.createdAt,
  };
}

const AVATAR_COLORS = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db', '#9b59b6', '#e84393'];
function colorForUsername(username) {
  let sum = 0;
  for (let i = 0; i < username.length; i++) sum += username.charCodeAt(i);
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

// --- بازی دوز: اتاق‌ها ---
const rooms = new Map();
const ROOM_TTL_MS = 1000 * 60 * 60 * 6;
function cleanupRooms() {
  const now = Date.now();
  for (const [id, room] of rooms) {
    if (now - room.lastMoveAt > ROOM_TTL_MS) rooms.delete(id);
  }
}
setInterval(cleanupRooms, 1000 * 60 * 10);

function newRoomId(len = 5) {
  return crypto.randomBytes(len).toString('hex').slice(0, len).toUpperCase();
}
function checkWinner(board) {
  const lines = [
    [0,1,2],[3,4,5],[6,7,8],
    [0,3,6],[1,4,7],[2,5,8],
    [0,4,8],[2,4,6],
  ];
  for (const [a,b,c] of lines) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a], line: [a,b,c] };
    }
  }
  if (board.every(cell => cell)) return { winner: 'draw', line: null };
  return null;
}
function createRoom() {
  const id = newRoomId();
  rooms.set(id, {
    board: Array(9).fill(null),
    turn: 'X',
    players: { X: null, O: null }, // اسم کاربری
    result: null,
    statsApplied: false,
    lastMoveAt: Date.now(),
  });
  return id;
}
function applyStatsIfNeeded(room) {
  if (room.statsApplied || !room.result) return;
  room.statsApplied = true;
  const xUser = room.players.X, oUser = room.players.O;
  if (!xUser || !oUser) return;
  if (room.result.winner === 'draw') {
    if (users[xUser]) users[xUser].draws = (users[xUser].draws || 0) + 1;
    if (users[oUser]) users[oUser].draws = (users[oUser].draws || 0) + 1;
  } else {
    const winnerUser = room.result.winner === 'X' ? xUser : oUser;
    const loserUser = room.result.winner === 'X' ? oUser : xUser;
    if (users[winnerUser]) users[winnerUser].wins = (users[winnerUser].wins || 0) + 1;
    if (users[loserUser]) users[loserUser].losses = (users[loserUser].losses || 0) + 1;
  }
  saveUsers(users);
}

// --- چت جهانی: مشترکین SSE ---
const chatClients = new Set(); // { res }

function broadcastChat(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of chatClients) {
    client.write(payload);
  }
}
function broadcastOnlineCount() {
  broadcastChat('online', { count: chatClients.size });
}

// --- کمک‌تابع‌های HTTP ---
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = '';
    req.on('data', c => { chunks += c; if (chunks.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(chunks ? JSON.parse(chunks) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const username = getCurrentUsername(req);

  // ===================== AUTH =====================
  if (url.pathname === '/api/register' && req.method === 'POST') {
    try {
      const { username: u, password } = await readBody(req);
      if (!isValidUsername(u)) return sendJson(res, 400, { error: 'نام کاربری باید ۳ تا ۲۰ کاراکتر (حروف/عدد/زیرخط) باشد' });
      if (!isValidPassword(password)) return sendJson(res, 400, { error: 'رمز عبور باید حداقل ۴ کاراکتر باشد' });
      if (users[u]) return sendJson(res, 409, { error: 'این نام کاربری قبلاً گرفته شده' });
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPassword(password, salt);
      users[u] = { salt, hash, bio: '', avatarColor: colorForUsername(u), createdAt: Date.now(), wins: 0, losses: 0, draws: 0 };
      saveUsers(users);
      const token = newToken();
      sessions.set(token, u);
      setSessionCookie(res, token);
      return sendJson(res, 200, { user: publicUser(u) });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  if (url.pathname === '/api/login' && req.method === 'POST') {
    try {
      const { username: u, password } = await readBody(req);
      const rec = users[u];
      if (!rec || !verifyPassword(password || '', rec.salt, rec.hash)) {
        return sendJson(res, 401, { error: 'نام کاربری یا رمز عبور اشتباه است' });
      }
      const token = newToken();
      sessions.set(token, u);
      setSessionCookie(res, token);
      return sendJson(res, 200, { user: publicUser(u) });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  if (url.pathname === '/api/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    if (cookies.session) sessions.delete(cookies.session);
    clearSessionCookie(res);
    return sendJson(res, 200, { ok: true });
  }

  if (url.pathname === '/api/me' && req.method === 'GET') {
    if (!username) return sendJson(res, 401, { error: 'وارد نشده‌اید' });
    return sendJson(res, 200, { user: publicUser(username) });
  }

  if (url.pathname === '/api/profile' && req.method === 'POST') {
    if (!username) return sendJson(res, 401, { error: 'وارد نشده‌اید' });
    try {
      const { bio } = await readBody(req);
      users[username].bio = String(bio || '').slice(0, 160);
      saveUsers(users);
      return sendJson(res, 200, { user: publicUser(username) });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  // ===================== CHAT (SSE) =====================
  if (url.pathname === '/api/chat/stream' && req.method === 'GET') {
    if (!username) { res.writeHead(401); return res.end('unauthorized'); }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write('\n');
    chatClients.add(res);
    broadcastOnlineCount();
    req.on('close', () => {
      chatClients.delete(res);
      broadcastOnlineCount();
    });
    return;
  }

  if (url.pathname === '/api/chat/history' && req.method === 'GET') {
    return sendJson(res, 200, { messages: messages.slice(-50), online: chatClients.size });
  }

  if (url.pathname === '/api/chat/send' && req.method === 'POST') {
    if (!username) return sendJson(res, 401, { error: 'برای چت باید وارد شوید' });
    try {
      const { text } = await readBody(req);
      const clean = String(text || '').trim().slice(0, 500);
      if (!clean) return sendJson(res, 400, { error: 'متن خالی است' });
      const msg = { username, text: clean, time: Date.now(), color: users[username]?.avatarColor || '#999' };
      messages.push(msg);
      saveMessages(messages);
      broadcastChat('message', msg);
      return sendJson(res, 200, { ok: true });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  // ===================== GAME =====================
  if (url.pathname === '/api/create' && req.method === 'POST') {
    if (!username) return sendJson(res, 401, { error: 'برای بازی باید وارد شوید' });
    const roomId = createRoom();
    return sendJson(res, 200, { roomId });
  }

  if (url.pathname === '/api/join' && req.method === 'POST') {
    if (!username) return sendJson(res, 401, { error: 'برای بازی باید وارد شوید' });
    try {
      const { roomId } = await readBody(req);
      const room = rooms.get((roomId || '').toUpperCase());
      if (!room) return sendJson(res, 404, { error: 'اتاق پیدا نشد' });

      let symbol = null;
      if (room.players.X === username) symbol = 'X';
      else if (room.players.O === username) symbol = 'O';
      else if (!room.players.X) symbol = 'X';
      else if (!room.players.O && room.players.X !== username) symbol = 'O';
      else return sendJson(res, 400, { error: 'اتاق پر است' });

      room.players[symbol] = username;
      room.lastMoveAt = Date.now();
      return sendJson(res, 200, { roomId: roomId.toUpperCase(), symbol });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  if (url.pathname === '/api/state' && req.method === 'GET') {
    const roomId = (url.searchParams.get('roomId') || '').toUpperCase();
    const room = rooms.get(roomId);
    if (!room) return sendJson(res, 404, { error: 'اتاق پیدا نشد' });
    return sendJson(res, 200, {
      board: room.board,
      turn: room.turn,
      result: room.result,
      players: { X: room.players.X, O: room.players.O },
    });
  }

  if (url.pathname === '/api/move' && req.method === 'POST') {
    if (!username) return sendJson(res, 401, { error: 'وارد نشده‌اید' });
    try {
      const { roomId, index } = await readBody(req);
      const room = rooms.get((roomId || '').toUpperCase());
      if (!room) return sendJson(res, 404, { error: 'اتاق پیدا نشد' });

      const symbol = room.players.X === username ? 'X' : room.players.O === username ? 'O' : null;
      if (!symbol) return sendJson(res, 403, { error: 'بازیکن نامعتبر' });
      if (room.result) return sendJson(res, 400, { error: 'بازی تموم شده' });
      if (room.turn !== symbol) return sendJson(res, 400, { error: 'نوبت تو نیست' });
      if (typeof index !== 'number' || index < 0 || index > 8 || room.board[index]) {
        return sendJson(res, 400, { error: 'حرکت نامعتبر' });
      }

      room.board[index] = symbol;
      const outcome = checkWinner(room.board);
      if (outcome) {
        room.result = outcome;
        applyStatsIfNeeded(room);
      } else {
        room.turn = symbol === 'X' ? 'O' : 'X';
      }
      room.lastMoveAt = Date.now();
      return sendJson(res, 200, { ok: true });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  if (url.pathname === '/api/reset' && req.method === 'POST') {
    if (!username) return sendJson(res, 401, { error: 'وارد نشده‌اید' });
    try {
      const { roomId } = await readBody(req);
      const room = rooms.get((roomId || '').toUpperCase());
      if (!room) return sendJson(res, 404, { error: 'اتاق پیدا نشد' });
      room.board = Array(9).fill(null);
      room.turn = 'X';
      room.result = null;
      room.statsApplied = false;
      room.lastMoveAt = Date.now();
      return sendJson(res, 200, { ok: true });
    } catch (e) { return sendJson(res, 400, { error: 'درخواست نامعتبر' }); }
  }

  // ===================== فایل‌های استاتیک =====================
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  filePath = path.join(__dirname, 'public', filePath);
  if (!filePath.startsWith(path.join(__dirname, 'public'))) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('یافت نشد');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`✅ سرور بازی دوز روشنه: http://localhost:${PORT}`);
});
