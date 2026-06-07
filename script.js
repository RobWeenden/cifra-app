const NOTES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NOTES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const NOTE_INDEX = {
  C: 0,
  "B#": 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const targetKeySelect = document.getElementById("targetKey");
const keyInfo = document.getElementById("keyInfo");
const songTitleInput = document.getElementById("songTitle");
const songList = document.getElementById("songList");
const newSongButton = document.getElementById("newSong");
const saveSongButton = document.getElementById("saveSong");
const deleteSongButton = document.getElementById("deleteSong");
const inputText = document.getElementById("inputText");
const outputText = document.getElementById("outputText");
const applyButton = document.getElementById("apply");
const downloadButton = document.getElementById("downloadPdf");
const openPlayModeButton = document.getElementById("openPlayMode");
const closePlayModeButton = document.getElementById("closePlayMode");
const playOverlay = document.getElementById("playOverlay");
const playSongTitle = document.getElementById("playSongTitle");
const playSongKey = document.getElementById("playSongKey");
const playContent = document.getElementById("playContent");
const toggleAutoScrollButton = document.getElementById("toggleAutoScroll");
const toggleVoiceFollowButton = document.getElementById("toggleVoiceFollow");
const voiceFollowStatus = document.getElementById("voiceFollowStatus");
const scrollSpeedRange = document.getElementById("scrollSpeed");
const scrollSpeedValue = document.getElementById("scrollSpeedValue");
const slowerScrollButton = document.getElementById("slowerScroll");
const fasterScrollButton = document.getElementById("fasterScroll");
const upButton = document.getElementById("up");
const downButton = document.getElementById("down");

const SONGS_STORAGE_KEY = "cifraSongs_v1";
const DEFAULT_AUTO_SCROLL_SPEED = 60;
const MIN_AUTO_SCROLL_SPEED = 20;
const MAX_AUTO_SCROLL_SPEED = 240;
const SPEED_STEP = 5;
const VOICE_BASELINE_MIN = 0.003;

for (let i = 0; i < NOTES_SHARP.length; i += 1) {
  const option = document.createElement("option");
  option.value = String(i);
  option.textContent = NOTES_SHARP[i];
  if (i === 0) {
    option.selected = true;
  }
  targetKeySelect.append(option);
}

const normalizeIndex = (value) => ((value % 12) + 12) % 12;

let detectedOriginalKeyIndex = 0;
let currentSemitoneShift = 0;
let autoScrollSpeed = DEFAULT_AUTO_SCROLL_SPEED;
let liveScrollSpeed = DEFAULT_AUTO_SCROLL_SPEED;
let autoScrollRunning = false;
let autoScrollFrameId = null;
let autoScrollLastTimestamp = null;
let voiceFollowEnabled = false;
let voiceFrameId = null;
let voiceLastTimestamp = null;
let voiceBaseline = 0;
let voiceSmoothedLevel = 0;
let micStream = null;
let micAudioContext = null;
let micAnalyser = null;
let micSource = null;
let micDataBuffer = null;
let songs = [];
let selectedSongId = null;

const CHORD_TOKEN_REGEX = /^[A-G](?:#|b)?(?:(?:maj|min|sus|add|dim|aug|m|M)?\d{0,2}(?:\([#b+\-]?\d{1,2}\))*(?:[#b+\-]\d{1,2})*)?(?:\/[A-G](?:#|b)?)?$/;

function isLikelyChordToken(token, { allowSingleRoot = true } = {}) {
  const trimmed = token.trim();
  if (!trimmed) {
    return false;
  }

  if (!allowSingleRoot && /^[A-G](?:#|b)?$/.test(trimmed)) {
    return false;
  }

  return CHORD_TOKEN_REGEX.test(trimmed);
}

function transposeNote(note, semitones) {
  const index = NOTE_INDEX[note];
  if (index === undefined) {
    return note;
  }

  const transposedIndex = normalizeIndex(index + semitones);
  const preferFlats = note.includes("b") && !note.includes("#");
  return preferFlats ? NOTES_FLAT[transposedIndex] : NOTES_SHARP[transposedIndex];
}

function transposeChord(chord, semitones) {
  if (!isLikelyChordToken(chord, { allowSingleRoot: true })) {
    return chord;
  }

  const chordMatch = chord.match(/^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/);
  if (!chordMatch) {
    return chord;
  }

  const [, root, quality = "", bass] = chordMatch;
  const transposedRoot = transposeNote(root, semitones);
  const transposedBass = bass ? transposeNote(bass, semitones) : "";
  return `${transposedRoot}${quality}${transposedBass ? `/${transposedBass}` : ""}`;
}

function extractRootFromChord(chord) {
  const chordMatch = chord.match(/^([A-G](?:#|b)?)/);
  return chordMatch ? chordMatch[1] : null;
}

function detectOriginalKeyIndex(sourceText) {
  const bracketMatches = sourceText.match(/\[([^\]\n]+)\]/g) || [];
  for (const bracket of bracketMatches) {
    const chordCandidate = bracket.slice(1, -1).trim();
    if (!isLikelyChordToken(chordCandidate, { allowSingleRoot: true })) {
      continue;
    }

    const root = extractRootFromChord(chordCandidate);
    if (root && NOTE_INDEX[root] !== undefined) {
      return NOTE_INDEX[root];
    }
  }

  const inlineMatches = sourceText.match(/\b[A-G](?:#|b)?(?:m|maj|min|sus|add|dim|aug|M)?\d*(?:\/[A-G](?:#|b)?)?\b/g) || [];
  for (const inlineChord of inlineMatches) {
    if (!isLikelyChordToken(inlineChord, { allowSingleRoot: true })) {
      continue;
    }

    const root = extractRootFromChord(inlineChord);
    if (root && NOTE_INDEX[root] !== undefined) {
      return NOTE_INDEX[root];
    }
  }

  return 0;
}

function syncSelectFromShift() {
  const targetIndex = normalizeIndex(detectedOriginalKeyIndex + currentSemitoneShift);
  targetKeySelect.value = String(targetIndex);
}

function updateKeyInfo() {
  const original = NOTES_SHARP[detectedOriginalKeyIndex];
  const target = NOTES_SHARP[Number.parseInt(targetKeySelect.value, 10)];
  keyInfo.textContent = `Tom original detectado: ${original} | Tom de destino: ${target}`;
}

function setShiftFromTargetIndex(targetIndex) {
  const forward = normalizeIndex(targetIndex - detectedOriginalKeyIndex);
  currentSemitoneShift = forward > 6 ? forward - 12 : forward;
}

function persistSelectedSong() {
  if (!selectedSongId) {
    return;
  }

  songs = songs.map((song) => {
    if (song.id !== selectedSongId) {
      return song;
    }

    return {
      ...song,
      title: songTitleInput.value.trim() || song.title,
      content: inputText.value,
      semitoneShift: currentSemitoneShift,
      autoScrollSpeed,
    };
  });

  writeSongsToStorage();
  renderSongList();
}

function updateAutoScrollUi() {
  toggleAutoScrollButton.textContent = autoScrollRunning ? "Pausar rolagem" : "Iniciar rolagem";
  toggleVoiceFollowButton.classList.toggle("active-feature", voiceFollowEnabled);
  toggleVoiceFollowButton.textContent = voiceFollowEnabled ? "Seguir canto ativo" : "Seguir canto (beta)";
  scrollSpeedRange.value = String(autoScrollSpeed);
  if (voiceFollowEnabled) {
    scrollSpeedValue.textContent = `${autoScrollSpeed} px/s base | ${Math.round(liveScrollSpeed)} px/s atual`;
  } else {
    scrollSpeedValue.textContent = `${autoScrollSpeed} px/s`;
  }
}

function setAutoScrollSpeed(nextSpeed, { persist = false } = {}) {
  const bounded = Math.max(MIN_AUTO_SCROLL_SPEED, Math.min(MAX_AUTO_SCROLL_SPEED, nextSpeed));
  autoScrollSpeed = bounded;
  if (!voiceFollowEnabled) {
    liveScrollSpeed = bounded;
  }
  updateAutoScrollUi();
  if (persist) {
    persistSelectedSong();
  }
}

function setVoiceStatus(text) {
  voiceFollowStatus.textContent = text;
}

function getVoiceRmsLevel() {
  if (!micAnalyser || !micDataBuffer) {
    return 0;
  }

  micAnalyser.getByteTimeDomainData(micDataBuffer);

  let sumSquares = 0;
  for (let i = 0; i < micDataBuffer.length; i += 1) {
    const normalized = (micDataBuffer[i] - 128) / 128;
    sumSquares += normalized * normalized;
  }

  return Math.sqrt(sumSquares / micDataBuffer.length);
}

function stopVoiceLoop() {
  if (voiceFrameId !== null) {
    cancelAnimationFrame(voiceFrameId);
    voiceFrameId = null;
  }
  voiceLastTimestamp = null;
}

function voiceFollowTick(timestamp) {
  if (!voiceFollowEnabled) {
    return;
  }

  if (voiceLastTimestamp === null) {
    voiceLastTimestamp = timestamp;
  }

  const level = getVoiceRmsLevel();
  voiceSmoothedLevel = voiceSmoothedLevel * 0.85 + level * 0.15;

  if (voiceBaseline === 0) {
    voiceBaseline = Math.max(voiceSmoothedLevel, VOICE_BASELINE_MIN);
  } else {
    const isNearBaseline = voiceSmoothedLevel <= voiceBaseline * 1.12;
    const baselineAlpha = isNearBaseline ? 0.04 : 0.008;
    voiceBaseline = voiceBaseline * (1 - baselineAlpha) + voiceSmoothedLevel * baselineAlpha;
    voiceBaseline = Math.max(voiceBaseline, VOICE_BASELINE_MIN);
  }

  const ratio = voiceSmoothedLevel / voiceBaseline;
  const variation = Math.max(-0.35, Math.min(0.6, (ratio - 1) * 0.9));
  const targetLiveSpeed = Math.max(
    MIN_AUTO_SCROLL_SPEED,
    Math.min(MAX_AUTO_SCROLL_SPEED, autoScrollSpeed * (1 + variation))
  );

  liveScrollSpeed = liveScrollSpeed * 0.84 + targetLiveSpeed * 0.16;
  updateAutoScrollUi();

  if (ratio > 1.2) {
    setVoiceStatus("Seguindo canto: voz detectada, ajustando rolagem.");
  } else {
    setVoiceStatus("Seguindo canto: ouvindo ambiente e ajustando suavemente.");
  }

  voiceFrameId = requestAnimationFrame(voiceFollowTick);
}

function cleanupMicrophone() {
  if (micSource) {
    micSource.disconnect();
    micSource = null;
  }

  if (micAnalyser) {
    micAnalyser.disconnect();
    micAnalyser = null;
  }

  if (micStream) {
    micStream.getTracks().forEach((track) => track.stop());
    micStream = null;
  }

  if (micAudioContext) {
    micAudioContext.close();
    micAudioContext = null;
  }

  micDataBuffer = null;
}

async function startVoiceFollow() {
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setVoiceStatus("Seu navegador nao suporta captura de microfone.");
      return;
    }

    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) {
      setVoiceStatus("Nao foi possivel iniciar o processamento de audio neste navegador.");
      cleanupMicrophone();
      return;
    }

    micAudioContext = new AudioContextCtor();
    micAnalyser = micAudioContext.createAnalyser();
    micAnalyser.fftSize = 1024;
    micSource = micAudioContext.createMediaStreamSource(micStream);
    micSource.connect(micAnalyser);
    micDataBuffer = new Uint8Array(micAnalyser.fftSize);

    voiceFollowEnabled = true;
    voiceBaseline = 0;
    voiceSmoothedLevel = 0;
    voiceLastTimestamp = null;
    if (!autoScrollRunning) {
      startAutoScroll();
    }
    setVoiceStatus("Microfone ativo. Ajuste a velocidade base e comece a cantar.");
    updateAutoScrollUi();
    voiceFrameId = requestAnimationFrame(voiceFollowTick);
  } catch (error) {
    cleanupMicrophone();
    voiceFollowEnabled = false;
    updateAutoScrollUi();
    setVoiceStatus("Permissao de microfone negada ou indisponivel neste contexto.");
  }
}

function stopVoiceFollow() {
  voiceFollowEnabled = false;
  stopVoiceLoop();
  cleanupMicrophone();
  liveScrollSpeed = autoScrollSpeed;
  setVoiceStatus("Seguir canto desativado.");
  updateAutoScrollUi();
}

function toggleVoiceFollow() {
  if (voiceFollowEnabled) {
    stopVoiceFollow();
  } else {
    startVoiceFollow();
  }
}

function stopAutoScroll() {
  autoScrollRunning = false;
  autoScrollLastTimestamp = null;
  if (autoScrollFrameId !== null) {
    cancelAnimationFrame(autoScrollFrameId);
    autoScrollFrameId = null;
  }
  liveScrollSpeed = autoScrollSpeed;
  updateAutoScrollUi();
}

function autoScrollTick(timestamp) {
  if (!autoScrollRunning) {
    return;
  }

  if (autoScrollLastTimestamp === null) {
    autoScrollLastTimestamp = timestamp;
  }

  const elapsedSeconds = (timestamp - autoScrollLastTimestamp) / 1000;
  autoScrollLastTimestamp = timestamp;

  const speedToUse = voiceFollowEnabled ? liveScrollSpeed : autoScrollSpeed;
  playContent.scrollTop += speedToUse * elapsedSeconds;

  const maxScrollTop = playContent.scrollHeight - playContent.clientHeight;
  if (playContent.scrollTop >= maxScrollTop - 1) {
    stopAutoScroll();
    return;
  }

  autoScrollFrameId = requestAnimationFrame(autoScrollTick);
}

function startAutoScroll() {
  if (autoScrollRunning) {
    return;
  }

  autoScrollRunning = true;
  autoScrollLastTimestamp = null;
  updateAutoScrollUi();
  autoScrollFrameId = requestAnimationFrame(autoScrollTick);
}

function toggleAutoScroll() {
  if (autoScrollRunning) {
    stopAutoScroll();
  } else {
    startAutoScroll();
  }
}

function manualPlayScroll(delta) {
  playContent.scrollTop += delta;
}

function updatePlayView() {
  const songTitle = songTitleInput.value.trim() || "Musica sem nome";
  const targetKey = NOTES_SHARP[Number.parseInt(targetKeySelect.value, 10)] || "C";
  playSongTitle.textContent = songTitle;
  playSongKey.textContent = `Tom: ${targetKey}`;
  playContent.textContent = outputText.textContent || "";
}

function openPlayMode() {
  applyTranspose();
  playOverlay.classList.add("open");
  playOverlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("no-scroll");
  updateAutoScrollUi();
}

function closePlayMode() {
  stopVoiceFollow();
  stopAutoScroll();
  playOverlay.classList.remove("open");
  playOverlay.setAttribute("aria-hidden", "true");
  document.body.classList.remove("no-scroll");
}

function createSongId() {
  return `song-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function readSongsFromStorage() {
  try {
    const raw = localStorage.getItem(SONGS_STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((song) => typeof song?.id === "string");
  } catch (error) {
    return [];
  }
}

function writeSongsToStorage() {
  localStorage.setItem(SONGS_STORAGE_KEY, JSON.stringify(songs));
}

function getSelectedSong() {
  return songs.find((song) => song.id === selectedSongId) || null;
}

function renderSongList() {
  songList.innerHTML = "";

  if (!songs.length) {
    const emptyItem = document.createElement("li");
    emptyItem.className = "helper-text";
    emptyItem.textContent = "Nenhuma musica salva ainda.";
    songList.append(emptyItem);
    return;
  }

  songs.forEach((song) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = song.title;
    button.className = song.id === selectedSongId ? "active" : "";
    button.addEventListener("click", () => selectSong(song.id));
    item.append(button);
    songList.append(item);
  });
}

function selectSong(songId) {
  const song = songs.find((entry) => entry.id === songId);
  if (!song) {
    return;
  }

  selectedSongId = song.id;
  songTitleInput.value = song.title;
  inputText.value = song.content;
  currentSemitoneShift = Number.isInteger(song.semitoneShift) ? song.semitoneShift : 0;
  autoScrollSpeed = Number.isFinite(song.autoScrollSpeed) ? song.autoScrollSpeed : DEFAULT_AUTO_SCROLL_SPEED;
  liveScrollSpeed = autoScrollSpeed;
  stopAutoScroll();
  stopVoiceFollow();
  updateAutoScrollUi();
  applyTranspose();
  renderSongList();
}

function newSongDraft() {
  selectedSongId = null;
  currentSemitoneShift = 0;
  autoScrollSpeed = DEFAULT_AUTO_SCROLL_SPEED;
  liveScrollSpeed = autoScrollSpeed;
  stopAutoScroll();
  stopVoiceFollow();
  updateAutoScrollUi();
  songTitleInput.value = "";
  inputText.value = "";
  applyTranspose();
  renderSongList();
}

function saveSong() {
  const title = songTitleInput.value.trim();
  const content = inputText.value;

  if (!title) {
    alert("Informe o nome da musica para salvar.");
    return;
  }

  if (!content.trim()) {
    alert("Cole ou digite a cifra da musica antes de salvar.");
    return;
  }

  if (selectedSongId) {
    songs = songs.map((song) => {
      if (song.id !== selectedSongId) {
        return song;
      }

      return {
        ...song,
        title,
        content,
        semitoneShift: currentSemitoneShift,
        autoScrollSpeed,
      };
    });
  } else {
    const created = {
      id: createSongId(),
      title,
      content,
      semitoneShift: currentSemitoneShift,
      autoScrollSpeed,
    };
    songs.push(created);
    selectedSongId = created.id;
  }

  writeSongsToStorage();
  renderSongList();
  applyTranspose();
}

function deleteSong() {
  if (!selectedSongId) {
    alert("Selecione uma musica da lista para remover.");
    return;
  }

  const selected = getSelectedSong();
  const shouldDelete = window.confirm(`Remover a musica "${selected?.title || ""}" da lista?`);
  if (!shouldDelete) {
    return;
  }

  songs = songs.filter((song) => song.id !== selectedSongId);
  writeSongsToStorage();

  if (songs.length) {
    selectSong(songs[0].id);
  } else {
    newSongDraft();
  }
}

function transformBrackets(line, semitones) {
  return line.replace(/\[([^\]\n]+)\]/g, (_, chord) => {
    const cleanChord = chord.trim();
    return isLikelyChordToken(cleanChord, { allowSingleRoot: true })
      ? `[${transposeChord(cleanChord, semitones)}]`
      : `[${cleanChord}]`;
  });
}

function stripTokenPunctuation(token) {
  return token.replace(/^[|()[\],.;:]+|[|()[\],.;:]+$/g, "");
}

function lineLooksLikeChordLine(line) {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) {
    return false;
  }

  const chordLikeCount = tokens.filter((token) => {
    const cleaned = stripTokenPunctuation(token);
    return isLikelyChordToken(cleaned, { allowSingleRoot: true });
  }).length;

  return chordLikeCount >= 2 && chordLikeCount / tokens.length >= 0.6;
}

function transposeInlineToken(rawToken, semitones) {
  const tokenMatch = rawToken.match(/^([|()[\],.;:]*)([^\s]+?)([|()[\],.;:]*)$/);
  if (!tokenMatch) {
    return rawToken;
  }

  const [, prefix, core, suffix] = tokenMatch;
  if (!isLikelyChordToken(core, { allowSingleRoot: true })) {
    return rawToken;
  }

  return `${prefix}${transposeChord(core, semitones)}${suffix}`;
}

function transformInline(line, semitones) {
  if (!lineLooksLikeChordLine(line)) {
    return line;
  }

  return line.replace(/\S+/g, (token) => transposeInlineToken(token, semitones));
}

function applyTranspose() {
  const source = inputText.value || "";
  detectedOriginalKeyIndex = detectOriginalKeyIndex(source);
  syncSelectFromShift();
  updateKeyInfo();

  const result = source
    .split("\n")
    .map((line) => transformInline(transformBrackets(line, currentSemitoneShift), currentSemitoneShift))
    .join("\n");

  outputText.textContent = result;
  updatePlayView();
}

function changeSemitone(delta) {
  currentSemitoneShift += delta;
  syncSelectFromShift();
  applyTranspose();
}

function downloadPdf() {
  const content = (outputText.textContent || "").trim();
  if (!content) {
    alert("A cifra alterada está vazia. Clique em 'Aplicar troca' primeiro.");
    return;
  }

  if (!window.jspdf || !window.jspdf.jsPDF) {
    alert("Biblioteca de PDF não carregou. Verifique sua conexão e tente novamente.");
    return;
  }

  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "mm", format: "a4" });

  const marginLeft = 14;
  const marginTop = 16;
  const maxWidth = 182;

  pdf.setFont("courier", "normal");
  pdf.setFontSize(10);

  const lines = pdf.splitTextToSize(content, maxWidth);
  pdf.text(lines, marginLeft, marginTop);
  pdf.save("cifra-transposta.pdf");
}

applyButton.addEventListener("click", applyTranspose);
targetKeySelect.addEventListener("change", () => {
  const targetIndex = Number.parseInt(targetKeySelect.value, 10);
  setShiftFromTargetIndex(targetIndex);
  applyTranspose();
});
upButton.addEventListener("click", () => changeSemitone(1));
downButton.addEventListener("click", () => changeSemitone(-1));
downloadButton.addEventListener("click", downloadPdf);
openPlayModeButton.addEventListener("click", openPlayMode);
closePlayModeButton.addEventListener("click", closePlayMode);
toggleAutoScrollButton.addEventListener("click", toggleAutoScroll);
toggleVoiceFollowButton.addEventListener("click", toggleVoiceFollow);
scrollSpeedRange.addEventListener("input", () => {
  const speed = Number.parseInt(scrollSpeedRange.value, 10);
  setAutoScrollSpeed(speed);
});
scrollSpeedRange.addEventListener("change", () => {
  const speed = Number.parseInt(scrollSpeedRange.value, 10);
  setAutoScrollSpeed(speed, { persist: true });
});
slowerScrollButton.addEventListener("click", () => {
  setAutoScrollSpeed(autoScrollSpeed - SPEED_STEP, { persist: true });
});
fasterScrollButton.addEventListener("click", () => {
  setAutoScrollSpeed(autoScrollSpeed + SPEED_STEP, { persist: true });
});
newSongButton.addEventListener("click", newSongDraft);
saveSongButton.addEventListener("click", saveSong);
deleteSongButton.addEventListener("click", deleteSong);
document.addEventListener("keydown", (event) => {
  if (playOverlay.classList.contains("open")) {
    if (event.key === " ") {
      event.preventDefault();
      toggleAutoScroll();
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      setAutoScrollSpeed(autoScrollSpeed + SPEED_STEP, { persist: true });
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setAutoScrollSpeed(autoScrollSpeed - SPEED_STEP, { persist: true });
      return;
    }

    if (event.key === "ArrowRight") {
      event.preventDefault();
      manualPlayScroll(80);
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      manualPlayScroll(-80);
      return;
    }

    if (event.key.toLowerCase() === "v") {
      event.preventDefault();
      toggleVoiceFollow();
      return;
    }
  }

  if (event.key === "Escape" && playOverlay.classList.contains("open")) {
    closePlayMode();
  }
});

songs = readSongsFromStorage();

if (songs.length) {
  selectSong(songs[0].id);
} else {
  inputText.value = `[C]Hoje eu preciso te [G]encontrar
Pra [Am]te contar um [F]segredo
[Dm]Fala que eu vou [G]te escutar`;
  songTitleInput.value = "Musica exemplo";
  applyTranspose();
  renderSongList();
}

updateAutoScrollUi();
