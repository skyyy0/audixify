import OpenAI from 'openai';
import type {
  DixyChatResponse,
  DixyCommand,
  DixyCommandAction,
  DixyModelId,
  DixySuggestedTrack,
  Track,
} from '../src/types/music.ts';
import { resolveBestTrackForQuery } from './scraper.ts';

export interface DixyModelMeta {
  id: DixyModelId;
  label: string;
  tagline: string;
  isDefault?: boolean;
}

export const DEFAULT_DIXY_MODEL: DixyModelId = 'glm-5.3-flash';

export const DIXY_MODELS: DixyModelMeta[] = [
  {
    id: 'glm-5.3-flash',
    label: 'GLM 5.3 Flash',
    tagline: 'Default · Cepat & responsif untuk musik',
    isDefault: true,
  },
  {
    id: 'deepseek-v4.1-flash-1017',
    label: 'DeepSeek v4.1 Flash',
    tagline: 'Cerdas memahami konteks & rekomendasi',
  },
  {
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    tagline: 'Santai & ekspresif untuk ngobrol musik',
  },
];

const VALID_MODEL_SET = new Set<DixyModelId>(DIXY_MODELS.map((m) => m.id));
const VALID_ACTION_SET = new Set<DixyCommandAction>([
  'play',
  'queue',
  'recommend',
  'search',
  'pause',
  'resume',
  'next',
  'previous',
  'none',
]);

export function isValidDixyModel(value: unknown): value is DixyModelId {
  return typeof value === 'string' && VALID_MODEL_SET.has(value as DixyModelId);
}

export class DixyConfigError extends Error {
  public readonly code = 'AI_KEY_MISSING';
  constructor(message = 'FREEMODEL_API_KEY belum dikonfigurasi di server.') {
    super(message);
    this.name = 'DixyConfigError';
  }
}

export class DixyUpstreamError extends Error {
  public readonly code = 'AI_UPSTREAM_ERROR';
  constructor(message = 'Layanan AI sedang sibuk, coba lagi sebentar.') {
    super(message);
    this.name = 'DixyUpstreamError';
  }
}

export interface DixyInputMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface DixyPlaybackContext {
  currentTrack?: {
    title?: string;
    artist?: string;
  };
  isPlaying?: boolean;
  recentTitles?: string[];
}

function buildSystemPrompt(context?: DixyPlaybackContext): string {
  const nowLine = context?.currentTrack?.title
    ? `Lagu yang sedang dimuat/diputar user sekarang: "${context.currentTrack.title}" oleh ${context.currentTrack.artist || 'Unknown'} (${context.isPlaying ? 'sedang diputar' : 'sedang pause'}).`
    : 'User belum memutar lagu saat ini.';

  const recentLine =
    context?.recentTitles && context.recentTitles.length > 0
      ? `Riwayat lagu terakhir user: ${context.recentTitles.slice(0, 5).join(', ')}.`
      : '';

  return [
    'Kamu adalah Dixy, asisten AI musik dan DJ pribadi yang terintegrasi langsung di dalam aplikasi web streaming musik **Audixify**.',
    'Audixify adalah platform streaming musik gratis untuk lagu Indonesia (Dewa 19, Tulus, Sheila On 7, Hindia, Bernadya, Slank, NOAH, dll), musik Asia (K-Pop, J-Pop, Mandopop), dan Global, lengkap dengan Lirik Sync, Equalizer 5-band, Video Musik, dan fitur Listen Together.',
    nowLine,
    recentLine,
    '',
    'Gaya bicara:',
    '- Ramah, hangat, santai, cerdas soal musik, dan ringkas (1-3 kalimat). Gunakan bahasa yang sesuai dengan user (Bahasa Indonesia jika user pakai Indonesia, atau Inggris jika user pakai Inggris).',
    '- Kamu bisa diajak ngobrol santai, bahas sejarah lagu/band, kasih rekomendasi lagu sesuai mood/aktivitas, dan mengendalikan pemutar musik Audixify.',
    '',
    'FORMAT OUTPUT WAJIB:',
    'Selalu balas HANYA dengan satu objek JSON valid (tanpa teks tambahan di luar JSON, tanpa blok markdown ```).',
    'Struktur JSON:',
    '{',
    '  "reply": "Balasan percakapan natural untuk user",',
    '  "command": {',
    '    "action": "play" | "queue" | "recommend" | "search" | "pause" | "resume" | "next" | "previous" | "none",',
    '    "query": "kata kunci judul/artis jika action play/queue/search (opsional)",',
    '    "tracks": [',
    '      { "title": "Judul Lagu", "artist": "Nama Artis", "reason": "alasan singkat opsional" }',
    '    ]',
    '  }',
    '}',
    '',
    'Aturan memilih command.action:',
    '1. Jika user meminta memutar/nyalain/setelin lagu atau musik mood tertentu (contoh: "putarkan lagu dewa 19 kangen", "setelin lagu tulus", "puterin musik santai malam"): gunakan action="play", isi "query" dengan judul & artis terbaik (contoh "Dewa 19 Kangen"), dan isi "tracks" dengan 1-3 lagu relevan (lagu paling tepat di urutan pertama).',
    '2. Jika user minta menambahkan ke antrian ("masukin queue...", "antrikan..."): gunakan action="queue", isi "query" dan "tracks".',
    '3. Jika user minta rekomendasi / saran lagu ("rekomendasi 4 lagu galau", "lagu mirip hindia"): gunakan action="recommend" dan isi "tracks" dengan 3-4 lagu nyata beserta artis dan alasan singkat.',
    '4. Jika user minta mencarikan daftar hasil di halaman Search ("cariin lagu..."): gunakan action="search" dan isi "query".',
    '5. Jika user memberi perintah pemutar ("pause", "stop", "lanjutkan", "resume", "next", "skip", "lagu sebelumnya"): gunakan action="pause", "resume", "next", atau "previous".',
    '6. Jika user hanya mengobrol, menyapa, atau bertanya tanpa minta putar/rekomendasi lagu: gunakan action="none" dan kosongkan tracks.',
  ]
    .filter(Boolean)
    .join('\n');
}

function stripReasoningAndFences(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function extractBalancedJson(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

function parseDixyPayload(rawContent: string): { reply: string; command: DixyCommand } {
  const cleaned = stripReasoningAndFences(rawContent);
  const candidates = [cleaned];
  const balanced = extractBalancedJson(cleaned);
  if (balanced && balanced !== cleaned) {
    candidates.push(balanced);
  }

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand) as {
        reply?: unknown;
        command?: {
          action?: unknown;
          query?: unknown;
          tracks?: unknown;
        };
      };
      if (!parsed || typeof parsed !== 'object') continue;

      const replyText =
        typeof parsed.reply === 'string' && parsed.reply.trim()
          ? parsed.reply.trim()
          : 'Siap, ada lagi yang ingin kamu dengarkan di Audixify?';

      const rawAction = parsed.command?.action;
      const action: DixyCommandAction =
        typeof rawAction === 'string' && VALID_ACTION_SET.has(rawAction as DixyCommandAction)
          ? (rawAction as DixyCommandAction)
          : 'none';

      const query =
        typeof parsed.command?.query === 'string' && parsed.command.query.trim()
          ? parsed.command.query.trim().slice(0, 160)
          : undefined;

      const tracks: DixySuggestedTrack[] = [];
      if (Array.isArray(parsed.command?.tracks)) {
        for (const item of parsed.command.tracks.slice(0, 5)) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as { title?: unknown; artist?: unknown; reason?: unknown };
          const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 120) : '';
          const artist = typeof rec.artist === 'string' ? rec.artist.trim().slice(0, 120) : '';
          const reason = typeof rec.reason === 'string' ? rec.reason.trim().slice(0, 160) : undefined;
          if (title) {
            tracks.push({ title, artist, ...(reason ? { reason } : {}) });
          }
        }
      }

      return {
        reply: replyText,
        command: {
          action,
          ...(query ? { query } : {}),
          ...(tracks.length > 0 ? { tracks } : {}),
        },
      };
    } catch {
      // Try next candidate
    }
  }

  return {
    reply: cleaned || 'Halo! Aku Dixy di Audixify. Mau putar lagu apa hari ini?',
    command: { action: 'none' },
  };
}

function dedupeTracksList(list: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of list) {
    if (!t?.id || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

async function resolveTracksForCommand(command: DixyCommand): Promise<Track[]> {
  const { action, query, tracks } = command;
  if (action === 'pause' || action === 'resume' || action === 'next' || action === 'previous' || action === 'none') {
    return [];
  }

  const resolved: Track[] = [];

  if (action === 'play' || action === 'queue' || action === 'search') {
    const firstSuggestion = tracks?.[0];
    const primaryQuery =
      query ||
      (firstSuggestion ? `${firstSuggestion.artist} ${firstSuggestion.title}`.trim() : '');
    if (primaryQuery) {
      const res = await resolveBestTrackForQuery(
        primaryQuery,
        firstSuggestion?.title,
        firstSuggestion?.artist,
      ).catch(() => ({ best: null, candidates: [] }));
      if (res.best) {
        resolved.push(res.best);
      }
      for (const cand of res.candidates) {
        if (resolved.length >= 4) break;
        if (!resolved.some((r) => r.id === cand.id)) {
          resolved.push(cand);
        }
      }
    }
  }

  if (action === 'recommend' && Array.isArray(tracks) && tracks.length > 0) {
    const settled = await Promise.allSettled(
      tracks.slice(0, 4).map((item) =>
        resolveBestTrackForQuery(
          `${item.artist} ${item.title}`.trim(),
          item.title,
          item.artist,
        ),
      ),
    );
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value.best) {
        resolved.push(r.value.best);
      }
    }
  }

  return dedupeTracksList(resolved).slice(0, 5);
}

export async function runDixyChat(params: {
  messages: DixyInputMessage[];
  model?: DixyModelId;
  context?: DixyPlaybackContext;
}): Promise<DixyChatResponse> {
  const apiKey = process.env.FREEMODEL_API_KEY?.trim();
  if (!apiKey) {
    throw new DixyConfigError();
  }

  const selectedModel: DixyModelId = isValidDixyModel(params.model)
    ? params.model
    : DEFAULT_DIXY_MODEL;

  const client = new OpenAI({
    baseURL: 'https://freemodel.in/v1',
    apiKey,
    timeout: 22_000,
    maxRetries: 1,
  });

  const systemPrompt = buildSystemPrompt(params.context);

  let rawContent = '';
  try {
    const result = await client.chat.completions.create({
      model: selectedModel,
      messages: [
        { role: 'system', content: systemPrompt },
        ...params.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
      ],
      temperature: 0.6,
      max_tokens: 700,
    });
    rawContent = result.choices?.[0]?.message?.content || '';
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Upstream AI error';
    throw new DixyUpstreamError(`Gagal menghubungi Dixy (${selectedModel}): ${msg}`);
  }

  if (!rawContent.trim()) {
    throw new DixyUpstreamError('Dixy mengembalikan respons kosong. Coba ulangi pesanmu.');
  }

  const parsed = parseDixyPayload(rawContent);
  const resolvedTracks = await resolveTracksForCommand(parsed.command).catch(() => []);

  return {
    reply: parsed.reply,
    model: selectedModel,
    command: parsed.command,
    resolvedTracks,
  };
}
