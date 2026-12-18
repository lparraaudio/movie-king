// Prueba de humo de la API de Movie King contra un servidor en marcha.
// Uso:  BASE=http://127.0.0.1:8787 node test/smoke.mjs
// (con `npm run dev` corriendo en otra terminal, o contra la URL ya desplegada)
import MOVIES from "../src/movies.js";
import { newRoom, actions, publicState, PARTS, finalizeSoloIfTimeUp, expireSoloOpenRoundIfNeeded, expireSoloAnswerIfNeeded } from "../src/game.js";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
// Identifica la película servida en el estado del anfitrión, por el
// material expuesto de la ronda (preview, frase, foto o título en texto).
function identifyMovie(st) {
  const r = st.round;
  if (!r) return null;
  if (r.category === "escucha") return MOVIES.find((m) => m.previewUrl === r.previewUrl) || null;
  if (r.category === "frase") return MOVIES.find((m) => m.quote === r.lyric) || null;
  if (r.category === "foto") return MOVIES.find((m) => m.photo === r.photo || m.photoScene === r.photo) || null;
  if (r.category === "datos" || r.category === "texto") return MOVIES.find((m) => m.title === r.askTitle) || null;
  return null;
}
let passed = 0;
function check(label, cond, extra = "") {
  if (!cond) throw new Error(`FALLO: ${label} ${extra}`);
  passed++;
  console.log(`  ok - ${label}`);
}

async function api(path, body) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
async function state(code, role, token) {
  const r = await fetch(`${BASE}/api/state?code=${code}&role=${role}&token=${encodeURIComponent(token)}`);
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
const pointsOf = (st, id) => st.standings.find((p) => p.id === id).points;

// ---------- estáticos ----------
console.log("Estáticos:");
{
  const home = await fetch(BASE + "/");
  check("GET / sirve index.html", home.status === 200 && (await home.text()).includes("Movie"));
  const app = await fetch(BASE + "/app.js");
  const appText = await app.text();
  check("GET /app.js", app.status === 200 && appText.includes("startPolling"));
  check("app.js trae la preservación de inputs, el aviso honesto de audio y el contador del HUD fijo",
    appText.includes("captureInputs") && appText.includes("Tocar para escuchar") && appText.includes("hud-clock") && appText.includes("Suena en la pantalla principal"));
  check("app.js trae la entrada simplificada: 3 botones, nombre recordado, link ?sala= y playAgain",
    appText.includes("btn-quick-solo") && appText.includes("Jugar solo") && appText.includes("mk-name") && appText.includes("sala=") && appText.includes("playAgain") && appText.includes("Volver a intentarlo") && !appText.includes("setDifficulty") && !appText.includes("btn-diff-"));
  const css = await fetch(BASE + "/style.css");
  const cssText = await css.text();
  check("GET /style.css con los botones grandes del nuevo inicio", css.status === 200 && cssText.includes("big-btn"));
  const spa = await fetch(BASE + "/ruta-que-no-existe");
  check("fallback SPA a index.html", spa.status === 200 && (await spa.text()).includes("Movie"));
}

// ---------- anti-caché del cascarón ----------
// El teléfono de Luis se quedó con código viejo tras un despliegue y los
// flujos nuevos «no hacían nada». Blindaje: el Worker sella /, /app.js y
// /style.css con Cache-Control: no-cache (revalidación obligatoria) y el
// index los referencia con ?v= (una URL nueva nunca sale de la caché vieja).
console.log("Anti-caché:");
{
  const homeRes = await fetch(BASE + "/");
  const homeHtml = await homeRes.text();
  check("anti-caché: GET / sellado con Cache-Control: no-cache", (homeRes.headers.get("cache-control") || "").includes("no-cache"));
  check("anti-caché: index.html referencia app.js y style.css con ?v= (versión)", homeHtml.includes("/app.js?v=") && homeHtml.includes("/style.css?v="));
  const appRes = await fetch(BASE + "/app.js");
  check("anti-caché: GET /app.js sellado con no-cache", (appRes.headers.get("cache-control") || "").includes("no-cache"));
  const cssRes = await fetch(BASE + "/style.css");
  check("anti-caché: GET /style.css sellado con no-cache", (cssRes.headers.get("cache-control") || "").includes("no-cache"));
}

// ---------- errores de API ----------
console.log("Errores:");
{
  const bad = await state("ZZZZ", "host", "x");
  check("state sala inexistente -> 404", bad.status === 404 && bad.json.error === "Sala no encontrada");
  const joinBad = await api("/api/join", { code: "ZZZZ", name: "Nadie" });
  check("join sala inexistente -> 400", joinBad.status === 400 && joinBad.json.error === "Sala no encontrada");
  const unknown = await api("/api/nope", {});
  check("acción desconocida -> 404", unknown.status === 404);
  const invalid = await fetch(BASE + "/api/join", { method: "POST", body: "{esto no es json" });
  check("JSON inválido -> 400", invalid.status === 400);
}

// ---------- modo sin juez (entre dos, con penalización -1) ----------
console.log("Modo sin juez:");
{
  const created = await api("/api/create", {});
  check("create devuelve code/judgeCode/hostToken", created.status === 200 && /^[ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/.test(created.json.code) && /^[ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/.test(created.json.judgeCode) && created.json.code !== created.json.judgeCode && /^[0-9a-f]{24}$/.test(created.json.hostToken));
  const { code, hostToken } = created.json;

  const mode = await api("/api/setMode", { code, hostToken, mode: "nojudge" });
  check("setMode nojudge", mode.status === 200 && mode.json.mode === "nojudge");

  const luis = await api("/api/hostJoin", { code, hostToken, name: "Luis" });
  const katia = await api("/api/join", { code, name: "Katia" });
  check("hostJoin + join", luis.status === 200 && katia.status === 200 && luis.json.playerId !== katia.json.playerId);
  const tokens = { [luis.json.playerId]: luis.json.token, [katia.json.playerId]: katia.json.token };

  const hostState0 = await state(code, "host", hostToken);
  check("host ve judgeCode y 2 jugadores en lobby", hostState0.json.judgeCode === created.json.judgeCode && hostState0.json.playerCount === 2 && hostState0.json.phase === "lobby");
  const badToken = await state(code, "player", "token-falso");
  check("state con token falso -> 403", badToken.status === 403);

  const started = await api("/api/start", { code, hostToken });
  check("start", started.status === 200 && started.json.started === true);
  let st = (await state(code, "host", hostToken)).json;
  check("duelo en curso, canción 1 escucha, con previewUrl solo para host", st.phase === "playing" && st.duel.songNumber === 1 && st.round.category === "escucha" && typeof st.round.previewUrl === "string");
  const king = st.kingId, rival = st.challengerId;

  // Canción 1: el rey toca el disco y acierta el título (+1).
  const buzz = await api("/api/buzz", { code, token: tokens[king] });
  check("buzz del duelista", buzz.status === 200 && buzz.json.answererId === king);
  const rivalView = (await state(code, "player", tokens[rival])).json;
  check("el confirmador recibe confirmAnswers", Boolean(rivalView.round.confirmAnswers && rivalView.round.confirmAnswers.title));
  check("confirmAnswers SÍ trae la década correcta (en Movie King la década es dato duro de IMDb)",
    rivalView.round.confirmAnswers.decade === identifyMovie(st).decade && !("year" in rivalView.round.confirmAnswers));
  const kingView = (await state(code, "player", tokens[king])).json;
  check("quien responde NO recibe las respuestas", !kingView.round.confirmAnswers && !kingView.round.answers);
  check("v7: el estado expone quién ganó el buzz (firstBuzzerId, para el verde/rojo de las vistas)", rivalView.round.firstBuzzerId === king);
  const selfConfirm = await api("/api/confirm", { code, token: tokens[king], parts: { title: true } });
  check("no te puedes confirmar a ti mismo -> 400", selfConfirm.status === 400);
  const conf1 = await api("/api/confirm", { code, token: tokens[rival], parts: { title: true, artist: false } });
  check("confirm +1 y sin robo: la ronda queda resuelta (done) en PAUSA, sin avanzar sola",
    conf1.status === 200 && conf1.json.scored === 1 && conf1.json.penalty === false && conf1.json.awaitingContinue === true);
  st = (await state(code, "host", hostToken)).json;
  check("pausa v7: tras el confirm sigue la canción 1 en done, respuestas reveladas y el rey con 1 punto",
    st.duel.songNumber === 1 && st.round.stage === "done" && Boolean(st.round.answers) && pointsOf(st, king) === 1);
  const contRival = await api("/api/continueRound", { code, token: tokens[rival] });
  check("pausa v7: quien NO ganó el buzz no puede continuar -> 400", contRival.status === 400);
  const contKing = await api("/api/continueRound", { code, token: tokens[king] });
  check("pausa v7: el «Continuar» del verde (quien ganó el buzz) sí abre la siguiente", contKing.status === 200 && contKing.json.continued === true);
  st = (await state(code, "host", hostToken)).json;
  check("avanza a película 2 (frase) y el rey lleva 1 punto", st.duel.songNumber === 2 && st.round.category === "frase" && typeof st.round.lyric === "string" && pointsOf(st, king) === 1);

  // Canción 2: el rey aprieta y no acierta nada -> pierde 1 punto.
  await api("/api/buzz", { code, token: tokens[king] });
  const conf2 = await api("/api/confirm", { code, token: tokens[rival], parts: { title: false, artist: false } });
  check("confirm 0 aciertos -> penalty true", conf2.status === 200 && conf2.json.scored === 0 && conf2.json.penalty === true);
  st = (await state(code, "host", hostToken)).json;
  check("penalización -1 aplicada (1 -> 0) con anuncio, y la ronda sigue en pausa (canción 2, done)",
    pointsOf(st, king) === 0 && st.announcement.includes("Pierde 1 punto") && st.duel.songNumber === 2 && st.round.stage === "done");
  const cont2 = await api("/api/continueRound", { code, token: tokens[king] });
  st = (await state(code, "host", hostToken)).json;
  check("avanza a película 3 (foto) solo tras el «Continuar» del verde", cont2.status === 200 && st.duel.songNumber === 3 && st.round.category === "foto" && typeof st.round.photo === "string" && (st.round.fotoVariant === "actor" || st.round.fotoVariant === "scene"));
}

// ---------- modo con juez (robo rival -> banca) ----------
console.log("Modo con juez:");
{
  const created = await api("/api/create", {});
  const { code, judgeCode, hostToken } = created.json;
  const players = [];
  for (const name of ["Ana", "Beto", "Cora", "Dani"]) {
    const j = await api("/api/join", { code, name });
    players.push({ id: j.json.playerId, token: j.json.token, name });
  }
  const tokenOf = (id) => players.find((p) => p.id === id).token;

  const badJudge = await api("/api/judgeJoin", { code, judgeCode: "ZZZZ" === judgeCode ? "AAAA" : "ZZZZ" });
  check("judgeJoin con código malo -> 400", badJudge.status === 400);
  const judge = await api("/api/judgeJoin", { code, judgeCode });
  check("judgeJoin correcto", judge.status === 200 && Boolean(judge.json.judgeToken));
  const judgeToken = judge.json.judgeToken;

  await api("/api/start", { code, hostToken });
  let st = (await state(code, "host", hostToken)).json;
  const king = st.kingId, chal = st.challengerId, bench = st.queue.map((q) => q.id);
  check("sorteo: rey + retador + banca de 2", Boolean(king && chal) && bench.length === 2);

  const movieJ1 = identifyMovie(st);
  const judgeView = (await state(code, "judge", judgeToken)).json;
  check("el juez ve las respuestas", Boolean(judgeView.round.answers && judgeView.round.answers.title));
  check("las respuestas del juez traen la década correcta (y no el año suelto)",
    judgeView.round.answers.decade === movieJ1.decade && !("year" in judgeView.round.answers));
  const playerView = (await state(code, "player", tokenOf(king))).json;
  check("los jugadores NO ven las respuestas", !playerView.round.answers && !playerView.round.previewUrl);

  const benchBuzz = await api("/api/buzz", { code, token: tokenOf(bench[0]) });
  check("la banca no puede tocar el disco en open -> 400", benchBuzz.status === 400);

  // Canción 1: el rey acierta solo el título; se abre robo del rival.
  await api("/api/buzz", { code, token: tokenOf(king) });
  const playerConfirm = await api("/api/confirm", { code, token: tokenOf(chal), parts: { title: true } });
  check("en modo juez un jugador no puede calificar -> 400", playerConfirm.status === 400);
  const c1 = await api("/api/confirm", { code, token: judgeToken, parts: { title: true, artist: false } });
  check("juez confirma título (+1 rey)", c1.status === 200 && c1.json.scored === 1);
  st = (await state(code, "host", hostToken)).json;
  check("se abre ventana de robo del rival", st.round.stage === "rival" && pointsOf(st, king) === 1);

  // El retador roba el protagonista: queda la DÉCADA -> se abre el robo
  // de la banca, que la roba y cierra la película (3 partes en total).
  const steal = await api("/api/buzz", { code, token: tokenOf(chal) });
  check("buzz de robo del rival", steal.status === 200 && steal.json.answererId === chal);
  const c2 = await api("/api/confirm", { code, token: judgeToken, parts: { artist: true } });
  check("juez confirma protagonista robado (+1 retador)", c2.status === 200 && c2.json.scored === 1);
  st = (await state(code, "host", hostToken)).json;
  check("queda la década: se abre el robo de la banca", st.round.stage === "bench" && pointsOf(st, chal) === 1);
  const benchSteal1 = await api("/api/buzz", { code, token: tokenOf(bench[0]) });
  check("buzz de robo de la banca (por la década)", benchSteal1.status === 200 && benchSteal1.json.answererId === bench[0]);
  const c2b = await api("/api/confirm", { code, token: judgeToken, parts: { decade: true } });
  check("juez confirma la década robada por la banca (+1 banca)", c2b.status === 200 && c2b.json.scored === 1);
  st = (await state(code, "host", hostToken)).json;
  check("con las 3 partes repartidas la película se cierra (done) y revela respuestas CON década",
    st.round.stage === "done" && Boolean(st.round.answers) && st.round.answers.decade === movieJ1.decade && pointsOf(st, bench[0]) === 1);

  const close = await api("/api/closeSong", { code, token: hostToken });
  check("closeSong del anfitrión", close.status === 200 && close.json.closed === true);
  st = (await state(code, "host", hostToken)).json;
  check("avanza a película 2 (frase)", st.duel.songNumber === 2 && st.round.category === "frase");

  // Canción 2: nadie acierta nada en el duelo ni en el robo del rival; la
  // banca roba las DOS partes y se las queda (puntos, nunca la silla).
  await api("/api/buzz", { code, token: tokenOf(king) });
  const c3 = await api("/api/confirm", { code, token: judgeToken, parts: {} });
  check("juez confirma 0 del duelo: se abre el robo del rival", c3.status === 200 && c3.json.scored === 0);
  st = (await state(code, "host", hostToken)).json;
  check("tras el 0 del duelo, ventana de robo del rival", st.round.stage === "rival");
  await api("/api/buzz", { code, token: tokenOf(chal) });
  const c4 = await api("/api/confirm", { code, token: judgeToken, parts: {} });
  check("juez confirma 0 del rival: se abre el robo de la banca", c4.status === 200 && c4.json.scored === 0);
  st = (await state(code, "host", hostToken)).json;
  check("tras el 0 del rival, ventana de robo de la banca", st.round.stage === "bench");
  const benchSteal = await api("/api/buzz", { code, token: tokenOf(bench[0]) });
  check("buzz de robo de la banca", benchSteal.status === 200 && benchSteal.json.answererId === bench[0]);
  const c5 = await api("/api/confirm", { code, token: judgeToken, parts: { title: true, artist: true } });
  check("juez confirma las 2 partes robadas por la banca (+2 banca)", c5.status === 200 && c5.json.scored === 2);
  st = (await state(code, "host", hostToken)).json;
  check("queda la década: la banca puede seguir robando (stage bench; banca lleva 3 = 1 de la película 1 + 2 de esta)", st.round.stage === "bench" && pointsOf(st, bench[0]) === 3);
  const benchSteal2 = await api("/api/buzz", { code, token: tokenOf(bench[1]) });
  check("buzz del segundo de la banca (por la década)", benchSteal2.status === 200 && benchSteal2.json.answererId === bench[1]);
  const c5b = await api("/api/confirm", { code, token: judgeToken, parts: { decade: true } });
  st = (await state(code, "host", hostToken)).json;
  check("la banca se quedó los 3 puntos (2 + 1) y la película se cerró", c5b.status === 200 && c5b.json.scored === 1 && st.round.stage === "done" && pointsOf(st, bench[1]) === 1);
  const close2 = await api("/api/closeSong", { code, token: hostToken });
  st = (await state(code, "host", hostToken)).json;
  check("avanza a película 3 (foto)", close2.status === 200 && st.duel.songNumber === 3 && st.round.category === "foto");
}

// ---------- batalla al mejor de 5 (modo con juez) ----------
console.log("Batalla 3-de-5:");
async function newJudgeRoom(names) {
  const created = await api("/api/create", {});
  const { code, judgeCode, hostToken } = created.json;
  const players = [];
  for (const name of names) {
    const j = await api("/api/join", { code, name });
    players.push({ id: j.json.playerId, token: j.json.token, name });
  }
  const judge = await api("/api/judgeJoin", { code, judgeCode });
  return { code, hostToken, judgeToken: judge.json.judgeToken, tokenOf: (id) => players.find((p) => p.id === id).token };
}
// Una canción en modo juez: aprieta buzzerId, el juez le confirma parts y el anfitrión cierra.
async function playJudgeSong(room, buzzerId, parts) {
  await api("/api/buzz", { code: room.code, token: room.tokenOf(buzzerId) });
  await api("/api/confirm", { code: room.code, token: room.judgeToken, parts });
  await api("/api/closeSong", { code: room.code, token: room.hostToken });
}
{
  // Batalla 3-0 en tres canciones.
  const room = await newJudgeRoom(["Uno", "Dos", "Tres"]);
  await api("/api/start", { code: room.code, hostToken: room.hostToken });
  let st = (await state(room.code, "host", room.hostToken)).json;
  const K = st.kingId, C = st.challengerId, B = st.queue[0].id;
  await playJudgeSong(room, K, { title: true, artist: true, decade: true });
  st = (await state(room.code, "host", room.hostToken)).json;
  check("batalla: tras película 1 el marcador va 1-0 y es la película 2", st.duel.songsWon[K] === 1 && st.duel.songNumber === 2 && st.duel.kingName && st.duel.challengerName);
  await playJudgeSong(room, K, { title: true, artist: true, decade: true });
  await playJudgeSong(room, K, { title: true, artist: true, decade: true });
  st = (await state(room.code, "host", room.hostToken)).json;
  check("batalla 3-0: termina en 3 canciones, el rey se queda y entra el de la banca", st.kingId === K && st.challengerId === B && st.duel.songNumber === 1 && st.duel.songsWon[K] === 0);
  check("batalla 3-0: el perdedor quedó al final de la cola", st.queue.length === 1 && st.queue[0].id === C);
  check("batalla 3-0: los puntos globales se sumaron por parte (3 películas × 3 partes = 9)", pointsOf(st, K) === 9);
}
{
  // Batalla 3-2 en cinco canciones.
  const room = await newJudgeRoom(["Uno", "Dos", "Tres"]);
  await api("/api/start", { code: room.code, hostToken: room.hostToken });
  let st = (await state(room.code, "host", room.hostToken)).json;
  const K = st.kingId, C = st.challengerId, B = st.queue[0].id;
  await playJudgeSong(room, K, { title: true });
  await playJudgeSong(room, C, { title: true });
  await playJudgeSong(room, K, { title: true });
  await playJudgeSong(room, C, { title: true });
  st = (await state(room.code, "host", room.hostToken)).json;
  check("batalla 3-2: tras 4 canciones van 2-2 y se juega la 5ª", st.duel.songsWon[K] === 2 && st.duel.songsWon[C] === 2 && st.duel.songNumber === 5 && st.duel.tiebreak === false);
  await playJudgeSong(room, K, { title: true });
  st = (await state(room.code, "host", room.hostToken)).json;
  check("batalla 3-2: la 5ª canción decide, rey se queda y rota el retador", st.kingId === K && st.challengerId === B && st.duel.songNumber === 1);
  check("batalla 3-2: puntos globales por parte (rey 3, retador 2)", pointsOf(st, K) === 3 && pointsOf(st, C) === 2);
}
{
  // Empate tras 5 canciones (2-2 y una empatada) -> desempate.
  const room = await newJudgeRoom(["Uno", "Dos", "Tres"]);
  await api("/api/start", { code: room.code, hostToken: room.hostToken });
  let st = (await state(room.code, "host", room.hostToken)).json;
  const K = st.kingId, C = st.challengerId, B = st.queue[0].id;
  await playJudgeSong(room, K, { title: true });
  await playJudgeSong(room, C, { title: true });
  await playJudgeSong(room, K, { title: true });
  await playJudgeSong(room, C, { title: true });
  await playJudgeSong(room, K, {}); // canción empatada 0-0: no suma a nadie
  st = (await state(room.code, "host", room.hostToken)).json;
  check("desempate: la canción empatada no contó (2-2) y hay ⚡ DESEMPATE en la 6ª", st.duel.songsWon[K] === 2 && st.duel.songsWon[C] === 2 && st.duel.tiebreak === true && st.duel.songNumber === 6 && st.kingId === K && st.challengerId === C);
  await playJudgeSong(room, C, { title: true }); // el retador gana la extra y la batalla
  st = (await state(room.code, "host", room.hostToken)).json;
  check("desempate: quien gana la extra gana la batalla y se queda en la silla", st.kingId === C && st.challengerId === B && st.duel.songNumber === 1 && st.duel.tiebreak === false);
  check("desempate: el antiguo rey quedó en la cola", st.queue.length === 1 && st.queue[0].id === K);
}

// ---------- modo solo (individual): 2 minutos total, quiz por categoría ----------
// Mecánica vigente: la partida timed dura 120 s (las pruebas inyectan
// durationMs corto al arrancar; producción usa siempre 120000). Los retos
// rotan con exposición de 10 s. El quiz pregunta según la categoría:
// Escucha = título y artista (la década se quitó por completo, nota 1);
// Letra = solo título; Foto = solo artista. Al expirar el tiempo: sin quiz
// abierto la partida se corta; con quiz abierto, ese quiz se puede
// confirmar, cuenta, y cierra la partida. Ya NO hay meta de 20 puntos.
// Fallar todo con 0 puntos lleva a -1 SIN piso (nota 4). La finalización
// la garantiza el servidor aunque el cliente desaparezca (nota 5).
// Récords vigentes: racha más larga, más respuestas correctas en una
// partida (2 minutos) y más aciertos en un maratón (entrada separada).
console.log("Modo solo:");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntilPast(ts) {
  const d = ts - Date.now() + 300;
  if (d > 0) await sleep(d);
}
async function records() {
  const r = await fetch(BASE + "/api/records");
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
{
  const rec0 = await records();
  check("GET /api/records responde con los récords vigentes (racha, aciertos y maratón)", rec0.status === 200 && "bestStreak" in rec0.json && "mostCorrect" in rec0.json && "mostMarathon" in rec0.json);
}
async function newSoloRoom(name) {
  const created = await api("/api/create", {});
  const { code, hostToken } = created.json;
  await api("/api/setMode", { code, hostToken, mode: "solo" });
  const j = await api("/api/join", { code, name });
  return { code, hostToken, playerId: j.json.playerId, token: j.json.token };
}
// Con el catálogo grande, el asset servido no siempre identifica una única
// canción (las fotos son por artista y alguna letra se repite). Las opciones
// múltiples sí acotan: la canción real es la candidata compatible con TODAS
// las opciones servidas (que ahora pueden ser de una sola parte).
function identifyFromOptions(hostSt, options) {
  const r = hostSt.round;
  let candidates = MOVIES;
  if (r.category === "escucha") candidates = MOVIES.filter((m) => m.previewUrl === r.previewUrl);
  else if (r.category === "frase") candidates = MOVIES.filter((m) => m.quote === r.lyric);
  else if (r.category === "foto") candidates = MOVIES.filter((m) => m.photo === r.photo || m.photoScene === r.photo);
  else if (r.category === "datos" || r.category === "texto") candidates = MOVIES.filter((m) => m.title === r.askTitle);
  const fits = (m) =>
    (!options.title || options.title.includes(m.title)) &&
    (!options.artist || options.artist.includes(m.artist)) &&
    (!options.decade || options.decade.includes(m.decade)) &&
    (!options.director || options.director.includes(m.director)) &&
    (!options.trivia || options.trivia.includes(m.trivia.answer));
  return candidates.find(fits) || identifyMovie(hostSt);
}
// Valor correcto de una parte para una película (la trivia vive anidada).
const correctFor = (m, part) => (part === "trivia" ? m.trivia.answer : m[part]);
const ALL_PARTS = ["title", "artist", "decade", "director", "trivia"];async function soloAnswer(room, hostSt, wantCorrect) {
  // Aprieta el disco y responde la opción múltiple (todo bien o todo mal).
  // Solo se responden las partes que la categoría pregunta (las que traen opciones).
  const buzz = await api("/api/buzz", { code: room.code, token: room.token });
  if (buzz.status !== 200) throw new Error("buzz solo falló: " + JSON.stringify(buzz.json));
  const pv = (await state(room.code, "player", room.token)).json;
  // La identificación se hace contra el estado del anfitrión DE ESTA ronda
  // (mismo startedAt que la vista del jugador tras el buzz): el hostSt que
  // pasa el llamador puede ser de la ronda anterior si el servidor ya la
  // cerró solo (la expiración de los 10 s de la v6) y la identificación
  // cruzada calificaba contra la canción equivocada — un fallo de la
  // PRUEBA, no del juego (reproducido como intermitente en la corrida 2
  // de la v7: partida C con un intento de más). Tras el buzz la ronda
  // queda en «answer» y no expira en 30 s: la lectura fresca es estable.
  let host = hostSt;
  if (!host.round || !pv.round || host.round.startedAt !== pv.round.startedAt) {
    host = (await state(room.code, "host", room.hostToken)).json;
  }
  const movie = identifyFromOptions(host, pv.round.options);
  const choices = {};
  for (const part of ALL_PARTS) {
    if (!pv.round.options[part]) continue;
    const correct = correctFor(movie, part);
    choices[part] = wantCorrect ? correct : pv.round.options[part].find((o) => o !== correct);
  }
  return api("/api/confirm", { code: room.code, token: room.token, choices });
}
{
  // Partida A: flujo por categorías y cierre al expirar el minuto.
  const created = await api("/api/create", {});
  const { code, hostToken } = created.json;
  const mode = await api("/api/setMode", { code, hostToken, mode: "solo" });
  check("setMode solo", mode.status === 200 && mode.json.mode === "solo");
  const early = await api("/api/start", { code, hostToken });
  check("solo no arranca sin jugadores -> 400", early.status === 400);
  const j = await api("/api/join", { code, name: "SoloUno" });
  const room = { code, hostToken, playerId: j.json.playerId, token: j.json.token };
  const started = await api("/api/start", { code, hostToken, durationMs: 12000 });
  check("solo arranca con 1 solo jugador", started.status === 200 && started.json.started === true);
  let host = (await state(code, "host", hostToken)).json;
  check("la partida trae startedAt y la cuenta de los 2 minutos (durationMs/endsAt)", typeof host.startedAt === "number" && host.solo.durationMs === 12000 && host.solo.endsAt === host.startedAt + 12000 && host.solo.songNumber === 1);
  check("canción 1 es escucha y la ronda trae startedAt (los 10 s)", host.round.category === "escucha" && typeof host.round.startedAt === "number");
  let pv = (await state(code, "player", room.token)).json;
  check("en open el jugador aún no ve opciones", !pv.round.options);

  // Película 1 (escucha): el quiz pregunta título, protagonista Y década
  // (las 3 partes); todo correcto = +3.
  const movie1 = identifyMovie(host);
  const buzz = await api("/api/buzz", { code, token: room.token });
  check("buzz en modo solo", buzz.status === 200 && buzz.json.answererId === room.playerId);
  pv = (await state(code, "player", room.token)).json;
  const opts = pv.round.options;
  check("escucha trae opciones de título, protagonista Y década (las 3 partes)", Boolean(opts && opts.title && opts.artist && opts.decade));
  check("cada parte trae 4 opciones de texto, sin repetidas ni marcas de la correcta",
    ["title", "artist", "decade"].every((p) => Array.isArray(opts[p]) && opts[p].length === 4 && opts[p].every((o) => typeof o === "string") && new Set(opts[p]).size === 4));
  const correct1 = { title: movie1.title, artist: movie1.artist, decade: movie1.decade };
  check("la opción correcta está exactamente una vez por parte",
    ["title", "artist", "decade"].every((p) => opts[p].filter((o) => o === correct1[p]).length === 1));
  host = (await state(code, "host", hostToken)).json;
  check("la pantalla principal NO recibe las opciones", !host.round.options);
  const conf1 = await api("/api/confirm", { code, token: room.token, choices: correct1 });
  check("nota 3: confirmar todo correcto suma 3 y la ronda AVANZA en la misma operación", conf1.status === 200 && conf1.json.scored === 3);
  pv = (await state(code, "player", room.token)).json;
  check("el jugador lleva 3 puntos y ya va la película 2 (frase)", pv.me.points === 3 && pv.round.category === "frase");

  // Película 2 (frase): el quiz pregunta SOLO el título; fallarlo = 0 aciertos -> -1.
  host = (await state(code, "host", hostToken)).json;
  await api("/api/buzz", { code, token: room.token });
  pv = (await state(code, "player", room.token)).json;
  check("frase: el quiz trae SOLO la pregunta de título", Boolean(pv.round.options.title) && !pv.round.options.artist && !pv.round.options.decade && pv.round.options.title.length === 4);
  const conf2 = await soloAnswerFromState(room, pv, false);
  check("fallar la única pregunta: scored 0 y penalty", conf2.status === 200 && conf2.json.scored === 0 && conf2.json.penalty === true);
  pv = (await state(code, "player", room.token)).json;
  host = (await state(code, "host", hostToken)).json;
  check("penalización -1 aplicada (3 -> 2) con anuncio y avanza a foto", pv.me.points === 2 && host.announcement.includes("Pierde 1 punto") && host.round.category === "foto");

  // Película 3 (foto): nadie aprieta -> el anfitrión cierra la película muerta.
  const close = await api("/api/closeSong", { code, token: hostToken });
  host = (await state(code, "host", hostToken)).json;
  check("cerrar la película muerta avanza a la siguiente (rotación: datos)", close.status === 200 && host.solo.songNumber === 4 && host.round.category === "datos");

  // Película 4 (datos): una sola pregunta suelta, correcta (+1 -> 3 puntos,
  // 4 aciertos de 5 intentos en total).
  const conf4 = await soloAnswer(room, host, true);
  check("nota 3: la pregunta de datos correcta suma 1 (3 puntos) y avanza", conf4.status === 200 && conf4.json.scored === 1);
  host = (await state(code, "host", hostToken)).json;

  // Se acaba el tiempo con la canción 5 abierta (sin quiz): el cierre termina la partida.
  await waitUntilPast(host.solo.endsAt);
  const endClose = await api("/api/closeSong", { code, token: hostToken });
  check("al expirar el tiempo sin quiz abierto, cerrar termina la partida", endClose.status === 200 && endClose.json.finished === true);
  host = (await state(code, "host", hostToken)).json;
  pv = (await state(code, "player", room.token)).json;
  check("la partida quedó finished y el jugador también la ve terminada", host.phase === "finished" && pv.phase === "finished");
  const resA = (host.soloResult || []).find((x) => x.id === room.playerId);
  check("pantalla final: marcador del reto = 4 correctas de 5 intentadas y 3 puntos", Boolean(resA) && resA.correct === 4 && resA.attempted === 5 && resA.points === 3);
  check("la pantalla final trae los récords implantados (racha 3 y aciertos 4)",
    Array.isArray(host.newRecords) && host.newRecords.some((r) => r.type === "streak" && r.value === 3) && host.newRecords.some((r) => r.type === "game" && r.mostCorrect === 4));

  const rec = await records();
  check("récords: la mejor racha es 3 y es de SoloUno", rec.json.bestStreak && rec.json.bestStreak.value === 3 && rec.json.bestStreak.name === "SoloUno");
  check("récords: más aciertos en una partida = 4 de SoloUno", rec.json.mostCorrect && rec.json.mostCorrect.value === 4 && rec.json.mostCorrect.name === "SoloUno");
}
// Responde desde un estado de jugador ya obtenido (tras el buzz manual).
async function soloAnswerFromState(room, pv, wantCorrect) {
  const host = (await state(room.code, "host", room.hostToken)).json;
  const movie = identifyFromOptions(host, pv.round.options);
  const choices = {};
  for (const part of ALL_PARTS) {
    if (!pv.round.options[part]) continue;
    const correct = correctFor(movie, part);
    choices[part] = wantCorrect ? correct : pv.round.options[part].find((o) => o !== correct);
  }
  return api("/api/confirm", { code: room.code, token: room.token, choices });
}
{
  // Partida B: una racha chica NO sobrescribe los récords.
  const room = await newSoloRoom("SoloDos");
  await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 9000 });
  let host = (await state(room.code, "host", room.hostToken)).json;
  const movie = identifyMovie(host);
  await api("/api/buzz", { code: room.code, token: room.token });
  const pv = (await state(room.code, "player", room.token)).json;
  const choices = {
    title: movie.title, // solo 1 correcta: la racha llega a 1 y se rompe
    artist: pv.round.options.artist.find((o) => o !== movie.artist),
    decade: pv.round.options.decade.find((o) => o !== movie.decade),
  };
  const conf = await api("/api/confirm", { code: room.code, token: room.token, choices });
  check("partida B: 1 acierto suma 1 y no aplica penalización", conf.status === 200 && conf.json.scored === 1 && conf.json.penalty === false);
  host = (await state(room.code, "host", room.hostToken)).json;
  await waitUntilPast(host.solo.endsAt);
  await api("/api/closeSong", { code: room.code, token: room.hostToken });
  host = (await state(room.code, "host", room.hostToken)).json;
  check("partida B termina al expirar su tiempo", host.phase === "finished");
  const rec = await records();
  check("récords: la racha menor NO sobrescribe (sigue SoloUno con 3)", rec.json.bestStreak.value === 3 && rec.json.bestStreak.name === "SoloUno");
  check("récords: los aciertos menores NO sobrescriben (sigue SoloUno con 4)", rec.json.mostCorrect.value === 4 && rec.json.mostCorrect.name === "SoloUno");
}
{
  // Nota 4: -1 SIN PISO. En la primera pregunta, con 0 puntos, fallar todo
  // NO expulsa ni termina: los puntos quedan en -1 y la partida sigue; otro
  // fallo lleva a -2. La partida solo acaba cuando se acaba el tiempo.
  const room = await newSoloRoom("Negativo");
  await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 9000 });
  let host = (await state(room.code, "host", room.hostToken)).json;
  const f1 = await soloAnswer(room, host, false);
  check("nota 4: fallar todo en la primera pregunta aplica el -1 (scored 0, penalty)", f1.status === 200 && f1.json.scored === 0 && f1.json.penalty === true);
  let pv = (await state(room.code, "player", room.token)).json;
  host = (await state(room.code, "host", room.hostToken)).json;
  check("nota 4: los puntos quedan en -1 (sin piso) y la partida SIGUE en la canción 2",
    pv.me.points === -1 && host.phase === "playing" && host.solo.songNumber === 2 && host.round.category === "frase");
  const f2 = await soloAnswer(room, host, false);
  pv = (await state(room.code, "player", room.token)).json;
  host = (await state(room.code, "host", room.hostToken)).json;
  check("nota 4: otro fallo lleva a -2 y la partida sigue viva (canción 3)",
    f2.status === 200 && pv.me.points === -2 && host.phase === "playing" && host.solo.songNumber === 3);
  await waitUntilPast(host.solo.endsAt);
  await api("/api/closeSong", { code: room.code, token: room.hostToken });
  host = (await state(room.code, "host", room.hostToken)).json;
  const resN = (host.soloResult || []).find((x) => x.id === room.playerId);
  check("nota 4: la partida termina solo por tiempo, con -2 puntos y 0 aciertos",
    host.phase === "finished" && Boolean(resN) && resN.points === -2 && resN.correct === 0);
  const rec = await records();
  check("nota 4: una partida sin aciertos no toca los récords", rec.json.mostCorrect.value === 4 && rec.json.bestStreak.value === 3);
}
{
  // Nota 5 (obligatoria): el récord se graba SÍ O SÍ. Partida con 8
  // aciertos; el cliente DESAPARECE antes de que acabe el tiempo (no lee
  // la sala, no cierra nada); al cumplirse el tiempo, el SERVIDOR finaliza
  // la partida (alarma del DO) y el salón muestra el 8.
  const room = await newSoloRoom("OchoSinCliente");
  await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 15000 });
  let host = (await state(room.code, "host", room.hostToken)).json;
  const endsAt = host.solo.endsAt;
  // 8 aciertos: escucha(3) + frase(1) + foto(1) + datos(1) = 6, y la
  // segunda escucha con 2 de 3 (título y protagonista sí, década no) = 8.
  for (let i = 0; i < 4; i++) {
    const conf = await soloAnswer(room, host, true);
    if (conf.status !== 200 || conf.json.scored < 1) throw new Error("nota 5: una respuesta de la partida de 8 falló: " + JSON.stringify(conf.json));
    host = (await state(room.code, "host", room.hostToken)).json;
  }
  {
    await api("/api/buzz", { code: room.code, token: room.token });
    const pv5 = (await state(room.code, "player", room.token)).json;
    const host5 = (await state(room.code, "host", room.hostToken)).json;
    const movie5 = identifyFromOptions(host5, pv5.round.options);
    const conf5 = await api("/api/confirm", { code: room.code, token: room.token, choices: {
      title: movie5.title,
      artist: movie5.artist,
      decade: pv5.round.options.decade.find((o) => o !== movie5.decade),
    } });
    if (conf5.status !== 200 || conf5.json.scored !== 2) throw new Error("nota 5: la escucha parcial no sumó 2: " + JSON.stringify(conf5.json));
    host = (await state(room.code, "host", room.hostToken)).json;
  }
  const pv = (await state(room.code, "player", room.token)).json;
  check("nota 5: la partida llegó a 8 aciertos y sigue abierta", pv.me.points === 8 && host.phase === "playing");
  // El cliente desaparece: ninguna llamada más a ESTA sala. Solo se
  // consulta el salón global hasta que el servidor finalice por su cuenta.
  let rec = null;
  const deadline = endsAt + 20000;
  while (Date.now() < deadline) {
    rec = await records();
    if (rec.json.mostCorrect && rec.json.mostCorrect.value === 8 && rec.json.mostCorrect.name === "OchoSinCliente") break;
    await sleep(500);
  }
  check("nota 5: sin cliente, el servidor grabó el récord de 8 aciertos",
    Boolean(rec && rec.json.mostCorrect && rec.json.mostCorrect.value === 8 && rec.json.mostCorrect.name === "OchoSinCliente"));
  check("nota 5: y también la racha de 8 quedó en el salón",
    Boolean(rec && rec.json.bestStreak && rec.json.bestStreak.value === 8 && rec.json.bestStreak.name === "OchoSinCliente"));
  host = (await state(room.code, "host", room.hostToken)).json;
  check("nota 5: la sala quedó finalizada por el servidor", host.phase === "finished");
}
{
  // Partida C: ya NO hay meta de 20 — se puede pasar de 20 puntos y la partida
  // sigue hasta que expira el minuto; los récords se implantan con la nueva
  // definición (respuestas correctas en la partida de 2 minutos).
  const room = await newSoloRoom("SoloTres");
  await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 45000 });
  let host = (await state(room.code, "host", room.hostToken)).json;
  let pv = (await state(room.code, "player", room.token)).json;
  let guard = 0;
  while (pv.me.points < 20 && guard++ < 40) {
    await soloAnswer(room, host, true);
    host = (await state(room.code, "host", room.hostToken)).json;
    pv = (await state(room.code, "player", room.token)).json;
  }
  check("partida C: llegó a 20+ puntos y la partida SIGUE (ya no hay meta de 20)", pv.me.points >= 20 && host.phase === "playing");
  await waitUntilPast(host.solo.endsAt);
  await api("/api/closeSong", { code: room.code, token: room.hostToken });
  host = (await state(room.code, "host", room.hostToken)).json;
  const resC = (host.soloResult || []).find((x) => x.id === room.playerId);
  check("partida C termina al expirar el tiempo, con X de Y = todo correcto", host.phase === "finished" && Boolean(resC) && resC.correct >= 20 && resC.correct === resC.attempted && resC.points === resC.correct);
  const rec = await records();
  check("récords: la racha mayor SÍ sobrescribe (la de SoloTres)", rec.json.bestStreak.name === "SoloTres" && rec.json.bestStreak.value === resC.correct);
  check("récords: más aciertos en una partida ahora es de SoloTres", rec.json.mostCorrect.name === "SoloTres" && rec.json.mostCorrect.value === resC.correct);
}
{
  // Partida D: el tiempo expira con el quiz ABIERTO -> ese quiz se puede
  // confirmar, sus puntos cuentan y la partida se cierra con la confirmación.
  const room = await newSoloRoom("SoloCuatro");
  await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 5000 });
  let host = (await state(room.code, "host", room.hostToken)).json;
  const movie = identifyMovie(host);
  await api("/api/buzz", { code: room.code, token: room.token }); // el quiz queda abierto
  await waitUntilPast(host.solo.endsAt); // el tiempo expira con el quiz abierto
  host = (await state(room.code, "host", room.hostToken)).json;
  check("con quiz abierto al expirar, la partida NO se corta (sigue playing, stage answer)", host.phase === "playing" && host.round.stage === "answer");
  const correct = { title: movie.title, artist: movie.artist, decade: movie.decade };
  const conf = await api("/api/confirm", { code: room.code, token: room.token, choices: correct });
  check("nota 3: confirmar el quiz abierto tras expirar cuenta (+3), cierra la partida y el avance fue en la misma operación", conf.status === 200 && conf.json.scored === 3 && conf.json.finished === true);
  host = (await state(room.code, "host", room.hostToken)).json;
  const resD = (host.soloResult || []).find((x) => x.id === room.playerId);
  check("partida D finished con su marcador (3 de 3, 3 puntos)", host.phase === "finished" && Boolean(resD) && resD.correct === 3 && resD.attempted === 3 && resD.points === 3);
  const lateBuzz = await api("/api/buzz", { code: room.code, token: room.token });
  check("tras terminar, ya no se puede tocar el disco -> 400", lateBuzz.status === 400);
}
{
  // Quiz Maratón (nota 8 + su corrección): quiz PURO, sin disco ni buzz.
  // La pregunta llega con sus opciones de inmediato; una sola respuesta por
  // pregunta; error y timeout cuestan una vida; el salto técnico no; a la
  // tercera vida se acaba y el servidor registra SU récord (separado).
  const room = await newSoloRoom("Maratonista");
  const started = await api("/api/start", { code: room.code, hostToken: room.hostToken, variant: "marathon" });
  check("maratón: arranca con la variante marathon", started.status === 200 && started.json.started === true);
  let host = (await state(room.code, "host", room.hostToken)).json;
  check("maratón: el estado trae variant marathon, 3 vidas, pregunta 1 y SIN reloj (solo null)",
    host.variant === "marathon" && host.marathon && host.marathon.lives === 3 && host.marathon.questionNumber === 1 && host.solo === null);
  let pv = (await state(room.code, "player", room.token)).json;
  check("maratón: la primera pregunta trae sus opciones DE INMEDIATO, sin tocar ninguna claqueta, con su familia",
    Boolean(pv.round.options) && ALL_PARTS.includes(pv.round.ask) && typeof pv.round.family === "string" && pv.round.options[pv.round.ask].length === 4 && pv.round.stage === "open");
  const buzzM = await api("/api/buzz", { code: room.code, token: room.token });
  check("maratón: tocar el disco no existe aquí -> 400", buzzM.status === 400);

  // Responder bien: +1 acierto, pregunta 2, vidas intactas.
  const movieQ1 = identifyFromOptions(host, pv.round.options);
  const askQ1 = pv.round.ask;
  const good = await api("/api/answer", { code: room.code, token: room.token, choice: correctFor(movieQ1, askQ1), startedAt: host.round.startedAt });
  check("maratón: responder bien suma el acierto y avanza a la pregunta 2 al instante", good.status === 200 && good.json.correct === true && good.json.lives === 3);
  host = (await state(room.code, "host", room.hostToken)).json;
  pv = (await state(room.code, "player", room.token)).json;
  check("maratón: 1 acierto, pregunta 2, 3 vidas", pv.me.points === 1 && host.marathon.questionNumber === 2 && host.marathon.lives === 3);

  // Responder mal: -1 vida.
  const movieQ2 = identifyFromOptions(host, pv.round.options);
  const wrongChoice = pv.round.options[pv.round.ask].find((o) => o !== correctFor(movieQ2, pv.round.ask));
  const bad = await api("/api/answer", { code: room.code, token: room.token, choice: wrongChoice, startedAt: host.round.startedAt });
  check("maratón: fallar cuesta una vida (3 -> 2) y avanza", bad.status === 200 && bad.json.correct === false && bad.json.lives === 2);
  host = (await state(room.code, "host", room.hostToken)).json;
  check("maratón: pregunta 3 con 2 vidas", host.marathon.questionNumber === 3 && host.marathon.lives === 2);

  // Timeout (10 s sin responder): -1 vida. Y un reporte viejo se ignora.
  const stale = await api("/api/answer", { code: room.code, token: room.token, timeout: true, startedAt: 1 });
  check("maratón: un timeout de una pregunta vieja se ignora (no cuesta vida)", stale.status === 200 && stale.json.ignored === true);
  host = (await state(room.code, "host", room.hostToken)).json;
  check("maratón: tras el reporte viejo, todo sigue igual", host.marathon.lives === 2 && host.marathon.questionNumber === 3);
  const tOut = await api("/api/answer", { code: room.code, token: room.token, timeout: true, startedAt: host.round.startedAt });
  check("maratón: el timeout de la pregunta viva cuesta una vida (2 -> 1)", tOut.status === 200 && tOut.json.timeout === true && tOut.json.lives === 1);
  host = (await state(room.code, "host", room.hostToken)).json;
  check("maratón: pregunta 4 con 1 vida", host.marathon.questionNumber === 4 && host.marathon.lives === 1);

  // Salto técnico de audio: NO cuesta vida ni avanza vidas; sí avanza la pregunta.
  const skip = await api("/api/answer", { code: room.code, token: room.token, techSkip: true, startedAt: host.round.startedAt });
  host = (await state(room.code, "host", room.hostToken)).json;
  check("maratón: el salto técnico no cuesta vida (sigue 1) y pasa a la pregunta 5",
    skip.status === 200 && skip.json.skipped === true && host.marathon.lives === 1 && host.marathon.questionNumber === 5);

  // Tercer error: se acaba el maratón y el servidor registra su récord.
  pv = (await state(room.code, "player", room.token)).json;
  const movieQ5 = identifyFromOptions(host, pv.round.options);
  const wrong5 = pv.round.options[pv.round.ask].find((o) => o !== correctFor(movieQ5, pv.round.ask));
  const last = await api("/api/answer", { code: room.code, token: room.token, choice: wrong5, startedAt: host.round.startedAt });
  check("maratón: la tercera vida perdida termina el maratón", last.status === 200 && last.json.finished === true && last.json.lives === 0);
  host = (await state(room.code, "host", room.hostToken)).json;
  const resM = (host.soloResult || []).find((x) => x.id === room.playerId);
  check("maratón: la partida quedó finished con su total de aciertos (1)", host.phase === "finished" && Boolean(resM) && resM.correct === 1);
  check("maratón: la pantalla final trae su récord implantado (marathonGame = 1)",
    Array.isArray(host.newRecords) && host.newRecords.some((r) => r.type === "marathonGame" && r.mostMarathon === 1));
  const recM = await records();
  check("récords: «más aciertos en un maratón» = 1 de Maratonista (entrada separada del timed)",
    recM.json.mostMarathon && recM.json.mostMarathon.value === 1 && recM.json.mostMarathon.name === "Maratonista" && recM.json.mostCorrect.name !== "Maratonista");

  // Volver a intentarlo: otro maratón, 3 vidas, desde la misma sala.
  const againM = await api("/api/playAgain", { code: room.code, hostToken: room.hostToken });
  host = (await state(room.code, "host", room.hostToken)).json;
  check("maratón: playAgain arranca OTRO maratón (3 vidas, pregunta 1)",
    againM.status === 200 && host.phase === "playing" && host.variant === "marathon" && host.marathon.lives === 3 && host.marathon.questionNumber === 1);

  // El timed NO se contamina con la lógica del maratón.
  const tRoom = await newSoloRoom("Cronometrado");
  await api("/api/start", { code: tRoom.code, hostToken: tRoom.hostToken, durationMs: 9000 });
  const tHost = (await state(tRoom.code, "host", tRoom.hostToken)).json;
  check("timed sin contaminación: variant timed, marathon null y reloj presente",
    tHost.variant === "timed" && tHost.marathon === null && Boolean(tHost.solo) && tHost.solo.durationMs === 9000);
  const ansT = await api("/api/answer", { code: tRoom.code, token: tRoom.token, choice: "lo que sea" });
  check("timed sin contaminación: la acción answer no aplica en el timed -> 400", ansT.status === 400);
}
{
  // Nota 9 (HTTP): dos partidas seguidas del mismo jugador no comparten
  // canciones — la segunda siembra los ids de la primera como exclusión.
  const g1 = await newSoloRoom("RepiteUno");
  await api("/api/start", { code: g1.code, hostToken: g1.hostToken });
  let host = (await state(g1.code, "host", g1.hostToken)).json;
  const ids1 = [];
  for (let i = 0; i < 3; i++) {
    ids1.push(identifyMovie(host).id);
    await api("/api/closeSong", { code: g1.code, token: g1.hostToken });
    host = (await state(g1.code, "host", g1.hostToken)).json;
  }
  const g2 = await newSoloRoom("RepiteDos");
  await api("/api/start", { code: g2.code, hostToken: g2.hostToken, excludeIds: ids1 });
  host = (await state(g2.code, "host", g2.hostToken)).json;
  const ids2 = [];
  for (let i = 0; i < 3; i++) {
    ids2.push(identifyMovie(host).id);
    await api("/api/closeSong", { code: g2.code, token: g2.hostToken });
    host = (await state(g2.code, "host", g2.hostToken)).json;
  }
  check("nota 9: la partida nueva NO sirve ninguna canción de la inmediata anterior",
    ids2.every((id) => !ids1.includes(id)), `antes=${ids1} ahora=${ids2}`);
}

// ---------- volver a intentarlo (playAgain, pantalla final) ----------
// ---------- v20261217-6: la muerte de la ronda vive en el servidor ----------
// Luis (2026-12-17, salas HQSM y TCBQ): «desaparece el botón y deja de
// haber juego». Una de las dos patas: la ronda solo moría si el cliente
// anfitrión llamaba closeSong o el jugador confirmaba; con su cliente
// roto/viejo la ronda quedaba viva para siempre. Ahora el servidor la
// cierra AL LEER el estado (expireSoloOpenRoundIfNeeded /
// expireSoloAnswerIfNeeded, enganchadas en el DO): cualquier cliente, por
// roto que esté, recibe la ronda siguiente en su siguiente poll.
console.log("Servidor: la ronda muere sin cliente (v6):");
{
  // En proceso: las dos expiraciones con el reloj movido a mano.
  const room = newRoom("AAAA", "JUDG", "hosttok");
  actions.setMode(room, { hostToken: "hosttok", mode: "solo" });
  const j = actions.hostJoin(room, { hostToken: "hosttok", name: "SinCliente" });
  actions.start(room, { hostToken: "hosttok", durationMs: 120000 });
  check("v6 servidor: la partida arranca con la ronda abierta", room.phase === "playing" && room.round.stage === "open" && room.solo.songIndex === 0);
  room.round.startedAt = Date.now() - 5000;
  check("v6 servidor: a los 5 s la ronda open NO expira todavía", expireSoloOpenRoundIfNeeded(room) === false && room.solo.songIndex === 0);
  room.round.startedAt = Date.now() - 11000;
  check("v6 servidor: a los 11 s sin buzz la ronda open muere sola y entra la siguiente",
    expireSoloOpenRoundIfNeeded(room) === true && room.solo.songIndex === 1 && room.round.stage === "open" && Date.now() - room.round.startedAt < 10000);
  actions.buzz(room, { token: j.token });
  check("v6 servidor: el buzz abre el quiz (con answeredAt)", room.round.stage === "answer" && typeof room.round.answeredAt === "number");
  const ptsBefore = room.players[0].points;
  check("v6 servidor: el quiz recién abierto NO se toca", expireSoloAnswerIfNeeded(room) === false && room.round.stage === "answer");
  room.round.answeredAt = Date.now() - 31000;
  check("v6 servidor: el quiz abandonado 30 s se califica todo mal (−1, anuncio) y la partida sigue",
    expireSoloAnswerIfNeeded(room) === true && room.players[0].points === ptsBefore - 1 && room.round.stage === "open" && room.announcement.includes("Pierde 1 punto"));
  check("v6 servidor: las expiraciones no se disparan dos veces sobre la ronda nueva",
    expireSoloAnswerIfNeeded(room) === false && expireSoloOpenRoundIfNeeded(room) === false);
}
{
  // Por HTTP, contra el DO real: un cliente que NUNCA llama closeSong ni
  // buzz — solo LEE el estado. Las rondas deben morir y la partida debe
  // terminar, todo del lado del servidor.
  const room = await newSoloRoom("Fantasma");
  const started = await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 12000 });
  check("v6 sin-cliente: la partida arranca", started.status === 200 && started.json.started === true);
  let host = (await state(room.code, "host", room.hostToken)).json;
  check("v6 sin-cliente: ronda 1 abierta", host.solo.songNumber === 1 && host.round.stage === "open");
  await waitUntilPast(host.round.startedAt + 10000);
  host = (await state(room.code, "host", room.hostToken)).json;
  check("v6 sin-cliente: sin buzz ni closeSong, la ronda muerta avanzó SOLA al leer el estado",
    host.phase === "playing" && host.solo.songNumber === 2 && host.round.stage === "open");
  await waitUntilPast(host.solo.endsAt);
  host = (await state(room.code, "host", room.hostToken)).json;
  check("v6 sin-cliente: la partida terminó sola por servidor", host.phase === "finished");
}

console.log("Volver a intentarlo:");
{
  // Solo: la partida termina y playAgain la reinicia al momento, sin lobby.
  const room = await newSoloRoom("OtraVez");
  await api("/api/start", { code: room.code, hostToken: room.hostToken, durationMs: 6000 });
  let host = (await state(room.code, "host", room.hostToken)).json;
  const conf = await soloAnswer(room, host, true);
  check("playAgain solo: la partida de prueba sumó puntos", conf.status === 200 && conf.json.scored >= 1);
  const mid = await api("/api/playAgain", { code: room.code, hostToken: room.hostToken });
  check("playAgain a media partida -> 400", mid.status === 400);
  host = (await state(room.code, "host", room.hostToken)).json;
  await waitUntilPast(host.solo.endsAt);
  await api("/api/closeSong", { code: room.code, token: room.hostToken });
  host = (await state(room.code, "host", room.hostToken)).json;
  check("playAgain solo: la partida terminó", host.phase === "finished");
  const notHost = await api("/api/playAgain", { code: room.code, hostToken: room.token });
  check("playAgain con token de jugador (no anfitrión) -> 400", notHost.status === 400);
  const again = await api("/api/playAgain", { code: room.code, hostToken: room.hostToken });
  check("playAgain del anfitrión reinicia la partida solo al instante", again.status === 200 && again.json.restarted === true && again.json.phase === "playing");
  host = (await state(room.code, "host", room.hostToken)).json;
  const pv = (await state(room.code, "player", room.token)).json;
  check("playAgain solo: partida nueva activa, canción 1, misma duración y reloj corriendo",
    host.phase === "playing" && host.solo.songNumber === 1 && host.solo.durationMs === 6000 && host.solo.endsAt > Date.now());
  check("playAgain solo: marcador en cero y el mismo jugador sigue dentro", pv.me.points === 0 && pv.me.name === "OtraVez" && pv.playerCount === 1);
  check("playAgain solo: la pantalla final anterior se limpió (sin soloResult ni ganador)", host.soloResult === null && host.winner === null);
}
{
  // Duelo sin juez: se juega hasta los 20 puntos y playAgain vuelve al lobby.
  const created = await api("/api/create", {});
  const { code, hostToken } = created.json;
  await api("/api/setMode", { code, hostToken, mode: "nojudge" });
  const a = await api("/api/hostJoin", { code, hostToken, name: "DuelA" });
  const b = await api("/api/join", { code, name: "DuelB" });
  const tokens = { [a.json.playerId]: a.json.token, [b.json.playerId]: b.json.token };
  const inLobby = await api("/api/playAgain", { code, hostToken });
  check("playAgain en lobby (nada que reiniciar) -> 400", inLobby.status === 400);
  await api("/api/start", { code, hostToken });
  let st = (await state(code, "host", hostToken)).json;
  let guard = 0;
  while (st.phase === "playing" && guard++ < 30) {
    // El rey en turno acierta las 2 partes de cada canción: a las 10 llega a 20.
    const buzzer = st.kingId;
    await api("/api/buzz", { code, token: tokens[buzzer] });
    await api("/api/confirm", { code, token: tokens[st.challengerId], parts: { title: true, artist: true } });
    st = (await state(code, "host", hostToken)).json;
    // Pausa v7: la ronda resuelta espera el «Continuar» de quien ganó el buzz.
    if (st.phase === "playing") await api("/api/continueRound", { code, token: tokens[buzzer] });
    st = (await state(code, "host", hostToken)).json;
  }
  check("playAgain duelo: la partida terminó al llegar a 20", st.phase === "finished" && Boolean(st.winner));
  const notHost = await api("/api/playAgain", { code, hostToken: tokens[a.json.playerId] });
  check("playAgain de duelo con token de jugador -> 400", notHost.status === 400);
  const again = await api("/api/playAgain", { code, hostToken });
  check("playAgain del anfitrión devuelve la sala al lobby", again.status === 200 && again.json.restarted === true && again.json.phase === "lobby");
  st = (await state(code, "host", hostToken)).json;
  check("playAgain duelo: lobby con los mismos jugadores, puntos en cero y sin ganador",
    st.phase === "lobby" && st.playerCount === 2 && st.standings.every((p) => p.points === 0) && !st.winner && st.mode === "nojudge" && st.duel === null);
  const restarted = await api("/api/start", { code, hostToken });
  st = (await state(code, "host", hostToken)).json;
  check("playAgain duelo: se puede volver a jugar (start con sorteo nuevo)", restarted.status === 200 && st.phase === "playing" && Boolean(st.kingId && st.challengerId));
}

// ---------- nivel único (ya no hay dificultad) ----------
// Luis lo dejó en UN solo nivel, el difícil: pool = catálogo completo y
// Frase/Foto/Datos sirven siempre el material del catálogo verificado.
console.log("Nivel único:");
{
  const created = await api("/api/create", {});
  const st0 = (await state(created.json.code, "host", created.json.hostToken)).json;
  check("el estado ya no trae dificultad", !("difficulty" in st0));
  const gone = await api("/api/setDifficulty", { code: created.json.code, hostToken: created.json.hostToken, difficulty: "alta" });
  check("la acción setDifficulty ya no existe -> 404", gone.status === 404);
}
{
  // Por HTTP: las rondas sirven material del catálogo — la frase palabra
  // por palabra, la foto (del actor o la segunda imagen, con su variante
  // y, si es póster, su sceneType para taparle el título) y los datos con
  // su título/pregunta.
  const room = await newSoloRoom("NivelUno");
  await api("/api/start", { code: room.code, hostToken: room.hostToken });
  let host = (await state(room.code, "host", room.hostToken)).json;
  const quoteSet = new Set(MOVIES.map((m) => m.quote));
  const photoSet = new Set(MOVIES.flatMap((m) => [m.photo, m.photoScene]));
  const titleSet = new Set(MOVIES.map((m) => m.title));
  let sawFrase = false, sawFoto = false, sawDatos = false;
  for (let i = 0; i < 8; i++) {
    const r = host.round;
    if (r.category === "frase") { check(`nivel único: la frase servida es una frase del catálogo (película ${i + 1})`, quoteSet.has(r.lyric)); sawFrase = true; }
    if (r.category === "foto") {
      check(`nivel único: la foto servida es del catálogo y trae su variante (película ${i + 1})`,
        photoSet.has(r.photo) && (r.fotoVariant === "actor" || r.fotoVariant === "scene") &&
        (r.fotoVariant === "actor" ? r.sceneType === null : r.sceneType === "poster" || r.sceneType === "escena"));
      sawFoto = true;
    }
    if (r.category === "datos") { check(`nivel único: datos trae su película (askTitle del catálogo) (película ${i + 1})`, titleSet.has(r.askTitle)); sawDatos = true; }
    if (r.category === "escucha") check(`nivel único: la película de escucha existe en el catálogo completo (película ${i + 1})`, Boolean(identifyMovie(host)));
    await api("/api/closeSong", { code: room.code, token: room.hostToken });
    host = (await state(room.code, "host", room.hostToken)).json;
  }
  check("nivel único: se vieron rondas de frase, foto y datos", sawFrase && sawFoto && sawDatos);
}
{
  // En memoria (identificación exacta por movieId): la foto servida es
  // EXACTAMENTE la que toca según la variante sorteada, y en datos la
  // pregunta de trivia es la curada de ESA película.
  let fotoActorOk = false, fotoSceneOk = false, datosOk = false;
  for (let rounds = 0; rounds < 400 && !(fotoActorOk && fotoSceneOk && datosOk); rounds++) {
    const { room } = soloRoomMem();
    for (let k = 0; k < 4 && !(fotoActorOk && fotoSceneOk && datosOk); k++) {
      const movie = MOVIES.find((m) => m.id === room.round.songId);
      const stH = publicState(room, "host", null);
      if (room.round.category === "foto" && room.round.fotoVariant === "actor") {
        check("nivel único: foto variante actor sirve LA foto del protagonista de esa película", stH.round.photo === movie.photo && stH.round.sceneType === null);
        fotoActorOk = true;
      }
      if (room.round.category === "foto" && room.round.fotoVariant === "scene") {
        check("nivel único: foto variante escena/póster sirve la segunda imagen con su sceneType", stH.round.photo === movie.photoScene && stH.round.sceneType === movie.sceneType);
        fotoSceneOk = true;
      }
      if (room.round.category === "datos") {
        check("nivel único: datos sortea protagonista/director/trivia y la trivia es la curada de la película",
          ["artist", "director", "trivia"].includes(room.round.datosPart) &&
          (room.round.datosPart !== "trivia" || stH.round.question === movie.trivia.q));
        datosOk = true;
      }
      actions.closeSong(room, { token: "hosttok" });
    }
  }
  check("nivel único: se verificaron las dos variantes de foto y la ronda de datos", fotoActorOk && fotoSceneOk && datosOk);
}

// ---------- catálogo: datos, no-repetición y distractores ----------
// Estas comprobaciones corren en memoria contra game.js directamente (la misma
// lógica que usa el Durable Object), para poder simular partidas de cientos de
// películas sin cientos de llamadas HTTP.
console.log("Catálogo:");
{
  check("el catálogo cargado tiene exactamente 118 películas", MOVIES.length === 118, `(${MOVIES.length})`);
  check("los títulos son únicos", new Set(MOVIES.map((m) => m.title)).size === MOVIES.length);
  check(
    "toda película trae preview/quote/photo/photoScene/director/trivia completos",
    MOVIES.every((m) => m.previewUrl && m.quote && m.photo && m.photoScene && m.director && m.trivia && m.trivia.q && m.trivia.answer && m.trivia.distractors.length === 3)
  );
  check("hay 102 pósters y 16 escenas como segunda imagen",
    MOVIES.filter((m) => m.sceneType === "poster").length === 102 && MOVIES.filter((m) => m.sceneType === "escena").length === 16);
}
function soloRoomMem() {
  const room = newRoom("TEST", "JUDG", "hosttok");
  const joined = actions.join(room, { name: "Memo" });
  actions.setMode(room, { hostToken: "hosttok", mode: "solo" });
  actions.start(room, { hostToken: "hosttok" });
  return { room, playerToken: joined.token };
}
{
  // Partida larga: sin repeticiones mientras el catálogo alcance.
  const { room } = soloRoomMem();
  const ids = new Set();
  for (let i = 0; i < 60; i++) {
    ids.add(room.round.songId);
    actions.closeSong(room, { token: "hosttok" });
  }
  check("partida larga: 60 películas sin repeticiones", ids.size === 60);
}
{
  // Agotamiento: se sirve todo el catálogo (118) una sola vez y, al
  // acabarse, se recicla sin romperse.
  const { room } = soloRoomMem();
  const ids = new Set();
  for (let i = 0; i < MOVIES.length; i++) {
    ids.add(room.round.songId);
    actions.closeSong(room, { token: "hosttok" });
  }
  check("agotamiento: se sirvió todo el catálogo una sola vez", ids.size === MOVIES.length);
  check("agotamiento: agotado todo el pool, se recicla y sigue habiendo ronda", Boolean(room.round && MOVIES.some((m) => m.id === room.round.songId)));
}
{
  // Distractores que HACEN DUDAR y quizzes por categoría (las 9 familias):
  // título = películas del mismo director o de la misma década; protagonista
  // = protagonistas de la misma década o del mismo director; década = las
  // demás décadas del catálogo; director = directores de la misma década o
  // del mismo protagonista; trivia = SOLO sus distractores curados.
  const titlesOf = (list) => new Set(list.map((m) => m.title));
  const artistsOf = (list) => new Set(list.map((m) => m.artist));
  const directorsOf = (list) => new Set(list.map((m) => m.director));
  const titleOk = (m, d) => titlesOf(MOVIES.filter((x) => x.director === m.director || x.decade === m.decade)).has(d);
  const artistOk = (m, d) => artistsOf(MOVIES.filter((x) => x.decade === m.decade || x.director === m.director)).has(d);
  const directorOk = (m, d) => directorsOf(MOVIES.filter((x) => x.decade === m.decade || x.artist === m.artist)).has(d);
  const decadeSet = new Set(MOVIES.map((m) => m.decade));
  let escuchaOk = false, fraseOk = false, fotoActorOk = false, fotoSceneOk = false, datosOk = false;
  for (let attempt = 0; attempt < 200 && !(escuchaOk && fraseOk && fotoActorOk && fotoSceneOk && datosOk); attempt++) {
    const { room, playerToken } = soloRoomMem();
    // Ronda 1 = escucha: quiz de 3 partes, con década incluida.
    const m1 = MOVIES.find((m) => m.id === room.round.songId);
    actions.buzz(room, { token: playerToken });
    const opts = room.round.options;
    if (!escuchaOk) {
      check("PARTS es exactamente [title, artist, decade] (el duelo es a 3 partes)",
        JSON.stringify(PARTS) === JSON.stringify(["title", "artist", "decade"]));
      check("escucha: el quiz trae título, protagonista Y década, 4 opciones cada uno",
        ["title", "artist", "decade"].every((pt) => Array.isArray(opts[pt]) && opts[pt].length === 4 && new Set(opts[pt]).size === 4));
      const dt = opts.title.filter((t) => t !== m1.title);
      check("distractores de título: los 3 son películas del mismo director o de la misma década", dt.length === 3 && dt.every((d) => titleOk(m1, d)));
      const da = opts.artist.filter((a) => a !== m1.artist);
      check("distractores de protagonista: los 3 son de la misma década o del mismo director", da.length === 3 && da.every((d) => artistOk(m1, d)));
      const dd = opts.decade.filter((d) => d !== m1.decade);
      check("distractores de década: los 3 son otras décadas del catálogo", dd.length === 3 && dd.every((d) => decadeSet.has(d)));
      escuchaOk = true;
    }
    actions.confirm(room, { token: playerToken, choices: {} }); // cierra escucha (todo mal)
    // Ronda 2 = frase: solo título.
    if (room.round.category === "frase") {
      actions.buzz(room, { token: playerToken });
      const fo = room.round.options;
      if (!fraseOk) {
        check("frase: el quiz trae SOLO la pregunta de título", Boolean(fo.title) && !fo.artist && !fo.decade && fo.title.length === 4);
        fraseOk = true;
      }
      actions.confirm(room, { token: playerToken, choices: {} });
    } else {
      actions.closeSong(room, { token: "hosttok" });
    }
    // Ronda 3 = foto: una sola pregunta según la variante.
    if (room.round.category === "foto") {
      const variant = room.round.fotoVariant;
      actions.buzz(room, { token: playerToken });
      const fo = room.round.options;
      const only = Object.keys(fo);
      if (variant === "actor" && !fotoActorOk) {
        check("foto actor: el quiz trae SOLO la pregunta de protagonista", only.length === 1 && Boolean(fo.artist) && fo.artist.length === 4);
        fotoActorOk = true;
      }
      if (variant === "scene" && !fotoSceneOk) {
        check("foto póster/escena: el quiz trae SOLO la pregunta de título", only.length === 1 && Boolean(fo.title) && fo.title.length === 4);
        fotoSceneOk = true;
      }
      actions.confirm(room, { token: playerToken, choices: {} });
    } else {
      actions.closeSong(room, { token: "hosttok" });
    }
    // Ronda 4 = datos: una sola pregunta suelta (protagonista, director o trivia).
    if (room.round.category === "datos") {
      const m4 = MOVIES.find((m) => m.id === room.round.songId);
      actions.buzz(room, { token: playerToken });
      const qo = room.round.options;
      const parts = Object.keys(qo);
      if (!datosOk && parts.length === 1) {
        const part = parts[0];
        check("datos: el quiz trae UNA sola pregunta (protagonista, director o trivia)",
          ["artist", "director", "trivia"].includes(part) && qo[part].length === 4);
        if (part === "trivia") {
          check("datos trivia: las opciones son la respuesta y sus 3 distractores curados, ni uno más",
            JSON.stringify([...qo.trivia].sort()) === JSON.stringify([m4.trivia.answer, ...m4.trivia.distractors].sort()));
        }
        if (part === "director") {
          const dd = qo.director.filter((d) => d !== m4.director);
          check("distractores de director: los 3 son de la misma década o del mismo protagonista", dd.length === 3 && dd.every((d) => directorOk(m4, d)));
        }
        datosOk = true;
      }
    }
  }
  check("se pudieron verificar los distractores y los quizzes de las familias del timed", escuchaOk && fraseOk && fotoActorOk && fotoSceneOk && datosOk);
}
{
  // Salto técnico (el audio no cargó / no sonó): NO castiga — ni puntos ni racha.
  const { room, playerToken } = soloRoomMem();
  actions.buzz(room, { token: playerToken });
  const movie1 = MOVIES.find((m) => m.id === room.round.songId);
  actions.confirm(room, { token: playerToken, choices: { title: movie1.title, artist: movie1.artist, decade: movie1.decade } });
  check("techSkip: tras acertar todo, 3 puntos y la racha sigue viva (sin eventos)", room.players[0].points === 3 && room.outbox.length === 0);
  const skipped = actions.closeSong(room, { token: "hosttok", techSkip: true });
  check("techSkip: el salto cierra la película y avanza a la siguiente", skipped.closed === true && room.solo.songIndex === 2 && room.round.category === "foto");
  check("techSkip: ni puntos ni racha se tocaron (sin eventos de racha)", room.players[0].points === 3 && room.outbox.length === 0);
  // La ronda de foto pregunta una sola parte según su variante: fallarla
  // rompe la racha que el salto técnico había conservado (3) y aplica el -1.
  actions.buzz(room, { token: playerToken });
  const movie3 = MOVIES.find((m) => m.id === room.round.songId);
  const fotoPart = room.round.fotoVariant === "scene" ? "title" : "artist";
  const wrongFoto = room.round.options[fotoPart].find((o) => o !== correctFor(movie3, fotoPart));
  const conf = actions.confirm(room, { token: playerToken, choices: { [fotoPart]: wrongFoto } });
  check("techSkip: fallar después del salto sí castiga (-1: 3 -> 2)", conf.scored === 0 && conf.penalty === true && room.players[0].points === 2);
  check("techSkip: la racha conservada (3) se ofreció como candidata al romperse", room.outbox.some((e) => e.type === "streak" && e.value === 3));
  // Control: el cierre normal de película muerta SÍ rompe la racha al momento.
  const m2 = soloRoomMem();
  actions.buzz(m2.room, { token: m2.playerToken });
  const s1 = MOVIES.find((m) => m.id === m2.room.round.songId);
  actions.confirm(m2.room, { token: m2.playerToken, choices: { title: s1.title, artist: s1.artist, decade: s1.decade } });
  actions.closeSong(m2.room, { token: "hosttok" });
  check("control: la película muerta SÍ rompe la racha al cerrar (candidata 3 inmediata)", m2.room.outbox.some((e) => e.type === "streak" && e.value === 3));
}
{
  // Nota 5 en memoria: finalizeSoloIfTimeUp cierra la partida expirada SIN
  // que el cliente llame nada y deja los eventos de récord en el outbox;
  // con un quiz abierto NO cierra (ese quiz aún puede confirmarse), salvo
  // con force (la gracia de la alarma ya venció).
  const { room, playerToken } = soloRoomMem();
  actions.buzz(room, { token: playerToken });
  const s1 = MOVIES.find((m) => m.id === room.round.songId);
  actions.confirm(room, { token: playerToken, choices: { title: s1.title, artist: s1.artist, decade: s1.decade } });
  room.startedAt = Date.now() - 999999; // el tiempo ya se acabó hace mucho
  check("nota 5: con quiz sin abrir, la finalización del servidor cierra la partida",
    finalizeSoloIfTimeUp(room) === true && room.phase === "finished");
  check("nota 5: los eventos de récord quedaron en el outbox (game con 3 aciertos)",
    room.outbox.some((e) => e.type === "game" && e.correctTotal === 3));
  const m2 = soloRoomMem();
  actions.buzz(m2.room, { token: m2.playerToken }); // quiz abierto
  m2.room.startedAt = Date.now() - 999999;
  check("nota 5: con quiz abierto la finalización espera (no cierra)", finalizeSoloIfTimeUp(m2.room) === false && m2.room.phase === "playing");
  check("nota 5: con force (gracia vencida) cierra aunque el quiz siga abierto", finalizeSoloIfTimeUp(m2.room, true) === true && m2.room.phase === "finished");
}
{
  // Nota 9 en memoria: (a) dos partidas seguidas no comparten canciones si
  // la segunda siembra los ids de la primera; (b) playAgain siembra solo
  // las de la partida que terminó; (c) un maratón largo no repite; (d) los
  // distractores se generan FRESCOS en cada aparición de la misma canción.
  const g1 = soloRoomMem();
  const ids1 = [];
  for (let i = 0; i < 10; i++) { ids1.push(g1.room.round.songId); actions.closeSong(g1.room, { token: "hosttok" }); }
  const room2 = newRoom("TES2", "JUDG", "hosttok");
  const j2 = actions.join(room2, { name: "Memo2" });
  actions.setMode(room2, { hostToken: "hosttok", mode: "solo" });
  actions.start(room2, { hostToken: "hosttok", excludeIds: ids1 });
  const ids2 = [];
  for (let i = 0; i < 10; i++) { ids2.push(room2.round.songId); actions.closeSong(room2, { token: "hosttok" }); }
  check("nota 9: con la semilla de la partida anterior, 10 canciones nuevas sin ninguna repetida de antes",
    ids2.every((id) => !ids1.includes(id)) && new Set(ids2).size === 10);
  // (b) playAgain: la partida nueva evita las canciones de la que terminó.
  const before = [...g1.room.usedSongIds];
  g1.room.startedAt = Date.now() - 999999;
  finalizeSoloIfTimeUp(g1.room, true);
  actions.playAgain(g1.room, { hostToken: "hosttok" });
  const ids3 = [];
  for (let i = 0; i < 10; i++) { ids3.push(g1.room.round.songId); actions.closeSong(g1.room, { token: "hosttok" }); }
  check("nota 9: tras playAgain, la partida nueva no sirve las canciones de la anterior",
    ids3.every((id) => !before.includes(id)));
  // (c) Maratón largo: 118 preguntas correctas (todo el catálogo),
  // ninguna película repetida.
  const mRoom = newRoom("TES3", "JUDG", "hosttok");
  const mj = actions.join(mRoom, { name: "Maraton" });
  actions.setMode(mRoom, { hostToken: "hosttok", mode: "solo" });
  actions.start(mRoom, { hostToken: "hosttok", variant: "marathon" });
  const seen = new Set();
  for (let i = 0; i < 118; i++) {
    seen.add(mRoom.round.songId);
    const part = mRoom.round.askPart;
    actions.answer(mRoom, { token: mj.token, choice: mRoom.round.correct[part], startedAt: mRoom.round.startedAt });
  }
  check("nota 9: un maratón de 118 preguntas no repite ninguna película", seen.size === 118 && mRoom.marathon.lives === 3);
  // (d) Frescura: la MISMA canción forzada como primera pregunta en 6
  // maratones distintos (semilla = todo el catálogo menos ella) no produce
  // siempre el mismo paquete de opciones: se generan en cada aparición.
  const target = MOVIES[0];
  const seedAllBut = MOVIES.filter((s) => s.id !== target.id).map((s) => s.id);
  const packs = new Set();
  for (let t = 0; t < 6; t++) {
    const rX = newRoom("TESX", "JUDG", "hosttok");
    actions.join(rX, { name: "Fresco" });
    actions.setMode(rX, { hostToken: "hosttok", mode: "solo" });
    actions.start(rX, { hostToken: "hosttok", variant: "marathon", excludeIds: seedAllBut });
    if (rX.round.songId !== target.id) throw new Error("nota 9: la semilla no forzó la canción objetivo");
    packs.add(JSON.stringify(rX.round.options[rX.round.askPart]));
  }
  check("nota 9: los distractores se generan frescos en cada aparición (6 apariciones, paquetes no idénticos)", packs.size > 1, `paquetes distintos=${packs.size}`);
}
{
  // Marcado instantáneo (v8, nota de Luis: «que te marque si le atinaste
  // o no»): el detalle de la calificación sale del SERVIDOR en la
  // respuesta del confirm/answer — elegida, correcta y ok por parte, más
  // las opciones servidas — porque el cliente jamás conoce la correcta
  // antes de responder. En grupo, el anuncio trae el resultado por
  // partes y se queda durante la pausa de «Continuar».
  console.log("Marcado instantáneo (v8):");
  // Solo timed, todo correcto: detalle completo y opciones intactas.
  const a = soloRoomMem();
  actions.buzz(a.room, { token: a.playerToken });
  const sa = MOVIES.find((m) => m.id === a.room.round.songId);
  const optsA = a.room.round.options;
  const allOk = actions.confirm(a.room, { token: a.playerToken, choices: { title: sa.title, artist: sa.artist, decade: sa.decade } });
  check("v8 solo: el confirm devuelve el detalle por parte (elegida, correcta, ok), década incluida",
    allOk.results && allOk.results.title.ok === true && allOk.results.title.chosen === sa.title && allOk.results.title.correct === sa.title &&
    allOk.results.artist.ok === true && allOk.results.artist.chosen === sa.artist && allOk.results.artist.correct === sa.artist &&
    allOk.results.decade.ok === true && allOk.results.decade.correct === sa.decade);
  check("v8 solo: el confirm devuelve las opciones servidas (las 4 de cada parte, para pintar el quiz marcado)",
    Array.isArray(allOk.options.title) && allOk.options.title.length === 4 && allOk.options.title.includes(sa.title) &&
    JSON.stringify(allOk.options) === JSON.stringify(optsA));
  // Solo timed, parcial: el título bien y el artista mal — la parte mala
  // trae su correcta (el «Era: …» del flash) y la buena su ✓.
  const b = soloRoomMem();
  actions.buzz(b.room, { token: b.playerToken });
  const sb = MOVIES.find((m) => m.id === b.room.round.songId);
  const wrongArtist = b.room.round.options.artist.find((o) => o !== sb.artist);
  const partial = actions.confirm(b.room, { token: b.playerToken, choices: { title: sb.title, artist: wrongArtist, decade: sb.decade } });
  check("v8 solo parcial: scored 2, título y década ok y protagonista marcado mal con su correcta",
    partial.scored === 2 && partial.results.title.ok === true && partial.results.decade.ok === true &&
    partial.results.artist.ok === false && partial.results.artist.chosen === wrongArtist && partial.results.artist.correct === sb.artist);
  // Solo timed, frase (una sola parte): fallarla trae solo esa parte,
  // marcada mal y con su correcta.
  const c = soloRoomMem();
  actions.closeSong(c.room, { token: "hosttok" }); // avanza a la ronda de frase
  actions.buzz(c.room, { token: c.playerToken });
  const sc = MOVIES.find((m) => m.id === c.room.round.songId);
  const wrongTitle = c.room.round.options.title.find((o) => o !== sc.title);
  const allBad = actions.confirm(c.room, { token: c.playerToken, choices: { title: wrongTitle } });
  check("v8 solo frase: el detalle trae SOLO el título, marcado mal y con su correcta (penalty intacto)",
    allBad.scored === 0 && allBad.penalty === true && Boolean(allBad.results.title) && !allBad.results.artist &&
    allBad.results.title.ok === false && allBad.results.title.chosen === wrongTitle && allBad.results.title.correct === sc.title);
  // Maratón: la respuesta correcta viaja en el answer, al fallar y al acertar.
  const mRoom8 = newRoom("V8MA", "JUDG", "hosttok");
  const mj8 = actions.join(mRoom8, { name: "Flash" });
  actions.setMode(mRoom8, { hostToken: "hosttok", mode: "solo" });
  actions.start(mRoom8, { hostToken: "hosttok", variant: "marathon" });
  const partM = mRoom8.round.askPart;
  const correctM = mRoom8.round.correct[partM];
  const wrongM = mRoom8.round.options[partM].find((o) => o !== correctM);
  const badAns = actions.answer(mRoom8, { token: mj8.token, choice: wrongM, startedAt: mRoom8.round.startedAt });
  check("v8 maratón: al fallar, el answer devuelve correctAnswer (el «Era: …» del flash)",
    badAns.correct === false && badAns.correctAnswer === correctM);
  const partM2 = mRoom8.round.askPart;
  const correctM2 = mRoom8.round.correct[partM2];
  const goodAns = actions.answer(mRoom8, { token: mj8.token, choice: correctM2, startedAt: mRoom8.round.startedAt });
  check("v8 maratón: al acertar, el answer también trae su correctAnswer",
    goodAns.correct === true && goodAns.correctAnswer === correctM2);
  // Grupo sin juez: el anuncio marca por partes lo del que respondió y
  // se queda en la pausa; con 0 aciertos se suma el «Pierde 1 punto».
  const g = newRoom("V8NJ", "JUDG", "hosttok");
  const ga = actions.join(g, { name: "Ana" });
  const gb = actions.join(g, { name: "Beto" });
  actions.setMode(g, { hostToken: "hosttok", mode: "nojudge" });
  actions.start(g, { hostToken: "hosttok" });
  const gKing = g.players.find((p) => p.id === g.kingId);
  const gKingTok = gKing.id === ga.playerId ? ga.token : gb.token;
  const gRivalTok = gKing.id === ga.playerId ? gb.token : ga.token;
  actions.buzz(g, { token: gKingTok });
  actions.confirm(g, { token: gRivalTok, parts: { title: true, artist: false, decade: true } });
  check("v8 grupo sin juez: el anuncio marca «✅ acertó título · ❌ falló protagonista · ✅ acertó década» de quien respondió, en la pausa (done)",
    g.announcement.includes(gKing.name) && g.announcement.includes("✅ acertó título") && g.announcement.includes("❌ falló protagonista") && g.announcement.includes("✅ acertó década") && g.round.stage === "done");
  actions.continueRound(g, { token: gKingTok });
  actions.buzz(g, { token: gKingTok });
  actions.confirm(g, { token: gRivalTok, parts: { title: false, artist: false, decade: false } });
  check("v8 grupo sin juez: con 0 aciertos el anuncio trae los tres fallos y el «Pierde 1 punto»",
    g.announcement.includes("❌ falló título") && g.announcement.includes("❌ falló protagonista") && g.announcement.includes("❌ falló década") && g.announcement.includes("Pierde 1 punto"));
  // Grupo con juez: el anuncio se escribe tras la calificación del juez
  // y, en el robo, solo marca la parte que estaba en juego para el ladrón.
  const jRoom = newRoom("V8JD", "JUDG", "hosttok");
  const ja = actions.join(jRoom, { name: "Ana" });
  const jb = actions.join(jRoom, { name: "Beto" });
  actions.start(jRoom, { hostToken: "hosttok" }); // modo juez por defecto
  const jj = actions.judgeJoin(jRoom, { judgeCode: "JUDG" });
  const jKingTok = jRoom.kingId === ja.playerId ? ja.token : jb.token;
  const jChalTok = jRoom.challengerId === ja.playerId ? ja.token : jb.token;
  actions.buzz(jRoom, { token: jKingTok });
  actions.confirm(jRoom, { token: jj.judgeToken, parts: { title: true, artist: false } });
  check("v8 grupo con juez: el anuncio marca por partes tras la calificación del juez (y se abre el robo)",
    jRoom.announcement.includes("✅ acertó título") && jRoom.announcement.includes("❌ falló protagonista") && jRoom.round.stage === "rival");
  actions.buzz(jRoom, { token: jChalTok });
  actions.confirm(jRoom, { token: jj.judgeToken, parts: { title: false, artist: true } });
  check("v8 grupo con juez: el robo marca SOLO su parte en juego (✅ protagonista; el título ya no era suyo ni para fallarlo) y queda la década para la banca",
    jRoom.announcement.includes("✅ acertó protagonista") && !jRoom.announcement.includes("falló título") && jRoom.round.stage === "bench");
}

// ---------- cliente: lo que escribes en un input sobrevive a los renders ----------
// DOM mínimo en memoria: el contenedor #app parsea los id="..." de su
// innerHTML y crea elementos falsos (inputs con value/selección/foco). Se
// carga public/app.js en una VM y se simulan los dos escenarios del bug:
// (1) pantalla de inicio: escribes tu nombre y llega el render de récords;
// (2) lobby: escribes tu nombre con el polling de 1 s activo y hay renders.
console.log("Cliente (inputs y renders):");
{
  const fs = await import("node:fs");
  const vm = await import("node:vm");
  const appSrc = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

  function makeWorld(sessionSeed, opts = {}) {
    const registry = new Map();
    const persistent = new Map(); // elementos FUERA de #app (la capa #grade-flash de la v8): sobreviven a las reconstrucciones de #app, como en el navegador real
    let allEls = []; // TODOS los elementos del último innerHTML (con y sin id)
    let appRenderCount = 0; // reconstrucciones COMPLETAS de #app (innerHTML)
    const doc = { body: { tagName: "BODY" }, activeElement: null, _listeners: {} };
    doc.activeElement = doc.body;
    doc.addEventListener = (t, fn) => { (doc._listeners[t] = doc._listeners[t] || []).push(fn); };
    const decodeEnt = (s) => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const makeElement = (id, tag, attrs = "") => {
      const dataset = {};
      for (const m of attrs.matchAll(/data-([\w-]+)="([^"]*)"/g)) dataset[m[1]] = decodeEnt(m[2]);
      const cm = /class="([^"]*)"/.exec(attrs);
      const el = {
        id, tagName: tag, value: "", onclick: null, selectionStart: 0, selectionEnd: 0,
        className: cm ? cm[1] : "", textContent: "", disabled: /\bdisabled\b/.test(attrs), dataset,
        focus() { doc.activeElement = this; },
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
        scrollIntoView(o) { world.scrolls.push({ id: this.id, opts: o || null }); },
      };
      return el;
    };
    const appClassSet = new Set();
    const appEl = {
      id: "app", tagName: "DIV", _html: "",
      classList: {
        add(c) { appClassSet.add(c); }, remove(c) { appClassSet.delete(c); },
        toggle(c, force) { const on = force === undefined ? !appClassSet.has(c) : Boolean(force); if (on) appClassSet.add(c); else appClassSet.delete(c); return on; },
        contains(c) { return appClassSet.has(c); },
      },
      getBoundingClientRect() { return { width: 390, height: 844 }; },
      set innerHTML(h) {
        appRenderCount++;
        this._html = h;
        registry.clear();
        allEls = [];
        const re = /<(\w+)((?:[^>"']|"[^"]*")*)>/g;
        let m;
        while ((m = re.exec(h))) {
          const attrs = m[2] || "";
          const idm = /\bid="([^"]+)"/.exec(attrs);
          const el = makeElement(idm ? idm[1] : "", m[1].toUpperCase(), attrs);
          allEls.push(el);
          if (idm) registry.set(idm[1], el);
        }
        // Como en un navegador real, reconstruir el innerHTML pierde el foco.
        if (doc.activeElement !== doc.body && !registry.has(doc.activeElement.id)) doc.activeElement = doc.body;
      },
      get innerHTML() { return this._html; },
      querySelectorAll(sel) {
        if (sel === "input") return allEls.filter((e) => e.tagName === "INPUT");
        if (sel.startsWith(".")) { const cls = sel.slice(1); return allEls.filter((e) => (e.className || "").split(/\s+/).includes(cls)); }
        return [];
      },
    };
    // Audio GRABADO (v5): cada asignación de src, load(), play() (ok o
    // rechazado) y pause() queda en world.audioLog. En modo «iOS estricto»
    // (opts.iosStrict) play() RECHAZA si no hubo un gesto (toque) en los
    // últimos 3 s del reloj del mundo — los play() que nacen de un tick de
    // polling tras un timeout mueren, como en el iPhone; un play() dentro
    // de la ventana del gesto sí suena y carga el src implícitamente.
    const aListeners = {};
    const audioEl = {
      id: "audio", tagName: "AUDIO", paused: true, currentTime: 0, _src: "", _loadedSrc: "",
      addEventListener(t, fn) { (aListeners[t] = aListeners[t] || []).push(fn); },
      _fire(t) { (aListeners[t] || []).forEach((f) => f()); },
      load() { world.audioLog.push({ ev: "load", src: this._src, t: world.now }); this._loadedSrc = this._src; },
      play() {
        if (opts.audioThrows) throw new Error("audio bloqueado (simulado)");
        const fresh = world.inGesture || world.now - world.lastGestureAt <= 3000;
        if (opts.iosStrict && !fresh) {
          world.audioLog.push({ ev: "play-REJECT", src: this._src, t: world.now });
          return Promise.reject(new Error("NotAllowedError (iOS simulado)"));
        }
        this._loadedSrc = this._src;
        this.paused = false;
        world.audioLog.push({ ev: "play-ok", src: this._src, t: world.now });
        this._fire("playing"); this._fire("timeupdate");
        return Promise.resolve();
      },
      pause() { if (opts.audioThrows) throw new Error("audio bloqueado (simulado)"); this.paused = true; world.audioLog.push({ ev: "pause", t: world.now }); },
    };
    Object.defineProperty(audioEl, "src", {
      get() { return this._src; },
      set(v) { this._src = v; world.audioLog.push({ ev: "src", src: v, t: world.now }); },
    });
    doc.getElementById = (id) => (id === "app" ? appEl : id === "audio" ? audioEl : registry.get(id) || persistent.get(id) || null);
    // DOM fuera de #app (v8): si el cascarón no trajera la capa del flash,
    // el cliente la crea con createElement + body.appendChild; esos
    // elementos viven en `persistent` y ninguna reconstrucción de #app los
    // borra (en el navegador real tampoco: no son hijos de #app).
    doc.createElement = (tag) => makeElement("", String(tag || "div").toUpperCase());
    doc.body.appendChild = (el) => { if (el && el.id) persistent.set(el.id, el); return el; };
    const ls = {
      _d: { ...(sessionSeed ? { "mk-session": JSON.stringify(sessionSeed) } : {}), ...(opts.storage || {}) },
      getItem(k) { if (opts.storageThrows === "get" || opts.storageThrows === "all") throw new Error("storage bloqueado (simulado)"); return k in this._d ? this._d[k] : null; },
      setItem(k, v) { if (opts.storageThrows === "set" || opts.storageThrows === "all") throw new Error("storage bloqueado (simulado)"); this._d[k] = String(v); },
      removeItem(k) { delete this._d[k]; },
    };
    const world = {
      doc, registry, appEl, ls, intervalCb: null, recordsResolve: null, lobbyState: null,
      playerState: null, // si se fija, /api/state?role=player devuelve ESTO en vez de lobbyState
      stateCalls: [], // URLs de /api/state pedidas (v7: probar que una carga fresca NO retoma la sala vieja)
      failPlayerView: false, // mutable: el fetch extra del playerView responde 500
      closeSongCalls: 0, // cuántas veces el cliente llamó /api/closeSong
      scrolls: [], // llamadas a scrollIntoView (nota 2)
      apiCalls: [], // POSTs a /api/confirm y /api/answer, con su body
      confirmResult: null, // mutable: si se fija, /api/confirm devuelve ESTO (el detalle de calificación de la v8)
      answerResult: null, // mutable: si se fija, /api/answer devuelve ESTO (correctAnswer de la v8)
      audioLog: [], // eventos del audio grabado: src / load / play-ok / play-REJECT / pause
      records: opts.records || { bestStreak: null, mostCorrect: null, mostMarathon: null, fastestTime: null }, // salón mutable que devuelve /api/records
      failAt: opts.failAt || null, // mutable: un escenario puede «curar» el fallo a mitad
      hangAt: opts.hangAt || null, // mutable: paso cuyo fetch se cuelga (create/hostJoin/setMode/confirm/answer)
      hangState: Boolean(opts.hangState), // mutable: /api/state se cuelga
      lastGestureAt: -1e15, inGesture: false, // modelo de gesto para el audio iOS estricto
      renders: () => appRenderCount, // cuántas veces se reconstruyó #app entero
      now: Date.now(), // reloj falso del mundo: la app lo lee vía sandbox.Date
      advance(ms) { this.now += ms; },
      // Un toque real sobre un elemento: marca el gesto y corre su handler.
      async tap(el) {
        this.lastGestureAt = this.now; this.inGesture = true;
        try { if (el && el.onclick) await el.onclick(); } finally { this.inGesture = false; }
        await flush();
      },
      // Un toque en cualquier parte: dispara los pointerdown del documento.
      pointerDown() {
        this.lastGestureAt = this.now; this.inGesture = true;
        for (const fn of doc._listeners.pointerdown || []) fn({});
        this.inGesture = false;
      },
      pointerUp() { for (const fn of doc._listeners.pointerup || []) fn({}); },
    };
    const fetchStub = (url, init) => {
      const u = String(url);
      // Inyección de fallos de la cadena de entrada: failAt responde 500 con
      // error en ese paso; hangAt devuelve una promesa que nunca resuelve.
      const failAt = (paso) => Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "Fallo simulado en " + paso }) });
      // Cuelgue que SÍ escucha el abort del cliente (fetchT): sin señal queda
      // colgado para siempre (el mundo v4); con señal, el timeout lo rechaza.
      const hangAt = () => new Promise((_, rej) => { const s = init && init.signal; if (s && typeof s.addEventListener === "function") s.addEventListener("abort", () => rej(new Error("AbortError (simulado)"))); });
      if (u.startsWith("/api/records")) return new Promise((res) => { world.recordsResolve = () => res({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(world.records)) }); });
      if (u.startsWith("/api/state")) {
        world.stateCalls.push(u);
        if (world.hangState) return hangAt();
        if (opts.stateStatus && opts.stateStatus !== 200) return Promise.resolve({ ok: false, status: opts.stateStatus, json: async () => ({ error: "Sala no encontrada" }) });
        if (opts.playerViewThrows && u.includes("role=player")) throw new Error("vista de jugador caída (simulado)");
        if (u.includes("role=player")) {
          if (world.failPlayerView) return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "vista de jugador caída (simulado)" }) });
          return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(world.playerState || world.lobbyState)) });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => world.lobbyState });
      }
      if (u.startsWith("/api/closeSong")) { world.closeSongCalls++; if (world.failAt === "closeSong") return failAt("closeSong"); return Promise.resolve({ ok: true, status: 200, json: async () => ({ closed: true }) }); }
      if (u.startsWith("/api/create")) { if (world.failAt === "create") return failAt("create"); if (world.hangAt === "create") return hangAt(); return Promise.resolve({ ok: true, status: 200, json: async () => ({ code: "SOLO", judgeCode: "JUDG", hostToken: "hosttok" }) }); }
      if (u.startsWith("/api/hostJoin")) { if (world.failAt === "hostJoin") return failAt("hostJoin"); if (world.hangAt === "hostJoin") return hangAt(); return Promise.resolve({ ok: true, status: 200, json: async () => ({ playerId: 1, token: "ptok", code: "SOLO" }) }); }
      if (u.startsWith("/api/setMode")) { if (world.failAt === "setMode") return failAt("setMode"); if (world.hangAt === "setMode") return hangAt(); return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }); }
      if (u.startsWith("/api/start")) { if (world.failAt === "start") return failAt("start"); return Promise.resolve({ ok: true, status: 200, json: async () => ({ started: true }) }); }
      if (u.startsWith("/api/confirm")) { world.apiCalls.push({ url: u, body: JSON.parse((init && init.body) || "{}") }); if (world.hangAt === "confirm") return hangAt(); if (world.failAt === "confirm") return failAt("confirm"); return Promise.resolve({ ok: true, status: 200, json: async () => (world.confirmResult || { confirmed: true, scored: 2 }) }); }
      if (u.startsWith("/api/answer")) { world.apiCalls.push({ url: u, body: JSON.parse((init && init.body) || "{}") }); if (world.hangAt === "answer") return hangAt(); if (world.failAt === "answer") return failAt("answer"); return Promise.resolve({ ok: true, status: 200, json: async () => (world.answerResult || { correct: true, lives: 3 }) }); }
      if (u.startsWith("/api/continueRound")) { world.apiCalls.push({ url: u, body: JSON.parse((init && init.body) || "{}") }); return Promise.resolve({ ok: true, status: 200, json: async () => ({ continued: true }) }); }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    };
    class AbortControllerStub {
      constructor() { const ls2 = []; this.signal = { aborted: false, addEventListener(t, fn) { if (t === "abort") ls2.push(fn); }, _ls: ls2 }; }
      abort() { this.signal.aborted = true; this.signal._ls.forEach((f) => f()); }
    }
    const sandbox = {
      document: doc, localStorage: ls, fetch: fetchStub,
      AbortController: AbortControllerStub,
      // Scroll de la ventana (v7): cada pantalla nueva abre hasta arriba;
      // el mundo lo registra como {type:"top"} en world.scrolls.
      scrollTo: (x, y) => { world.scrolls.push({ type: "top", x, y }); },
      location: { search: opts.locationSearch || "", origin: "http://test", pathname: "/" },
      navigator: {},
      // Reloj controlable: la app calcula los 10 s y el minuto con Date.now();
      // el escenario avanza world.now para ver los relojes correr SIN reconstruir.
      Date: class extends Date { static now() { return world.now; } },
      setInterval: (cb) => { world.intervalCb = cb; return 1; },
      clearInterval: () => {},
      alert: (m) => { throw new Error("alert inesperado: " + m); },
      console, setTimeout, clearTimeout,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(appSrc, sandbox);
    if (sessionSeed) {
      // v7: la app YA NO reanuda sesiones al cargar — el arranque aterrizó
      // en el inicio y descartó la semilla (eso lo prueban los escenarios
      // de «acceso nuevo» con la sesión plantada en el storage). Los
      // escenarios que prueban el comportamiento DENTRO de una visita
      // inyectan la sesión como si acabara de nacer en esta visita (el
      // equivalente a entrar a la sala), y el contador de renders se
      // reinicia para que las mediciones de «se construye una sola vez»
      // observen solo las pantallas de la sesión.
      vm.runInContext("session = " + JSON.stringify(sessionSeed) + "; saveSession(); startPolling();", sandbox);
      appRenderCount = 0;
    }
    world.sandbox = sandbox;
    return world;
  }

  // Nota 6: con nombre guardado, abrir = paso 1 PRE-LLENADO (el paso del
  // nombre va SIEMPRE primero). Este helper pulsa «Continuar» y deja el
  // mundo en el paso 2 (los modos), que es donde arrancan los escenarios
  // escritos antes de la nota 6.
  async function toStep2(w) {
    if (w.doc.getElementById("home-name")) {
      w.doc.getElementById("btn-name-continue").onclick();
      await flush();
    }
  }

  // Escenario 1: inicio por pasos — sin nombre arranca en el paso 1 (solo
  // el nombre); al Continuar se llega al paso 2 (los modos) y ahí escribes
  // en un campo y llega el render de récords sin borrar lo escrito.
  {
    const w = makeWorld(null);
    await flush();
    check("paso 1: sin nombre guardado, el inicio pide SOLO el nombre (campo + Continuar)",
      Boolean(w.doc.getElementById("home-name")) && Boolean(w.doc.getElementById("btn-name-continue")) && !w.doc.getElementById("btn-quick-solo"));
    const hn = w.doc.getElementById("home-name");
    hn.value = "Luis";
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("paso 2: son 3 botones enormes (Jugar solo / Jugar en grupo / Soy el juez)",
      Boolean(w.doc.getElementById("btn-quick-solo")) && Boolean(w.doc.getElementById("btn-group")) && Boolean(w.doc.getElementById("btn-judge-toggle")));
    check("paso 2: las secciones de grupo y juez arrancan plegadas",
      w.appEl._html.includes('id="home-group" class="hidden"') && w.appEl._html.includes('id="home-judge" class="hidden"'));
    check("paso 2: se ve «Juegas como Luis» y el sello de versión v20261217-8 al pie",
      w.appEl._html.includes("Juegas como") && w.appEl._html.includes("Luis") && w.appEl._html.includes("v20261217-8"));
    const name = w.doc.getElementById("join-name");
    check("paso 2: el campo de nombre del jugador viene pre-llenado con el del paso 1", Boolean(name) && name.value === "Luis");
    name.focus();
    name.value = "Luis";
    name.setSelectionRange(4, 4);
    w.recordsResolve(); // llega la respuesta de /api/records
    await flush();
    check("inicio: el texto sigue tras la respuesta de récords", w.doc.getElementById("join-name").value === "Luis");
    // Y tras un re-render completo de la pantalla de inicio:
    w.sandbox.renderHome();
    const after = w.doc.getElementById("join-name");
    check("inicio: el texto sobrevive a un re-render completo", after.value === "Luis");
    check("inicio: el foco y el cursor se restauran tras el re-render", w.doc.activeElement === after && after.selectionStart === 4);
  }

  // Escenario 2: lobby — nombre del anfitrión con el polling activo.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok" }, { storage: { "mk-name": "Luis" } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [], playerCount: 1, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
    };
    await flush(); // primer fetchState + render del lobby
    const hostName = w.doc.getElementById("host-name");
    check("lobby: existe el campo de nombre del anfitrión", Boolean(hostName));
    check("lobby: el nombre recordado pre-llena el campo del anfitrión", hostName.value === "Luis");
    hostName.focus();
    hostName.value = "Par";
    hostName.setSelectionRange(3, 3);
    // Tick de polling SIN foco en el input (p. ej. tras tocar un botón de modo):
    w.doc.activeElement = w.doc.body;
    w.intervalCb();
    await flush();
    check("lobby: el texto sobrevive a un tick de polling con render", w.doc.getElementById("host-name").value === "Par");
    // Tick con render forzado MIENTRAS el input tiene el foco:
    const hn2 = w.doc.getElementById("host-name");
    hn2.focus();
    hn2.value = "Parra";
    hn2.setSelectionRange(5, 5);
    w.sandbox.render();
    const after = w.doc.getElementById("host-name");
    check("lobby: el texto sobrevive a un render con el input enfocado", after.value === "Parra");
    check("lobby: foco y cursor restaurados tras el render", w.doc.activeElement === after && after.selectionStart === 5);
  }

  // Escenario 3: el nombre guardado pre-llena el paso 1 (nota 6) y, tras
  // Continuar, también el campo de unirse del paso 2.
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" } });
    await flush();
    check("inicio: con nombre guardado, el paso 1 viene pre-llenado con él", w.doc.getElementById("home-name").value === "Luis");
    await toStep2(w);
    check("inicio: el nombre recordado pre-llena «Tu nombre» al unirse", w.doc.getElementById("join-name").value === "Luis");
  }

  // Escenario 4: link ?sala=XXXX — primero el paso 1 (el nombre va antes que
  // los modos) y al Continuar el paso 2 abre con la sección de grupo
  // desplegada y el código ya puesto.
  {
    const w = makeWorld(null, { locationSearch: "?sala=WXYZ" });
    await flush();
    check("link ?sala=: sin nombre, primero se pide el nombre (paso 1)", Boolean(w.doc.getElementById("home-name")));
    w.doc.getElementById("home-name").value = "Luis";
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("link ?sala=: la sección de grupo se abre sola en el paso 2", !w.appEl._html.includes('id="home-group" class="hidden"'));
    check("link ?sala=: el código ya viene puesto en el campo", w.doc.getElementById("join-code").value === "WXYZ");
    check("link ?sala=: el nombre del paso 1 pre-llena el campo de unirse", w.doc.getElementById("join-name").value === "Luis");
  }

  // Escenario 4b (v7): link de invitación CON una sesión guardada de otra
  // sala — la sesión vieja se descarta igual (nunca se pide su estado) y
  // el flujo de unirse a la sala del link funciona intacto: entrar con
  // invitación es un acceso nuevo a ESA sala, no una reanudación.
  {
    const w = makeWorld(null, { locationSearch: "?sala=WXYZ", storage: { "mk-name": "Luis", "mk-session": JSON.stringify({ role: "player", code: "OLD1", token: "tokenviejo", name: "Luis" }) } });
    await flush();
    check("invitación con sesión vieja: la carga también aterriza en el paso 1", Boolean(w.doc.getElementById("home-name")));
    check("invitación con sesión vieja: la sesión anterior quedó descartada y jamás se pidió su estado",
      w.ls.getItem("mk-session") === "null" && w.stateCalls.length === 0);
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("invitación con sesión vieja: el paso 2 abre la sección de grupo con el código del link puesto",
      !w.appEl._html.includes('id="home-group" class="hidden"') && w.doc.getElementById("join-code").value === "WXYZ");
  }

  // Escenario 5: camino rápido — con nombre guardado (paso 1 → Continuar),
  // «🎮 Jugar solo» crea la sala en cadena y aterriza en la previa con los
  // dos botones del Individual; «⏱️ 2 minutos» arranca la partida timed.
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" } });
    await flush();
    await toStep2(w);
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Luis", points: 0, toWin: 20, status: "lobby" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: null, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null, round: null,
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("camino rápido: aterriza en la previa con tu nombre y los DOS botones (2 minutos / Maratón)",
      Boolean(w.doc.getElementById("btn-quick-start")) && Boolean(w.doc.getElementById("btn-quick-marathon")) && w.appEl._html.includes("Juegas como") && w.appEl._html.includes("Luis"));
    w.lobbyState = {
      ...w.lobbyState, phase: "playing", startedAt: Date.now(),
      solo: { songNumber: 1, durationMs: 120000, endsAt: Date.now() + 120000 },
      round: { category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: Date.now(), previewUrl: "https://example.com/x.m4a" },
    };
    await w.doc.getElementById("btn-quick-start").onclick();
    await flush();
    check("camino rápido: «⏱️ 2 minutos» arranca la partida (se ve el contador del HUD fijo)", Boolean(w.doc.getElementById("hud-clock")));
  }

  // Escenario 6: la pantalla final NO se reconstruye con el polling si el
  // estado no cambió — los botones responden al primer clic.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok" });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "finished", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Luis", points: 2, toWin: 18, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: Date.now() - 60000, elapsedMs: 60000, newRecords: null, duel: null,
      solo: { songNumber: 5, durationMs: 60000, endsAt: Date.now() - 1000 },
      soloResult: [{ id: 1, name: "Luis", correct: 2, attempted: 3, points: 2 }], round: null,
    };
    await flush(); // primer fetchState + render de la pantalla final
    check("pantalla final: trae «🔁 Volver a intentarlo» y «Salir» grandes",
      Boolean(w.doc.getElementById("btn-again")) && w.appEl._html.includes("Volver a intentarlo") && Boolean(w.doc.getElementById("btn-leave")));
    const html1 = w.appEl._html;
    w.intervalCb(); // tick de polling con el MISMO estado
    await flush();
    check("pantalla final: el polling no reconstruye el DOM si nada cambió", w.appEl._html === html1);
    w.lobbyState = { ...w.lobbyState, announcement: "cambio" };
    w.intervalCb(); // tick con estado distinto: sí debe repintar
    await flush();
    check("pantalla final: si el estado cambia, el polling sí repinta", w.appEl._html !== html1 && w.appEl._html.includes("cambio"));
  }

  // Escenario 7: EL BUG de Luis — el campo de nombre con el foco puesto al
  // tocar el botón. En iOS Safari tocar un botón NO mueve el foco fuera del
  // input (y el paso 1 además enfoca el campo solo): la protección «no
  // pintar si un input tiene el foco» bloqueaba TODOS los renders y la
  // partida arrancaba en el servidor pero la pantalla se quedaba atrás:
  // «le pico a Individual y no pasa nada». Con la firma de pantalla, un
  // cambio de pantalla (navegación) se pinta SIEMPRE, haya foco o no. El
  // recorrido nuevo: paso 1 (Continuar con el foco en el campo) → paso 2 →
  // «🎮 Jugar solo» → la partida pintada.
  {
    const w = makeWorld(null);
    await flush();
    const input = w.doc.getElementById("home-name");
    check("paso 1: sin nombre guardado, la previa del flujo pide el nombre ahí mismo", Boolean(input));
    input.value = "Luis"; // el foco SIGUE en el input, como en iOS al tocar el botón
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("bug iOS: con el foco en el input, «Continuar» SÍ pinta el paso 2 (los modos)", Boolean(w.doc.getElementById("btn-quick-solo")));
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "playing", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Luis", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: Date.now(), elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 60000, endsAt: Date.now() + 60000 }, soloResult: null,
      round: { category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt: Date.now(), previewUrl: "https://example.com/x.m4a" },
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("bug iOS: «🎮 Jugar solo» SÍ pinta la partida (contador del HUD fijo)", Boolean(w.doc.getElementById("hud-clock")));
    w.intervalCb(); // y los ticks siguientes siguen pintando la misma pantalla
    await flush();
    check("bug iOS: la partida sigue pintada tras otro tick de polling", Boolean(w.doc.getElementById("hud-clock")));
  }

  // Escenario 8: nombre guardado pero un input del inicio conserva el foco al
  // tocar «🎮 Jugar solo» — la previa debe aparecer igual (misma causa raíz).
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" } });
    await flush();
    await toStep2(w);
    const jn = w.doc.getElementById("join-name");
    jn.focus(); // el usuario había tocado el campo de nombre del inicio
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Luis", points: 0, toWin: 20, status: "lobby" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: null, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null, round: null,
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("bug iOS: con un input enfocado, «🎮 Jugar solo» SÍ llega a la previa con los dos botones", Boolean(w.doc.getElementById("btn-quick-start")) && Boolean(w.doc.getElementById("btn-quick-marathon")));
  }

  // Escenario 9 (v7): ACCESO NUEVO SIEMPRE — se acabó la reanudación de
  // sesiones. Con una sesión guardada de una partida a medias, una carga
  // fresca aterriza en el paso 1 (nombre pre-llenado), la sesión vieja
  // queda descartada y JAMÁS se pide el estado de la sala anterior. (El
  // comportamiento dentro de la visita — entrar a una sala y operar en
  // ella — se prueba en la segunda mitad con la sesión ya nacida en la
  // visita, que es como makeWorld la inyecta cuando hay sessionSeed.)
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis", "mk-session": JSON.stringify({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Luis" }) } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Luis", points: 4, toWin: 16, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: Date.now(), elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 3, durationMs: 120000, endsAt: Date.now() + 120000 }, soloResult: null,
      round: { category: "frase", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt: Date.now(), lyric: "frase a medias" },
    };
    await flush();
    check("acceso nuevo: con sesión guardada de una partida a medias, la carga fresca aterriza en el paso 1 (no en la sala vieja)",
      Boolean(w.doc.getElementById("home-name")) && !w.doc.getElementById("disc") && !w.doc.getElementById("btn-mode-solo"));
    check("acceso nuevo: el paso 1 viene pre-llenado con el nombre guardado", w.doc.getElementById("home-name").value === "Luis");
    check("acceso nuevo: la sesión vieja quedó descartada del storage", w.ls.getItem("mk-session") === "null");
    check("acceso nuevo: nunca se pidió el estado de la sala vieja (cero /api/state)", w.stateCalls.length === 0);
  }
  {
    // Dentro de la visita: la sesión recién nacida opera el lobby igual
    // que siempre (lobby viejo de grupo -> tocar «Individual» lo deja en
    // modo solo, listo para «¡A jugar!»).
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Luis" });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "judge",
      standings: [
        { place: 1, id: 1, name: "Luis", points: 0, toWin: 20, status: "lobby" },
        { place: 2, id: 2, name: "Katia", points: 0, toWin: 20, status: "lobby" },
      ],
      playerCount: 2, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
    };
    await flush(); // primer fetchState con la sesión de la visita
    check("en visita: la sesión nacida en la visita abre en el lobby con los botones de modo", Boolean(w.doc.getElementById("btn-mode-solo")));
    w.lobbyState = { ...w.lobbyState, mode: "solo" }; // el servidor ya aplicó el cambio
    await w.doc.getElementById("btn-mode-solo").onclick();
    await flush();
    check("en visita: tocar «Individual» deja el lobby en modo solo con su botón de inicio",
      w.appEl._html.includes("Individual: la partida") && w.appEl._html.includes("2 minutos") && Boolean(w.doc.getElementById("btn-start")));
  }

  // ---------- sin parpadeo / sin brincos (el bug del rediseño) ----------
  // Luis, tras el rediseño: «al entrar se queda parpadeando y no se puede
  // avanzar», «se siente como si se estuviera actualizando», también en
  // incógnito y en escritorio. Causa: render() reconstruía TODO el DOM en
  // cada tick de polling y la clase screen-in nunca se retiraba, así que
  // cada reconstrucción reproducía la animación de entrada (parpadeo),
  // recreaba la foto y reseteaba el scroll (brinco) y reemplazaba los
  // botones a mitad de toque (no avanzar). La medición por píxeles/DOM
  // final no lo veía: muestrea casi en fase con el polling de 1 s y el HTML
  // reconstruido es idéntico. Aquí se mide la VERDAD: cuántas veces se
  // reemplaza el innerHTML de #app. Regla: misma pantalla + N ticks =
  // CERO reconstrucciones; los relojes se actualizan en sitio.

  // Escenario 10: carga limpia con nombre guardado — con la nota 6 el
  // inicio es el PASO 1 pre-llenado: se construye una sola vez y los
  // renders repetidos no lo reconstruyen; «Continuar» construye el paso 2
  // una sola vez (récords incluidos).
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" } });
    await flush();
    check("sin parpadeo: el paso 1 con nombre guardado se construye una sola vez", w.renders() === 1, "renders=" + w.renders());
    for (let i = 0; i < 5; i++) w.sandbox.render();
    await flush();
    check("sin parpadeo: paso 1 + 5 renders de la misma pantalla = cero reconstrucciones extra", w.renders() === 1, "renders=" + w.renders());
    check("sin parpadeo: el paso 1 muestra el nombre pre-llenado y su «Continuar»",
      w.doc.getElementById("home-name").value === "Luis" && Boolean(w.doc.getElementById("btn-name-continue")));
    await toStep2(w);
    if (w.recordsResolve) w.recordsResolve();
    await flush();
    check("sin parpadeo: el paso 2 se construye una sola vez (récords incluidos) y trae los modos",
      w.renders() === 2 && Boolean(w.doc.getElementById("btn-quick-solo")), "renders=" + w.renders());
    for (let i = 0; i < 5; i++) w.sandbox.render();
    await flush();
    check("sin parpadeo: paso 2 + 5 renders = cero reconstrucciones extra", w.renders() === 2, "renders=" + w.renders());
  }

  // Escenario 11: la previa del Individual (donde la observación en vivo vio
  // un repintado transitorio) queda congelada entre ticks: cero repintados.
  {
    const w = makeWorld(null, { storage: { "mk-name": "Parra" } });
    await flush();
    await toStep2(w);
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "lobby" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: null, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null, round: null,
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("sin parpadeo: la previa ofrece «⏱️ 2 minutos» y «🏃 Maratón» (sin textos de 20 puntos)",
      Boolean(w.doc.getElementById("btn-quick-start")) && Boolean(w.doc.getElementById("btn-quick-marathon")) && w.appEl._html.includes("⏱️ 2 minutos") && w.appEl._html.includes("🏃 Maratón") && !w.appEl._html.includes("20 puntos"));
    const n0 = w.renders();
    for (let i = 0; i < 5; i++) { w.intervalCb(); await flush(); }
    check("sin parpadeo: previa + 5 ticks de polling = cero reconstrucciones", w.renders() === n0, `renders ${n0} -> ${w.renders()}`);
    check("sin parpadeo: los botones de la previa siguen vivos tras los ticks", Boolean(w.doc.getElementById("btn-quick-start")) && Boolean(w.doc.getElementById("btn-quick-marathon")));
  }

  // Escenario 12: el estado exacto de Luis — nombre «Parra» guardado y
  // sesión de anfitrión restaurada en un lobby viejo: se construye una vez
  // y los ticks no recrean los botones (antes: parpadeo y toques comidos).
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "judge",
      standings: [
        { place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "lobby" },
        { place: 2, id: 2, name: "Katia", points: 0, toWin: 20, status: "lobby" },
      ],
      playerCount: 2, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
    };
    await flush();
    check("sin parpadeo: el lobby restaurado de Luis se construye una sola vez", w.renders() === 1, "renders=" + w.renders());
    for (let i = 0; i < 5; i++) { w.intervalCb(); await flush(); }
    check("sin parpadeo: lobby restaurado + 5 ticks = cero reconstrucciones", w.renders() === 1, "renders=" + w.renders());
    check("sin parpadeo: el botón «Individual» del lobby no se recreó", Boolean(w.doc.getElementById("btn-mode-solo")));
  }

  // Escenario 13: partida solo EN CURSO (foto) con el reloj controlado: los
  // relojes bajan EN SITIO y la expiración de los 10 s oculta el reto y
  // deshabilita el disco — todo con CERO reconstrucciones de #app.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 60000, endsAt: T0 + 60000 }, soloResult: null,
      round: { category: "foto", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt: T0, photo: "https://example.com/actor.jpg", fotoVariant: "actor", sceneType: null },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    check("sin parpadeo: la partida en curso se construye una sola vez", w.renders() === 1, "renders=" + w.renders());
    check("sin parpadeo: se ve la foto del reto y el contador del HUD fijo", w.appEl._html.includes("actor.jpg") && Boolean(w.doc.getElementById("hud-clock")));
    w.advance(3000);
    w.intervalCb();
    await flush();
    check("sin parpadeo: +3 s de reloj = cero reconstrucciones", w.renders() === 1, "renders=" + w.renders());
    check("relojes en sitio: la cuenta de los 10 s bajó a 7 sin reconstruir", Boolean(w.doc.getElementById("exposure-num")) && w.doc.getElementById("exposure-num").textContent === "7");
    check("relojes en sitio: el minuto bajó a 0:57 sin reconstruir (en el HUD fijo)", w.doc.getElementById("hud-clock").textContent === "⏱️ 0:57");
    w.advance(8000); // 11 s de exposición: el reto expiró
    w.intervalCb();
    await flush();
    check("sin parpadeo: al expirar los 10 s tampoco se reconstruye la pantalla", w.renders() === 1, "renders=" + w.renders());
    check("expiración en sitio: el cuerpo del reto se oculta y la cuenta marca ⏰", w.doc.getElementById("challenge-body").className === "hidden" && w.doc.getElementById("exposure-wrap").textContent === "⏰");
    check("expiración en sitio: el disco se deshabilita sin recrearse", w.doc.getElementById("disc").disabled === true);
    for (let i = 0; i < 3; i++) { w.intervalCb(); await flush(); }
    check("sin parpadeo: la pantalla con el reto expirado queda estable (sin bucle)", w.renders() === 1, "renders=" + w.renders());
  }

  // Escenario 14: sesión restaurada de una partida YA TERMINADA (lo que
  // traía Luis de sus partidas de hoy): aterriza en la final, estable.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "finished", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Parra", points: 5, toWin: 15, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0 - 60000, elapsedMs: 60000, newRecords: null, duel: null,
      solo: { songNumber: 9, durationMs: 60000, endsAt: T0 - 1000 },
      soloResult: [{ id: 1, name: "Parra", correct: 6, attempted: 9, points: 5 }],
      me: { id: 1, name: "Parra", points: 5, toWin: 15, status: "solo" },
      round: null,
    };
    await flush();
    check("sin parpadeo: la final restaurada de Parra se construye una vez, con «Volver a intentarlo»", w.renders() === 1 && Boolean(w.doc.getElementById("btn-again")), "renders=" + w.renders());
    check("sin textos viejos: la final del modo solo no muestra «Faltan» (no hay meta de 20)", !w.appEl._html.includes("Faltan"));
    for (let i = 0; i < 5; i++) { w.intervalCb(); await flush(); }
    check("sin parpadeo: final restaurada + 5 ticks = cero reconstrucciones", w.renders() === 1, "renders=" + w.renders());
  }

  // Escenario 15: sala expirada en el servidor con la sesión local viva:
  // aterriza en el inicio con aviso, borra la sesión y queda estable.
  {
    const w = makeWorld({ role: "host", code: "GONE", token: "hosttok", name: "Parra" }, { stateStatus: 404, storage: { "mk-name": "Parra" } });
    await flush();
    check("sala expirada: aterriza en el inicio con el aviso, sin bucle", w.appEl._html.includes("Tu sesión expiró") && Boolean(w.doc.getElementById("btn-quick-solo")));
    check("sala expirada: la sesión local quedó borrada", w.ls.getItem("mk-session") === "null");
    const n0 = w.renders();
    for (let i = 0; i < 3; i++) { w.intervalCb(); await flush(); }
    check("sala expirada: los ticks posteriores no repintan nada (pantalla estable)", w.renders() === n0, `renders ${n0} -> ${w.renders()}`);
  }

  // Escenario 16: reservas de layout en el CSS y versión de assets — el
  // harness no tiene motor de layout, así que la estabilidad de posición se
  // exige por construcción: cero reconstrucciones (escenarios 10–15) + las
  // reservas que impiden saltos cuando cargan la foto y los récords.
  {
    const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
    check("sin brincos: el CSS reserva la caja de la foto (aspect-ratio)", /\.photo\s*\{[^}]*aspect-ratio/.test(css));
    check("sin brincos: el CSS estabiliza el ancho útil (scrollbar-gutter)", css.includes("scrollbar-gutter: stable"));
    check("sin brincos: la tarjeta de récords reserva su altura (min-height)", /#records-card\s*\{[^}]*min-height/.test(css));
    const idx = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    check("anti-caché: index.html referencia los assets con ?v=20261217-8", (idx.match(/\?v=20261217-8/g) || []).length === 2);
    check("versión visible: app.js trae CLIENT_VERSION v20261217-8 (el sello del paso 2)", appSrc.includes('CLIENT_VERSION = "v20261217-8"'));
    check("sin parpadeo: el cliente trae el render por firma con actualización en sitio", appSrc.includes("tickUpdate") && appSrc.includes("fullSig"));
  }

  // ---------- entrada por pasos y cero fallos silenciosos ----------
  // El misterio final de Luis: estaba en un navegador SIN su nombre
  // guardado, le salía el formulario de nombre y picaba el botón con el
  // nombre VACÍO → el código respondía con un alert() que en su navegador
  // no se veía = «no pasa nada». Desde ahora la entrada es por pasos
  // (nombre → modos), toda validación/error se pinta en un banner en
  // pantalla, el botón cuenta su progreso, el storage está blindado y
  // render() corre siempre aunque el audio lance.

  // Escenario 17: «Continuar» con el nombre vacío — banner + campo
  // resaltado y enfocado. El harness convierte cualquier alert() en una
  // excepción: si este flujo alertara, el escenario explotaría solo.
  {
    const w = makeWorld(null);
    await flush();
    const input = w.doc.getElementById("home-name");
    w.doc.getElementById("btn-name-continue").onclick(); // nombre VACÍO
    await flush();
    check("nombre vacío: el banner de error se ve en pantalla con el mensaje",
      w.doc.getElementById("entry-error").className === "" && w.doc.getElementById("entry-error-msg").textContent.includes("Escribe tu nombre"));
    check("nombre vacío: el campo queda resaltado y enfocado (cero alert, cero toque muerto)",
      /field-error/.test(w.doc.getElementById("home-name").className || "") && w.doc.activeElement === w.doc.getElementById("home-name"));
    check("nombre vacío: NO se avanzó al paso 2", !w.doc.getElementById("btn-quick-solo"));
    input.value = "Luis";
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("nombre vacío: tras escribir el nombre, Continuar SÍ llega al paso 2", Boolean(w.doc.getElementById("btn-quick-solo")));
    check("paso 1: el nombre quedó guardado para la próxima vez", w.ls.getItem("mk-name") === "Luis");
  }

  // Escenario 18: NOTA 6 — con nombre guardado, abrir muestra SIEMPRE el
  // paso 1 pre-llenado (antes se saltaba directo a modos y para Luis era
  // «como si el paso no existiera»); «Continuar» lleva al paso 2 y
  // «cambiar» regresa al paso 1 con el nombre puesto y editable.
  {
    const w = makeWorld(null, { storage: { "mk-name": "Parra" } });
    await flush();
    check("nota 6: con nombre guardado, abrir muestra el paso 1 (no se salta a modos)",
      Boolean(w.doc.getElementById("home-name")) && !w.doc.getElementById("btn-quick-solo"));
    check("nota 6: el campo viene pre-llenado con el nombre guardado, editable",
      w.doc.getElementById("home-name").value === "Parra");
    await toStep2(w);
    check("nota 6: «Continuar» lleva al paso 2: «Juegas como Parra» con su «cambiar»",
      Boolean(w.doc.getElementById("btn-quick-solo")) && w.appEl._html.includes("Juegas como") && w.appEl._html.includes("Parra") && Boolean(w.doc.getElementById("btn-change-name")));
    w.doc.getElementById("btn-change-name").onclick();
    await flush();
    const inp = w.doc.getElementById("home-name");
    check("cambiar: regresa al paso 1 con el campo editable y el nombre puesto", Boolean(inp) && inp.value === "Parra");
    inp.value = "Katia";
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("cambiar: el paso 2 ya dice «Juegas como Katia»", w.appEl._html.includes("Katia") && Boolean(w.doc.getElementById("btn-quick-solo")));
  }

  // Escenarios 19–21: error del servidor en CADA paso de la cadena de
  // entrada (create → hostJoin → setMode): el banner se ve con el mensaje
  // y el botón se recupera para otro toque. Sin media sesión guardada.
  for (const paso of ["create", "hostJoin", "setMode"]) {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" }, failAt: paso });
    await flush();
    await toStep2(w);
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    const btn = w.doc.getElementById("btn-quick-solo");
    check(`cadena con error en ${paso}: el banner se ve con el mensaje del servidor`,
      w.doc.getElementById("entry-error").className === "" && w.doc.getElementById("entry-error-msg").textContent.includes("Fallo simulado en " + paso));
    check(`cadena con error en ${paso}: el botón se recupera (habilitado y con su texto)`,
      btn.disabled === false && btn.textContent === "🎮 Jugar solo");
    check(`cadena con error en ${paso}: no quedó media sesión guardada`, w.ls.getItem("mk-session") === "null");
  }

  // Escenario 22: error en /api/start desde la previa — banner en la previa
  // y el botón «⏱️ 2 minutos» recuperado.
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" }, failAt: "start" });
    await flush();
    await toStep2(w);
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Luis", points: 0, toWin: 20, status: "lobby" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: null, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null, round: null,
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("previa: la cadena buena aterriza en la previa con los dos botones", Boolean(w.doc.getElementById("btn-quick-start")) && Boolean(w.doc.getElementById("btn-quick-marathon")));
    await w.doc.getElementById("btn-quick-start").onclick();
    await flush();
    const btn = w.doc.getElementById("btn-quick-start");
    check("error en start: el banner se ve en la previa con el mensaje del servidor",
      w.doc.getElementById("entry-error").className === "" && w.doc.getElementById("entry-error-msg").textContent.includes("Fallo simulado en start"));
    check("error en start: el botón «⏱️ 2 minutos» se recupera", btn.disabled === false && btn.textContent === "⏱️ 2 minutos");
  }

  // Escenario 23: el botón cuenta su progreso — si la cadena se cuelga en
  // un paso, el botón dice en qué paso va y queda deshabilitado.
  for (const [paso, etiqueta] of [["create", "Creando tu sala…"], ["hostJoin", "Anotándote…"], ["setMode", "Preparando…"]]) {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" }, hangAt: paso });
    await flush();
    await toStep2(w);
    w.doc.getElementById("btn-quick-solo").onclick(); // SIN await: la cadena queda colgada en el paso
    await flush();
    const btn = w.doc.getElementById("btn-quick-solo");
    check(`progreso: colgado en ${paso}, el botón dice «${etiqueta}» y está deshabilitado`, btn.textContent === etiqueta && btn.disabled === true);
    w.sandbox.disarmEntryWatchdog(); // el mundo se descarta: que su watchdog no dispare después
  }

  // Escenario 24: la cadena tarda >6 s — el banner ofrece «Reintentar»,
  // que limpia la sesión local y recarga con un ?v= nuevo (anti-caché).
  {
    const w = makeWorld(null, { storage: { "mk-name": "Luis" }, hangAt: "create" });
    await flush();
    await toStep2(w);
    w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("watchdog: antes de los 6 s no hay banner de tardanza", w.doc.getElementById("entry-error").className === "hidden");
    await new Promise((r) => setTimeout(r, 6400)); // el watchdog corre con el reloj real: 6 s
    check("watchdog: a los >6 s el banner ofrece «Reintentar»",
      w.doc.getElementById("entry-error").className === "" && w.doc.getElementById("entry-error-msg").textContent.includes("tardando") && w.doc.getElementById("btn-entry-retry").className === "");
    check("watchdog: el botón de entrada se rehabilitó para otro toque", w.doc.getElementById("btn-quick-solo").disabled === false);
    w.doc.getElementById("btn-entry-retry").onclick();
    await flush();
    check("reintentar: limpia la sesión local", w.ls.getItem("mk-session") === "null");
    check("reintentar: recarga la página con un parámetro anti-caché nuevo", /[?&]v=\d+/.test(w.sandbox.location.href || ""));
  }

  // Escenario 25: localStorage que LANZA en todo (webview bloqueado) — el
  // script no muere, el nombre vive en memoria y el flujo completo llega
  // hasta la partida. Y lanzando solo al escribir, la sesión válida se
  // restaura igual.
  {
    let w = null, exploto = false;
    try { w = makeWorld(null, { storageThrows: "all" }); await flush(); } catch { exploto = true; }
    check("storage que lanza (todo): el script NO muere y pinta el paso 1", !exploto && Boolean(w.doc.getElementById("home-name")));
    w.doc.getElementById("home-name").value = "Luis";
    w.doc.getElementById("btn-name-continue").onclick();
    await flush();
    check("storage que lanza: el nombre vive en memoria y se llega al paso 2", Boolean(w.doc.getElementById("btn-quick-solo")));
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "playing", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Luis", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: Date.now(), elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 60000, endsAt: Date.now() + 60000 }, soloResult: null,
      round: { category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt: Date.now(), previewUrl: "https://example.com/x.m4a" },
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("storage que lanza: la cadena de entrada completa y la partida se pinta igual", Boolean(w.doc.getElementById("hud-clock")));
  }
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok" }, { storageThrows: "set", storage: { "mk-name": "Luis" } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [], playerCount: 1, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
    };
    await flush();
    check("storage que lanza al escribir: la sesión de la visita se pinta igual (el lobby abre)", Boolean(w.doc.getElementById("btn-mode-solo")));
  }

  // Escenario 26: sesión guardada corrupta (JSON roto) o con forma inválida
  // (sin token): se descarta, se limpia y se aterriza en el inicio limpio —
  // el script jamás muere en la primera línea.
  {
    let w = null, exploto = false;
    try { w = makeWorld(null, { storage: { "mk-session": "{esto no es json" } }); await flush(); } catch { exploto = true; }
    check("sesión corrupta (JSON roto): no explota y aterriza en el inicio limpio", !exploto && Boolean(w.doc.getElementById("home-name")));
    check("sesión corrupta: el valor inservible quedó limpiado", w.ls.getItem("mk-session") === "null");
  }
  {
    let w = null, exploto = false;
    try { w = makeWorld(null, { storage: { "mk-session": JSON.stringify({ role: "host", code: 5 }) } }); await flush(); } catch { exploto = true; }
    check("sesión con forma inválida (sin token): se descarta y se aterriza en el inicio limpio",
      !exploto && Boolean(w.doc.getElementById("home-name")) && w.ls.getItem("mk-session") === "null");
  }

  // Escenario 27: la vista de jugador del anfitrión cae en cada tick — el
  // estado principal se pinta igual; la vista extra jamás tumba la pantalla.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { playerViewThrows: true, storage: { "mk-name": "Parra" } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "judge",
      standings: [
        { place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "lobby" },
        { place: 2, id: 2, name: "Katia", points: 0, toWin: 20, status: "lobby" },
      ],
      playerCount: 2, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "lobby" },
    };
    await flush();
    check("vista de jugador caída: el estado principal se pinta igual (lobby con botones de modo)", Boolean(w.doc.getElementById("btn-mode-solo")));
    w.intervalCb();
    await flush();
    check("vista de jugador caída: los ticks siguientes tampoco tumban la pantalla", Boolean(w.doc.getElementById("btn-mode-solo")));
  }

  // Escenario 28: handleAudio LANZA en cada tick (el sospechoso de iOS:
  // audio.pause()/play() explotando en Safari) — la previa y la partida se
  // pintan igual, porque el audio corre envuelto y render() va siempre.
  {
    const w = makeWorld(null, { storage: { "mk-name": "Parra" }, audioThrows: true });
    await flush();
    await toStep2(w);
    w.lobbyState = {
      code: "SOLO", judgeCode: "JUDG", phase: "lobby", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "lobby" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: null, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null, round: null,
    };
    await w.doc.getElementById("btn-quick-solo").onclick();
    await flush();
    check("audio que lanza: la previa se pinta igual (handleAudio jamás bloquea el render)", Boolean(w.doc.getElementById("btn-quick-start")));
    w.intervalCb();
    await flush();
    check("audio que lanza: la previa sigue pintada tras otro tick", Boolean(w.doc.getElementById("btn-quick-start")));
  }
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { audioThrows: true, storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 60000, endsAt: T0 + 60000 }, soloResult: null,
      round: { category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    check("audio que lanza en cada tick: la partida se pinta igual (contador del HUD fijo)", Boolean(w.doc.getElementById("hud-clock")));
    w.intervalCb();
    await flush();
    check("audio que lanza en cada tick: la partida sigue pintada tras otro tick", Boolean(w.doc.getElementById("hud-clock")));
  }

  // Escenario 29 (v7): cada pantalla/ronda nueva abre HASTA ARRIBA. La
  // vista conservaba el desplazamiento de la pantalla anterior a través
  // de las reconstrucciones y «la letra salía a la mitad», cortada bajo
  // la barra del navegador (Luis): había que subir para leerla entera.
  // Regla nueva: al construirse una pantalla nueva se hace scroll a 0
  // (la firma de pantalla incluye la ronda: cada ronda y cada apertura
  // del quiz cuentan como pantalla nueva), y ya NO se persigue ninguna
  // zona con scrollIntoView (la nota 2 lo pedía cuando la pila era
  // larga; con la pila de una sola pantalla el quiz cabe a la vista).
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const base = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    w.lobbyState = { ...base, round: { category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a" } };
    await flush();
    const tops = () => w.scrolls.filter((s) => s.type === "top").length;
    check("scroll arriba: la pantalla de juego nueva se abrió hasta arriba (scroll a 0 al construirla)", tops() >= 1);
    check("scroll arriba: jamás se persigue una zona con scrollIntoView (nada de bajar hasta el quiz)", !w.scrolls.some((s) => s.id === "quiz-panel"));
    const t0 = tops();
    w.intervalCb();
    await flush();
    check("scroll arriba: los ticks de la misma pantalla no mueven el scroll", tops() === t0);
    w.lobbyState = { ...base, round: { category: "escucha", stage: "answer", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a", options: { title: ["A", "B", "C", "D"], artist: ["E", "F", "G", "H"] } } };
    w.intervalCb();
    await flush();
    check("scroll arriba: al abrirse el quiz (pantalla nueva) la vista vuelve hasta arriba, con el reto a la vista",
      tops() > t0 && Boolean(w.doc.getElementById("quiz-panel")));
    const t1 = tops();
    w.intervalCb();
    await flush();
    check("scroll arriba: con el quiz abierto, los ticks tampoco mueven el scroll", tops() === t1);
  }

  // Escenario 30 (nota 8): el maratón se pinta como quiz DIRECTO — la
  // pregunta trae su material y sus 4 opciones de inmediato, SIN disco —
  // y tocar una opción manda la respuesta a /api/answer.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "marathon",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null,
      marathon: { questionNumber: 1, lives: 3 },
      round: { category: "foto", stage: "open", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null, decade: null }, startedAt: T0, photo: "https://example.com/actor.jpg", fotoVariant: "actor", sceneType: null, options: { artist: ["Ariana Grande", "Ariana Pérez", "Arianda Grande", "Ariana Grandi"] }, ask: "artist", family: "foto-artist" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    check("maratón: la pregunta se pinta con sus 4 opciones DE INMEDIATO", w.appEl.querySelectorAll(".m-opt").length === 4);
    check("maratón: NO hay disco (quiz puro, sin buzz)", !w.doc.getElementById("disc"));
    check("maratón: se ven las 3 vidas y la pregunta es «¿Quién la protagoniza?»",
      w.appEl._html.includes("❤️❤️❤️") && w.appEl._html.includes("¿Quién la protagoniza?"));
    const opt = w.appEl.querySelectorAll(".m-opt").find((b) => b.dataset.opt === "Ariana Grande");
    check("maratón: la opción correcta está entre las 4", Boolean(opt));
    await opt.onclick();
    await flush();
    check("maratón: tocar una opción manda la respuesta a /api/answer con la pregunta (startedAt)",
      w.apiCalls.some((c) => c.url.startsWith("/api/answer") && c.body.choice === "Ariana Grande" && c.body.startedAt === T0));
  }

  // Escenario 31 (nota 3, lado cliente): si el envío del quiz FALLA, el
  // error se pinta EN EL PANEL (cero alert: el harness lo convertiría en
  // excepción), las elecciones se conservan marcadas y el botón se
  // rehabilita; al «curar» el fallo y reintentar, el envío sale y el error
  // se va. El avance del servidor es atómico al calificar: lo que no puede
  // pasar es un fallo invisible que deje la ronda clavada sin salida.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" }, failAt: "confirm" });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "escucha", stage: "answer", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a", options: { title: ["T1", "T2", "T3", "T4"], artist: ["A1", "A2", "A3", "A4"] } },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    check("quiz: el panel se pinta con el botón Confirmar deshabilitado hasta elegir todo",
      Boolean(w.doc.getElementById("btn-quiz-confirm")) && w.doc.getElementById("btn-quiz-confirm").disabled === true);
    const clickOpt = async (part, text) => {
      const b = w.appEl.querySelectorAll(".opt").find((x) => x.dataset.part === part && x.dataset.opt === text);
      await b.onclick();
      await flush();
    };
    await clickOpt("title", "T2");
    await clickOpt("artist", "A3");
    check("quiz: con todo elegido, Confirmar se habilita", w.doc.getElementById("btn-quiz-confirm").disabled === false);
    await w.doc.getElementById("btn-quiz-confirm").onclick();
    await flush();
    check("quiz fallido: el error se pinta EN EL PANEL (nada de alert invisible)",
      w.appEl._html.includes("No se pudo enviar tu respuesta"));
    check("quiz fallido: las elecciones se conservan marcadas para reintentar",
      w.appEl.querySelectorAll(".opt").filter((b) => (b.className || "").includes("on")).length === 2);
    check("quiz fallido: el botón Confirmar se rehabilitó", w.doc.getElementById("btn-quiz-confirm").disabled === false);
    w.failAt = null; // la red «vuelve»
    await w.doc.getElementById("btn-quiz-confirm").onclick();
    await flush();
    check("quiz reintentado: el segundo envío sí salió a /api/confirm",
      w.apiCalls.filter((c) => c.url.startsWith("/api/confirm")).length === 2);
    check("quiz reintentado: el error desapareció del panel", !w.appEl._html.includes("No se pudo enviar tu respuesta"));
  }

  // ---------- v20261217-5: atorón reproducido, handshake, salón, HUD ----------
  // El atorón que Luis sufrió «varias veces» la noche del 2026-12-17 tras
  // responder (también ya con el audio bien): en la v4 NINGÚN fetch tenía
  // timeout, así que una petición que la red del iPhone dejaba colgada (ni
  // resuelve ni rechaza) clavaba el envío para siempre — Confirmar en
  // «Enviando…» eterno, opciones del maratón muertas, o el polling muerto
  // sin banner con el servidor ya avanzado. Reproducido en el harness con
  // peticiones que nunca se asientan; la v5 aborta a los 5 s y el fallo
  // fluye por los cauces visibles. Los escenarios 32–34 lo prueban.

  // Escenario 32 (atorón timed): /api/confirm se cuelga tras responder —
  // a los ~5 s el timeout lo aborta, el error se pinta EN EL PANEL, las
  // elecciones se conservan y Confirmar se rehabilita; al «volver» la red,
  // el reintento sale.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" }, hangAt: "confirm" });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "escucha", stage: "answer", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a", options: { title: ["T1", "T2", "T3", "T4"], artist: ["A1", "A2", "A3", "A4"] } },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    const clickOpt = async (part, text) => { const b = w.appEl.querySelectorAll(".opt").find((x) => x.dataset.part === part && x.dataset.opt === text); await b.onclick(); await flush(); };
    await clickOpt("title", "T2");
    await clickOpt("artist", "A3");
    w.doc.getElementById("btn-quiz-confirm").onclick(); // SIN await: el envío queda colgado
    await flush();
    check("atorón: con el confirm colgado, el botón queda enviando (deshabilitado)", w.doc.getElementById("btn-quiz-confirm").disabled === true);
    await new Promise((r) => setTimeout(r, 5600)); // el timeout de transporte (5 s) aborta el envío
    await flush();
    check("atorón: a los ~5 s el error se pinta EN EL PANEL (el juego NO se queda trabado)", w.appEl._html.includes("No se pudo enviar tu respuesta"));
    check("atorón: las elecciones se conservan marcadas tras el aborto", w.appEl.querySelectorAll(".opt").filter((b) => (b.className || "").includes("on")).length === 2);
    check("atorón: Confirmar se rehabilitó para reintentar", w.doc.getElementById("btn-quiz-confirm").disabled === false);
    w.hangAt = null; // la red «vuelve»
    await w.doc.getElementById("btn-quiz-confirm").onclick();
    await flush();
    check("atorón: el reintento sí salió a /api/confirm", w.apiCalls.filter((c) => c.url.startsWith("/api/confirm")).length === 2);
    check("atorón: tras el reintento el error desapareció", !w.appEl._html.includes("No se pudo enviar tu respuesta"));
  }

  // Escenario 33 (atorón maratón): /api/answer se cuelga al responder —
  // el timeout libera el envío, el error se pinta y las opciones reviven.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" }, hangAt: "answer" });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "marathon",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null,
      marathon: { questionNumber: 1, lives: 3 },
      round: { category: "foto", stage: "open", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg", options: { artist: ["Ariana Grande", "Ariana Pérez", "Arianda Grande", "Ariana Grandi"] }, ask: "artist" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    w.appEl.querySelectorAll(".m-opt")[0].onclick(); // SIN await: la respuesta queda colgada
    await flush();
    check("atorón maratón: con el answer colgado, las opciones quedan deshabilitadas", w.appEl.querySelectorAll(".m-opt")[0].disabled === true);
    await new Promise((r) => setTimeout(r, 5600));
    await flush();
    check("atorón maratón: a los ~5 s el error se pinta en el panel", w.appEl._html.includes("No se pudo enviar"));
    check("atorón maratón: las opciones se rehabilitaron (ya no hay atorón)", w.appEl.querySelectorAll(".m-opt")[0].disabled === false);
  }

  // Escenario 34 (polling muerto): /api/state se cuelga a mitad de la
  // partida — el timeout lo aborta, el banner de conexión se pinta EN la
  // pantalla de juego (la v4 ni siquiera tenía el slot ahí) y al volver la
  // red el banner se limpia solo.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "foto", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    await flush();
    check("polling: la partida se pintó antes del corte", Boolean(w.doc.getElementById("hud-clock")));
    w.hangState = true; // la red se cae
    w.intervalCb(); // este tick queda colgado…
    await new Promise((r) => setTimeout(r, 5600)); // …hasta que el timeout lo aborta
    await flush();
    const slot = w.doc.getElementById("entry-error");
    const msg = w.doc.getElementById("entry-error-msg");
    check("polling muerto: el banner «Se cortó la conexión» SÍ se ve en la pantalla de juego",
      Boolean(slot) && slot.className === "" && Boolean(msg) && (msg.textContent || "").includes("Se cortó"));
    w.hangState = false; // la red vuelve
    w.intervalCb();
    await flush();
    check("polling: al volver la red, el banner se limpia solo", w.doc.getElementById("entry-error").className === "hidden");
  }

  // Escenario 35 (handshake anti-caché): el servidor anuncia una versión
  // distinta → la app se recarga sola UNA vez anunciándolo; si la marca de
  // «ya recargué» existe, no hay bucle: queda un aviso persistente.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "solo", serverVersion: "v9999-test",
      standings: [], playerCount: 1, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
    };
    await flush();
    check("handshake: con versión distinta, la app anuncia «Actualizando a la versión nueva…»", w.appEl._html.includes("Actualizando a la versión nueva"));
    await new Promise((r) => setTimeout(r, 900)); // la recarga sale a los 700 ms
    check("handshake: la app se recarga sola a la URL con ?v= nuevo", /[?&]v=\d+/.test(w.sandbox.location.href || ""));
    check("handshake: la marca anti-bucle quedó guardada", w.ls.getItem("mk-update-to") === "v9999-test");
  }
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", name: "Parra" }, { storage: { "mk-name": "Parra", "mk-update-to": "v9999-test" } });
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "lobby", mode: "solo", serverVersion: "v9999-test",
      standings: [], playerCount: 1, kingId: null, challengerId: null, queue: [],
      announcement: "", winner: null, startedAt: null, elapsedMs: null, newRecords: null,
      duel: null, solo: null, soloResult: null, round: null,
    };
    await flush();
    check("handshake sin bucle: ya recargado una vez, NO se vuelve a recargar (el lobby se pinta)", Boolean(w.doc.getElementById("btn-mode-solo")) && !/[?&]v=\d+/.test(w.sandbox.location.href || ""));
    const slot = w.doc.getElementById("entry-error");
    check("handshake sin bucle: queda el aviso persistente de versión nueva en pantalla",
      Boolean(slot) && slot.className === "" && (w.doc.getElementById("entry-error-msg").textContent || "").includes("versión nueva"));
  }

  // Escenario 36 (audio, seguro): el Escucha #2 y #3 SÍ arrancan — en el
  // maratón cada pregunta recibe su src + load() + play() (la v4 ni
  // asignaba el src desde la 2ª por la colisión de clave), y en el timed
  // con iOS estricto el play() sin gesto muere pero el siguiente toque del
  // jugador revive la ronda vigente (recuperación por gesto).
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const mq = (q, category, ask) => ({
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "marathon",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null,
      marathon: { questionNumber: q, lives: 3 },
      round: { category, stage: "open", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null, decade: null }, startedAt: T0 + (q - 1) * 12000, previewUrl: "https://example.com/q" + q + ".m4a", lyric: "frase de prueba bien visible", photo: "https://example.com/f.jpg", fotoVariant: "actor", sceneType: null, options: { [ask]: ["O1", "O2", "O3", "O4"] }, ask },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    });
    for (const [q, cat, ask] of [[1, "escucha", "title"], [2, "frase", "title"], [3, "foto", "artist"], [4, "escucha", "artist"], [5, "frase", "title"], [6, "foto", "artist"], [7, "escucha", "title"]]) {
      w.lobbyState = mq(q, cat, ask);
      w.intervalCb(); await flush();
      w.advance(12000);
    }
    const srcN = (frag) => w.audioLog.filter((e) => e.ev === "src" && String(e.src).includes(frag)).length;
    const loadN = (frag) => w.audioLog.filter((e) => e.ev === "load" && String(e.src).includes(frag)).length;
    const okN = (frag) => w.audioLog.filter((e) => e.ev === "play-ok" && String(e.src).includes(frag)).length;
    check("audio maratón: la 2ª pregunta de Escucha (P4) recibe src + load() + play()", srcN("q4.m4a") >= 1 && loadN("q4.m4a") >= 1 && okN("q4.m4a") >= 1);
    check("audio maratón: la 3ª pregunta de Escucha (P7) recibe src + load() + play()", srcN("q7.m4a") >= 1 && loadN("q7.m4a") >= 1 && okN("q7.m4a") >= 1);
  }
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" }, iosStrict: true });
    const T0 = w.now;
    const ts = (n, category) => ({
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: n, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category, stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt: T0 + (n - 1) * 15000, previewUrl: "https://example.com/song" + n + ".m4a", lyric: "frase", photo: "https://example.com/f.jpg" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    });
    w.lastGestureAt = T0; // el toque en «¡A jugar!» acaba de ocurrir
    w.lobbyState = ts(1, "escucha");
    await flush();
    const okN = (frag) => w.audioLog.filter((e) => e.ev === "play-ok" && String(e.src).includes(frag)).length;
    const rejN = (frag) => w.audioLog.filter((e) => e.ev === "play-REJECT" && String(e.src).includes(frag)).length;
    check("audio iOS: la 1ª canción (pegada al gesto) sí suena", okN("song1.m4a") >= 1);
    w.lobbyState = ts(2, "frase"); w.intervalCb(); await flush();
    w.advance(11000); w.intervalCb(); await flush();
    w.lobbyState = ts(3, "foto"); w.intervalCb(); await flush();
    w.advance(11000); w.intervalCb(); await flush();
    w.lobbyState = ts(4, "escucha"); w.intervalCb(); await flush(); // llega por polling, sin gesto reciente
    check("audio iOS: la 2ª Escucha recibe src + load() pero el play() automático muere sin gesto (física de iOS)",
      w.audioLog.some((e) => e.ev === "src" && String(e.src).includes("song4.m4a")) && w.audioLog.some((e) => e.ev === "load" && String(e.src).includes("song4.m4a")) && rejN("song4.m4a") >= 1 && okN("song4.m4a") === 0);
    w.pointerDown(); // el siguiente toque del jugador, donde sea
    await flush();
    check("audio iOS: el toque revive el audio de la ronda vigente (recuperación por gesto)", okN("song4.m4a") >= 1);
  }

  // Escenario 37 (salón): tras una partida que implanta récord, la final
  // pinta el anuncio Y la tarjeta del salón fresca; al salir a los modos,
  // la tarjeta muestra el valor nuevo SIN recargar la página; y la carrera
  // del nodo desprendido ya no deja la tarjeta en «Cargando…».
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" },
      { storage: { "mk-name": "Parra" }, records: { bestStreak: { value: 4, name: "Parra" }, mostCorrect: { value: 9, name: "Parra" }, mostMarathon: null } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "finished", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 9, toWin: 11, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0 - 120000, elapsedMs: 120000, duel: null,
      solo: { songNumber: 8, durationMs: 120000, endsAt: T0 - 1000 },
      soloResult: [{ id: 1, name: "Parra", correct: 9, attempted: 11, points: 9 }],
      newRecords: [{ type: "game", record: true, mostCorrect: 9, name: "Parra" }],
      round: null, me: { id: 1, name: "Parra", points: 9, toWin: 11, status: "solo" },
    };
    await flush();
    check("salón: la final pinta el anuncio «¡Implantaste un récord!» de ESA partida", w.appEl._html.includes("Implantaste un récord"));
    check("salón: la final trae la tarjeta del salón y el sello de versión v20261217-8",
      Boolean(w.doc.getElementById("records-card")) && w.appEl._html.includes("v20261217-8"));
    if (w.recordsResolve) w.recordsResolve();
    await flush();
    check("salón: la tarjeta DE LA FINAL muestra el 9 fresco del servidor",
      String(w.doc.getElementById("records-card").innerHTML || "").includes(">9<"));
    await w.doc.getElementById("btn-leave").onclick(); // Salir → paso 1
    await flush();
    w.doc.getElementById("btn-name-continue").onclick(); // → paso 2 (modos)
    await flush();
    w.records = { bestStreak: { value: 4, name: "Parra" }, mostCorrect: { value: 9, name: "Parra" }, mostMarathon: { value: 5, name: "Parra" } };
    if (w.recordsResolve) w.recordsResolve();
    await flush();
    const cardHtml = String(w.doc.getElementById("records-card").innerHTML || "");
    check("salón: la tarjeta de modos muestra el salón nuevo (9 y el maratón 5) SIN recargar la página",
      cardHtml.includes(">9<") && cardHtml.includes(">5<"));
  }
  {
    const w = makeWorld(null, { storage: { "mk-name": "Parra" }, records: { bestStreak: null, mostCorrect: { value: 9, name: "Parra" }, mostMarathon: null } });
    await flush();
    await toStep2(w); // loadRecords queda en vuelo
    w.doc.getElementById("btn-group").onclick(); // la pantalla se RECONSTRUYE antes de que el salón responda
    await flush();
    if (w.recordsResolve) w.recordsResolve();
    await flush();
    const cardHtml = String(w.doc.getElementById("records-card").innerHTML || "");
    check("salón sin carrera: la respuesta tras una reconstrucción SÍ llega a la tarjeta visible (nada de «Cargando…» eterno)",
      cardHtml.includes(">9<") && !cardHtml.includes("Cargando…"));
  }

  // Escenario 38 (HUD fijo + layout chico, nota 2): el contador general
  // vive fijo arriba a la derecha y los puntos abajo a la izquierda, se
  // actualizan EN SITIO con los ticks (cero reconstrucciones), el disco se
  // encoge a miniatura con el quiz abierto y el CSS trae los tamaños
  // reducidos (el harness no tiene motor de layout: se verifica por
  // construcción — clases, reglas y actualización en sitio).
  {
    const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
    check("layout: la claqueta (buzzer) es min(170px, 48vw) y ya NO es un círculo", /\.disc\s*\{[^}]*width:\s*min\(170px,\s*48vw\)/.test(css) && /\.disc\s*\{[^}]*border-radius:\s*14px/.test(css));
    check("layout: la claqueta mini (quiz abierto) es min(104px, 30vw)", /\.disc\.mini\s*\{[^}]*width:\s*min\(104px,\s*30vw\)/.test(css));
    check("claqueta: la banda superior trae las rayas diagonales de claqueta de cine", /\.disc::before\s*\{[^}]*repeating-linear-gradient\(45deg/.test(css) && /\.disc\.spinning::before\s*\{[^}]*animation:\s*clap/.test(css));
    check("póster tapado: la imagen va con zoom 1.6 y las bandas borrosas del 38% arriba y abajo",
      /\.poster-img\s*\{[^}]*transform:\s*scale\(1\.6\)/.test(css) && /\.poster-band\s*\{[^}]*height:\s*38%/.test(css) && /\.poster-band\s*\{[^}]*backdrop-filter:\s*blur/.test(css) && /\.poster-wrap\s*\{[^}]*aspect-ratio:\s*2 \/ 3/.test(css));
    check("layout: la foto se topa a 30vh de pantalla", /\.photo\s*\{[^}]*max-height:\s*30vh/.test(css));
    check("layout v7: el reloj gigante en flujo desapareció del CSS (el reloj vive solo en el HUD fijo)", !/\.big-timer\s*\{/.test(css));
    check("layout v7: el contenedor de juego se ajusta al viewport dinámico (100dvh + safe-area arriba)",
      /#app\.in-game\s*\{[^}]*min-height:\s*100dvh/.test(css) && /#app\.in-game\s*\{[^}]*safe-area-inset-top/.test(css));
    check("layout v7: al responder, el reto se miniaturiza (foto topada a 14vh)", /\.challenge-mini \.photo\s*\{[^}]*max-height:\s*14vh/.test(css));
    check("layout v7: la cabecera en partida de la pantalla principal es una línea chica (.room-line)", /\.room-line\s*\{/.test(css));
    check("buzz v7: el CSS trae el marco verde del ganador y el rojo de los demás (pantalla y disco)",
      /\.buzz-glow\.buzz-win/.test(css) && /\.buzz-glow\.buzz-lose/.test(css) && /\.disc\.buzz-win/.test(css) && /\.disc\.buzz-lose/.test(css));
    check("HUD: las pastillas son position: fixed", /\.hud\s*\{[^}]*position:\s*fixed/.test(css));
    check("HUD: arriba a la derecha (hud-tr) y abajo a la izquierda (hud-bl)",
      /\.hud-tr\s*\{[^}]*top:[^}]*right:/.test(css) && /\.hud-bl\s*\{[^}]*bottom:[^}]*left:/.test(css));
    check("HUD: las pastillas no estorban toques (pointer-events: none)", /\.hud\s*\{[^}]*pointer-events:\s*none/.test(css));
  }
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const base = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    w.lobbyState = { ...base, round: { category: "foto", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg" } };
    await flush();
    check("HUD: en la partida existen el contador fijo y los puntos fijos",
      Boolean(w.doc.getElementById("hud-clock")) && Boolean(w.doc.getElementById("hud-points")) && w.appEl._html.includes("⭐ 0 pts"));
    check("HUD: la pantalla de juego lleva la clase compacta in-game", w.appEl.classList.contains("in-game"));
    const n0 = w.renders();
    w.advance(3000);
    w.intervalCb();
    await flush();
    check("HUD: el contador bajó a ⏱️ 1:57 EN SITIO (cero reconstrucciones)",
      w.doc.getElementById("hud-clock").textContent === "⏱️ 1:57" && w.renders() === n0);
    w.lobbyState = { ...w.lobbyState, me: { ...w.lobbyState.me, points: 7 }, standings: [{ place: 1, id: 1, name: "Parra", points: 7, toWin: 13, status: "solo" }] };
    w.intervalCb();
    await flush();
    check("HUD: los puntos subieron a ⭐ 7 pts EN SITIO (cero reconstrucciones)",
      w.doc.getElementById("hud-points").textContent === "⭐ 7 pts" && w.renders() === n0);
    w.lobbyState = { ...base, round: { category: "escucha", stage: "answer", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a", options: { title: ["A", "B", "C", "D"], artist: ["E", "F", "G", "H"] } } };
    w.intervalCb();
    await flush();
    const disc = w.doc.getElementById("disc");
    check("layout: con el quiz abierto el disco usa el tamaño mini", Boolean(disc) && (disc.className || "").includes("mini"));
    check("layout: el quiz y su Confirmar están en pantalla junto al disco mini, y la pantalla abrió hasta arriba (v7)",
      Boolean(w.doc.getElementById("btn-quiz-confirm")) && w.scrolls.some((s) => s.type === "top"));
  }
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "marathon",
      standings: [{ place: 1, id: 1, name: "Parra", points: 2, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null,
      marathon: { questionNumber: 3, lives: 2 },
      round: { category: "foto", stage: "open", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg", options: { artist: ["A", "B", "C", "D"] }, ask: "artist" },
      me: { id: 1, name: "Parra", points: 2, toWin: 20, status: "solo" },
    };
    await flush();
    check("HUD maratón: el contador general fijo trae las vidas y la pregunta (❤️❤️🖤 · P3)",
      w.appEl._html.includes("❤️❤️🖤 · P3") && Boolean(w.doc.getElementById("hud-clock")));
    check("HUD maratón: los puntos fijos son los aciertos (✅ 2 aciertos)", w.appEl._html.includes("✅ 2 aciertos"));
  }

  // Escenario 39 (toque comido): con un dedo apoyado, un cambio de estado
  // NO reconstruye la pantalla (el nodo tocado sobreviviría al click); al
  // soltar, la reconstrucción aplazada llega sola.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const base = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "foto", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    w.lobbyState = base;
    await flush();
    const n0 = w.renders();
    w.pointerDown(); // el dedo baja sobre la pantalla…
    w.lobbyState = { ...base, announcement: "¡Cambio a mitad del toque!" };
    w.intervalCb(); // …y justo entonces llega un estado que cambiaría la pantalla
    await flush();
    check("toque comido: con el dedo apoyado NO se reconstruye (el click sobrevive)", w.renders() === n0 && !w.appEl._html.includes("Cambio a mitad del toque"));
    w.pointerUp();
    await new Promise((r) => setTimeout(r, 600)); // la reconstrucción aplazada (400 ms) llega sola
    await flush();
    check("toque comido: al soltar, la pantalla sí se actualiza con el estado nuevo",
      w.renders() > n0 && w.appEl._html.includes("Cambio a mitad del toque"));
  }

  // ---------- v20261217-6: el disco jamás desaparece (arreglo A + pvSig) ----------
  // El caso de Luis (2026-12-17, salas HQSM/TCBQ, UNA pantalla, Mac/Chrome):
  // pica el disco → responde MAL → sale el anuncio «¡PARRA apretó y no
  // supo!», la siguiente canción arranca… y el disco ya no vuelve: «deja
  // de haber juego». La sección del jugador (disco/quiz/HUD) se pintaba
  // SOLO desde el playerView (un fetch extra): si ese fetch fallaba en el
  // tick que construía la pantalla y no había vista guardada, la sección
  // nacía muerta — y como la firma de render no incluía el playerView,
  // cuando el fetch se curaba el cliente concluía «misma pantalla» y la
  // sección no volvía NUNCA (reproducido tal cual contra la v5). La v6:
  // la firma incluye la identidad del playerView (pvSig), el disco se
  // pinta desde la vista efectiva (real o sintetizada del propio estado
  // del anfitrión) y el quiz — que vive en ESA misma pantalla — llega con
  // la vista real en cuanto el fetch respira.

  // Escenario 40 (flujo combinado COMPLETO, dos errores seguidos): buzz →
  // quiz con sus preguntas en la vista combinada → confirm erróneo → la
  // ronda siguiente trae disco → buzz → quiz de la categoría → otro error
  // → la subsiguiente TAMBIÉN trae disco.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra", playerId: 1 }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const mkStates = (songNumber, roundHost, roundPv, points, announcement = "") => {
      const base = {
        code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
        standings: [{ place: 1, id: 1, name: "Parra", points, toWin: 20 - points, status: "solo" }], playerCount: 1,
        kingId: null, challengerId: null, queue: [], announcement, winner: null,
        startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
        solo: { songNumber, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      };
      w.lobbyState = { ...base, round: roundHost };
      w.playerState = { ...base, round: roundPv, me: { id: 1, name: "Parra", points, toWin: 20 - points, status: "solo" } };
    };
    const R = (over) => ({ category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: w.now, ...over });
    mkStates(1, R({ previewUrl: "https://example.com/1.m4a" }), R({}), 0);
    await flush();
    check("combinada: la ronda 1 trae disco activo y HUD en la vista de pantalla principal",
      Boolean(w.doc.getElementById("disc")) && w.doc.getElementById("disc").disabled === false && Boolean(w.doc.getElementById("hud-clock")));
    // Buzz: el servidor abre el quiz SOLO en la vista de jugador.
    await w.tap(w.doc.getElementById("disc"));
    mkStates(1, R({ stage: "answer", answererId: 1, answererName: "Parra", previewUrl: "https://example.com/1.m4a" }),
      R({ stage: "answer", answererId: 1, answererName: "Parra", options: { title: ["T1", "T2", "T3", "T4"], artist: ["A1", "A2", "A3", "A4"] } }), 0);
    w.intervalCb(); await flush();
    check("combinada: tras el buzz el QUIZ se pinta en la misma pantalla (Escucha: título y artista, 8 opciones)",
      Boolean(w.doc.getElementById("quiz-panel")) && w.appEl.querySelectorAll(".opt").length === 8 && Boolean(w.doc.getElementById("btn-quiz-confirm")));
    check("combinada: con el quiz abierto el disco sigue presente (mini)", (w.doc.getElementById("disc").className || "").includes("mini"));
    // Respuesta ERRÓNEA: se marcan dos opciones y se confirma; el servidor
    // avanza con anuncio de penalización y −1.
    const clickOpt = async (part, text) => { const b = w.appEl.querySelectorAll(".opt").find((x) => x.dataset.part === part && x.dataset.opt === text); await b.onclick(); await flush(); };
    await clickOpt("title", "T2");
    await clickOpt("artist", "A3");
    await w.tap(w.doc.getElementById("btn-quiz-confirm"));
    check("combinada: el confirm salió al servidor", w.apiCalls.filter((c) => c.url.startsWith("/api/confirm")).length === 1);
    w.advance(15000);
    mkStates(2, R({ category: "frase", lyric: "frase de la segunda", startedAt: w.now }), R({ category: "frase", lyric: "frase de la segunda", startedAt: w.now }), -1, "¡Parra apretó y no supo! Pierde 1 punto.");
    w.intervalCb(); await flush();
    check("combinada: tras el error se ve el anuncio de penalización", w.appEl._html.includes("apretó y no supo"));
    check("combinada: tras el error la ronda siguiente TRAE DISCO activo (el bug de Luis)",
      Boolean(w.doc.getElementById("disc")) && w.doc.getElementById("disc").disabled === false);
    check("combinada: el HUD de puntos marca el −1", w.appEl._html.includes("⭐ -1 pts"));
    // Segunda ronda (letra): buzz → el quiz pregunta SOLO el título.
    await w.tap(w.doc.getElementById("disc"));
    mkStates(2, R({ category: "frase", lyric: "frase de la segunda", stage: "answer", answererId: 1, answererName: "Parra", startedAt: w.now }),
      R({ category: "frase", stage: "answer", answererId: 1, answererName: "Parra", startedAt: w.now, options: { title: ["U1", "U2", "U3", "U4"] } }), -1, "¡Parra apretó y no supo! Pierde 1 punto.");
    w.intervalCb(); await flush();
    check("combinada: el quiz de Frase trae SOLO la pregunta de título (4 opciones)",
      Boolean(w.doc.getElementById("quiz-panel")) && w.appEl.querySelectorAll(".opt").length === 4 && w.appEl.querySelectorAll(".opt").every((b) => b.dataset.part === "title"));
    await clickOpt("title", "U2");
    await w.tap(w.doc.getElementById("btn-quiz-confirm"));
    w.advance(15000);
    mkStates(3, R({ category: "foto", photo: "https://example.com/f.jpg", startedAt: w.now }), R({ category: "foto", photo: "https://example.com/f.jpg", startedAt: w.now }), -2, "¡Parra apretó y no supo! Pierde 1 punto.");
    w.intervalCb(); await flush();
    check("combinada: tras el SEGUNDO error, la subsiguiente también trae disco activo",
      Boolean(w.doc.getElementById("disc")) && w.doc.getElementById("disc").disabled === false);
  }

  // Escenario 41 (playerView fallando intermitente): el disco se pinta
  // desde el estado del anfitrión (síntesis) aunque el fetch extra muera —
  // y cuando el fetch se cura, el quiz APARECE solo (pvSig), sin recargar.
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra", playerId: 1 }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const base = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 3, toWin: 17, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
    };
    const R = (over) => ({ category: "escucha", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, ...over });
    w.lobbyState = { ...base, round: R({ previewUrl: "https://example.com/1.m4a" }) };
    w.playerState = { ...base, round: R({}), me: { id: 1, name: "Parra", points: 3, toWin: 17, status: "solo" } };
    w.failPlayerView = true; // el fetch extra nace muerto (recarga a media ronda)
    await flush();
    check("pv caído: el disco SE PINTA igual (síntesis desde el estado del anfitrión) y está activo",
      Boolean(w.doc.getElementById("disc")) && w.doc.getElementById("disc").disabled === false);
    check("pv caído: el HUD fijo también se pinta", Boolean(w.doc.getElementById("hud-clock")) && Boolean(w.doc.getElementById("hud-points")));
    await w.tap(w.doc.getElementById("disc")); // el disco sintetizado SÍ pica
    w.lobbyState = { ...base, round: R({ stage: "answer", answererId: 1, answererName: "Parra", previewUrl: "https://example.com/1.m4a" }) };
    w.playerState = { ...base, round: R({ stage: "answer", answererId: 1, answererName: "Parra", options: { title: ["T1", "T2", "T3", "T4"], artist: ["A1", "A2", "A3", "A4"] } }), me: { id: 1, name: "Parra", points: 3, toWin: 17, status: "solo" } };
    w.intervalCb(); await flush();
    check("pv caído tras el buzz: el disco sigue presente (mini) aunque el quiz aún no pueda pintarse",
      Boolean(w.doc.getElementById("disc")) && !w.doc.getElementById("quiz-panel"));
    w.failPlayerView = false; // el fetch se cura
    w.intervalCb(); await flush();
    check("pv curado: el quiz APARECE solo al siguiente tick (pvSig), sin recargar la página",
      Boolean(w.doc.getElementById("quiz-panel")) && Boolean(w.doc.getElementById("btn-quiz-confirm")));
  }

  // Escenario 42 (puntero pegado): si el pointerup se pierde, el
  // aplazamiento de render NO es eterno — a los 1.5 s se reconstruye
  // igual, y mientras tanto los relojes corren por tickUpdate (la v5
  // aplazaba en bucle: pantalla y reloj congelados, sin banner).
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const base = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "foto", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    w.lobbyState = base;
    await flush();
    const n0 = w.renders();
    w.pointerDown(); // el dedo baja… y el pointerup se pierde (nunca se llama pointerUp)
    w.advance(1000);
    w.lobbyState = { ...base, announcement: "¡Cambio con el dedo pegado!" };
    w.intervalCb(); await flush();
    check("puntero pegado: dentro del tope (1 s) aún no se reconstruye, pero el reloj del HUD SÍ avanzó en sitio",
      w.renders() === n0 && !w.appEl._html.includes("Cambio con el dedo pegado") && w.doc.getElementById("hud-clock").textContent === "⏱️ 1:59");
    w.advance(1000); // el «dedo» lleva 2 s: pasó el tope de 1.5 s
    w.intervalCb(); await flush();
    check("puntero pegado: pasado el tope se reconstruye AUNQUE el dedo siga marcado (no hay congelamiento eterno)",
      w.renders() > n0 && w.appEl._html.includes("Cambio con el dedo pegado"));
  }

  // Escenario 43 (guarda de closeSong): si el cierre de la canción muerta
  // se pierde, la guarda «ya cerré esta ronda» se suelta y el siguiente
  // tick REINTENTA (la v5 la dejaba consumida: ronda abierta para siempre
  // si el servidor nunca recibió el cierre).
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "foto", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null }, startedAt: T0, photo: "https://example.com/artista.jpg" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    };
    w.failAt = "closeSong"; // el primer cierre se pierde (500)
    await flush();
    w.advance(11000); // la ronda expiró (10 s sin buzz)
    w.intervalCb(); await flush();
    check("guarda closeSong: el cierre se intentó una vez y falló", w.closeSongCalls === 1);
    w.failAt = null; // la red vuelve
    w.intervalCb(); await flush();
    check("guarda closeSong: la guarda se soltó y el cierre se REINTENTÓ al siguiente tick", w.closeSongCalls === 2);
    w.intervalCb(); await flush();
    check("guarda closeSong: tras el éxito no hay tercer intento (la guarda sí retiene)", w.closeSongCalls === 2);
  }

  // Escenario 44 (corona chistosa, feature de Luis): la pantalla final
  // corona al jugador según sus aciertos, con la escalera EXACTA aprobada.
  // Se verifican TODOS los bordes de rango (negativo, 0, 1, 3, 4, 6, 7, 9,
  // 10, 12, 13) en AMBOS modos solo (timed y maratón), en la vista
  // combinada; y un caso sin «me» en el estado del anfitrión (la corona
  // sale del resultado único / de la vista efectiva, no se pierde).
  {
    const cases = [
      [-2, "Apenas ve tráilers"], [0, "Apenas ve tráilers"],
      [1, "Palomero de domingo"], [3, "Palomero de domingo"],
      [4, "Cliente de videoclub"], [6, "Cliente de videoclub"],
      [7, "Cinéfilo de sillón"], [9, "Cinéfilo de sillón"],
      [10, "Crítico de cine de sobremesa"], [12, "Crítico de cine de sobremesa"],
      [13, "Scorsese conocedor"],
    ];
    for (const variant of ["timed", "marathon"]) {
      for (const [correct, title] of cases) {
        const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra", playerId: 1 }, { storage: { "mk-name": "Parra" } });
        const T0 = w.now;
        w.lobbyState = {
          code: "TEST", judgeCode: "JUDG", phase: "finished", mode: "solo", variant,
          standings: [{ place: 1, id: 1, name: "Parra", points: correct, toWin: 20, status: "solo" }], playerCount: 1,
          kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
          startedAt: T0 - 120000, elapsedMs: 120000, newRecords: null, duel: null,
          solo: variant === "timed" ? { songNumber: 9, durationMs: 120000, endsAt: T0 - 1000 } : null,
          marathon: variant === "marathon" ? { questionNumber: 9, lives: 0 } : null,
          soloResult: [{ id: 1, name: "Parra", correct, attempted: Math.max(0, correct) + 2, points: correct }],
          round: null, me: { id: 1, name: "Parra", points: correct, toWin: 20, status: "solo" },
        };
        await flush();
        check(`corona ${variant}: ${correct} aciertos -> «${title}»`, w.appEl._html.includes(title) && w.appEl._html.includes("crown-title"));
      }
    }
    // Sin «me» en el estado (así llega la vista real del anfitrión): la
    // corona del 13 sale igual, con su frase.
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra", playerId: 1 }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    w.lobbyState = {
      code: "TEST", judgeCode: "JUDG", phase: "finished", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 15, toWin: 5, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0 - 120000, elapsedMs: 120000, newRecords: null, duel: null,
      solo: { songNumber: 11, durationMs: 120000, endsAt: T0 - 1000 }, marathon: null,
      soloResult: [{ id: 1, name: "Parra", correct: 13, attempted: 15, points: 15 }],
      round: null,
    };
    await flush();
    check("corona: sin «me» en el estado del anfitrión, el 13 corona igual y con su frase",
      w.appEl._html.includes("Scorsese conocedor") && w.appEl._html.includes("Conoces cine que ni necesitas ver."));
  }

  // Escenario 45 (reskin negro + azul eléctrico): el dorado desapareció
  // del CSS, el fondo es negro puro, la onda va versionada y se apaga en
  // la pantalla de juego, y el acento vive centralizado en variables.
  {
    const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
    check("reskin: el dorado desapareció del CSS (ni su rgb ni variables --gold)", !css.includes("245, 197, 66") && !css.includes("--gold"));
    check("reskin: fondo negro puro y la onda referenciada con ?v= (anti-caché)", css.includes("--bg: #000") && css.includes("/wave-bg.webp?v=20261217-8"));
    check("reskin: la onda se apaga en la pantalla de juego", css.includes("in-game)::before"));
    check("reskin: el acento azul eléctrico vive en la variable central", css.includes("--accent: #31bfff"));
  }

  // ---------- v20261217-7: verde/rojo, pausa «Continuar», una pantalla ----------
  // Escenario 46 (duelos): al registrarse el buzz, el ganador se pinta
  // VERDE y el rival ROJO (sostenido mientras responde y durante la
  // pausa); la ronda resuelta NO avanza sola: la abre el «Continuar» del
  // verde, y solo el suyo (el rival no trae botón). La puerta de servidor
  // se prueba en el escenario de API del modo sin juez.
  {
    const T0 = Date.now();
    const duelState = (stage, meId, roundExtra = {}) => ({
      code: "DUEL", phase: "playing", mode: "nojudge", variant: "timed",
      standings: [
        { place: 1, id: 1, name: "Verde", points: 3, toWin: 17, status: "king" },
        { place: 2, id: 2, name: "Rojo", points: 1, toWin: 19, status: "challenger" },
      ],
      playerCount: 2, kingId: 1, challengerId: 2, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null,
      duel: { songNumber: 1, songsWon: { 1: 0, 2: 0 }, tiebreak: false, duelPoints: { 1: 0, 2: 0 }, kingName: "Verde", challengerName: "Rojo" },
      solo: null, marathon: null, soloResult: null,
      round: { category: "escucha", stage, answererId: stage === "open" ? null : 1, answererName: stage === "open" ? null : "Verde", firstBuzzerId: stage === "open" ? null : 1, awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a", ...roundExtra },
      me: meId === 1
        ? { id: 1, name: "Verde", points: 3, toWin: 17, status: "king" }
        : { id: 2, name: "Rojo", points: 1, toWin: 19, status: "challenger" },
    });
    // El ganador justo tras su buzz (stage answer):
    const wk = makeWorld({ role: "player", code: "DUEL", token: "ktok" });
    wk.lobbyState = duelState("answer", 1);
    await flush();
    check("verde: la vista del que ganó el buzz trae el marco y el banner VERDES (buzz-win)",
      wk.appEl._html.includes("buzz-glow buzz-win") && wk.appEl._html.includes("buzz-banner buzz-win"));
    check("verde: su disco también va en verde y nada de rojo en su pantalla",
      (wk.doc.getElementById("disc").className || "").includes("buzz-win") && !wk.appEl._html.includes("buzz-lose"));
    // El rival en el mismo instante:
    const wr = makeWorld({ role: "player", code: "DUEL", token: "rtok" });
    wr.lobbyState = duelState("answer", 2, { confirmAnswers: { title: "La Respuesta", artist: "El Artista" } });
    await flush();
    check("rojo: la vista del rival trae el marco y el banner ROJOS (buzz-lose), sin nada de verde",
      wr.appEl._html.includes("buzz-glow buzz-lose") && wr.appEl._html.includes("buzz-banner buzz-lose") && !wr.appEl._html.includes("buzz-win"));
    check("rojo: el disco del rival queda bloqueado (disabled) mientras el verde responde",
      wk.doc.getElementById("disc").disabled === true && wr.doc.getElementById("disc").disabled === true);
    check("rojo: el rival sí trae su panel de confirmación (él confirma lo que el verde dijo)",
      Boolean(wr.doc.getElementById("confirm-panel")));
    // La ronda se resuelve (done): la PAUSA — el verde conserva su color
    // y trae el «Continuar»; sin su toque, los ticks no abren nada.
    wk.lobbyState = duelState("done", 1, { answers: { title: "La Respuesta", artist: "El Artista" } });
    wk.intervalCb(); await flush();
    check("pausa: resuelta la ronda, el verde SIGUE en verde y trae su botón «Continuar»",
      wk.appEl._html.includes("buzz-win") && Boolean(wk.doc.getElementById("btn-continue")));
    const htmlDone = wk.appEl._html;
    for (let i = 0; i < 3; i++) { wk.intervalCb(); await flush(); }
    check("pausa: sin el toque de «Continuar», los ticks NO abren la siguiente canción (la vista no cambia)",
      wk.appEl._html === htmlDone && wk.lobbyState.duel.songNumber === 1);
    wr.lobbyState = duelState("done", 2, { answers: { title: "La Respuesta", artist: "El Artista" } });
    wr.intervalCb(); await flush();
    check("pausa: el rival NO trae botón «Continuar» (solo el verde abre la siguiente)",
      !wr.doc.getElementById("btn-continue") && wr.appEl._html.includes("buzz-lose"));
    await wk.doc.getElementById("btn-continue").onclick();
    await flush();
    check("pausa: el toque del verde salió a /api/continueRound con SU token",
      wk.apiCalls.some((c) => c.url.startsWith("/api/continueRound") && c.body.token === "ktok"));
    // Con el toque, el servidor abre la canción 2: ronda abierta, sin
    // colores de buzz y con el disco activo otra vez.
    wk.lobbyState = { ...duelState("open", 1), duel: { ...duelState("open", 1).duel, songNumber: 2 } };
    wk.intervalCb(); await flush();
    check("pausa: tras el «Continuar» la canción 2 abre limpia (sin buzz-glow) y con el disco activo",
      !wk.appEl._html.includes("buzz-glow") && wk.doc.getElementById("disc").disabled === false);
  }

  // Escenario 47 (layout v7, por construcción): durante la partida, las
  // vistas de jugador y combinada llevan SOLO reto + disco (+ quiz al
  // responder) + el HUD de las esquinas: nada de tabla de puntos, nada
  // del número gigante, nada del reloj gigante en flujo. La tabla vive
  // en la pantalla principal pura y en la final.
  {
    const T0 = Date.now();
    const soloState = (stage) => ({
      code: "SOLO", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 2, toWin: 18, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null,
      solo: { songNumber: 2, durationMs: 120000, endsAt: T0 + 120000 }, soloResult: null,
      round: { category: "escucha", stage, answererId: stage === "answer" ? 1 : null, answererName: stage === "answer" ? "Parra" : null, awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a", ...(stage === "answer" ? { options: { title: ["A", "B", "C", "D"], artist: ["E", "F", "G", "H"] } } : {}) },
      me: { id: 1, name: "Parra", points: 2, toWin: 18, status: "solo" },
    });
    const wp = makeWorld({ role: "player", code: "SOLO", token: "ptok" });
    wp.lobbyState = soloState("open");
    await flush();
    check("una pantalla (jugador, ronda abierta): HUD de esquinas presente y SIN tabla, SIN número gigante y SIN reloj en flujo",
      Boolean(wp.doc.getElementById("hud-clock")) && Boolean(wp.doc.getElementById("hud-points")) &&
      !wp.appEl._html.includes("Tabla de puntos") && !wp.appEl._html.includes("mypoints") && !wp.appEl._html.includes("big-timer"));
    wp.lobbyState = soloState("answer");
    wp.intervalCb(); await flush();
    check("una pantalla (jugador, respondiendo): el quiz está y el reto va en miniatura (challenge-mini), sin duplicados en flujo",
      Boolean(wp.doc.getElementById("quiz-panel")) && wp.appEl._html.includes("challenge-mini") &&
      !wp.appEl._html.includes("Tabla de puntos") && !wp.appEl._html.includes("mypoints"));
    const wh = makeWorld({ role: "host", code: "SOLO", token: "hosttok", playerToken: "ptok", playerId: 1, name: "Parra" }, { storage: { "mk-name": "Parra" } });
    wh.lobbyState = soloState("open");
    await flush();
    check("una pantalla (combinada): cabecera mínima de una línea (room-line), HUD presente y SIN tabla ni número gigante durante la partida",
      wh.appEl._html.includes("room-line") && !wh.appEl._html.includes('class="code"') && Boolean(wh.doc.getElementById("hud-clock")) &&
      !wh.appEl._html.includes("Tabla de puntos") && !wh.appEl._html.includes("mypoints") && !wh.appEl._html.includes("big-timer"));
    const wm = makeWorld({ role: "host", code: "DUEL", token: "hosttok" });
    wm.lobbyState = {
      code: "DUEL", judgeCode: "JUDG", phase: "playing", mode: "nojudge", variant: "timed",
      standings: [
        { place: 1, id: 1, name: "Uno", points: 0, toWin: 20, status: "king" },
        { place: 2, id: 2, name: "Dos", points: 0, toWin: 20, status: "challenger" },
      ],
      playerCount: 2, kingId: 1, challengerId: 2, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null,
      duel: { songNumber: 1, songsWon: { 1: 0, 2: 0 }, tiebreak: false, duelPoints: { 1: 0, 2: 0 }, kingName: "Uno", challengerName: "Dos" },
      solo: null, marathon: null, soloResult: null,
      round: { category: "escucha", stage: "open", answererId: null, answererName: null, firstBuzzerId: null, awarded: { title: null, artist: null }, startedAt: T0, previewUrl: "https://example.com/x.m4a" },
    };
    await flush();
    check("una pantalla (principal pura de grupo): la tabla SÍ vive aquí durante la partida (es su casa)",
      wm.appEl._html.includes("Tabla de puntos"));
    const wd = makeWorld({ role: "player", code: "DUEL", token: "ptok" });
    wd.lobbyState = { ...wm.lobbyState, me: { id: 1, name: "Uno", points: 0, toWin: 20, status: "king" } };
    await flush();
    check("una pantalla (jugador de duelo): trae el HUD de duelo (batalla y puntos) y ni tabla ni número gigante",
      Boolean(wd.doc.getElementById("hud-clock")) && wd.appEl._html.includes("⚔️ 0 — 0") &&
      !wd.appEl._html.includes("Tabla de puntos") && !wd.appEl._html.includes("mypoints"));
  }

  // Escenario 48 (material servido): chequeo permanente del catálogo +
  // barrido de servicio. Toda frase servida debe ser la quote exacta de
  // su película en el catálogo (palabra por palabra, jamás inventada),
  // toda foto servida debe ser la que toca según la variante, y los datos
  // deben traer la trivia curada de la película en juego.
  {
    const quoteSet = new Set(MOVIES.map((m) => m.quote));
    const photoSet = new Set(MOVIES.flatMap((m) => [m.photo, m.photoScene]));
    check("frase: toda película del catálogo trae su frase (ninguna vacía)", MOVIES.every((m) => typeof m.quote === "string" && m.quote.length > 0));
    check("frase: las frases del catálogo son únicas película a película", quoteSet.size === MOVIES.length);
    let servedFrase = 0, badFrase = 0, servedFoto = 0, badFoto = 0, servedDatos = 0, badDatos = 0;
    const sweep = (room) => {
      const st = publicState(room, "host", null);
      if (!st.round) return;
      const movie = MOVIES.find((m) => m.id === room.round.songId);
      if (st.round.category === "frase") { servedFrase++; if (st.round.lyric !== movie.quote) badFrase++; }
      if (st.round.category === "foto") {
        servedFoto++;
        const expected = room.round.fotoVariant === "scene" ? movie.photoScene : movie.photo;
        if (st.round.photo !== expected || !photoSet.has(st.round.photo)) badFoto++;
        if (room.round.fotoVariant === "scene" && st.round.sceneType !== movie.sceneType) badFoto++;
      }
      if (st.round.category === "datos") { servedDatos++; if (st.round.askTitle !== movie.title) badDatos++; }
    };
    for (let g = 0; g < 12; g++) {
      const { room } = soloRoomMem();
      for (let i = 0; i < 30; i++) { sweep(room); actions.closeSong(room, { token: "hosttok" }); }
    }
    for (let g = 0; g < 6; g++) {
      const room = newRoom("SWPM", "JUDG", "hosttok");
      const j = actions.join(room, { name: "Barrido" });
      actions.setMode(room, { hostToken: "hosttok", mode: "solo" });
      actions.start(room, { hostToken: "hosttok", variant: "marathon" });
      for (let i = 0; i < 40 && room.phase === "playing"; i++) { sweep(room); actions.answer(room, { token: j.token, techSkip: true, startedAt: room.round.startedAt }); }
    }
    for (let g = 0; g < 6; g++) {
      const room = newRoom("SWPD", "JUDG", "hosttok");
      actions.join(room, { name: "Uno" });
      actions.join(room, { name: "Dos" });
      actions.start(room, { hostToken: "hosttok" });
      for (let i = 0; i < 30 && room.phase === "playing"; i++) { sweep(room); actions.closeSong(room, { token: "hosttok" }); }
    }
    check("material: el barrido sirvió rondas de frase, foto y datos en los tres modos", servedFrase >= 50 && servedFoto >= 50 && servedDatos >= 30, `frase=${servedFrase} foto=${servedFoto} datos=${servedDatos}`);
    check("material: ninguna frase servida difiere de la quote del catálogo", badFrase === 0);
    check("material: ninguna foto servida difiere de la imagen que toca por variante", badFoto === 0);
    check("material: los datos servidos siempre nombran a su película", badDatos === 0);
  }

  // ---------- v20261217-8: marcado instantáneo de la calificación ----------
  // Nota de Luis jugando la v7: «que te marque si le atinaste o no… algo
  // rápido». Al confirmar/responder, el detalle que devuelve el servidor
  // se pinta en un flash breve (~1.4 s) DENTRO de una capa fija fuera de
  // #app: la elegida ✓ verde o ✗ roja, la correcta resaltada y el
  // «Era: …». La capa no bloquea: la ronda siguiente abre debajo con su
  // disco activo mientras el flash sigue pintado.

  // Escenario 49 (flash del solo timed): parcial, todo bien y todo mal.
  {
    const css8 = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
    check("flash por construcción: la capa es fija y no recibe toques (ni bloquea ni empuja ni crea scroll)",
      /#grade-flash\s*\{[^}]*position: fixed/.test(css8) && /#grade-flash\s*\{[^}]*pointer-events: none/.test(css8));
    const idx8 = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    check("flash por construcción: el cascarón trae la capa #grade-flash fuera de #app", idx8.includes('id="grade-flash"'));
    const mkQuizState = (base, stage, startedAt) => ({
      code: "FLSH", phase: "playing", mode: "solo", variant: "timed",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: base, elapsedMs: null, newRecords: null, duel: null, marathon: null,
      solo: { songNumber: 1, durationMs: 120000, endsAt: base + 120000 }, soloResult: null,
      round: stage === "answer"
        ? { category: "escucha", stage: "answer", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt, options: { title: ["T1", "T2", "T3", "T4"], artist: ["A1", "A2", "A3", "A4"] } }
        : { category: "frase", stage: "open", answererId: null, answererName: null, awarded: { title: null, artist: null, decade: null }, startedAt, lyric: "una frase con palabras bien visibles" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    });
    const OPTS = { title: ["T1", "T2", "T3", "T4"], artist: ["A1", "A2", "A3", "A4"] };
    const playQuiz = async (w, picks) => {
      for (const [part, text] of picks) {
        const b = w.appEl.querySelectorAll(".opt").find((x) => x.dataset.part === part && x.dataset.opt === text);
        await b.onclick();
        await flush();
      }
      await w.doc.getElementById("btn-quiz-confirm").onclick();
      await flush();
    };
    // (a) Parcial: título bien, artista mal.
    const w = makeWorld({ role: "player", code: "FLSH", token: "ptok" });
    const T0 = w.now;
    w.lobbyState = mkQuizState(T0, "answer", T0);
    w.confirmResult = { confirmed: true, scored: 1, penalty: false, options: OPTS, results: { title: { chosen: "T2", correct: "T2", ok: true }, artist: { chosen: "A3", correct: "A1", ok: false } } };
    await flush();
    await playQuiz(w, [["title", "T2"], ["artist", "A3"]]);
    const gf = () => w.doc.getElementById("grade-flash");
    check("flash solo: tras confirmar se pinta la capa de calificación (fuera de #app)", Boolean(gf()) && gf().innerHTML.includes("gf-card"));
    check("flash solo parcial: la elegida buena va ✓ en verde (gf-opt ok) y la mala ✗ en rojo (gf-opt bad)",
      gf().innerHTML.includes('gf-opt ok">T2 ✓') && gf().innerHTML.includes('gf-opt bad">A3 ✗'));
    check("flash solo parcial: la correcta no elegida queda resaltada (gf-opt era) y el «Era: A1» se lee",
      gf().innerHTML.includes('gf-opt era">A1 ✓') && gf().innerHTML.includes("Era:") && gf().innerHTML.includes("<b>A1</b>"));
    check("flash solo parcial: el encabezado trae ✅ y los puntos ganados (+1)",
      gf().innerHTML.includes("✅") && gf().innerHTML.includes("+1 punto"));
    // El servidor ya avanzó: la ronda siguiente abre DEBAJO del flash,
    // con su disco activo, y el flash sobrevive a la reconstrucción.
    w.lobbyState = mkQuizState(T0, "open", T0 + 20000);
    w.intervalCb(); await flush();
    check("flash solo: la ronda siguiente ya abrió y su disco está activo MIENTRAS el flash sigue",
      Boolean(w.doc.getElementById("disc")) && w.doc.getElementById("disc").disabled === false && gf().innerHTML.includes("gf-card"));
    // Vencida la duración, el primer tick retira el flash.
    const flashMs = vm.runInContext("GRADE_FLASH_MS", w.sandbox);
    w.advance(flashMs + 200);
    w.intervalCb(); await flush();
    check("flash solo: vencida su duración, el flash se retira solo (la capa queda vacía)", gf().innerHTML === "");
    check("flash: la duración es la pedida — rápida, entre 1.2 y 1.5 s", flashMs >= 1200 && flashMs <= 1500, "GRADE_FLASH_MS=" + flashMs);
    // (b) Todo correcto: «✅ ¡Correcto! +2», sin ✗ ni «Era:».
    const w2 = makeWorld({ role: "player", code: "FLSH", token: "ptok" });
    const T2 = w2.now;
    w2.lobbyState = mkQuizState(T2, "answer", T2);
    w2.confirmResult = { confirmed: true, scored: 2, penalty: false, options: OPTS, results: { title: { chosen: "T2", correct: "T2", ok: true }, artist: { chosen: "A1", correct: "A1", ok: true } } };
    await flush();
    await playQuiz(w2, [["title", "T2"], ["artist", "A1"]]);
    const gf2 = () => w2.doc.getElementById("grade-flash");
    check("flash solo todo bien: «✅ ¡Correcto!» con +2 puntos y ninguna marca de error",
      gf2().innerHTML.includes("✅ ¡Correcto!") && gf2().innerHTML.includes("+2 puntos") && !gf2().innerHTML.includes("gf-opt bad") && !gf2().innerHTML.includes("Era:"));
    // (c) Todo mal: «❌» con −1 y las dos correctas resaltadas.
    const w3 = makeWorld({ role: "player", code: "FLSH", token: "ptok" });
    const T3 = w3.now;
    w3.lobbyState = mkQuizState(T3, "answer", T3);
    w3.confirmResult = { confirmed: true, scored: 0, penalty: true, options: OPTS, results: { title: { chosen: "T3", correct: "T2", ok: false }, artist: { chosen: "A3", correct: "A1", ok: false } } };
    await flush();
    await playQuiz(w3, [["title", "T3"], ["artist", "A3"]]);
    const gf3 = () => w3.doc.getElementById("grade-flash");
    check("flash solo todo mal: «❌» con −1 punto, las elegidas en rojo y las dos correctas resaltadas",
      gf3().innerHTML.includes("❌") && gf3().innerHTML.includes("−1 punto") &&
      gf3().innerHTML.includes('gf-opt bad">T3 ✗') && gf3().innerHTML.includes('gf-opt bad">A3 ✗') &&
      gf3().innerHTML.includes('gf-opt era">T2 ✓') && gf3().innerHTML.includes('gf-opt era">A1 ✓'));
  }

  // Escenario 50 (flash del maratón): al fallar, ❌ con el «Era: …» que
  // devolvió el servidor; al acertar, «✅ ¡Correcto!».
  {
    const w = makeWorld({ role: "host", code: "TEST", token: "hosttok", playerToken: "ptok", name: "Parra" }, { storage: { "mk-name": "Parra" } });
    const T0 = w.now;
    const mqState = (q, startedAt) => ({
      code: "TEST", judgeCode: "JUDG", phase: "playing", mode: "solo", variant: "marathon",
      standings: [{ place: 1, id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" }], playerCount: 1,
      kingId: null, challengerId: null, queue: [], announcement: "", winner: null,
      startedAt: T0, elapsedMs: null, newRecords: null, duel: null, solo: null, soloResult: null,
      marathon: { questionNumber: q, lives: 3 },
      round: { category: "foto", stage: "open", answererId: 1, answererName: "Parra", awarded: { title: null, artist: null }, startedAt, photo: "https://example.com/artista.jpg", options: { artist: ["Ariana Grande", "Ariana Pérez", "Arianda Grande", "Ariana Grandi"] }, ask: "artist" },
      me: { id: 1, name: "Parra", points: 0, toWin: 20, status: "solo" },
    });
    w.lobbyState = mqState(1, T0);
    w.answerResult = { correct: false, correctAnswer: "Ariana Grande", lives: 2, finished: false };
    await flush();
    const gf = () => w.doc.getElementById("grade-flash");
    await w.appEl.querySelectorAll(".m-opt").find((b) => b.dataset.opt === "Ariana Pérez").onclick();
    await flush();
    check("flash maratón: al fallar se pinta ❌ con el «Era: Ariana Grande» que devolvió el servidor",
      Boolean(gf()) && gf().innerHTML.includes("❌") && gf().innerHTML.includes("Era:") && gf().innerHTML.includes("<b>Ariana Grande</b>"));
    check("flash maratón: la tocada va ✗ en rojo y la correcta resaltada en verde",
      gf().innerHTML.includes('gf-opt bad">Ariana Pérez ✗') && gf().innerHTML.includes('gf-opt era">Ariana Grande ✓'));
    w.lobbyState = mqState(2, T0 + 15000);
    w.answerResult = { correct: true, correctAnswer: "Ariana Grande", lives: 2, finished: false };
    w.intervalCb(); await flush();
    await w.appEl.querySelectorAll(".m-opt").find((b) => b.dataset.opt === "Ariana Grande").onclick();
    await flush();
    check("flash maratón: al acertar se pinta «✅ ¡Correcto!» con la tocada en verde",
      gf().innerHTML.includes("✅ ¡Correcto!") && gf().innerHTML.includes('gf-opt ok">Ariana Grande ✓'));
  }
}

console.log(`\nTodas las pruebas pasaron (${passed} comprobaciones) contra ${BASE}`);
