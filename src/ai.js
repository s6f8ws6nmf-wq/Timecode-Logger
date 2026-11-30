// AI helpers for the Mac app (main process):
//  • speech-to-text of the programme mix (OpenAI Whisper – Claude does not take audio input)
//  • suggested log entries from the transcript (Claude)
// API keys are stored encrypted with the macOS keychain (Electron safeStorage).
'use strict';
const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');
const AnthropicModule = require('@anthropic-ai/sdk');
const Anthropic = AnthropicModule.default || AnthropicModule;

const OPENAI_BASE = process.env.TCL_OPENAI_BASE || 'https://api.openai.com';
const CLAUDE_MODEL = 'claude-opus-5-5';

function createAI({ file }) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) {}
  const save = () => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(cfg)); } catch (_) {} };

  const enc = (s) => {
    if (!s) return '';
    if (safeStorage.isEncryptionAvailable()) return 'e:' + safeStorage.encryptString(s).toString('base64');
    return 'p:' + Buffer.from(s, 'utf8').toString('base64');
  };
  const dec = (v) => {
    if (!v) return '';
    try {
      if (v.startsWith('e:')) return safeStorage.decryptString(Buffer.from(v.slice(2), 'base64'));
      if (v.startsWith('p:')) return Buffer.from(v.slice(2), 'base64').toString('utf8');
    } catch (_) {}
    return '';
  };
  const openaiKey = () => process.env.TCL_OPENAI_KEY || dec(cfg.openai);
  const anthropicKey = () => process.env.ANTHROPIC_API_KEY || dec(cfg.anthropic);

  let client = null, clientKey = '';
  function claude() {
    const k = anthropicKey();
    if (!k) return null;
    if (!client || clientKey !== k) { client = new Anthropic({ apiKey: k, maxRetries: 2, timeout: 120000 }); clientKey = k; }
    return client;
  }

  const usage = { audioSeconds: 0, claudeCalls: 0, inTokens: 0, outTokens: 0 };

  // ---- speech to text ----
  async function transcribe({ wav, prompt, language }) {
    const key = openaiKey();
    if (!key) return { ok: false, error: 'Chýba OpenAI API kľúč (Nastavenia AI).' };
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(wav)], { type: 'audio/wav' }), 'chunk.wav');
    form.append('model', 'whisper-1');
    form.append('language', language || 'sk');
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');
    form.append('temperature', '0');
    if (prompt) form.append('prompt', String(prompt).slice(-800));
    try {
      const r = await fetch(`${OPENAI_BASE}/v1/audio/transcriptions`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(90000)
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg = (body.error && body.error.message) || `HTTP ${r.status}`;
        return { ok: false, error: r.status === 401 ? 'Neplatný OpenAI API kľúč.' : r.status === 429 ? 'OpenAI: prekročený limit alebo kredit – skúšam neskôr.' : 'Prepis zlyhal: ' + msg, retry: r.status === 429 || r.status >= 500 };
      }
      const segs = Array.isArray(body.segments) ? body.segments : [];
      usage.audioSeconds += Number(body.duration) || 0;
      return {
        ok: true,
        segments: segs
          // drop typical Whisper hallucinations on silence / music
          .filter((s) => s && typeof s.text === 'string' && s.text.trim() && !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.8))
          .map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: s.text.trim() })),
        text: body.text || ''
      };
    } catch (err) {
      return { ok: false, error: 'Prepis: bez spojenia s OpenAI (' + (err.name === 'TimeoutError' ? 'časový limit' : err.message) + ')', retry: true };
    }
  }

  // ---- suggestions ----
  const SCHEMA = {
    type: 'object',
    properties: {
      suggestions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tc: { type: 'string', description: 'Timecode HH:MM:SS:FF exactly as written at the start of a transcript line' },
            kind: { type: 'string', enum: ['citát', 'téma', 'predstavenie', 'akcia', 'emócia', 'problém', 'iné'] },
            note: { type: 'string', description: 'Short log note in Slovak, max ~15 words' }
          },
          required: ['tc', 'kind', 'note'],
          additionalProperties: false
        }
      }
    },
    required: ['suggestions'],
    additionalProperties: false
  };

  const SYSTEM = `Si asistent skriptky (script supervisor / logger) pri slovenskej televíznej relácii.
Dostaneš priebežný prepis programového zvuku s timecodmi (PAL 25 fps) a navrhneš záznamy do logu pre strihača.

Čo stojí za zápis:
- silné alebo vtipné výroky, citovateľné vety (kind "citát") – do poznámky daj kľúčovú časť výroku v úvodzovkách,
- začiatok novej témy alebo bloku (kind "téma"),
- predstavenie osoby, miesta, podniku (kind "predstavenie"),
- dôležité dianie, ktoré vyplýva z reči: príchod, ochutnávka, verdikt, odovzdanie, odchod (kind "akcia"),
- výrazné emócie – smiech, hádka, dojatie (kind "emócia"),
- problémy pre strih: prerieknutie, opakovanie, „ešte raz“, hluk, vulgarizmus (kind "problém").

Pravidlá:
- Timecode prevezmi presne zo začiatku riadku prepisu, kde moment začína. Nevymýšľaj timecody.
- Poznámky píš po slovensky, stručne (max. ~15 slov), v štýle logu: kto – čo.
- Nenavrhuj nič, čo je už v zozname „Už zapísané alebo navrhnuté“ (ani s inými slovami).
- Navrhni len skutočne užitočné momenty; ak v novom úseku nič také nie je, vráť prázdny zoznam.
- Prepis je automatický a môže obsahovať chyby – mená a slová opravuj len ak je to zrejmé z kontextu.`;

  async function suggest({ transcript, already, context, focus }) {
    const c = claude();
    if (!c) return { ok: false, error: 'Chýba Anthropic API kľúč (Nastavenia AI).' };
    const lines = transcript.map((t) => `[${t.tc}] ${t.text}`).join('\n');
    const known = already.length ? already.map((a) => `[${a.tc}] ${a.note}`).join('\n') : '(nič)';
    const user =
`Relácia: ${context.project || '-'} · sekvencia: ${context.sequence || '-'} · výrobný deň: ${context.day || '-'}
Štítky kamier v logu: ${(context.labels || []).join(', ') || '-'}
${focus ? `Pokyn od skriptky – na čo sa zamerať: ${focus}\n` : ''}
Už zapísané alebo navrhnuté:
${known}

Prepis (posledné minúty; navrhuj hlavne k riadkom od ${transcript.length ? transcript[Math.max(0, transcript.findIndex((t) => t.isNew))].tc : '-'}):
${lines}`;
    try {
      const response = await c.beta.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 4000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: user }]
      });
      usage.claudeCalls++;
      usage.inTokens += (response.usage && response.usage.input_tokens) || 0;
      usage.outTokens += (response.usage && response.usage.output_tokens) || 0;
      if (response.stop_reason === 'refusal') return { ok: true, suggestions: [] };
      const text = (response.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      let parsed;
      try { parsed = JSON.parse(text); } catch (_) { return { ok: false, error: 'Claude vrátil neplatnú odpoveď.' }; }
      const list = Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
      return { ok: true, suggestions: list.filter((s) => s && typeof s.tc === 'string' && typeof s.note === 'string' && s.note.trim()) };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) return { ok: false, error: 'Neplatný Anthropic API kľúč.' };
      if (err instanceof Anthropic.RateLimitError) return { ok: false, error: 'Claude: prekročený limit – skúsim neskôr.', retry: true };
      if (err instanceof Anthropic.APIConnectionError) return { ok: false, error: 'Claude: bez spojenia.', retry: true };
      if (err instanceof Anthropic.APIError) return { ok: false, error: `Claude: chyba ${err.status} – ${err.message}`, retry: err.status >= 500 };
      return { ok: false, error: 'Claude: ' + err.message };
    }
  }

  return {
    transcribe,
    suggest,
    status: () => ({ hasOpenAI: !!openaiKey(), hasAnthropic: !!anthropicKey(), usage, secure: safeStorage.isEncryptionAvailable() }),
    setKeys({ openai, anthropic }) {
      if (typeof openai === 'string') cfg.openai = enc(openai.trim());
      if (typeof anthropic === 'string') { cfg.anthropic = enc(anthropic.trim()); client = null; }
      save();
    }
  };
}

module.exports = { createAI };
