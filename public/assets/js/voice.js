import { encodePCM16, decodePCM16 } from './voice-audio.mjs';
import { ConversationLog } from './voice-log.mjs';
import { VoiceActivity } from './voice-activity.mjs';

const dialog = document.getElementById('voiceDialog');
const launch = document.getElementById('voiceLaunch');
const start = document.getElementById('voiceStart');
const stop = document.getElementById('voiceStop');
const status = document.getElementById('voiceStatus');
const transcript = document.getElementById('voiceTranscript');
const indicator = document.getElementById('voiceIndicator');
const saveStatus = document.getElementById('voiceSaveStatus');
const liveAudio = document.getElementById('voiceLiveAudio');
const providerLabel = document.getElementById('voiceProvider');
const previewForm = document.getElementById('voicePreviewAccess');
const privatePreview = previewForm && new URLSearchParams(location.search).get('prueba-voz') === 'openai';
const sessionEndpoint = '/.netlify/functions/voice-session' + (privatePreview ? '?preview=openai' : '');
let previewPassword = '';
let storageAvailable = false;
let consentVersion = null;
let active = null;
let previousFocus;
let available = null;
let provider = 'gemini';
const unavailableMessage = 'El asistente por voz está descansando por ahora. Intenta más tarde o podemos ayudarte acá: pulsa «Agendar asesoría gratis».';

function state(name, text) {
  if (indicator.dataset.state !== name) indicator.dataset.state = name;
  if (status.textContent !== text) status.textContent = text;
}
const waveBars = [...indicator.querySelectorAll('.voice-wave span')];
function feedback(run) {
  const messages = { receiving: 'Te escucho: el micrófono está recibiendo tu voz.', thinking: 'Pensando… Estoy preparando tu respuesta.', speaking: 'La asistente está hablando. Puedes interrumpirla.', listening: 'Te escucho. Puedes hablar cuando quieras.' };
  state(run.activity.state, messages[run.activity.state]);
  if (run.activity.state === 'receiving') {
    waveBars.forEach((bar, index) => {
      const profile = [0.45, 0.75, 1, 0.75, 0.45][index];
      bar.style.transform = `scaleY(${.18 + run.activity.level * profile * 2.2})`;
    });
  }
}
function current(run) { return active === run && !run.cancelled; }
const waitPhrases = ['Dame un momento.', 'Estoy pensando cómo ayudarte.'];
const stalledAdvice = 'Esta vez no pude completar mi respuesta. Si quieres entrar en más detalle, te recomiendo agendar una asesoría gratis. En nuestro equipo podemos revisar tu proceso contigo.';
const closingVoice = {};
function stopWaitNotice(run) {
  clearTimeout(run.replyTimeout);
  run.lastSpeech = null;
  if (run.notice) {
    run.notice = null;
    window.speechSynthesis?.cancel();
  }
}
function checkWait(run, userSpeaking, assistantSpeaking) {
  if (!run.ready) return;
  if (assistantSpeaking) { stopWaitNotice(run); return; }
  if (userSpeaking) {
    stopWaitNotice(run);
    if (run.lastSpeech == null) run.turnReplyText = '';
    run.lastSpeech = performance.now();
    return;
  }
  if (run.lastSpeech == null || performance.now() - run.lastSpeech < 2700) return;
  run.lastSpeech = null;
  // Release the microphone and restore the start button if this turn never gets audio.
  run.replyTimeout = setTimeout(() => {
    if (!current(run)) return;
    if (run.turnReplyText?.trim()) {
      const answer = run.turnReplyText.trim();
      end('La respuesta llegó por texto. Puedes leerla aquí o iniciar otra conversación.');
      transcript.textContent = answer;
      speakNotice(closingVoice, answer);
      return;
    }
    end(stalledAdvice);
    speakNotice(closingVoice, stalledAdvice);
  }, 12000);
  const phrase = waitPhrases[run.noticeCount++ % waitPhrases.length];
  state('thinking', phrase);
  speakNotice(run, phrase);
}
function speakNotice(run, phrase) {
  const synth = window.speechSynthesis;
  if (!synth || !window.SpeechSynthesisUtterance) return;
  const speech = new window.SpeechSynthesisUtterance(phrase);
  speech.lang = 'es-CL';
  const voices = synth.getVoices().filter(v => v.localService && /^es/i.test(v.lang));
  speech.voice = voices.find(v => v.lang === 'es-CL') || voices[0] || null;
  run.notice = speech;
  speech.onend = speech.onerror = () => { if (run.notice === speech) run.notice = null; };
  synth.speak(speech);
}
function audioMeter(run, stream) {
  const source = run.audio.createMediaStreamSource(stream);
  const meter = run.audio.createAnalyser();
  meter.fftSize = 2048;
  source.connect(meter);
  const frame = new Float32Array(meter.fftSize);
  return () => {
    meter.getFloatTimeDomainData(frame);
    let energy = 0;
    for (const sample of frame) energy += sample * sample;
    return Math.sqrt(energy / frame.length);
  };
}
function clearPlayback(run) {
  for (const source of run.playing) { try { source.stop(); } catch { /* already stopped */ } }
  run.playing.clear(); run.nextAudio = 0;
}
function end(text = 'Conversación terminada. Puedes volver a empezar o agendar tu asesoría.') {
  stopWaitNotice(closingVoice);
  const run = active;
  active = null;
  if (run) {
    run.cancelled = true; run.abort.abort();
    stopWaitNotice(run); clearInterval(run.meterTimer);
    run.activity.reset();
    clearTimeout(run.timeout); clearTimeout(run.connectionTimer);
    clearInterval(run.logTimer);
    run.log?.save(true);
    clearPlayback(run);
    if (run.worklet) { run.worklet.port.onmessage = null; run.worklet.disconnect(); }
    run.source?.disconnect(); run.silent?.disconnect();
    run.stream?.getTracks().forEach(track => track.stop());
    run.socket?.close();
    if (run.channel?.readyState === 'open') {
      try { run.channel.send(JSON.stringify({ type: 'session.close' })); } catch { /* already disconnected */ }
    }
    run.peer?.close();
    if (liveAudio?.srcObject) {
      liveAudio.srcObject = null;
      liveAudio.hidden = true;
    }
    run.audio?.close().catch(() => {});
  }
  start.disabled = available === false; start.hidden = false; stop.hidden = true;
  state('idle', text);
  waveBars.forEach(bar => { bar.style.transform = ''; });
}

async function checkAvailability() {
  start.disabled = true;
  if (privatePreview && !previewPassword) {
    previewForm.hidden = false;
    state('idle', 'Prueba privada de OpenAI. Ingresa la clave del panel de conversaciones.');
    return;
  }
  try {
    const response = await fetch(sessionEndpoint, {
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
      ...(privatePreview ? { headers: { Authorization: `Bearer ${previewPassword}` } } : {}),
    });
    if (privatePreview && response.status === 401) {
      previewPassword = '';
      available = false;
      previewForm.hidden = false;
      state('idle', 'La clave del panel no es válida. Intenta de nuevo.');
      return;
    }
    const data = response.ok ? await response.json() : null;
    available = data?.enabled === true && data?.storageAvailable === true;
    storageAvailable = data?.storageAvailable === true;
    consentVersion = data?.consentVersion;
    provider = data?.provider === 'openai' ? 'openai' : 'gemini';
    providerLabel.textContent = provider === 'openai' ? 'OpenAI' : 'Google Gemini';
  } catch { available = false; }
  if (!dialog.open) return;
  start.disabled = !available;
  saveStatus.textContent = '';
  state('idle', available ? 'Listo para conversar. Tú decides cuándo activar el micrófono.' : unavailableMessage);
}

function startLog(run, token) {
  if (!token) throw new Error('Missing storage session');
  run.log = new ConversationLog(token, { report: text => { if (active === run || !active) saveStatus.textContent = text; } });
  run.logTimer = setInterval(() => run.log.save(), 5000);
}

async function connectOpenAI(run, stream) {
  const peer = new RTCPeerConnection();
  run.peer = peer;
  if (run.audio) {
    const inputLevel = audioMeter(run, stream);
    let voiced = 0;
    run.meterTimer = setInterval(() => {
      voiced = inputLevel() > .018 ? voiced + 1 : 0;
      checkWait(run, voiced >= 2, (run.outputLevel?.() || 0) > .004);
    }, 40);
  }
  const channel = peer.createDataChannel('oai-events');
  run.channel = channel;
  let lastRole;
  for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
  peer.ontrack = ({ track }) => {
    if (!current(run)) return;
    liveAudio.srcObject = new MediaStream([track]);
    if (run.audio) run.outputLevel = audioMeter(run, liveAudio.srcObject);
    liveAudio.play().catch(() => { if (current(run)) liveAudio.hidden = false; });
  };
  peer.onconnectionstatechange = () => {
    if (current(run) && peer.connectionState === 'failed') end(unavailableMessage);
  };
  channel.onclose = () => { if (current(run)) end(unavailableMessage); };
  channel.onmessage = ({ data }) => {
    if (!current(run)) return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === 'error') { end(unavailableMessage); return; }
    if (event.type === 'session.closed') { end(); return; }
    if (event.type === 'session.started' && !run.ready) {
      run.ready = true;
      clearTimeout(run.connectionTimer);
      window.geniaTrack?.('voice_session_start');
      state('listening', 'Te escucho. Puedes hablar cuando quieras.');
      run.timeout = setTimeout(() => { if (current(run)) end('Terminamos esta conversación de tres minutos. Si quieres seguir, agenda tu asesoría gratis.'); }, 180000);
    }
    const role = event.type === 'session.input_transcript.delta' ? 'user' :
      event.type === 'session.output_transcript.delta' ? 'assistant' : null;
    if (!role || typeof event.delta !== 'string') return;
    if (role !== lastRole) run.log?.newTurn();
    if (role === 'user') run.turnReplyText = '';
    else run.turnReplyText = ((run.turnReplyText || '') + event.delta).slice(-2400);
    if (role === 'assistant') {
      if (lastRole !== role) transcript.textContent = '';
      transcript.textContent = (transcript.textContent + event.delta).slice(-2400);
    } else if (!run.analyticsUsed) {
      run.analyticsUsed = true;
      window.geniaTrack?.('voice_assistant_use');
    }
    lastRole = role;
    run.log?.append(role, event.delta);
  };
  const offer = await peer.createOffer();
  if (!current(run)) return;
  await peer.setLocalDescription(offer);
  if (peer.iceGatheringState !== 'complete') {
    await new Promise((resolve, reject) => {
      const signal = run.abort.signal;
      const onAbort = () => { cleanup(); reject(signal.reason); };
      const onState = () => { if (peer.iceGatheringState === 'complete') { cleanup(); resolve(); } };
      const cleanup = () => {
        peer.removeEventListener('icegatheringstatechange', onState);
        signal.removeEventListener('abort', onAbort);
      };
      peer.addEventListener('icegatheringstatechange', onState);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort(); else onState();
    });
  }
  if (!current(run)) return;
  const response = await fetch(sessionEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(privatePreview ? { Authorization: `Bearer ${previewPassword}` } : {}),
    },
    body: JSON.stringify({ provider: 'openai', sdp: peer.localDescription.sdp, consent: true, saveTranscript: true, consentVersion }),
    signal: run.abort.signal,
  });
  if (!response.ok) throw new Error('Live session unavailable');
  const session = await response.json();
  if (!current(run)) return;
  if (session.provider !== 'openai') throw new Error('Unexpected voice provider');
  startLog(run, session.log?.token);
  await peer.setRemoteDescription({ type: 'answer', sdp: session.sdp });
}

function playAudio(run, part) {
  if (!current(run) || !part.mimeType?.startsWith('audio/pcm')) return;
  const rate = Number(part.mimeType.match(/rate=(\d+)/)?.[1] || 24000);
  if (![16000, 24000, 48000].includes(rate) || part.data.length > 2_000_000) return;
  const bytes = Uint8Array.from(atob(part.data), ch => ch.charCodeAt(0));
  const samples = decodePCM16(bytes);
  const buffer = run.audio.createBuffer(1, samples.length, rate);
  buffer.copyToChannel(samples, 0);
  const source = run.audio.createBufferSource(); source.buffer = buffer; source.connect(run.audio.destination);
  run.playing.add(source);
  const when = Math.max(run.audio.currentTime + 0.025, run.nextAudio);
  run.nextAudio = when + buffer.duration;
  stopWaitNotice(run); run.activity.audioStarted(); feedback(run);
  source.onended = () => {
    run.playing.delete(source);
    if (current(run) && run.playing.size === 0) { run.activity.playbackEnded(); feedback(run); }
  };
  source.start(when);
}

async function begin() {
  if (active || !available || !storageAvailable) return;
  stopWaitNotice(closingVoice);
  const useOpenAI = provider === 'openai';
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !(useOpenAI ? window.RTCPeerConnection : window.AudioWorkletNode)) {
    state('idle', 'Tu navegador no permite la conversación por voz. Puedes usar el formulario de contacto.'); return;
  }
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!useOpenAI && !Audio) { state('idle', 'Prueba con un navegador actualizado o usa el formulario.'); return; }
  const wantsSave = storageAvailable;
  const run = { cancelled: false, abort: new AbortController(), playing: new Set(), nextAudio: 0, activity: new VoiceActivity(), noticeCount: 0 };
  saveStatus.textContent = '';
  active = run; start.hidden = true; stop.hidden = false; transcript.textContent = '';
  state('connecting', 'Preparando el micrófono…');
  run.connectionTimer = setTimeout(() => { if (current(run)) end('No pudimos iniciar el micrófono a tiempo. Puedes volver a intentar o usar el formulario.'); }, 30000);
  try {
    // Resume in the click gesture, before asynchronous permission/token requests (Safari).
    if (Audio) { run.audio = new Audio(); await run.audio.resume(); }
    if (!current(run)) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    if (!current(run)) { stream.getTracks().forEach(track => track.stop()); return; }
    run.stream = stream;
    state('connecting', 'Conectando con el asistente…');
    clearTimeout(run.connectionTimer);
    run.connectionTimer = setTimeout(() => { if (current(run)) end(unavailableMessage); }, 15000);
    if (useOpenAI) { await connectOpenAI(run, stream); return; }
    const [, response] = await Promise.all([run.audio.audioWorklet.addModule('/assets/js/voice-capture.js'), fetch('/.netlify/functions/voice-session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ consent: true, saveTranscript: wantsSave, consentVersion }), signal: run.abort.signal,
    })]);
    if (!current(run)) return;
    if (!response.ok) { end(unavailableMessage); return; }
    const session = await response.json();
    if (!current(run)) return;
    if (wantsSave) startLog(run, session.log?.token);
    if (typeof session.token !== 'string' || !session.token.startsWith('auth_tokens/') || !/^models\/[a-z0-9.-]+$/.test(session.model)) throw new Error('Invalid session');
    const socket = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(session.token)}`);
    run.socket = socket;
    socket.onopen = () => { if (current(run)) socket.send(JSON.stringify({ setup: { model: session.model } })); };
    // Serialize binary Blob decoding so setup/audio/interruption events stay ordered.
    let messages = Promise.resolve();
    socket.onmessage = event => {
      messages = messages.then(async () => {
        if (!current(run)) return;
        const raw = typeof event.data === 'string' ? event.data : await event.data.text();
        if (!current(run)) return;
        const message = JSON.parse(raw);
        if (message.error) { end(unavailableMessage); return; }
        if (message.setupComplete && !run.ready) {
          window.geniaTrack?.('voice_session_start');
          run.ready = true; clearTimeout(run.connectionTimer);
          run.source = run.audio.createMediaStreamSource(stream);
          run.worklet = new AudioWorkletNode(run.audio, 'genia-voice-capture');
          run.silent = run.audio.createGain(); run.silent.gain.value = 0;
          run.worklet.port.onmessage = ({ data }) => {
            if (!current(run) || socket.readyState !== WebSocket.OPEN) return;
            if (socket.bufferedAmount > 128000) { end('La conexión está lenta. Intenta nuevamente con una señal más estable.'); return; }
            const bytes = encodePCM16(data.samples);
            let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
            socket.send(JSON.stringify({ realtimeInput: { audio: { data: btoa(binary), mimeType: `audio/pcm;rate=${data.rate}` } } }));
            run.activity.microphone(data.samples, performance.now()); feedback(run);
            checkWait(run, run.activity.hotFrames >= 3, run.playing.size > 0);
          };
          run.source.connect(run.worklet); run.worklet.connect(run.silent); run.silent.connect(run.audio.destination);
          run.activity.waiting(); feedback(run);
          socket.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'Preséntate brevemente como Genia, asistente de IA y parte del equipo de Genia Labs y pregúntame a qué se dedica mi negocio.' }] }], turnComplete: true } }));
          run.timeout = setTimeout(() => { if (current(run)) end('Terminamos esta conversación de tres minutos. Si quieres seguir, agenda tu asesoría gratis.'); }, Math.min(Number(session.maxSeconds) || 180, 180) * 1000);
        }
        const content = message.serverContent;
        if (content?.inputTranscription?.text) {
          if (!run.analyticsUsed) { run.analyticsUsed = true; window.geniaTrack?.('voice_assistant_use'); }
          run.log?.append('user', content.inputTranscription.text);
        }
        if (content?.outputTranscription?.text) run.log?.append('assistant', content.outputTranscription.text);
        if (content?.turnComplete || content?.interrupted) run.log?.newTurn();
        if (content?.interrupted) { clearPlayback(run); run.activity.interrupted(); feedback(run); }
        if (content?.outputTranscription?.text) {
          if (run.newTurn) { transcript.textContent = ''; run.newTurn = false; }
          transcript.textContent = (transcript.textContent + content.outputTranscription.text).slice(-2400);
        }
        for (const part of content?.modelTurn?.parts || []) if (part.inlineData) playAudio(run, part.inlineData);
        if (content?.turnComplete) { run.newTurn = true; run.activity.turnComplete(); feedback(run); }
        if (message.goAway) end('La sesión terminó. Puedes volver a empezar o agendar tu asesoría.');
      }).catch(() => { if (current(run)) end(unavailableMessage); });
    };
    socket.onerror = () => { if (current(run)) end(unavailableMessage); };
    socket.onclose = () => { if (current(run)) end(); };
    stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => { if (current(run)) end('El micrófono se desconectó. Puedes volver a empezar.'); }));
  } catch (error) {
    if (!current(run)) return;
    end(error.name === 'NotAllowedError' ? 'No se habilitó el micrófono. Puedes permitirlo en tu navegador o usar el formulario.' : unavailableMessage);
  }
}

launch.addEventListener('click', () => {
  previousFocus = document.activeElement; dialog.showModal(); launch.setAttribute('aria-expanded', 'true');
  window.geniaTrack?.('voice_assistant_open');
  checkAvailability();
});
if (privatePreview) previewForm.addEventListener('submit', event => {
  event.preventDefault();
  previewPassword = previewForm.elements.password.value;
  previewForm.reset();
  previewForm.hidden = true;
  checkAvailability();
});
document.getElementById('voiceClose').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { end(); transcript.textContent = ''; launch.setAttribute('aria-expanded', 'false'); previousFocus?.focus(); });
dialog.addEventListener('cancel', () => end());
document.getElementById('voiceContact').addEventListener('click', () => dialog.close());
start.addEventListener('click', begin); stop.addEventListener('click', () => end());
window.addEventListener('pagehide', () => end());
document.addEventListener('visibilitychange', () => { if (document.hidden && active) end('Pausamos la conversación al salir de esta pestaña. Puedes volver a empezar.'); });
