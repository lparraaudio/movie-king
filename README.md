# Movie King en Cloudflare Workers (gratis, sin tarjeta)

Versión de **Movie King** 🎬 — el clon de Music King para adivinar
**películas** — para jugar cada quien desde su celular, alojada en
**Cloudflare Workers (plan Free)** con **Durable Objects** para el estado de
las salas. No se necesita tarjeta: el plan Free no la pide, y si algún día se
pasara un límite diario, el juego simplemente deja de responder hasta el
reinicio de la cuota (00:00 UTC, 6 p.m. hora de CDMX); no hay cargo posible.

Proyecto y récords **independientes** de Music King (su propio Worker
`movie-king` y su propio salón de récords).

## El juego

- **Catálogo cerrado: 118 películas** (Top 250 de IMDb + mexicanas, según la
  lista curada en `~/workspace/movie-king-catalog/catalog.json`), cada una con
  soundtrack (preview), frase icónica verificada palabra por palabra, foto
  del protagonista, segunda imagen (póster o escena), director y una
  curiosidad («Datos y chisme») con sus distractores curados.
  **Stock: 1,062 preguntas** (9 por película).
- **Categorías**: 🎵 Escucha (suena el soundtrack), 💬 Frase (la cita en
  texto), 📸 Foto (dos variantes: foto del protagonista → quién es; póster o
  escena → qué película es) y 🍿 Datos (pregunta suelta de protagonista,
  director o chisme).
- **Pósters con el título tapado**: cuando la segunda imagen es un póster, se
  muestra en retrato 2:3 con zoom 1.6 y bandas borrosas (blur) del 38% arriba
  y abajo, para que el título impreso no se lea; solo queda nítida la franja
  central. Las escenas se muestran normales.
- **Duelos en grupo** (de viva voz): por película se responden **3 partes —
  título, protagonista y década** (1 punto cada una, primero a 20), con juez
  y robos, o sin juez entre 2 (el rival califica; apretar sin saber = −1).
  Batallas al mejor de 5. El buzzer es una **claqueta de cine** 🎬 con el
  semáforo verde/rojo y la pausa de «Continuar» de la base.
- **Solo**: ⏱️ **Individual de 2 minutos** (opción múltiple de 4, récord de
  más aciertos) y 🏃 **Maratón** (preguntas sueltas de las 9 familias, 10 s
  por pregunta, 3 vidas, récord propio). Salón de récords persistente:
  racha más larga, más aciertos en 2 min y récord de maratón.
- Entrada por pasos (página 1: nombre, siempre; página 2: modos), acceso
  nuevo en cada entrada (sin reanudar), nivel único difícil, pantallas
  minimalistas sin scroll durante el juego.

## Cómo desplegarlo

### Opción A — con Wrangler desde esta carpeta (recomendada)

1. Cuenta gratis de Cloudflare (la misma de Music King sirve).
2. En esta carpeta:
   ```bash
   npm install
   npx wrangler login   # abre el navegador para autorizar
   npm run deploy
   ```
3. Al terminar, Wrangler imprime la URL:
   **`https://movie-king.<tu-subdominio>.workers.dev`**
   (con el subdominio actual de la cuenta, `musicking`:
   `https://movie-king.musicking.workers.dev`).
   Esa es la liga que se comparte para jugar.

El primer despliegue crea solo los Durable Objects (migración SQLite
declarada en `wrangler.toml`); no hay que crear nada a mano en el dashboard.

### Opción B — desde el dashboard conectando GitHub

1. Subir esta carpeta a un repositorio de GitHub (sin `node_modules/` ni
   `.wrangler/`, ya están en `.gitignore`).
2. En el dashboard de Cloudflare: **Workers & Pages → Create →** conectar /
   importar el repositorio de Git.
3. Si el repo contiene más cosas, poner como directorio raíz esta carpeta.
   Build command: vacío. Deploy command: `npx wrangler deploy`.
4. Desplegar. La URL resultante es la misma:
   `https://movie-king.<tu-subdominio>.workers.dev`.

> El editor de código del dashboard no sirve para este proyecto (son varios
> archivos + estáticos + Durable Objects); por eso es Wrangler o GitHub.

## Probarlo en local (sin cuenta)

```bash
npm run dev          # http://localhost:8787
npm test             # prueba de humo de la API contra ese servidor
node test/data-check.mjs   # revisión de datos: las 118 películas y las 9 familias por película
```

El catálogo del juego se genera desde el catálogo curado con validación
dura (ninguna película entra sin soundtrack, frase, foto, segunda imagen,
director y trivia completos; el conteo debe dar exactamente 118):

```bash
node scripts/build-catalog.mjs
```

## Límites del plan Free y cuánto gasta una partida

El cliente hace *polling* cada **1 segundo** (`public/app.js`). Cada celular
gasta 1 request/segundo; el anfitrión que también juega gasta 2 (su vista de
pantalla principal + su vista de jugador). Los archivos estáticos
(`index.html`, `app.js`, `style.css`) los sirve la capa de assets de
Cloudflare y no gastan requests del Worker. El audio viene de URLs externas
y las imágenes de Wikipedia/Wikimedia; tampoco pasan por Cloudflare.

| Escenario | Requests/seg | Partida de 30 min | Partida de 1 h |
|---|---|---|---|
| Luis + Katia (2 celulares, anfitrión juega) | 3 | ~5,400 | ~10,800 |
| 4 celulares (anfitrión juega + 3) | 5 | ~9,000 | ~18,000 |

Límites diarios del plan Free que aplican aquí:

- **100,000 requests/día** del Worker y **100,000 requests/día** de Durable
  Objects (cada llamada a la API cuenta en ambos). Con 4 celulares alcanza
  para unas **11 partidas de 30 minutos** o **5.5 horas seguidas** el mismo
  día; entre dos, unas 18 partidas de media hora. **Alcanza de sobra** para
  jugar en casa.
- **100,000 filas escritas/día** en SQLite: solo escriben las acciones
  (crear sala, entrar, buzz, confirmar…), unos cientos por partida. El
  polling no escribe nada.
- **13,000 GB-segundos/día** de duración del Durable Object: una sala activa
  una hora gasta ~450. De sobra.
- **5 GB** de almacenamiento SQLite en total: cada sala guarda un JSON de
  unos pocos KB y se borra sola a las 24 h sin actividad.

## Cómo está armado

- `src/index.js` — el Worker: enruta `/api/*` al Durable Object de la sala.
- `src/game.js` — la lógica del juego (clon de la base v20261217-8 de Music
  King, adaptada a películas: 3 partes con década, 4 categorías, 9 familias
  de quiz).
- `src/movies.js` + `src/movies-data.js` — el catálogo de 118 películas
  (generado por `scripts/build-catalog.mjs` desde el catálogo curado).
- `public/` — el cliente (claqueta en vez de vinilo, póster tapado, textos
  de cine).
- `wrangler.toml` — configuración: nombre `movie-king`, assets estáticos,
  bindings `ROOMS`/`RECORDS` y la migración `new_sqlite_classes` (en Free
  los Durable Objects deben ser SQLite-backed).

**Una sala = un Durable Object**, direccionado por su código de 4 letras.
Así cada sala tiene un único dueño serializado (dos celulares tocando la
claqueta a la vez no se pisan) y las salas no se bloquean entre sí. El
estado se guarda en el storage del objeto tras cada acción, así que una
sala sobrevive a que Cloudflare desaloje el objeto de memoria. Las salas se
borran solas tras 24 h sin actividad y su código se puede reciclar.
