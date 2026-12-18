// Revisión de datos de Movie King (sin servidor): las 118 películas del
// catálogo cargan en el juego y CADA una de las 9 familias de pregunta
// puede generarse para CADA película, con sus 4 opciones y su material.
// Uso:  node test/data-check.mjs
import MOVIES from "../src/movies.js";
import { newRoom, actions, publicState, buildOptions, soloPartsFor, QUIZ_FAMILIES } from "../src/game.js";

let checks = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error("FALLO data-check: " + msg);
  checks++;
};

assert(MOVIES.length === 118, `el juego cargó ${MOVIES.length} películas, no 118`);
assert(QUIZ_FAMILIES.length === 9, "deben ser 9 familias de pregunta");

// 1) Integridad por película + opciones de las 5 partes con opciones.
const PART_OF_FAMILY = ["title", "artist", "decade", "director", "trivia"];
let familyCount = 0;
for (const m of MOVIES) {
  for (const f of ["previewUrl", "quote", "photo", "photoScene", "director", "decade", "title", "artist"]) {
    assert(typeof m[f] === "string" && m[f].length > 0, `${m.title}: falta ${f}`);
  }
  assert(m.trivia && m.trivia.q && m.trivia.answer && m.trivia.distractors.length === 3, `${m.title}: trivia incompleta`);
  const correctOf = { title: m.title, artist: m.artist, decade: m.decade, director: m.director, trivia: m.trivia.answer };
  for (const part of PART_OF_FAMILY) {
    const { options, correct } = buildOptions(m, [part]);
    assert(correct[part] === correctOf[part], `${m.title}: correcta de ${part} incorrecta`);
    assert(Array.isArray(options[part]) && options[part].length === 4, `${m.title}: ${part} no trae 4 opciones`);
    assert(new Set(options[part]).size === 4, `${m.title}: ${part} trae opciones repetidas`);
    assert(options[part].filter((o) => o === correct[part]).length === 1, `${m.title}: la correcta de ${part} no está exactamente una vez`);
  }
  // La trivia usa EXACTAMENTE sus distractores curados (ni uno inventado).
  const { options } = buildOptions(m, ["trivia"]);
  assert(
    JSON.stringify([...options.trivia].sort()) === JSON.stringify([m.trivia.answer, ...m.trivia.distractors].sort()),
    `${m.title}: las opciones de trivia no son las curadas del catálogo`
  );
  familyCount += 9; // 3 escucha + 1 frase + 2 foto + 2 texto + 1 trivia
}
assert(familyCount === 1062, `stock total ${familyCount}, no 1062`);
console.log(`  ok - stock: 118 películas × 9 familias = ${familyCount} preguntas`);

// 2) Partes del quiz timed por categoría.
assert(JSON.stringify(soloPartsFor("escucha")) === JSON.stringify(["title", "artist", "decade"]), "escucha debe preguntar 3 partes");
assert(JSON.stringify(soloPartsFor("frase")) === JSON.stringify(["title"]), "frase debe preguntar solo título");
assert(JSON.stringify(soloPartsFor("foto", { fotoVariant: "actor" })) === JSON.stringify(["artist"]), "foto actor -> protagonista");
assert(JSON.stringify(soloPartsFor("foto", { fotoVariant: "scene" })) === JSON.stringify(["title"]), "foto póster/escena -> título");
for (const dp of ["artist", "director", "trivia"]) {
  assert(JSON.stringify(soloPartsFor("datos", { datosPart: dp })) === JSON.stringify([dp]), `datos -> ${dp}`);
}
console.log("  ok - partes del quiz timed por categoría (escucha 3, frase 1, foto 1, datos 1)");

// 3) Generación REAL en el motor: para CADA película, un maratón con el
// pool reducido a ella debe producir las 9 familias, cada una con su
// material expuesto como lo verá el jugador.
const ALL_IDS = MOVIES.map((m) => m.id);
for (const m of MOVIES) {
  // Cada sala nueva siembra como exclusión TODO menos la película objetivo:
  // su PRIMERA pregunta es siempre de esa película (al agotarse lo no
  // sembrado, pickSong recicla la semilla, por eso una sala por pregunta).
  const seen = new Set();
  for (let i = 0; i < 300 && seen.size < 9; i++) {
    const room = newRoom("DCHK", "JUDG", "hosttok");
    actions.join(room, { name: "Datos" });
    actions.setMode(room, { hostToken: "hosttok", mode: "solo" });
    actions.start(room, { hostToken: "hosttok", variant: "marathon", excludeIds: ALL_IDS.filter((id) => id !== m.id) });
    assert(room.round.songId === m.id, `${m.title}: la semilla no forzó la película objetivo`);
    const fam = room.round.category + "-" + room.round.askPart + (room.round.category === "foto" ? "-" + room.round.fotoVariant : "");
    seen.add(fam);
    // Material expuesto según la familia:
    const host = publicState(room, "host", null);
    const pv = publicState(room, "player", room.players[0]);
    if (room.round.category === "escucha") assert(host.round.previewUrl === m.previewUrl, `${m.title}: escucha sin previewUrl`);
    if (room.round.category === "frase") assert(host.round.lyric === m.quote, `${m.title}: frase distinta a la del catálogo`);
    if (room.round.category === "foto" && room.round.fotoVariant === "actor") assert(host.round.photo === m.photo, `${m.title}: foto actor distinta`);
    if (room.round.category === "foto" && room.round.fotoVariant === "scene") {
      assert(host.round.photo === m.photoScene && host.round.sceneType === m.sceneType, `${m.title}: foto escena/póster distinta`);
    }
    if (room.round.category === "texto") assert(host.round.askTitle === m.title, `${m.title}: texto sin askTitle`);
    if (room.round.category === "datos") assert(host.round.question === m.trivia.q, `${m.title}: datos sin la pregunta de trivia`);
    assert(pv.round.options && pv.round.options[room.round.askPart].length === 4, `${m.title}: la pregunta ${fam} no trae 4 opciones al jugador`);
  }
  assert(seen.size === 9, `${m.title}: solo se generaron ${seen.size}/9 familias: ${[...seen].join(", ")}`);
}
console.log("  ok - las 9 familias se generan en el motor para las 118 películas, con su material");

console.log(`\nRevisión de datos OK (${checks} comprobaciones): 118 películas, 1,062 preguntas.`);
