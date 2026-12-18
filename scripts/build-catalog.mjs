// Genera src/movies-data.js a partir del catálogo verificado de Movie King.
//
// Uso:  node scripts/build-catalog.mjs
//
// Insumo:
// - ~/workspace/movie-king-catalog/catalog.json — 118 películas verificadas
//   fuera de línea (ver su REPORT.md): Top 250 de IMDb + Roma. Cada película
//   trae soundtrack (previewUrl), frase icónica (quote, palabra por palabra),
//   foto del protagonista (photo), segunda imagen (photoScene: póster o
//   escena), director y una curiosidad verificada con fuente (trivia).
//
// Salida: src/movies-data.js (un registro por línea, JSON compacto).
// El campo `actor` del catálogo se expone en el juego como `artist`
// (protagonista): la mecánica interna comparte nombres de parte con la base.
//
// VALIDACIÓN DURA: si el conteo no da exactamente 118, si falta CUALQUIER
// campo en CUALQUIER película, o si una trivia no trae sus 3 distractores
// distintos de la respuesta, la construcción FALLA y no escribe nada.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(here, "../../movie-king-catalog/catalog.json");
const OUT_PATH = path.resolve(here, "../src/movies-data.js");
const EXPECTED = 118;

const assert = (cond, msg) => {
  if (!cond) throw new Error("build-catalog: " + msg);
};
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
assert(Array.isArray(catalog), "catalog.json no es un arreglo");
assert(catalog.length === EXPECTED, `se esperaban exactamente ${EXPECTED} películas, hay ${catalog.length}`);

const movies = catalog.map((m, i) => {
  const where = `película #${i + 1} (${m && m.title ? m.title : "sin título"})`;
  assert(m && typeof m === "object", `${where}: registro inválido`);
  assert(Number.isInteger(m.id), `${where}: falta id entero`);
  assert(nonEmpty(m.title), `${where}: falta title`);
  assert(nonEmpty(m.actor), `${where}: falta actor (protagonista)`);
  assert(nonEmpty(m.director), `${where}: falta director`);
  assert(Number.isInteger(m.year), `${where}: falta year entero`);
  assert(nonEmpty(m.decade), `${where}: falta decade`);
  assert(nonEmpty(m.previewUrl), `${where}: falta previewUrl (soundtrack)`);
  assert(nonEmpty(m.quote), `${where}: falta quote (frase)`);
  assert(nonEmpty(m.photo), `${where}: falta photo (foto del protagonista)`);
  assert(nonEmpty(m.photoScene), `${where}: falta photoScene (segunda imagen)`);
  assert(m.sceneType === "poster" || m.sceneType === "escena", `${where}: sceneType debe ser "poster" o "escena"`);
  assert(m.lang === "en" || m.lang === "es", `${where}: lang debe ser "en" o "es"`);
  assert(m.trivia && typeof m.trivia === "object", `${where}: falta trivia`);
  assert(nonEmpty(m.trivia.q), `${where}: falta trivia.q`);
  assert(nonEmpty(m.trivia.answer), `${where}: falta trivia.answer`);
  assert(nonEmpty(m.trivia.triviaSource), `${where}: falta trivia.triviaSource`);
  assert(
    Array.isArray(m.trivia.distractors) && m.trivia.distractors.length === 3 && m.trivia.distractors.every(nonEmpty),
    `${where}: trivia.distractors debe traer exactamente 3 textos`
  );
  assert(
    new Set([m.trivia.answer, ...m.trivia.distractors]).size === 4,
    `${where}: la respuesta de la trivia se repite entre los distractores`
  );
  return {
    id: m.id,
    title: m.title,
    artist: m.actor, // protagonista (nombre de parte interno compartido con la base)
    director: m.director,
    year: m.year,
    decade: m.decade,
    previewUrl: m.previewUrl,
    quote: m.quote,
    photo: m.photo,
    photoScene: m.photoScene,
    sceneType: m.sceneType,
    trivia: { q: m.trivia.q, answer: m.trivia.answer, distractors: [...m.trivia.distractors], triviaSource: m.trivia.triviaSource },
    tier: m.tier,
    lang: m.lang,
  };
});

assert(new Set(movies.map((m) => m.id)).size === movies.length, "ids duplicados");
assert(new Set(movies.map((m) => m.title)).size === movies.length, "títulos duplicados");

const body = movies.map((m) => JSON.stringify(m)).join(",\n");
const out = `// Catálogo Movie King — GENERADO por scripts/build-catalog.mjs desde
// ~/workspace/movie-king-catalog/catalog.json (118 películas verificadas).
// NO editar a mano: edita el catálogo y vuelve a correr el script.
// Cada película: {id, title, artist (protagonista), director, year, decade,
// previewUrl (soundtrack), quote (frase), photo (foto del protagonista),
// photoScene (póster o escena), sceneType, trivia {q, answer, distractors[3],
// triviaSource}, tier, lang}.
export default [
${body}
];
`;
fs.writeFileSync(OUT_PATH, out);
console.log(`build-catalog: ${movies.length} películas escritas en src/movies-data.js`);
