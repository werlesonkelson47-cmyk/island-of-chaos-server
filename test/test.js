// Teste com dois clientes simulados: presença, convite, sala 2 de 10, start+ack, estado, desconexão.
'use strict';
const WebSocket = require('ws');
const { createApp } = require('../server');

let passed = 0, failed = 0;
const check = (name, cond) => { cond ? passed++ : failed++; console.log(`${cond ? '✅' : '❌'} ${name}`); };
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--)
      if (waiters[i].pred(msg)) { waiters[i].resolve(msg); waiters.splice(i, 1); }
  });
  return {
    ws,
    ready: new Promise(r => ws.on('open', r)),
    send: (obj) => ws.send(JSON.stringify(obj)),
    waitFor: (type, timeout = 3000, pred = null) => new Promise((resolve, reject) => {
      const found = inbox.find(m => m.type === type && (!pred || pred(m)));
      if (found) return resolve(found);
      const w = { pred: m => m.type === type && (!pred || pred(m)), resolve };
      waiters.push(w);
      setTimeout(() => reject(new Error('timeout esperando ' + type)), timeout);
    }),
    clear: () => { inbox.length = 0; },
  };
}

(async () => {
  const { server } = createApp();
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  console.log('servidor de teste na porta', port);

  // página inicial (placeholder) e health
  const home = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  check('GET / responde (placeholder ou jogo)', home.includes('Island of Chaos'));
  check('GET /healthz ok', (await (await fetch(`http://127.0.0.1:${port}/healthz`)).text()) === 'ok');

  const a = client(port), b = client(port);
  await Promise.all([a.ready, b.ready]);
  a.send({ type: 'hello', profileId: 'MXYY-3BG2', nick: 'Werleson' });
  b.send({ type: 'hello', profileId: 'CDTS-U8TF', nick: 'Mog' });
  check('welcome A', (await a.waitFor('welcome')).id === 'MXYY-3BG2');
  check('welcome B', (await b.waitFor('welcome')).id === 'CDTS-U8TF');

  // presença
  a.clear(); a.send({ type: 'presence_query', ids: ['CDTS-U8TF', 'XXXX-0000'] });
  const list = await a.waitFor('presence_list');
  check('presença: amigo online', list.players[0].status === 'online' && list.players[0].nick === 'Mog');
  check('presença: desconhecido offline', list.players[1].status === 'offline');

  // convite por ID + aceite
  a.clear(); b.clear();
  a.send({ type: 'invite', toId: 'CDTS-U8TF' });
  check('convite entregue', (await a.waitFor('invite_result')).delivered === true);
  const inv = await b.waitFor('invite_received');
  check('notificação no amigo', inv.fromNick === 'Werleson');
  b.send({ type: 'invite_reply', fromId: 'MXYY-3BG2', accept: true });
  check('aceite volta pro dono', (await a.waitFor('invite_reply')).accept === true);

  // convite por nick
  a.clear(); b.clear();
  a.send({ type: 'invite_by_nick', nick: 'mog' });
  check('convite por nick entregue', (await a.waitFor('invite_result')).delivered === true);
  await b.waitFor('invite_received');

  // sala: criar + entrar pelo código = 2 de 10
  a.clear(); b.clear();
  a.send({ type: 'room_create', map: 'ilha', mode: 'squad' });
  const created = await a.waitFor('room_created');
  check('sala criada com código e link', /^[A-Z0-9]{6}$/.test(created.code) && created.link.includes('?sala=' + created.code));
  b.send({ type: 'room_join', code: created.code.toLowerCase() });
  const stateB = await b.waitFor('room_state');
  check('convidado vê 2 de 10', stateB.count === 2 && stateB.max === 10);
  check('roster com os dois nicks', stateB.players.map(p => p.nick).sort().join() === 'Mog,Werleson');
  await wait(150);
  const stateA = await a.waitFor('room_state', 3000, m => m.count === 2);
  check('dono vê o amigo na sala', stateA.count === 2);

  // start sincronizado + ack
  a.clear(); b.clear();
  a.send({ type: 'match_start', countdownMs: 1000, seed: 42 });
  const startB = await b.waitFor('match_starting');
  const startA = await a.waitFor('match_starting');
  check('start chega nos dois com mesmo relógio/seed', startA.startAt === startB.startAt && startB.seed === 42);
  b.send({ type: 'match_ack' });
  check('ack do convidado chega no dono', (await a.waitFor('match_ack_received')).acks === 2);

  // presença em partida
  a.clear(); a.send({ type: 'presence_query', ids: ['CDTS-U8TF'] });
  check('presença: em partida', (await a.waitFor('presence_list')).players[0].status === 'in_match');

  // estado do jogador relay
  a.clear();
  b.send({ type: 'state', pos: [1, 2, 3], hp: 80 });
  const st = await a.waitFor('state');
  check('estado do amigo chega no dono', st.fromId === 'CDTS-U8TF' && st.hp === 80);

  // desconexão: sem fantasma
  a.clear();
  b.ws.close();
  const left = await a.waitFor('player_left');
  check('desconexão avisa e remove da sala', left.id === 'CDTS-U8TF');
  a.clear(); a.send({ type: 'presence_query', ids: ['CDTS-U8TF'] });
  check('presença offline após fechar', (await a.waitFor('presence_list')).players[0].status === 'offline');

  a.ws.close();
  server.close();
  console.log(`\n${passed} passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
