# Island of Chaos — Servidor Externo 🏝️

Servidor online do jogo: presença (online / em partida / offline), convite por ID ou nick,
salas com código e link direto, e sincronização da partida. Feito pra rodar no
**plano grátis do Render** (512 MB de RAM).

## Limites honestos do plano grátis
- **Dorme após 15 minutos sem ninguém jogando.** Jogando, pode jogar sem parar — ele não dorme durante a partida.
- Na primeira entrada depois de dormir (ex.: no dia seguinte), demora **~1 minuto** pra acordar. Depois, todo mundo entra na hora.
- Alvo realista: **20–30 jogadores reais** por partida + bots completando (a sala começa com 10 e dá pra expandir nas variáveis `MAX_ROOM_PLAYERS` / `TEAM_SIZE`).
- Tudo fica **em memória**: se o servidor reiniciar, salas e presença zeram (perfis/pontos continuam salvos no aparelho de cada jogador, como hoje).
- Sem senha/autenticação nesta etapa: quem tem o ID de um jogador pode chamá-lo — igual ao código de convite atual.

## Testar no seu computador
1. Instale o Node.js (versão 18 ou mais nova).
2. Nesta pasta, rode:
   ```
   npm install
   npm start
   ```
3. Abra `http://localhost:3000` — aparece a página do servidor (ou o jogo, se `public/index.html` existir).
4. Pra rodar os testes automáticos (dois jogadores simulados):
   ```
   npm test
   ```

## Publicar o jogo nesta página
Coloque o arquivo do jogo como `public/index.html` nesta pasta e faça um novo deploy.
Aí o link do servidor abre o jogo direto, e o link da sala fica `https://SEU-SERVIDOR/?sala=CODIGO`.

## Deploy grátis no Render (passo a passo)
1. Crie uma conta grátis em https://render.com (dá pra entrar com o GitHub).
2. Suba esta pasta pra um repositório no GitHub (pode ser privado).
3. No Render: **New + → Web Service** e escolha o repositório.
4. Configuração (o arquivo `render.yaml` já traz isso pronto — se o Render perguntar, use):
   - Runtime: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Plan: **Free**
5. Clique em **Create Web Service** e espere o deploy terminar.
6. O Render mostra o endereço, tipo `https://island-of-chaos.onrender.com` — esse é o link do jogo/servidor.
7. Confira abrindo o link: tem que aparecer a página do Island of Chaos.

> A porta é automática: o Render passa a variável `PORT` e o servidor usa ela sozinho.

## Protocolo (para adaptar o jogo depois)
Conexão WebSocket em `/ws` no mesmo endereço do servidor
(ex.: `wss://island-of-chaos.onrender.com/ws`). Mensagens em JSON.

### Cliente → Servidor
| type | campos | o que faz |
|---|---|---|
| `hello` | `profileId`, `nick`, `skin?` | entra e fica visível (presença online) |
| `set_profile` | `nick?`, `skin?` | muda nick/skin |
| `presence_query` | `ids: []` | estado da lista de amigos + assina mudanças |
| `invite` | `toId` | convida pelo ID |
| `invite_by_nick` | `nick` | convida pelo nick |
| `invite_reply` | `fromId`, `accept` | aceita/recusa convite |
| `room_create` | `map`, `mode` | cria sala (responde código + link) |
| `room_join` | `code` | entra na sala pelo código |
| `room_leave` | — | sai da sala |
| `match_start` | `countdownMs?`, `seed?`, `map?`, `mode?` | dono começa; servidor fixa o relógio |
| `match_ack` | — | convidado confirma que entrou na partida |
| `state` | livre (`pos`, `hp`, `downed`, …) | estado do jogador → resto da sala |
| `snapshot` | livre | snapshot do dono (bots/safe/drop) → resto da sala |
| `event` | livre (`kind: 'revive'`, `'eliminated'`, …) | eventos da partida → resto da sala |
| `match_leave` | — | saiu da partida (volta a ficar online) |
| `ping` | `t?` | mede latência / sincroniza relógio |

### Servidor → Cliente
| type | o que significa |
|---|---|
| `welcome` | conectado (`id`, `serverTime`, `maxRoom`, `teamSize`) |
| `presence` / `presence_list` | amigo online / em partida / offline |
| `invite_received` | notificação de convite (`fromId`, `fromNick`) |
| `invite_result` | convite entregue ou erro (offline / em partida) |
| `invite_reply` | amigo aceitou ou recusou |
| `room_created` | código da sala + link direto |
| `room_joined` / `room_state` | roster completo: jogadores, times (5 por time), dono, contagem |
| `match_starting` | partida começando: `startAt` (relógio único), `seed`, mapa, modo, jogadores |
| `match_ack_received` | quantos já confirmaram a entrada |
| `state` / `snapshot` / `event` | repasse dos outros jogadores (com `fromId`) |
| `player_left` / `player_left_match` | alguém saiu/desconectou — remover da plataforma/HUD na hora |
| `pong` | resposta do ping com `serverTime` |
| `error` | algo deu errado (mensagem em pt-BR) |

### Regras embutidas
- Sala até `MAX_ROOM_PLAYERS` (10), times de `TEAM_SIZE` (5): enche o time A, depois o B.
- Só o dono manda `match_start` e `snapshot`; se o dono sair, o próximo vira dono.
- Fechou o jogo = sai da sala e fica offline na hora (sem fantasma). Heartbeat de 30s mata conexão morta.
- Anti-flood simples: até 120 mensagens/segundo por jogador; mensagem máxima de 256 KB.
