// Calls each Sarvam API once, so you know your key and the three models work before a demo.
// Run: npm run check

const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const KEY = process.env.SARVAM_API_KEY;
const BASE = 'https://api.sarvam.ai';
if (!KEY) { console.log('SARVAM_API_KEY is missing. Put it in .env first.'); process.exit(1); }

async function call(name, pathname, init) {
  const started = Date.now();
  const res = await fetch(BASE + pathname, { ...init, headers: { 'api-subscription-key': KEY, ...(init.headers || {}) } });
  const text = await res.text();
  const ms = Date.now() - started;
  if (!res.ok) { console.log(`FAIL  ${name}  (${res.status}, ${ms} ms)\n      ${text.slice(0, 300)}`); return null; }
  console.log(`ok    ${name}  (${ms} ms)`);
  return JSON.parse(text);
}

(async () => {
  const voice = {
    text: 'नमस्कार, मी एक एआय सहाय्यक बोलत आहे.',
    language_code: 'mr-IN',
    model: process.env.SARVAM_VOICE_MODEL || 'bulbul:v3',
    speaker: process.env.SARVAM_VOICE || 'ritu',
    output_audio_codec: 'mp3',
  };
  const tts = await call('Bulbul text to speech (Marathi)', '/text-to-speech', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(voice),
  });

  if (tts?.audios?.[0]) {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(tts.audios[0], 'base64')], { type: 'audio/mpeg' }), 'check.mp3');
    form.append('model', 'saaras:v4');
    form.append('mode', 'transcribe');
    form.append('language_code', 'mr-IN');
    const stt = await call('Saaras speech to text (hears the line above)', '/speech-to-text', { method: 'POST', body: form });
    if (stt) console.log(`      heard: ${stt.transcript}`);
  }

  for (const model of new Set([process.env.SARVAM_BRAIN_MODEL || 'sarvam-105b', process.env.SARVAM_TALK_MODEL || 'sarvam-105b'])) {
    const chat = await call(`${model} chat, JSON mode`, '/v2/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Return JSON only: {"say": "<one short polite greeting in Marathi>", "meaning": "<the same in English>"}' }],
        max_tokens: 600, reasoning_effort: 'low', response_format: { type: 'json_object' },
      }),
    });
    if (chat) console.log(`      said: ${chat.choices?.[0]?.message?.content?.trim().slice(0, 200)}`);
  }
})();
