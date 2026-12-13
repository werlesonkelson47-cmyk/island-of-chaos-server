// Island of Chaos — servidor externo (Render plano grátis)
// Node.js + ws. Sem banco de dados: tudo em memória (reiniciar limpa salas/presença).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_ROOM = parseInt(process.env.MAX_ROOM_PLAYERS || '30', 10); // sala privada: 30 reais + 50 bots
const QUEUE_MIN = parseInt(process.env.QUEUE_MIN_PLAYERS || '4', 10); // pública forma com 4+ reais
const QUEUE_WAIT_MS = parseInt(process.env.QUEUE_WAIT_MS || '45000', 10);
const TEAM_SIZE = parseInt(process.env.TEAM_SIZE || '5', 10);
const HEARTBEAT_MS = 30000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const PLACEHOLDER = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Island of Chaos — servidor no ar</title></head>
<body style="font-family:sans-serif;background:#0b1220;color:#fff;padding:2rem">
<h1>🏝️ Island of Chaos — servidor no ar!</h1>
<p>O servidor está funcionando. O arquivo do jogo ainda não foi colocado aqui.</p>
<p>Para publicar o jogo nesta página, coloque o arquivo do jogo como
<code>public/index.html</code> neste projeto e faça um novo deploy.</p>
<p>Enquanto isso, o online (presença, convites e salas) já funciona pelo WebSocket em <code>/ws</code>.</p>
</body></html>`;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webp': 'image/webp' };

function createApp() {
  // profileId -> { ws, nick, skin, status: 'online'|'in_match', roomCode, lastSeen, watchers:Set<profileId> }
  const players = new Map();
  const nickIndex = new Map(); // nick lowercase -> profileId
  // code -> { code, hostId, map, mode, members: Map<profileId,{nick,skin,team}>, startedAt, seed }
  const rooms = new Map();
  const queue = []; // fila pública: profileIds esperando aleatórios
  let queueTimer = null;

  const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  const sendTo = (id, obj) => { const p = players.get(id); if (p) send(p.ws, obj); };

  function presenceOf(id) {
    const p = players.get(id);
    if (!p) return { id, status: 'offline' };
    return { id, nick: p.nick, status: p.status };
  }
  function broadcastPresence(id) {
    const p = players.get(id);
    const payload = { type: 'presence', ...presenceOf(id) };
    const targets = new Set(p ? p.watchers : []);
    // quem assina depois recebe via presence_query; aqui avisamos os watchers atuais
    for (const w of targets) sendTo(w, payload);
    // e também todos os amigos que já consultaram (watchers registrados no alvo)
    if (!p) for (const [pid, pl] of players) if (pl.watchers.has(id)) sendTo(pid, payload);
  }

  function roster(room) {
    return [...room.members.entries()].map(([id, m]) => ({
      id, nick: m.nick, skin: m.skin || null, team: m.team, host: id === room.hostId,
    }));
  }
  function broadcastRoom(room, extra = {}) {
    const payload = { type: 'room_state', code: room.code, hostId: room.hostId,
      map: room.map, mode: room.mode, max: MAX_ROOM, count: room.members.size,
      players: roster(room), ...extra };
    for (const id of room.members.keys()) sendTo(id, payload);
    return payload;
  }
  function newCode() {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let code;
    do { code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); }
    while (rooms.has(code));
    return code;
  }
  function leaveRoom(id, reason = 'left') {
    const p = players.get(id);
    const code = p ? p.roomCode : null;
    if (!code) return;
    const room = rooms.get(code);
    if (p) { p.roomCode = null; if (p.status === 'in_match') { p.status = 'online'; } }
    if (!room) return;
    room.members.delete(id);
    for (const mid of room.members.keys())
      sendTo(mid, { type: 'player_left', id, nick: p ? p.nick : id, reason, code });
    if (room.members.size === 0) { rooms.delete(code); return; }
    if (room.hostId === id) room.hostId = room.members.keys().next().value; // dono novo
    broadcastRoom(room);
    if (p) broadcastPresence(id);
  }

  function queueStatus() {
    const payload = { type: 'queue_status', waiting: queue.length, max: MAX_ROOM };
    for (const id of queue) sendTo(id, payload);
  }
  function formPublicMatch() {
    clearTimeout(queueTimer); queueTimer = null;
    const ids = queue.splice(0, MAX_ROOM).filter(id => players.has(id));
    if (!ids.length) return;
    const code = newCode();
    const room = { code, hostId: ids[0], map: 'ilha', mode: 'publico',
      members: new Map(), startedAt: null, seed: null };
    ids.forEach((id, i) => { const pl = players.get(id); pl.roomCode = code;
      room.members.set(id, { nick: pl.nick, skin: pl.skin, team: i < TEAM_SIZE ? 'A' : 'B' }); });
    rooms.set(code, room);
    for (const id of ids) sendTo(id, { type: 'match_found', code, players: roster(room), count: ids.length, max: MAX_ROOM });
    broadcastRoom(room);
    queueStatus();
  }
  function handle(ws, me, msg) {
    const type = msg.type;
    if (type === 'hello') {
      const id = String(msg.profileId || '').trim().toUpperCase();
      if (!id) return send(ws, { type: 'error', error: 'profileId obrigatório' });
      const old = players.get(id);
      if (old && old.ws !== ws) { try { old.ws.close(4000, 'nova conexão'); } catch {} }
      me.id = id;
      const prev = old || {};
      players.set(id, { ws, nick: String(msg.nick || prev.nick || 'Jogador').slice(0, 24),
        skin: msg.skin || prev.skin || null, status: 'online',
        roomCode: prev.roomCode || null, lastSeen: Date.now(),
        watchers: prev.watchers || new Set() });
      nickIndex.set(players.get(id).nick.toLowerCase(), id);
      send(ws, { type: 'welcome', id, serverTime: Date.now(), maxRoom: MAX_ROOM, teamSize: TEAM_SIZE });
      broadcastPresence(id);
      return;
    }
    if (!me.id) return send(ws, { type: 'error', error: 'mande hello primeiro' });
    const p = players.get(me.id);
    if (!p) return;
    p.lastSeen = Date.now();

    switch (type) {
      case 'ping': return send(ws, { type: 'pong', serverTime: Date.now(), t: msg.t || null });
      case 'set_profile': {
        if (msg.nick) { nickIndex.delete(p.nick.toLowerCase()); p.nick = String(msg.nick).slice(0, 24); nickIndex.set(p.nick.toLowerCase(), me.id); }
        if (msg.skin !== undefined) p.skin = msg.skin;
        broadcastPresence(me.id);
        const room = rooms.get(p.roomCode);
        if (room && room.members.has(me.id)) { Object.assign(room.members.get(me.id), { nick: p.nick, skin: p.skin }); broadcastRoom(room); }
        return;
      }
      case 'presence_query': { // lista de amigos: assina e responde o estado atual
        const ids = Array.isArray(msg.ids) ? msg.ids.slice(0, 100) : [];
        const result = ids.map(raw => {
          const id = String(raw).trim().toUpperCase();
          const target = players.get(id);
          if (target) target.watchers.add(me.id);
          else p.watchers.add(id); // placeholder: avisa quando ele aparecer (via broadcastPresence)
          return presenceOf(id);
        });
        return send(ws, { type: 'presence_list', players: result });
      }
      case 'invite':
      case 'invite_by_nick': {
        let toId = type === 'invite' ? String(msg.toId || '').trim().toUpperCase()
                                     : nickIndex.get(String(msg.nick || '').trim().toLowerCase());
        if (!toId || toId === me.id) return send(ws, { type: 'invite_result', ok: false, error: 'amigo não encontrado' });
        const target = players.get(toId);
        if (!target) return send(ws, { type: 'invite_result', ok: false, toId, error: 'amigo offline' });
        if (target.status === 'in_match')
          return send(ws, { type: 'invite_result', ok: false, toId, error: 'amigo em partida' });
        sendTo(toId, { type: 'invite_received', fromId: me.id, fromNick: p.nick, fromSkin: p.skin });
        return send(ws, { type: 'invite_result', ok: true, toId, delivered: true });
      }
      case 'invite_reply': {
        const fromId = String(msg.fromId || '').trim().toUpperCase();
        sendTo(fromId, { type: 'invite_reply', fromId: me.id, fromNick: p.nick, accept: !!msg.accept });
        return;
      }
      case 'room_create': {
        leaveRoom(me.id, 'trocou de sala');
        const code = newCode();
        const room = { code, hostId: me.id, map: msg.map || 'ilha', mode: msg.mode || 'squad',
          members: new Map([[me.id, { nick: p.nick, skin: p.skin, team: 'A' }]]),
          startedAt: null, seed: null };
        rooms.set(code, room);
        p.roomCode = code;
        send(ws, { type: 'room_created', code, link: `/?sala=${code}&mapa=${room.map}` });
        return broadcastRoom(room);
      }
      case 'room_join': {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return send(ws, { type: 'error', error: 'sala não encontrada', code });
        if (p.roomCode && p.roomCode !== code) leaveRoom(me.id, 'trocou de sala');
        if (!room.members.has(me.id)) {
          if (room.members.size >= MAX_ROOM) return send(ws, { type: 'error', error: 'sala cheia', code });
          const teamA = [...room.members.values()].filter(m => m.team === 'A').length;
          const team = teamA < TEAM_SIZE ? 'A' : 'B';
          room.members.set(me.id, { nick: p.nick, skin: p.skin, team });
        }
        p.roomCode = code;
        send(ws, { type: 'room_joined', code });
        return broadcastRoom(room);
      }
      case 'room_leave': return leaveRoom(me.id, 'saiu da sala');
      case 'queue_join': { // partida pública: espera aleatórios
        if (msg.map) p.queueMap = msg.map;
        if (!queue.includes(me.id)) queue.push(me.id);
        send(ws, { type: 'queue_status', waiting: queue.length, max: MAX_ROOM });
        queueStatus();
        if (queue.length >= MAX_ROOM) formPublicMatch();
        else if (queue.length >= QUEUE_MIN && !queueTimer)
          queueTimer = setTimeout(formPublicMatch, QUEUE_WAIT_MS);
        return;
      }
      case 'queue_leave': {
        const i = queue.indexOf(me.id); if (i >= 0) queue.splice(i, 1);
        if (queue.length < QUEUE_MIN && queueTimer) { clearTimeout(queueTimer); queueTimer = null; }
        queueStatus();
        return send(ws, { type: 'queue_left' });
      }
      case 'match_start': { // só o dono; servidor fixa o relógio pra todos
        const room = rooms.get(p.roomCode);
        if (!room || room.hostId !== me.id) return send(ws, { type: 'error', error: 'só o dono começa' });
        const countdownMs = Math.min(Math.max(msg.countdownMs || 5000, 0), 30000);
        room.startedAt = Date.now() + countdownMs;
        room.seed = msg.seed ?? Math.floor(Math.random() * 1e9);
        if (msg.map) room.map = msg.map;
        if (msg.mode) room.mode = msg.mode;
        room.acks = new Set([me.id]);
        for (const id of room.members.keys()) {
          const pl = players.get(id); if (pl) { pl.status = 'in_match'; broadcastPresence(id); }
          sendTo(id, { type: 'match_starting', code: room.code, map: room.map, mode: room.mode,
            seed: room.seed, startAt: room.startedAt, serverTime: Date.now(),
            players: roster(room) });
        }
        return;
      }
      case 'match_ack': {
        const room = rooms.get(p.roomCode);
        if (room) { (room.acks ||= new Set()).add(me.id);
          sendTo(room.hostId, { type: 'match_ack_received', id: me.id, acks: room.acks.size, total: room.members.size }); }
        return;
      }
      case 'state': // estado do próprio jogador -> resto da sala
      case 'snapshot': // snapshot do dono (bots/safe/drop) -> resto da sala
      case 'event': { // eventos: tiro, dano, revive, eliminado, etc.
        const room = rooms.get(p.roomCode);
        if (!room) return;
        if (type === 'snapshot' && room.hostId !== me.id) return;
        const payload = { ...msg, fromId: me.id, serverTime: Date.now() };
        for (const id of room.members.keys()) if (id !== me.id) sendTo(id, payload);
        return;
      }
      case 'match_leave': {
        const room = rooms.get(p.roomCode);
        if (room) for (const id of room.members.keys())
          if (id !== me.id) sendTo(id, { type: 'player_left_match', id: me.id, nick: p.nick });
        p.status = 'online'; broadcastPresence(me.id);
        return;
      }
      default: return send(ws, { type: 'error', error: 'tipo desconhecido: ' + type });
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (url.pathname === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ online: players.size, rooms: rooms.size, maxRoom: MAX_ROOM, queue: queue.length }));
    }
    // estático de public/ (link direto ?sala=CODIGO cai no index)
    let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC_DIR, file);
    fs.readFile(full, (err, data) => {
      if (err) {
        if (file === 'index.html') { res.writeHead(200, { 'Content-Type': MIME['.html'] }); return res.end(PLACEHOLDER); }
        res.writeHead(404); return res.end('não encontrado');
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
        'Cache-Control': file === 'index.html' ? 'no-cache' : 'public, max-age=3600' });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });
  wss.on('connection', (ws) => {
    const me = { id: null };
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    let windowStart = Date.now(), count = 0;
    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - windowStart > 1000) { windowStart = now; count = 0; }
      if (++count > 120) return; // anti-flood simples
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      try { handle(ws, me, msg); } catch (e) { send(ws, { type: 'error', error: String(e.message || e) }); }
    });
    ws.on('close', () => {
      if (!me.id) return;
      const p = players.get(me.id);
      if (p && p.ws === ws) { // desconectou de verdade: sem fantasma
        const qi = queue.indexOf(me.id); if (qi >= 0) { queue.splice(qi, 1); queueStatus(); }
        leaveRoom(me.id, 'desconectou');
        players.delete(me.id);
        if (nickIndex.get(p.nick.toLowerCase()) === me.id) nickIndex.delete(p.nick.toLowerCase());
        broadcastPresence(me.id);
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false; ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  return { server, wss, players, rooms };
}

if (require.main === module) {
  const { server } = createApp();
  server.listen(PORT, () => console.log(`Island of Chaos server na porta ${PORT}`));
}
module.exports = { createApp };
