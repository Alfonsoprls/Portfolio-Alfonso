// =====================================================================
// MAQUIPRO · MÓDULO CONTRATISTAS · CONTROL NATURAL DE OPERACIONES
// ---------------------------------------------------------------------
// Voz (Web Speech API) + gestos (MediaPipe Hand Landmarker) + botones.
// Las tres entradas llaman a la MISMA función: executeAction(acción, origen).
// Todas las acciones son SIMULADAS: nunca se controla maquinaria real.
// Se conserva el diseño HTML/CSS entregado: este archivo solo añade lógica.
// =====================================================================
const $ = id => document.getElementById(id);

// Versiones fijadas de las bibliotecas externas (se cargan solo cuando se usan)
const MP_VERSION = "0.10.21";
const MP_BUNDLE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const MP_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const MP_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";

// ---------------------------------------------------------------------
// 1. NÚCLEO COMÚN: tareas, estado simulado y executeAction()
// ---------------------------------------------------------------------
let tasks = [];          // {id, action, source, time, done}
let nextId = 1;

// Estado simulado del frente de trabajo (solo vive en esta página)
const simState = { puerta: "cerrada", operacion: "en espera" };

// Feedback de cada acción (tabla de correspondencia de la guía)
const ACTIONS = {
  "Abrir puerta":     { msg: "Acceso de carga: apertura registrada", apply: () => simState.puerta = "abierta" },
  "Cerrar puerta":    { msg: "Acceso de carga: cierre registrado",   apply: () => simState.puerta = "cerrada" },
  "Iniciar carga":    { msg: "Operación de carga iniciada",          apply: () => simState.operacion = "carga en curso" },
  "Pausar operación": { msg: "Operación pausada",                    apply: () => simState.operacion = "pausada" },
  "Detener equipos":  { msg: "Orden de parada registrada",           apply: () => simState.operacion = "equipos detenidos" },
  "Confirmar tarea":  { msg: "Tarea confirmada",                     apply: () => {} },
};

let toastTimer = null;
function notify(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);                       // evita que un toast anterior oculte el nuevo
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
}

function renderTasks() {
  $("taskCount").textContent = `${tasks.length} tareas`;
  const list = $("taskList");
  list.innerHTML = "";
  if (!tasks.length) {
    list.innerHTML = '<p class="hint">Todavía no hay tareas registradas.</p>';
    return;
  }
  // La más reciente arriba. Se usan las clases que ya define styles.css
  // (.taskrow, .taskrow.done, .tasktime y el checkbox).
  [...tasks].reverse().forEach(t => {
    const row = document.createElement("label");
    row.className = "taskrow" + (t.done ? " done" : "");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = t.done;
    check.setAttribute("aria-label", `Marcar como confirmada: ${t.action}`);
    check.addEventListener("change", () => { t.done = check.checked; renderTasks(); });
    const text = document.createElement("span");
    text.textContent = `${t.action} · ${t.source}`;
    const time = document.createElement("small");
    time.className = "tasktime";
    time.textContent = t.time;
    row.append(check, text, time);
    list.appendChild(row);
  });
}

// El estado simulado se guarda en simState y se muestra en el mensaje de cada
// acción (no se añaden elementos nuevos para no alterar el diseño entregado).
function simStateText() {
  return `Puerta: ${simState.puerta} · Operación: ${simState.operacion}`;
}

/**
 * Punto único de ejecución. Voz, gestos y botones llegan aquí.
 * @param {string} action  Nombre de la acción (clave de ACTIONS)
 * @param {string} source  "Voz", "Gesto" o "Botón"
 */
function executeAction(action, source = "Interfaz") {
  const def = ACTIONS[action];
  if (!def) { notify("Acción no válida"); return false; }

  // «Confirmar tarea» no crea una tarea nueva: confirma la última pendiente.
  if (action === "Confirmar tarea") {
    const target = [...tasks].reverse().find(t => !t.done);
    if (!target) { notify("No hay tareas pendientes para confirmar"); return false; }
    target.done = true;
    renderTasks();
    notify(`${def.msg}: ${target.action} (${source})`);
    return true;
  }

  def.apply();
  tasks.push({ id: nextId++, action, source, time: new Date().toLocaleTimeString("es-ES"), done: false });
  renderTasks();
  notify(`${def.msg} · ${source} · ${simStateText()}`);
  return true;
}

// Botones manuales (alternativa siempre disponible)
document.querySelectorAll("[data-action]").forEach(b =>
  b.addEventListener("click", () => executeAction(b.dataset.action, "Botón")));

// Pestañas voz / gestos. Al salir de un modo se apaga su sensor.
document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === tab));
  document.querySelectorAll(".modepanel").forEach(p => p.classList.remove("active"));
  const voice = tab.dataset.tab === "voice";
  $(voice ? "voicePanel" : "handsPanel").classList.add("active");
  if (voice) stopCamera(); else stopListening();
}));


// ---------------------------------------------------------------------
// 2. PARTE A · VOZ (Web Speech API)
// ---------------------------------------------------------------------
// Frases admitidas → acción. Se comparan ya normalizadas (minúsculas, sin tildes).
const VOICE_COMMANDS = [
  { phrases: ["abrir puerta"], action: "Abrir puerta" },
  { phrases: ["cerrar puerta"], action: "Cerrar puerta" },
  { phrases: ["iniciar carga"], action: "Iniciar carga" },
  { phrases: ["pausar operacion"], action: "Pausar operación" },
  { phrases: ["detener maquina", "detener equipos", "detener equipo", "detener maquinas"], action: "Detener equipos" },
  { phrases: ["confirmar tarea"], action: "Confirmar tarea" },
];

// "¡Abrir   Puerta!" → "abrir puerta"
function normalize(text) {
  return text.toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")   // quita tildes
    .replace(/[^a-zñ0-9\s]/g, " ")                      // quita signos
    .replace(/\s+/g, " ").trim();
}

// Devuelve la acción si la frase contiene un comando admitido; si no, null.
function matchVoiceCommand(text) {
  const clean = normalize(text);
  for (const cmd of VOICE_COMMANDS) {
    if (cmd.phrases.some(p => clean === p || ` ${clean} `.includes(` ${p} `))) return cmd.action;
  }
  return null;
}

// Devuelve TODOS los comandos que aparecen en el texto, en orden.
// Necesario porque Safari (iPhone) junta varias frases en un mismo resultado:
// «abrir puerta abrir puerta abrir puerta» → 3 órdenes, no 1.
const PHRASES_BY_LENGTH = VOICE_COMMANDS
  .flatMap(cmd => cmd.phrases.map(p => ({ words: p.split(" "), action: cmd.action })))
  .sort((a, b) => b.words.length - a.words.length);

function matchAllVoiceCommands(text) {
  const words = normalize(text).split(" ");
  const found = [];
  for (let i = 0; i < words.length; ) {
    const hit = PHRASES_BY_LENGTH.find(p => p.words.every((w, k) => words[i + k] === w));
    if (hit) { found.push(hit.action); i += hit.words.length; } else i++;
  }
  return found;
}

const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null;
let listening = false;     // ¿está escuchando ahora?
let wantListening = false; // ¿el usuario quiere que siga escuchando?

function setVoiceUI(status, active) {
  $("voiceStatus").textContent = status;
  $("micBtn").classList.toggle("listening", active);
  $("micBtn").setAttribute("aria-pressed", String(active));
  $("micBtn").setAttribute("aria-label", active ? "Detener reconocimiento de voz" : "Activar reconocimiento de voz");
  $("stateVoice").textContent = `Voz: ${active ? "micrófono activo, escuchando" : status.toLowerCase()}`;
}

if (!SpeechRecognitionAPI) {
  // Paso 1: sin compatibilidad → se avisa y quedan los botones
  setVoiceUI("Reconocimiento de voz no disponible", false);
  $("voiceTranscript").textContent =
    "Este navegador no admite Web Speech API (prueba con Chrome o Edge). Puedes usar los gestos o los botones de prueba.";
  $("stateVoice").textContent = "Voz: no compatible con este navegador";
} else {
  // Paso 2: crear y configurar el reconocedor
  recognizer = new SpeechRecognitionAPI();
  recognizer.lang = "es-ES";
  recognizer.continuous = true;       // sigue escuchando entre frases
  recognizer.interimResults = true;   // muestra lo que va entendiendo
  recognizer.maxAlternatives = 1;

  // Cuántos comandos se han ejecutado ya de cada resultado (por índice).
  // Un mismo resultado puede llegar varias veces mientras crece (provisional →
  // final), así que solo se ejecutan los comandos nuevos y nunca se repite uno.
  let executedPerResult = [];

  recognizer.onstart = () => { listening = true; executedPerResult = []; setVoiceUI("Escuchando…", true); };

  // Paso 4 y 5: interpretar y dar feedback
  recognizer.onresult = event => {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const transcript = result[0].transcript.trim();
      $("voiceTranscript").textContent = result.isFinal ? `Has dicho: «${transcript}»` : `«${transcript}»…`;

      const actions = matchAllVoiceCommands(transcript);
      const done = executedPerResult[i] || 0;
      for (const action of actions.slice(done)) {   // solo los comandos nuevos
        $("voiceStatus").textContent = `Comando reconocido: ${action}`;
        executeAction(action, "Voz");
      }
      executedPerResult[i] = Math.max(done, actions.length);

      // Frase terminada sin ningún comando: se avisa y no se ejecuta nada
      if (result.isFinal && actions.length === 0) {
        $("voiceStatus").textContent = "Comando no reconocido";
        notify("Comando no reconocido. Prueba con una de las frases indicadas.");
      }
    }
  };

  recognizer.onerror = event => {
    const messages = {
      "not-allowed": "Permiso de micrófono denegado. Usa los botones o los gestos.",
      "service-not-allowed": "El navegador no permite el servicio de voz. Usa los botones o los gestos.",
      "audio-capture": "No se ha encontrado ningún micrófono.",
      "network": "Error de red: el reconocimiento de este navegador necesita conexión.",
      "no-speech": "No se ha detectado voz. Sigue hablando o pulsa para detener.",
      "aborted": "Reconocimiento detenido",
    };
    const msg = messages[event.error] || `Error de reconocimiento (${event.error})`;
    // Errores graves: no reintentar
    if (["not-allowed", "service-not-allowed", "audio-capture", "network"].includes(event.error)) wantListening = false;
    if (event.error !== "no-speech" && event.error !== "aborted") notify(msg);
    $("voiceTranscript").textContent = msg;
  };

  // Chrome corta el reconocimiento tras un silencio: si el usuario no lo ha
  // detenido, se vuelve a arrancar para mantener el modo «manos ocupadas».
  recognizer.onend = () => {
    listening = false;
    if (wantListening) {
      try { recognizer.start(); return; } catch { wantListening = false; }
    }
    setVoiceUI("Reconocimiento detenido", false);
  };
}

function startListening() {
  if (!recognizer) { notify("Tu navegador no admite reconocimiento de voz. Usa los botones."); return; }
  wantListening = true;
  $("voiceTranscript").textContent = "Escuchando comandos en español…";
  try { recognizer.start(); } catch { /* ya estaba arrancado */ }
}

function stopListening() {
  if (!recognizer) return;
  wantListening = false;
  if (listening) recognizer.stop();
}

// Paso 3: el botón alterna escuchar / detener
$("micBtn").addEventListener("click", () => (wantListening ? stopListening() : startListening()));

// ---------------------------------------------------------------------
// 3. PARTE B · GESTOS (MediaPipe Hand Landmarker)
// ---------------------------------------------------------------------
// Landmarks: 0 muñeca · 1-4 pulgar (4 punta) · 5-8 índice · 9-12 corazón
//            13-16 anular · 17-20 meñique. Coordenadas normalizadas 0..1.
const FINGERS = [ // [punta, articulación PIP, nudillo MCP]
  [8, 6, 5], [12, 10, 9], [16, 14, 13], [20, 18, 17],
];

const GESTURE_CFG = {
  detectFps: 20,          // análisis máximo por segundo (no hace falta cada fotograma)
  holdMs: 700,            // tiempo que hay que mantener un gesto estático
  cooldownMs: 1500,       // espera tras ejecutar cualquier gesto
  swipeWindowMs: 650,     // ventana para medir un deslizamiento
  swipeMinDx: 0.22,       // desplazamiento horizontal mínimo (22 % del ancho)
  swipeMaxDyRatio: 0.6,   // el movimiento debe ser mayoritariamente horizontal
};

// Nombre visible del gesto → acción
const GESTURE_ACTIONS = {
  swipeLeft:  { label: "Deslizar derecha → izquierda", action: "Abrir puerta" },
  swipeRight: { label: "Deslizar izquierda → derecha", action: "Cerrar puerta" },
  open:       { label: "Mano abierta",                 action: "Iniciar carga" },
  crossed:    { label: "Manos juntas / cruzadas",      action: "Detener equipos" },
  thumbUp:    { label: "Pulgar arriba",                action: "Confirmar tarea" },
  fist:       { label: "Puño cerrado",                 action: "Pausar operación" },
};

let vision = null;          // módulo de MediaPipe
let handLandmarker = null;
let drawingUtils = null;
let stream = null;
let rafId = null;
let lastVideoTime = -1;
let lastDetect = 0;

// Estado del reconocedor de gestos
const gs = {
  wristHistory: [],   // [{t, x, y}] de la muñeca (en coordenadas de pantalla)
  candidate: null,    // gesto estático que se está manteniendo
  candidateSince: 0,
  lastFireAt: 0,
  mustRelease: null,  // gesto que debe desaparecer antes de volver a aceptarse
  lastStatus: "",
};

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function setHandStatus(text) {
  if (text !== gs.lastStatus) { $("handStatus").textContent = text; gs.lastStatus = text; }
}

// --- Clasificación de una mano ----------------------------------------
// Un dedo está extendido si su punta está claramente más lejos de la muñeca
// que su articulación PIP; doblado si la punta queda más cerca que la PIP.
// Al usar distancias a la muñeca, el criterio funciona aunque la mano gire.
function fingerStates(lm) {
  const wrist = lm[0];
  return FINGERS.map(([tip, pip]) => {
    const ratio = dist(wrist, lm[tip]) / dist(wrist, lm[pip]);
    return ratio > 1.15 ? "ext" : ratio < 1.0 ? "fold" : "mid";
  });
}

function classifyHand(lm) {
  const size = dist(lm[0], lm[9]);                  // tamaño de la mano (muñeca → nudillo corazón)
  const states = fingerStates(lm);
  const extended = states.filter(s => s === "ext").length;
  const folded = states.filter(s => s === "fold").length;

  // Pulgar extendido: su punta se aleja del nudillo del índice más que la articulación IP
  const thumbOut = dist(lm[4], lm[5]) > dist(lm[3], lm[5]) * 1.15 && dist(lm[4], lm[5]) > size * 0.45;
  // Pulgar hacia arriba: la punta está por encima (y menor) de su base y de todos los nudillos
  const thumbUpDir = (lm[2].y - lm[4].y) > size * 0.45 &&
                     lm[4].y < Math.min(lm[5].y, lm[9].y, lm[13].y, lm[17].y) - size * 0.15;

  if (extended === 4) return "open";                         // mano abierta
  if (folded >= 3 && extended === 0 && thumbOut && thumbUpDir) return "thumbUp";
  if (folded === 4 && !thumbUpDir) {
    // Puño: además, las puntas de los dedos quedan cerca de la palma
    const palm = { x: (lm[0].x + lm[5].x + lm[17].x) / 3, y: (lm[0].y + lm[5].y + lm[17].y) / 3 };
    const avgTip = FINGERS.reduce((s, [tip]) => s + dist(lm[tip], palm), 0) / 4;
    if (avgTip < size * 0.9) return "fist";
  }
  return null;
}

// --- Gesto de dos manos -----------------------------------------------
// Criterio documentado: hay DOS manos, sus cajas envolventes se solapan
// al menos un 20 % del área de la menor (o los centros de las palmas están
// a menos de 1,2 tamaños de mano) y el punto medio está en el tercio
// central de la imagen. Además debe mantenerse holdMs y respeta el cooldown.
function bbox(lm) {
  const xs = lm.map(p => p.x), ys = lm.map(p => p.y);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}
function handsCrossed(a, b) {
  const A = bbox(a), B = bbox(b);
  const iw = Math.max(0, Math.min(A.x2, B.x2) - Math.max(A.x1, B.x1));
  const ih = Math.max(0, Math.min(A.y2, B.y2) - Math.max(A.y1, B.y1));
  const areaA = (A.x2 - A.x1) * (A.y2 - A.y1), areaB = (B.x2 - B.x1) * (B.y2 - B.y1);
  const overlap = (iw * ih) / Math.max(1e-6, Math.min(areaA, areaB));
  const size = (dist(a[0], a[9]) + dist(b[0], b[9])) / 2;
  const palmsClose = dist(a[9], b[9]) < size * 1.2;
  const midX = (a[9].x + b[9].x) / 2, midY = (a[9].y + b[9].y) / 2;
  const centered = midX > 0.3 && midX < 0.7 && midY > 0.2 && midY < 0.85;
  return centered && (overlap > 0.2 || palmsClose);
}

// --- Deslizamientos -----------------------------------------------------
// Se guarda la x de la muñeca en los últimos swipeWindowMs. El vídeo se ve
// en espejo, así que se trabaja en x de pantalla = 1 - x de la cámara:
// así «derecha → izquierda» coincide con lo que ve el usuario.
function detectSwipe(lm, now) {
  const h = gs.wristHistory;
  h.push({ t: now, x: 1 - lm[0].x, y: lm[0].y });
  while (h.length && now - h[0].t > GESTURE_CFG.swipeWindowMs) h.shift();
  if (h.length < 4) return null;
  const dx = h[h.length - 1].x - h[0].x;
  const dy = h[h.length - 1].y - h[0].y;
  if (Math.abs(dx) >= GESTURE_CFG.swipeMinDx && Math.abs(dy) < Math.abs(dx) * GESTURE_CFG.swipeMaxDyRatio) {
    return dx < 0 ? "swipeLeft" : "swipeRight";
  }
  return null;
}

function fireGesture(key, now) {
  const g = GESTURE_ACTIONS[key];
  gs.lastFireAt = now;
  gs.mustRelease = key;
  gs.candidate = null;
  gs.wristHistory = [];
  setHandStatus(`Gesto reconocido: ${g.label} → ${g.action}`);
  executeAction(g.action, "Gesto");
}

// Decide qué hacer con el resultado de un fotograma
function handleResult(result, now) {
  const hands = result.landmarks || [];
  if (!hands.length) {
    gs.wristHistory = []; gs.candidate = null; gs.mustRelease = null;
    setHandStatus("Cámara activa · no se detecta ninguna mano");
    return;
  }

  let staticGesture = null;
  let swipe = null;
  if (hands.length >= 2) {
    gs.wristHistory = [];                         // con dos manos no hay deslizamientos
    if (handsCrossed(hands[0], hands[1])) staticGesture = "crossed";
  } else {
    swipe = detectSwipe(hands[0], now);
    staticGesture = classifyHand(hands[0]);
  }

  // El gesto bloqueado se libera cuando deja de verse
  if (gs.mustRelease && staticGesture !== gs.mustRelease) gs.mustRelease = null;

  const inCooldown = now - gs.lastFireAt < GESTURE_CFG.cooldownMs;
  const handsText = hands.length === 1 ? "1 mano detectada" : `${hands.length} manos detectadas`;

  if (inCooldown) { gs.wristHistory = []; return; }  // mantiene visible el último gesto ejecutado

  // Los deslizamientos tienen prioridad (son movimientos, no poses)
  if (swipe) { fireGesture(swipe, now); return; }

  if (staticGesture && staticGesture !== gs.mustRelease) {
    if (gs.candidate !== staticGesture) { gs.candidate = staticGesture; gs.candidateSince = now; }
    const held = now - gs.candidateSince;
    if (held >= GESTURE_CFG.holdMs) { fireGesture(staticGesture, now); return; }
    const pct = Math.min(99, Math.round(held / GESTURE_CFG.holdMs * 100));
    setHandStatus(`${handsText} · ${GESTURE_ACTIONS[staticGesture].label}: mantén el gesto (${pct} %)`);
    return;
  }

  gs.candidate = null;
  setHandStatus(gs.mustRelease
    ? `${handsText} · retira o cambia el gesto para repetir la orden`
    : `${handsText} · esperando un gesto`);
}

// Dibuja los landmarks sobre el canvas (el CSS ya lo pone en espejo)
function drawHands(result) {
  const canvas = $("handCanvas");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const lm of result.landmarks || []) {
    drawingUtils.drawConnectors(lm, vision.HandLandmarker.HAND_CONNECTIONS, { color: "#f2b51d", lineWidth: 4 });
    drawingUtils.drawLandmarks(lm, { color: "#ffffff", fillColor: "#b84040", lineWidth: 1, radius: 4 });
  }
}

// Bucle de análisis: solo fotogramas nuevos y como máximo detectFps por segundo
function loop() {
  rafId = requestAnimationFrame(loop);
  const video = $("cameraVideo");
  const now = performance.now();
  if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
  if (now - lastDetect < 1000 / GESTURE_CFG.detectFps) return;
  lastVideoTime = video.currentTime;
  lastDetect = now;
  const result = handLandmarker.detectForVideo(video, now);
  drawHands(result);
  handleResult(result, now);
}

// Carga diferida del modelo: solo cuando el usuario activa la cámara
async function loadHandLandmarker() {
  if (handLandmarker) return;
  vision = await import(MP_BUNDLE);
  const fileset = await vision.FilesetResolver.forVisionTasks(MP_WASM);
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MP_MODEL, delegate },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.6,
    minTrackingConfidence: 0.5,
  });
  try {
    handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, options("GPU"));
  } catch {
    handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, options("CPU")); // equipos sin WebGL
  }
  drawingUtils = new vision.DrawingUtils($("handCanvas").getContext("2d"));
}

// ---------------------------------------------------------------------
// 4. PARTE C/D · CÁMARA Y PRIVACIDAD
// ---------------------------------------------------------------------
// - El permiso se pide solo al pulsar «Activar cámara».
// - El vídeo se analiza en el propio navegador: no se guarda ni se envía.
// - La cámara se apaga al pulsar «Detener», al cambiar a voz o al salir.
function setCameraUI(on) {
  $("startCamera").disabled = on;
  $("stopCamera").disabled = !on;
  $("cameraVideo").hidden = !on;
  $("handCanvas").hidden = !on;
  $("cameraPlaceholder").hidden = on;
  $("stateCamera").textContent = on ? "Cámara: ENCENDIDA (análisis local en el navegador)" : "Cámara: apagada";
}

async function startCamera() {
  if (stream) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setHandStatus("La cámara necesita HTTPS o localhost y un navegador compatible. Usa la voz o los botones.");
    notify("Cámara no disponible en este contexto");
    return;
  }
  $("startCamera").disabled = true;
  try {
    setHandStatus("Cargando el modelo de detección de manos…");
    await loadHandLandmarker();
  } catch (err) {
    console.error(err);
    $("startCamera").disabled = false;
    setHandStatus("No se pudo cargar MediaPipe (¿sin conexión?). Usa la voz o los botones de prueba.");
    notify("Error al cargar el detector de gestos");
    return;
  }
  try {
    setHandStatus("Solicitando permiso de cámara…");
    // Resolución reducida: suficiente para detectar manos y más fluida
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    });
  } catch (err) {
    $("startCamera").disabled = false;
    const denied = err.name === "NotAllowedError" || err.name === "SecurityError";
    const msg = denied ? "Permiso de cámara denegado. Puedes usar la voz o los botones de prueba."
      : err.name === "NotFoundError" ? "No se ha encontrado ninguna cámara."
      : err.name === "NotReadableError" ? "No se puede leer la cámara: puede estar en uso por otra aplicación o no estar conectada."
      : `No se pudo activar la cámara (${err.name}).`;
    setHandStatus(msg);
    $("stateCamera").textContent = denied ? "Cámara: permiso denegado" : "Cámara: no disponible";
    notify(msg);
    return;
  }
  const video = $("cameraVideo");
  video.srcObject = stream;
  await video.play().catch(() => {});
  await new Promise(r => (video.readyState >= 2 ? r() : video.addEventListener("loadeddata", r, { once: true })));
  const canvas = $("handCanvas");
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  Object.assign(gs, { wristHistory: [], candidate: null, mustRelease: null, lastFireAt: 0, lastStatus: "" });
  setCameraUI(true);
  setHandStatus("Cámara activa · coloca la mano frente a la cámara");
  notify("Cámara activada");
  lastVideoTime = -1;
  loop();
}

function stopCamera() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;
  if (!stream) return;
  stream.getTracks().forEach(track => track.stop());   // libera el sensor (se apaga el piloto)
  stream = null;
  const video = $("cameraVideo");
  video.pause();
  video.srcObject = null;
  const canvas = $("handCanvas");
  canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  setCameraUI(false);
  gs.lastStatus = "";
  setHandStatus("Cámara apagada. La activación requiere permiso del usuario.");
  notify("Cámara detenida");
}

// Marca de agua del autor sobre la vista de cámara (abajo a la derecha).
// Se crea desde JS para no modificar el HTML ni el CSS entregados.
// No intercepta clics y va encima del vídeo y de los puntos de la mano.
(() => {
  const mark = document.createElement("div");
  mark.setAttribute("aria-hidden", "true");
  Object.assign(mark.style, {
    position: "absolute", right: "12px", bottom: "10px", zIndex: "2",
    pointerEvents: "none", opacity: "0.75", userSelect: "none",
  });
  mark.innerHTML = `
    <svg width="236" height="44" viewBox="0 0 236 44" xmlns="http://www.w3.org/2000/svg">
      <polygon points="22,3 39,12.5 39,31.5 22,41 5,31.5 5,12.5" fill="rgba(16,28,41,.55)"
               stroke="#f2b51d" stroke-width="2.5"/>
      <text x="22" y="27" text-anchor="middle" font-family="Arial, sans-serif" font-size="14"
            font-weight="800" fill="#f2b51d" letter-spacing="-0.5">AB</text>
      <text x="48" y="19" font-family="Arial, sans-serif" font-size="13" font-weight="700"
            fill="#ffffff" stroke="rgba(0,0,0,.45)" stroke-width="2.5" paint-order="stroke">Alfonso Bercedo Núñez</text>
      <text x="48" y="35" font-family="Arial, sans-serif" font-size="10.5" font-weight="700"
            fill="#f2b51d" stroke="rgba(0,0,0,.45)" stroke-width="2.5" paint-order="stroke"
            letter-spacing="1.2">INGENIERO · MAQUIPRO NUI</text>
    </svg>`;
  $("cameraShell").appendChild(mark);
})();

setCameraUI(false);
$("startCamera").addEventListener("click", startCamera);
$("stopCamera").addEventListener("click", stopCamera);

// Al ocultar o abandonar la página se liberan cámara y micrófono
document.addEventListener("visibilitychange", () => { if (document.hidden) { stopCamera(); stopListening(); } });
window.addEventListener("pagehide", () => { stopCamera(); stopListening(); });

renderTasks();

// ---------------------------------------------------------------------
// 5. AMPLIACIÓN OPTATIVA · VISOR 3D (Three.js)
// ---------------------------------------------------------------------
// Excavadora esquemática hecha con geometrías básicas. Controles: botones,
// arrastrar con el ratón/dedo para girar y rueda para acercar/alejar.
// Se carga cuando la sección entra en pantalla para no ralentizar el inicio.
async function initViewer() {
  const canvas = $("threeCanvas");
  let THREE;
  try { THREE = await import(THREE_URL); }
  catch { canvas.insertAdjacentHTML("afterend", '<p class="hint">No se pudo cargar Three.js (se necesita conexión).</p>'); return; }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 2, 0.1, 100);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x1a2b3d, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(5, 8, 4);
  scene.add(sun);

  const mat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0.2 });
  const yellow = mat(0xf2b51d), dark = mat(0x22303d), steel = mat(0x6f7c88);
  const glass = new THREE.MeshStandardMaterial({ color: 0x9fd3ff, transparent: true, opacity: 0.55 });
  const box = (w, h, d, m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);

  const excavator = new THREE.Group();
  scene.add(excavator);

  // Suelo
  const ground = new THREE.Mesh(new THREE.CircleGeometry(4.5, 48), mat(0x3a4a58));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // Orugas
  for (const z of [-0.85, 0.85]) {
    const track = box(3.2, 0.55, 0.55, dark);
    track.position.set(0, 0.28, z);
    excavator.add(track);
    for (const x of [-1.35, 1.35]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.6, 20), steel);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(x, 0.28, z);
      excavator.add(wheel);
    }
  }
  // Chasis inferior
  const chassis = box(1.6, 0.3, 1.2, steel);
  chassis.position.y = 0.65;
  excavator.add(chassis);

  // Superestructura giratoria (cuerpo + cabina + brazo)
  const upper = new THREE.Group();
  upper.position.y = 0.8;
  excavator.add(upper);
  const body = box(2.2, 0.75, 1.7, yellow);
  body.position.set(-0.3, 0.38, 0);
  upper.add(body);
  const counterweight = box(0.45, 0.6, 1.7, dark);
  counterweight.position.set(-1.45, 0.4, 0);
  upper.add(counterweight);
  const cab = box(0.85, 0.85, 0.75, yellow);
  cab.position.set(0.35, 1.15, 0.45);
  upper.add(cab);
  const window_ = box(0.05, 0.55, 0.6, glass);
  window_.position.set(0.79, 1.2, 0.45);
  upper.add(window_);

  // Pluma, balancín y pala, articulados con grupos para poder animarlos
  const boom = new THREE.Group();
  boom.position.set(0.7, 0.75, -0.3);
  boom.rotation.z = 0.75;
  upper.add(boom);
  const boomMesh = box(2.0, 0.28, 0.3, yellow);
  boomMesh.position.x = 1.0;
  boom.add(boomMesh);

  const arm = new THREE.Group();
  arm.position.x = 2.0;
  arm.rotation.z = -2.0;
  boom.add(arm);
  const armMesh = box(1.5, 0.22, 0.26, yellow);
  armMesh.position.x = 0.75;
  arm.add(armMesh);

  const bucket = new THREE.Group();
  bucket.position.x = 1.5;
  bucket.rotation.z = -0.6;
  arm.add(bucket);
  const bucketMesh = box(0.5, 0.45, 0.6, dark);
  bucketMesh.position.set(0.2, -0.15, 0);
  bucket.add(bucketMesh);

  excavator.position.x = -0.6;

  // Cámara en coordenadas esféricas alrededor del modelo
  const DEFAULT_VIEW = { theta: 0.8, phi: 1.1, radius: 9 };
  const view = { ...DEFAULT_VIEW };
  const target = new THREE.Vector3(0.3, 1.2, 0);
  let autoRotate = false;

  function placeCamera() {
    view.phi = Math.min(1.5, Math.max(0.25, view.phi));
    view.radius = Math.min(16, Math.max(4.5, view.radius));
    camera.position.set(
      target.x + view.radius * Math.sin(view.phi) * Math.cos(view.theta),
      target.y + view.radius * Math.cos(view.phi),
      target.z + view.radius * Math.sin(view.phi) * Math.sin(view.theta));
    camera.lookAt(target);
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }

  // Botones
  const rotateBtn = $("rotate3d");
  rotateBtn.addEventListener("click", () => {
    autoRotate = !autoRotate;
    rotateBtn.setAttribute("aria-pressed", String(autoRotate));
  });
  $("zoomIn3d").addEventListener("click", () => { view.radius -= 1.2; placeCamera(); });
  $("zoomOut3d").addEventListener("click", () => { view.radius += 1.2; placeCamera(); });
  $("reset3d").addEventListener("click", () => {
    Object.assign(view, DEFAULT_VIEW);
    autoRotate = false; rotateBtn.setAttribute("aria-pressed", "false");
    placeCamera();
  });

  // Arrastrar para girar (ratón y táctil) y rueda para zoom
  let drag = null;
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", e => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", e => {
    if (!drag) return;
    view.theta += (e.clientX - drag.x) * 0.01;
    view.phi -= (e.clientY - drag.y) * 0.01;
    drag = { x: e.clientX, y: e.clientY };
    placeCamera();
  });
  canvas.addEventListener("pointerup", () => (drag = null));
  canvas.addEventListener("pointercancel", () => (drag = null));
  canvas.addEventListener("wheel", e => { e.preventDefault(); view.radius += Math.sign(e.deltaY) * 0.6; placeCamera(); }, { passive: false });

  placeCamera();
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const t = clock.getElapsedTime();
    resize();
    if (autoRotate) { view.theta += 0.006; placeCamera(); }
    // Pequeña animación del brazo para mostrar las articulaciones
    arm.rotation.z = -2.0 + Math.sin(t * 0.8) * 0.15;
    bucket.rotation.z = -0.6 + Math.sin(t * 0.8 + 1) * 0.25;
    renderer.render(scene, camera);
  });
}

if ($("threeCanvas")) {
  const io = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) { io.disconnect(); initViewer(); }
  }, { rootMargin: "200px" });
  io.observe($("threeCanvas"));
}
