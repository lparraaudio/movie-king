// Catálogo Movie King — punto de entrada único del catálogo para el juego.
// Los datos viven en ./movies-data.js (118 películas verificadas, generado por
// scripts/build-catalog.mjs desde ~/workspace/movie-king-catalog/catalog.json;
// no editar a mano).
// Cada película: {id, title, artist (protagonista), director, year, decade,
// previewUrl (soundtrack), quote (frase icónica), photo (foto del
// protagonista), photoScene (póster o escena), sceneType ("poster"|"escena"),
// trivia {q, answer, distractors[3], triviaSource}, tier, lang}.
import MOVIES from "./movies-data.js";

export default MOVIES;
