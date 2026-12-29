// Ho Jayega: tell it the call you keep avoiding, it does the talking in their language.
// No dependencies. Needs Node 20+ and a Sarvam API key in .env.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

loadEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const KEY = process.env.SARVAM_API_KEY || '';
const BASE = 'https://api.sarvam.ai';
const BRAIN_MODEL = process.env.SARVAM_BRAIN_MODEL || 'sarvam-105b';
const TALK_MODEL = process.env.SARVAM_TALK_MODEL || 'sarvam-105b';
const VOICE_MODEL = process.env.SARVAM_VOICE_MODEL || 'bulbul:v3';
const VOICE = process.env.SARVAM_VOICE || 'ritu';
const MAX_TURNS = 12; // replies from the other person, so a stuck call cannot burn credits

// Languages Bulbul can speak, so the agent can use any of them on a call.
const LANGS = {
  'hi-IN': 'Hindi', 'mr-IN': 'Marathi', 'kn-IN': 'Kannada', 'ta-IN': 'Tamil',
  'te-IN': 'Telugu', 'bn-IN': 'Bengali', 'gu-IN': 'Gujarati', 'ml-IN': 'Malayalam',
  'pa-IN': 'Punjabi', 'od-IN': 'Odia', 'en-IN': 'English',
};

const calls = new Map();

// ---------- Sarvam ----------

async function sarvam(pathname, init) {
  if (!KEY) throw fail(500, 'SARVAM_API_KEY is missing. Add it to .env and restart.');
  const res = await fetch(BASE + pathname, {
    ...init,
    headers: { 'api-subscription-key': KEY, ...(init.headers || {}) },
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) {
    const message = data?.error?.message || data?.detail || text.slice(0, 200) || 'request failed';
    throw fail(res.status === 429 ? 429 : 502, `Sarvam ${pathname} said ${res.status}: ${message}`, res.status);
  }
  return data;
}

// Saaras: speech to text.
async function hear(buffer, mime, lang) {
  const type = (mime || 'audio/webm').split(';')[0];
  const ext = type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([buffer], { type }), `speech.${ext}`);
  form.append('model', 'saaras:v4');
  form.append('mode', 'transcribe');
  form.append('language_code', lang && LANGS[lang] ? lang : 'unknown');
  const data = await sarvam('/speech-to-text', { method: 'POST', body: form });
  return { text: (data.transcript || '').trim(), lang: data.language_code || null };
}

// Bulbul: text to speech. Returns base64 mp3.
async function speak(text, lang) {
  const body = {
    text: text.slice(0, 2400),
    language_code: LANGS[lang] ? lang : 'en-IN',
    model: VOICE_MODEL,
    speaker: VOICE,
    output_audio_codec: 'mp3',
  };
  let data;
  try {
    data = await sarvam('/text-to-speech', json(body));
  } catch (err) {
    if (err.upstream !== 400) throw err;
    delete body.speaker; // voice not valid for this model: fall back to the model's default voice
    data = await sarvam('/text-to-speech', json(body));
  }
  return data.audios?.[0] || '';
}

// Mayura: translation, used when the model did not translate a line itself.
async function translate(text, from, to) {
  if (from === to) return '';
  try {
    const data = await sarvam('/translate', json({ input: text.slice(0, 900), source_language_code: from, target_language_code: to, model: 'mayura:v1' }));
    return (data.translated_text || '').trim();
  } catch (err) {
    console.error('translate failed:', err.message);
    return '';
  }
}

// Sarvam 105B: returns a parsed JSON object.
async function think(model, system, user, maxTokens = 1500) {
  const body = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.3,
    max_tokens: maxTokens,
    reasoning_effort: 'low',
    response_format: { type: 'json_object' },
  };
  const headers = { Authorization: `Bearer ${KEY}` };
  let data;
  try {
    data = await sarvam('/v2/chat/completions', json(body, headers));
  } catch (err) {
    if (err.upstream !== 400) throw err;
    delete body.response_format;
    delete body.reasoning_effort;
    data = await sarvam('/v2/chat/completions', json(body, headers));
  }
  let choice = data.choices?.[0];
  if (!choice?.message?.content) {
    // Reasoning can use up the whole budget and leave no answer. Ask again with more room.
    console.error(`empty reply from ${model}: finish=${choice?.finish_reason} usage=${JSON.stringify(data.usage || {})}`);
    body.max_tokens = Math.max(4000, maxTokens * 3);
    data = await sarvam('/v2/chat/completions', json(body, headers));
    choice = data.choices?.[0];
  }
  return parseObject(choice?.message?.content || '');
}

function json(body, headers = {}) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

function parseObject(content) {
  const cleaned = content.replace(/```(?:json)?/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { /* fall through */ }
  }
  return { _text: cleaned };
}

// ---------- The three jobs: plan the call, talk, report back ----------

async function planCall(task, userName, theirLang) {
  const system = [
    'You prepare a phone call that an AI assistant will make for a person.',
    'Read what the person wants and return JSON only, with these keys:',
    '"callee": who is being called, in 1 to 3 English words (for example "plumber").',
    '"goal": one English sentence saying what the call must achieve.',
    '"must_get": array of the answers the person needs back (for example "visit time", "price").',
    '"limits": array of limits the person gave (for example "at most 500 rupees"). Empty if none.',
    '"details": array of facts the callee may need, taken only from the person\'s words. Empty if none.',
    'Never add facts the person did not give.',
  ].join('\n');
  const user = `Person's name: ${userName}\nThe callee speaks: ${LANGS[theirLang]}\nWhat the person said:\n${task}`;
  const plan = await think(BRAIN_MODEL, system, user, 1200);
  return {
    callee: str(plan.callee) || 'the other person',
    goal: str(plan.goal) || task,
    must_get: list(plan.must_get),
    limits: list(plan.limits),
    details: list(plan.details),
  };
}

async function nextLine(call) {
  const their = LANGS[call.theirLang];
  const mine = LANGS[call.userLang];
  const system = [
    `You are "Ho Jayega", an AI assistant on a live phone call. You are calling a ${call.plan.callee} for ${call.userName}.`,
    `Speak only ${their}, the way people speak it on the phone: short, polite, everyday words. One or two sentences per turn.`,
    'You speak with a woman\'s voice, so use feminine verb forms for yourself.',
    `The person on the line is the ${call.plan.callee}. Talk to them directly, as "you", and ask them for what ${call.userName} needs.`,
    `${call.userName} is the customer. The ${call.plan.callee} is the one who does the work or comes over. Never mix the two up.`,
    `Your first line must say that you are an AI assistant calling for ${call.userName}, then say why you are calling.`,
    `Goal: ${call.plan.goal}`,
    `You must find out: ${call.plan.must_get.join('; ') || 'whether they can do it'}`,
    `Limits you cannot cross: ${call.plan.limits.join('; ') || 'none given'}`,
    `Facts you may share: ${call.plan.details.join('; ') || 'none given'}`,
    `The person's own words were: "${call.task}"`,
    'Rules:',
    `- Never invent facts about ${call.userName}. If they ask something you do not know, say ${call.userName} will tell them directly.`,
    '- If they ask for more than a limit allows, ask once for something within the limit. If they still refuse, do not agree. Say you will check and close the call.',
    '- Ask for one thing at a time. If you could not hear them, ask them to say it again.',
    '- When you have every answer, or they clearly refuse, repeat what was agreed in one sentence, thank them, and end.',
    'Return JSON only, with these keys:',
    `"say": your next line, in ${their}, in its own script.`,
    `"meaning": the same line translated into ${mine}.`,
    `"heard_meaning": what the other person just said, translated into ${mine}. Never leave it in ${their}. Empty string if they have not spoken yet.`,
    '"done": true only if this line ends the call.',
  ].join('\n');
  const heard = call.turns.map((t) => `${t.who === 'agent' ? 'YOU' : 'THEM'}: ${t.text}`).join('\n');
  const user = heard ? `The call so far:\n${heard}\n\nWrite your next line.` : 'The call has just been answered. Write your first line.';
  let out, say = '';
  for (let attempt = 0; attempt < 3 && !say; attempt++) {
    out = await think(TALK_MODEL, system, user, 1000);
    say = str(out.say) || str(out._text);
    if (say && !speakable(say, call.theirLang)) say = ''; // wrong script: Bulbul would refuse it
    if (!say) console.error('no usable line in model output, asking again:', JSON.stringify(out).slice(0, 400));
  }
  if (!say) throw fail(502, 'The model returned an empty line.');
  const inMine = (text) => (speakable(text, call.userLang) ? text : ''); // hide a meaning that came back untranslated
  return { say, meaning: inMine(str(out.meaning)), heardMeaning: inMine(str(out.heard_meaning)), done: out.done === true };
}

async function report(call) {
  const mine = LANGS[call.userLang];
  const system = [
    `You report the result of a phone call back to ${call.userName}, who asked for it.`,
    'Use only what was actually said on the call. If something was not answered, say it was not answered.',
    'Return JSON only, with these keys:',
    '"status": "done" if the goal was achieved, "not_done" if they refused or it failed, "needs_you" if the person must decide or do something.',
    `"summary": two short sentences in ${mine}, spoken style, telling ${call.userName} what happened.`,
    `"facts": array of {"label","value"} in ${mine} for each concrete answer (time, price, name, and so on). Empty if none.`,
    `"next_step": one short sentence in ${mine} on what ${call.userName} should do now. Empty string if nothing.`,
  ].join('\n');
  const heard = call.turns.map((t) => `${t.who === 'agent' ? 'ASSISTANT' : 'THEM'}: ${t.text}`).join('\n');
  const user = `What ${call.userName} asked for: "${call.task}"\nGoal: ${call.plan.goal}\nLimits: ${call.plan.limits.join('; ') || 'none'}\n\nThe call:\n${heard}`;
  const out = await think(BRAIN_MODEL, system, user, 1500);
  const status = ['done', 'not_done', 'needs_you'].includes(out.status) ? out.status : 'needs_you';
  const facts = Array.isArray(out.facts)
    ? out.facts.filter((f) => f && f.label && f.value).map((f) => ({ label: String(f.label), value: String(f.value) }))
    : [];
  return { status, summary: str(out.summary) || str(out._text), facts, next_step: str(out.next_step) };
}

async function finish(call) {
  if (call.status === 'wrapping' || call.status === 'done') return;
  call.status = 'wrapping';
  try {
    call.result = await report(call);
    try {
      call.resultAudio = await speak(call.result.summary, call.userLang);
    } catch (err) {
      console.error('summary audio failed:', err.message);
    }
    call.status = 'done';
  } catch (err) {
    console.error('report failed:', err.message);
    call.error = err.message;
    call.status = 'failed';
  }
}

// ---------- HTTP ----------

const routes = [
  ['GET', /^\/api\/config$/, async () => ({ langs: LANGS, ready: Boolean(KEY) })],

  // Voice note to text, for speaking the task instead of typing it.
  ['POST', /^\/api\/listen$/, async (req) => {
    const audio = await readBody(req, 6e6);
    if (audio.length < 800) throw fail(400, 'That recording was empty. Try again.');
    return hear(audio, req.headers['content-type'], null);
  }],

  ['POST', /^\/api\/calls$/, async (req) => {
    const body = JSON.parse((await readBody(req, 2e4)).toString() || '{}');
    const task = str(body.task).slice(0, 800);
    const userName = str(body.userName).slice(0, 40) || 'the user';
    const theirLang = LANGS[body.theirLang] ? body.theirLang : 'hi-IN';
    const userLang = LANGS[body.userLang] ? body.userLang : 'en-IN';
    if (task.length < 8) throw fail(400, 'Tell me a little more about the call you want made.');
    const plan = await planCall(task, userName, theirLang);
    const call = {
      id: crypto.randomBytes(5).toString('hex'),
      createdAt: Date.now(), task, userName, theirLang, userLang, plan,
      status: 'ready', turns: [], result: null, resultAudio: '', error: '', busy: false,
    };
    calls.set(call.id, call);
    return view(call);
  }],

  ['GET', /^\/api\/calls\/([a-f0-9]+)$/, async (req, id) => view(get(id))],

  ['GET', /^\/api\/calls\/([a-f0-9]+)\/result-audio$/, async (req, id) => {
    const call = get(id);
    if (!call.resultAudio) throw fail(404, 'No audio yet.');
    return { _binary: Buffer.from(call.resultAudio, 'base64'), _type: 'audio/mpeg' };
  }],

  // The other person answered: the agent says its first line.
  ['POST', /^\/api\/calls\/([a-f0-9]+)\/answer$/, async (req, id) => {
    const call = get(id);
    if (call.status === 'done' || call.status === 'wrapping') throw fail(409, 'This call has already ended.');
    return locked(call, async () => {
      if (!call.turns.length) {
        const line = await nextLine(call);
        call.turns.push({ who: 'agent', text: line.say, meaning: line.meaning, at: Date.now() });
        call.status = 'live';
      }
      const last = [...call.turns].reverse().find((t) => t.who === 'agent');
      return { say: last.text, audio: await speak(last.text, call.theirLang), done: false };
    });
  }],

  // The other person spoke: hear it, decide the next line, say it.
  ['POST', /^\/api\/calls\/([a-f0-9]+)\/turn$/, async (req, id) => {
    const call = get(id);
    if (call.status !== 'live') throw fail(409, 'This call is not live.');
    const audio = await readBody(req, 6e6);
    return locked(call, async () => {
      const heard = audio.length > 800 ? await hear(audio, req.headers['content-type'], call.theirLang) : { text: '' };
      const them = { who: 'them', text: heard.text || '[could not hear anything]', meaning: '', at: Date.now() };
      call.turns.push(them);
      const line = await nextLine(call);
      them.meaning = heard.text ? (line.heardMeaning || await translate(heard.text, call.theirLang, call.userLang)) : '';
      call.turns.push({ who: 'agent', text: line.say, meaning: line.meaning, at: Date.now() });
      const replies = call.turns.filter((t) => t.who === 'them').length;
      const done = line.done || replies >= MAX_TURNS;
      const out = { heard: heard.text, say: line.say, audio: await speak(line.say, call.theirLang), done };
      if (done) finish(call);
      return out;
    });
  }],

  ['POST', /^\/api\/calls\/([a-f0-9]+)\/hangup$/, async (req, id) => {
    const call = get(id);
    if (call.turns.length) finish(call);
    return { ok: true };
  }],
];

function view(call) {
  return {
    id: call.id, status: call.status, task: call.task, userName: call.userName,
    theirLang: call.theirLang, theirLangName: LANGS[call.theirLang],
    userLang: call.userLang, plan: call.plan, turns: call.turns,
    result: call.result, hasAudio: Boolean(call.resultAudio), error: call.error,
  };
}

function get(id) {
  const call = calls.get(id);
  if (!call) throw fail(404, 'That call was not found. The server may have restarted.');
  return call;
}

async function locked(call, work) {
  if (call.busy) throw fail(409, 'Still working on the last turn.');
  call.busy = true;
  try { return await work(); } finally { call.busy = false; }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const PUBLIC = path.join(__dirname, 'public');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    for (const [method, pattern, handler] of routes) {
      const match = req.method === method && url.pathname.match(pattern);
      if (!match) continue;
      const out = await handler(req, ...match.slice(1));
      if (out && out._binary) {
        res.writeHead(200, { 'Content-Type': out._type, 'Cache-Control': 'no-store' });
        return res.end(out._binary);
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(out));
    }
    if (url.pathname.startsWith('/api/')) throw fail(404, 'No such endpoint.');
    if (req.method !== 'GET') throw fail(405, 'Method not allowed.');

    let file = url.pathname === '/' ? '/index.html' : url.pathname.startsWith('/call/') ? '/call.html' : url.pathname;
    const full = path.normalize(path.join(PUBLIC, file));
    if (!full.startsWith(PUBLIC + path.sep)) throw fail(403, 'Forbidden.');
    const data = await fs.promises.readFile(full).catch(() => null);
    if (!data) throw fail(404, 'Not found.');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  } catch (err) {
    const status = err.status || (err instanceof SyntaxError ? 400 : 500);
    if (status >= 500) console.error(err.message);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message || 'Something went wrong.' }));
  }
});

server.listen(PORT, () => {
  console.log(`Ho Jayega is running at http://localhost:${PORT}`);
  if (!KEY) console.log('SARVAM_API_KEY is not set. Copy .env.example to .env and add your key.');
});

// Forget calls after two hours.
setInterval(() => {
  for (const [id, call] of calls) if (Date.now() - call.createdAt > 2 * 3600e3) calls.delete(id);
}, 600e3).unref();

// ---------- small helpers ----------

function fail(status, message, upstream) {
  const err = new Error(message);
  err.status = status;
  err.upstream = upstream;
  return err;
}

// True when the text is mostly in the script that language is written in.
function speakable(text, lang) {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (!letters) return false;
  const latin = letters.replace(/[^A-Za-z]/g, '').length / letters.length;
  return lang === 'en-IN' ? latin > 0.6 : latin < 0.7;
}

function str(v) { return typeof v === 'string' ? v.trim() : ''; }
function list(v) { return Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 8) : []; }

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(fail(413, 'That is too large.')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !(match[1] in process.env)) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
