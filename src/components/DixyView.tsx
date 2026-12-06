import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  AudioLines,
  Cpu,
  Disc3,
  Film,
  ListPlus,
  MessageSquare,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import type {
  DixyChatResponse,
  DixyCommand,
  DixyModelId,
  Track,
} from '../types/music';
import { apiFetch } from '../utils/apiFetch';
import { formatDuration } from '../utils/format';
import { Artwork } from './Artwork';

export interface DixyMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: DixyModelId;
  command?: DixyCommand;
  resolvedTracks?: Track[];
  executionSummary?: string;
  error?: boolean;
  createdAt: string;
}

interface DixyModelOption {
  id: DixyModelId;
  label: string;
  tagline: string;
  isDefault?: boolean;
}

const FALLBACK_MODELS: DixyModelOption[] = [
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

const STARTER_PROMPTS = [
  {
    title: 'Putar Lagu Langsung',
    prompt: 'Putarkan lagu Dewa 19 Kangen',
    hint: 'Dixy analisis & langsung setel lagunya',
  },
  {
    title: 'Rekomendasi Mood Malam',
    prompt: 'Rekomendasi 4 lagu Indonesia yang enak buat malam hari',
    hint: 'Kurasi lagu siap putar satu klik',
  },
  {
    title: 'Mix Fokus & Kerja',
    prompt: 'Setelin lagu chill atau lo-fi buat nemenin kerja',
    hint: 'Langsung memutar audio latar yang tenang',
  },
  {
    title: 'Ngobrol Soal Musik',
    prompt: 'Ceritakan kenapa lagu Dewa 19 dan Sheila On 7 tetap abadi sampai sekarang',
    hint: 'Diskusi santai seputar musik & lirik',
  },
];

interface DixyViewProps {
  messages: DixyMessageItem[];
  selectedModel: DixyModelId;
  onSelectModel: (model: DixyModelId) => void;
  sending: boolean;
  onSendMessage: (prompt: string) => void;
  onClearChat: () => void;
  onArtistClick: (name: string) => void;
}

export function DixyView({
  messages,
  selectedModel,
  onSelectModel,
  sending,
  onSendMessage,
  onClearChat,
  onArtistClick,
}: DixyViewProps) {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    playTrack,
    togglePlayPause,
    addToQueue,
    openMusicVideo,
  } = usePlayer();

  const [input, setInput] = useState('');
  const [models, setModels] = useState<DixyModelOption[]>(FALLBACK_MODELS);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch('/api/ai/models')
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          models?: DixyModelOption[];
          configured?: boolean;
        };
      })
      .then((data) => {
        if (!active || !data) return;
        if (Array.isArray(data.models) && data.models.length > 0) {
          setModels(data.models);
        }
        if (typeof data.configured === 'boolean') {
          setAiConfigured(data.configured);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, sending]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = input.trim();
    if (!clean || sending) return;
    setInput('');
    onSendMessage(clean);
  };

  const activeModelMeta = models.find((m) => m.id === selectedModel) || models[0];

  return (
    <div className="max-w-5xl mx-auto pb-8 space-y-5">
      {/* Studio Header & Model Switcher */}
      <section className="rounded-[28px] ios-glass-surface p-5 md:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-[#FF4D2E]/15 border border-[#FF4D2E]/30 text-[#FF4D2E] flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
                  Dixy AI
                </h1>
                <span className="px-2 py-0.5 rounded-full bg-[#FF4D2E]/15 text-[#FF4D2E] text-[10px] font-mono font-semibold uppercase tracking-wider">
                  Audixify Studio
                </span>
              </div>
              <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 mt-0.5">
                Ngobrol santai, minta rekomendasi lagu, atau suruh Dixy langsung memutar musik di Audixify.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={onClearChat}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full ios-glass-pill text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:text-[#FF4D2E] active:scale-95 transition-all"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Chat</span>
              </button>
            )}
          </div>
        </div>

        {/* 3-Model Switcher Bar */}
        <div className="pt-3 border-t border-black/[0.06] dark:border-white/[0.07] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <Cpu className="w-3.5 h-3.5 text-[#FF4D2E] shrink-0" />
            <span className="font-medium text-zinc-700 dark:text-zinc-300">Model AI:</span>
            <span className="truncate">{activeModelMeta?.tagline}</span>
          </div>

          <div
            className="flex flex-wrap items-center gap-1.5 p-1 rounded-2xl ios-glass-card"
            role="radiogroup"
            aria-label="Pilih model AI Dixy"
          >
            {models.map((m) => {
              const active = selectedModel === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onSelectModel(m.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-all active:scale-95 whitespace-nowrap ${
                    active
                      ? 'bg-[#FF4D2E] text-white shadow-sm'
                      : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <span>{m.label}</span>
                  {m.isDefault && (
                    <span
                      className={`ml-1.5 text-[10px] font-mono ${
                        active ? 'text-white/85' : 'text-zinc-400'
                      }`}
                    >
                      default
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {aiConfigured === false && (
          <div className="rounded-2xl bg-amber-500/12 border border-amber-500/30 px-4 py-3 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
            <div className="space-y-0.5">
              <div className="font-semibold">API Key Belum Terpasang di Server</div>
              <p className="text-amber-800/90 dark:text-amber-200/80 leading-relaxed">
                Tambahkan <code className="font-mono px-1 py-0.5 rounded bg-black/10 dark:bg-white/10">FREEMODEL_API_KEY</code> pada file <code className="font-mono">.env</code> lokal atau Environment Variables Vercel agar Dixy dapat merespons secara langsung.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Conversation Viewport */}
      <section className="rounded-[28px] ios-glass p-4 sm:p-6 min-h-[380px] flex flex-col justify-between gap-5">
        {messages.length === 0 ? (
          <div className="py-6 space-y-6">
            <div className="max-w-xl space-y-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#FF4D2E]">
                <AudioLines className="w-3.5 h-3.5" />
                <span>Siap Memutar &amp; Berdiskusi</span>
              </div>
              <h2 className="font-display text-lg sm:text-xl font-bold text-zinc-950 dark:text-white">
                Mau dengar lagu apa atau ngobrol soal musik apa hari ini?
              </h2>
              <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                Ketik permintaan secara natural seperti &ldquo;putarkan lagu dewa 19 kangen&rdquo;, Dixy akan menganalisis maksudmu, mencocokkan katalog Audixify, dan langsung memutarnya.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => onSendMessage(item.prompt)}
                  disabled={sending}
                  className="group text-left p-4 rounded-2xl ios-glass-card hover:-translate-y-0.5 active:scale-[0.985] transition-all space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#FF4D2E]">{item.title}</span>
                    <MessageSquare className="w-3.5 h-3.5 text-zinc-400 group-hover:text-[#FF4D2E] transition-colors" />
                  </div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    &ldquo;{item.prompt}&rdquo;
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{item.hint}</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-2`}
                >
                  <div
                    className={`max-w-[90%] sm:max-w-[80%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                      isUser
                        ? 'bg-[#FF4D2E] text-white rounded-br-md shadow-sm'
                        : msg.error
                          ? 'bg-red-500/12 border border-red-500/30 text-red-700 dark:text-red-200 rounded-bl-md'
                          : 'ios-glass-card text-zinc-900 dark:text-zinc-100 rounded-bl-md'
                    }`}
                  >
                    {!isUser && (
                      <div className="flex items-center gap-2 mb-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span className="font-semibold text-[#FF4D2E]">Dixy</span>
                        {msg.model && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[10px]">{msg.model}</span>
                          </>
                        )}
                      </div>
                    )}

                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>

                    {msg.executionSummary && (
                      <div className="mt-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FF4D2E]/12 border border-[#FF4D2E]/25 text-[#FF4D2E] text-[11px] font-medium">
                        <Disc3 className="w-3 h-3 shrink-0" />
                        <span>{msg.executionSummary}</span>
                      </div>
                    )}
                  </div>

                  {/* Playable Track Cards returned by Dixy */}
                  {!isUser && msg.resolvedTracks && msg.resolvedTracks.length > 0 && (
                    <div className="w-full max-w-[95%] sm:max-w-[85%] grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {msg.resolvedTracks.map((track) => {
                        const isCurrent = currentTrack?.id === track.id;
                        return (
                          <div
                            key={`${msg.id}-${track.id}`}
                            className={`flex items-center gap-3 p-2.5 rounded-2xl ios-glass-card transition-all ${
                              isCurrent ? 'ring-1 ring-[#FF4D2E]/60' : ''
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                isCurrent
                                  ? togglePlayPause()
                                  : playTrack(track, msg.resolvedTracks)
                              }
                              aria-label={`Play ${track.title}`}
                              className="relative w-11 h-11 rounded-xl overflow-hidden shrink-0 active:scale-95 transition-transform"
                            >
                              <Artwork
                                src={track.artwork}
                                alt={track.title}
                                className="w-11 h-11"
                                rounded="rounded-xl"
                                thumb
                              />
                              <span
                                className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity ${
                                  isCurrent ? 'opacity-100' : 'opacity-0 hover:opacity-100'
                                }`}
                              >
                                {isCurrent && isBuffering ? (
                                  <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                ) : isCurrent && isPlaying ? (
                                  <Pause className="w-4 h-4 text-white fill-white" />
                                ) : (
                                  <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                                )}
                              </span>
                            </button>

                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() =>
                                  isCurrent
                                    ? togglePlayPause()
                                    : playTrack(track, msg.resolvedTracks)
                                }
                                className={`block text-left text-xs sm:text-sm font-semibold truncate max-w-full hover:underline ${
                                  isCurrent ? 'text-[#FF4D2E]' : 'text-zinc-900 dark:text-zinc-100'
                                }`}
                              >
                                {track.title}
                              </button>
                              <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onArtistClick(
                                      track.artist.split(/,|&/)[0]?.trim() || track.artist,
                                    )
                                  }
                                  className="truncate hover:underline"
                                >
                                  {track.artist}
                                </button>
                                {track.durationSec > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono tabular-nums shrink-0">
                                      {formatDuration(track.durationSec)}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => addToQueue(track)}
                                title="Add to queue"
                                aria-label={`Add ${track.title} to queue`}
                                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                              >
                                <ListPlus className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openMusicVideo(track, msg.resolvedTracks)}
                                title="Watch Music Video"
                                aria-label={`Watch MV for ${track.title}`}
                                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-500 hover:text-[#FF4D2E] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                              >
                                <Film className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {sending && (
              <div className="flex items-start">
                <div className="rounded-2xl rounded-bl-md ios-glass-card px-4 py-3 text-xs text-zinc-600 dark:text-zinc-300 flex items-center gap-2.5">
                  <span className="w-3.5 h-3.5 border-2 border-[#FF4D2E]/30 border-t-[#FF4D2E] rounded-full animate-spin shrink-0" />
                  <span>Dixy sedang memikirkan jawaban &amp; mengecek katalog Audixify...</span>
                </div>
              </div>
            )}
            <div ref={scrollEndRef} />
          </div>
        )}

        {/* Composer Form */}
        <form
          onSubmit={handleSubmit}
          className="pt-3 border-t border-black/[0.06] dark:border-white/[0.07] space-y-2.5"
        >
          {currentTrack && (
            <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Sedang dimuat:</span>
              <span className="truncate">
                {currentTrack.title} — {currentTrack.artist}
              </span>
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Contoh: putarkan lagu dewa 19 kangen, atau tanya soal musik..."
              aria-label="Ketik pesan atau perintah lagu untuk Dixy AI"
              maxLength={1200}
              className="flex-1 min-w-0 h-11 px-4 rounded-2xl text-sm bg-black/[0.045] dark:bg-white/[0.07] border border-black/[0.06] dark:border-white/[0.09] focus:border-[#FF4D2E]/70 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 dark:placeholder:text-zinc-400 focus:outline-none transition-colors"
            />
            <button
              type="submit"
              disabled={!input.trim() || sending}
              aria-label="Kirim ke Dixy"
              className="h-11 px-4 sm:px-5 rounded-2xl bg-[#FF4D2E] text-white text-xs sm:text-sm font-semibold hover:bg-[#E63E21] disabled:opacity-45 disabled:cursor-not-allowed active:scale-95 transition-all inline-flex items-center gap-1.5 shrink-0 shadow-sm"
            >
              <span>Kirim</span>
              <ArrowUp className="w-4 h-4" />
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export type DixyApiResult = DixyChatResponse;
