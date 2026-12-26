import React, { useEffect, useState } from "react";

const STORAGE_KEY = "vocab_v1_auto_speak_us";
const HIDE_SPELLING_KEY = "vocab_v1_hide_spelling";
const urlCache = new Map<string, string>();
let activeAudio: HTMLAudioElement | null = null;
let activePlayToken = 0;

function isSilentTest(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("silent") === "1";
  } catch {
    return false;
  }
}

export function readAutoSpeak(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function saveAutoSpeak(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    /* Ignore blocked storage */
  }
}

export function stopPronunciation(): void {
  activePlayToken += 1;
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      /* Ignore */
    }
    activeAudio = null;
  }
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* Ignore */
  }
}

function fallbackSpeechSynthesis(text: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        resolve();
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "en-US";
      utter.rate = 0.96;
      const voices = window.speechSynthesis.getVoices?.() || [];
      const us =
        voices.find(
          (v) =>
            /en[-_]US/i.test(v.lang) &&
            /Samantha|Ava|Alex|Jenny|Aria/i.test(v.name),
        ) || voices.find((v) => /en[-_]US/i.test(v.lang));
      if (us) utter.voice = us;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    } catch {
      resolve();
    }
  });
}

export type PronounceOptions = {
  voice?: string;
  speed?: number;
};

function buildPronounceUrl(
  text: string,
  kind: "word" | "sentence",
  opts?: PronounceOptions,
): { url: string; cacheKey: string } {
  const voice = opts?.voice || "";
  const speed =
    opts?.speed && Math.abs(opts.speed - 1.0) >= 0.01 ? opts.speed : undefined;
  const params = new URLSearchParams({ text, kind });
  if (voice) params.set("voice", voice);
  if (speed !== undefined) params.set("speed", speed.toFixed(2));
  const norm = kind === "word" ? text.toLowerCase() : text;
  const cacheKey = `${kind}:${voice || "def"}:${speed ? speed.toFixed(2) : "def"}:${norm}`;
  return { url: `/api/pronounce?${params.toString()}`, cacheKey };
}

export async function prefetchUsPronunciation(
  rawText: string,
  kind: "word" | "sentence" = "sentence",
  opts?: PronounceOptions,
): Promise<void> {
  const text = (rawText || "").replace(/\s+/g, " ").trim();
  if (!text || isSilentTest()) return;
  const { url, cacheKey } = buildPronounceUrl(text, kind, opts);
  if (urlCache.has(cacheKey)) return;
  try {
    const resp = await fetch(url);
    if (!resp.ok) return;
    const blob = await resp.blob();
    if (!urlCache.has(cacheKey)) {
      urlCache.set(cacheKey, URL.createObjectURL(blob));
    }
  } catch {
    /* Best-effort prefetch */
  }
}

export async function playUsPronunciation(
  rawText: string,
  kind: "word" | "sentence" = "word",
  opts?: PronounceOptions,
): Promise<boolean> {
  const text = (rawText || "").replace(/\s+/g, " ").trim();
  if (!text || isSilentTest()) return false;
  stopPronunciation();
  const token = activePlayToken;
  const { url, cacheKey } = buildPronounceUrl(text, kind, opts);

  let objectUrl = urlCache.get(cacheKey);
  if (!objectUrl) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error("pronounce failed");
      const blob = await resp.blob();
      if (token !== activePlayToken) return false;
      objectUrl = URL.createObjectURL(blob);
      if (urlCache.size > 300) {
        const oldest = urlCache.keys().next().value;
        if (oldest) {
          const oldUrl = urlCache.get(oldest);
          if (oldUrl) URL.revokeObjectURL(oldUrl);
          urlCache.delete(oldest);
        }
      }
      urlCache.set(cacheKey, objectUrl);
    } catch {
      if (token !== activePlayToken) return false;
      await fallbackSpeechSynthesis(text);
      return token === activePlayToken;
    }
  }

  if (token !== activePlayToken) return false;
  return await new Promise<boolean>((resolve) => {
    const audio = new Audio(objectUrl);
    activeAudio = audio;
    const finish = (completed: boolean) => {
      if (activeAudio === audio) activeAudio = null;
      resolve(completed && token === activePlayToken);
    };
    audio.onended = () => finish(true);
    audio.onerror = () => {
      finish(false);
      if (token === activePlayToken) void fallbackSpeechSynthesis(text);
    };
    audio.play().catch(() => {
      finish(false);
    });
  });
}

export function useAutoSpeak() {
  const [enabled, setEnabled] = useState<boolean>(() => readAutoSpeak());
  const toggle = () => {
    setEnabled((prev) => {
      const next = !prev;
      saveAutoSpeak(next);
      return next;
    });
  };
  return { enabled, toggle };
}

export function useHideSpelling() {
  const [hidden, setHidden] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(HIDE_SPELLING_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setHidden((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(HIDE_SPELLING_KEY, next ? "1" : "0");
      } catch {
        /* Ignore blocked storage */
      }
      return next;
    });
  };
  return { hidden, toggle };
}

export function useAutoSpeakEffect(
  text: string | undefined,
  enabled: boolean,
  triggerKey: string | undefined,
) {
  useEffect(() => {
    if (!enabled || !text || !triggerKey) return;
    void playUsPronunciation(text, "word");
  }, [triggerKey, enabled]);
}

export function useReplayShortcut(text: string | undefined, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !text) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.key !== "r" && e.key !== "R") ||
        e.shiftKey ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.isComposing ||
        e.repeat
      )
        return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.closest("input, textarea, select, [contenteditable='true']")
      )
        return;
      if (document.querySelector('[role="dialog"]:not(.learning-card)')) return;
      e.preventDefault();
      void playUsPronunciation(text, "word");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [text, enabled]);
}

export function AutoSpeakControl({
  enabled,
  toggle,
}: {
  enabled: boolean;
  toggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`pill-toggle${enabled ? " is-on" : ""}`}
      onClick={toggle}
      aria-pressed={enabled}
      title="切换复习出题时是否自动朗读美式发音"
    >
      🔊 自动朗读：{enabled ? "开" : "关"}
    </button>
  );
}

export function HideSpellingControl({
  hidden,
  toggle,
}: {
  hidden: boolean;
  toggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`pill-toggle${hidden ? " is-on" : ""}`}
      onClick={toggle}
      aria-pressed={hidden}
      title="隐藏英文拼写，仅靠美式发音回忆/输入中文意思（不考拼写）"
    >
      👂 听音识义：{hidden ? "开" : "关"}
    </button>
  );
}

export function AudioMaskWord({
  word,
  resetKey,
  mode = "input",
  children,
}: {
  word: string;
  resetKey: string;
  mode?: "input" | "self_review";
  children: React.ReactNode;
}) {
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    setPeek(false);
  }, [resetKey]);
  if (peek) {
    return (
      <div className="audio-mask-revealed">
        {children}
        <button
          type="button"
          className="pill-toggle"
          onClick={() => setPeek(false)}
        >
          重新隐藏英文
        </button>
      </div>
    );
  }
  return (
    <div className="audio-mask-box">
      <div className="audio-mask-title">
        {mode === "self_review"
          ? "听美音，在心里回忆中文意思（英文已隐藏）"
          : "听美音，在下方输入中文意思（无需拼写英文）"}
      </div>
      <div className="row wrap">
        <PronounceButton text={word} label="重听美音 · R" />
        <button
          type="button"
          className="pill-toggle"
          onClick={() => setPeek(true)}
        >
          临时查看英文
        </button>
      </div>
    </div>
  );
}

export function PronounceButton({
  text,
  kind = "word",
  label,
  compact = false,
}: {
  text?: string | null;
  kind?: "word" | "sentence";
  label?: string;
  compact?: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const cleaned = (text || "").trim();
  if (!cleaned) return null;
  return (
    <button
      type="button"
      className={
        kind === "sentence"
          ? "pronounce-btn pronounce-sentence"
          : compact
            ? "pronounce-btn pronounce-compact"
            : "pronounce-btn"
      }
      aria-label={
        kind === "sentence" ? "朗读英文例句" : `播放 ${cleaned} 美式发音`
      }
      title={
        kind === "sentence" ? "点击朗读美式例句" : "播放美式发音（快捷键 R）"
      }
      aria-busy={playing || undefined}
      onClick={(e) => {
        e.stopPropagation();
        if (playing) return;
        setPlaying(true);
        void playUsPronunciation(cleaned, kind).finally(() =>
          setPlaying(false),
        );
      }}
    >
      <span aria-hidden="true">{playing ? "…" : "🔊"}</span>
      {label && <span>{label}</span>}
    </button>
  );
}
