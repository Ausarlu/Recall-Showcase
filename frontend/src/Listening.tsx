import React, { useEffect, useRef, useState } from "react";
import { api } from "./api";
import {
  playUsPronunciation,
  prefetchUsPronunciation,
  stopPronunciation,
} from "./Pronounce";
import { CardViewer } from "./LearningCard";

type Row = Record<string, any>;
type Scope = "recent" | "weak" | "phrases" | "stable";
type SubtitleMode = "blind" | "en" | "both";
type VoiceChoice = "af_heart" | "am_michael" | "bf_emma" | "bm_george" | "mix";

const VOICE_POOL = ["af_heart", "am_michael", "bf_emma", "bm_george"] as const;

function resolveVoice(choice: VoiceChoice, idx: number): string {
  if (choice !== "mix") return choice;
  return VOICE_POOL[idx % VOICE_POOL.length];
}

export function Listening({
  words,
  run,
  refresh,
  Modal,
  onOpenDictation,
}: {
  words: Row[];
  run: (fn: () => Promise<void>) => Promise<void>;
  refresh: (opts?: Row) => Promise<void>;
  Modal: React.ComponentType<any>;
  onOpenDictation: () => void;
}) {
  const [scope, setScope] = useState<Scope>("recent");
  const [limit, setLimit] = useState(20);
  const [voice, setVoice] = useState<VoiceChoice>("af_heart");
  const [speed, setSpeed] = useState(1.0);
  const [subtitle, setSubtitle] = useState<SubtitleMode>("blind");
  const [autoNext, setAutoNext] = useState(true);
  const [loopOne, setLoopOne] = useState(false);

  const [items, setItems] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [exampleIdx, setExampleIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [card, setCard] = useState<Row | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordUrl, setRecordUrl] = useState<string | null>(null);
  const [recordError, setRecordError] = useState("");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const clearRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        /* Ignore */
      }
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setRecording(false);
    setRecordUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return null;
    });
  };

  async function toggleShadowRecord() {
    setRecordError("");
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setRecordError("当前浏览器不支持麦克风跟读录音。");
      return;
    }
    stopPlayback();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const chunks: BlobPart[] = [];
      const rec = new MediaRecorder(stream);
      recorderRef.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        if (chunks.length) {
          const url = URL.createObjectURL(new Blob(chunks));
          setRecordUrl((old) => {
            if (old) URL.revokeObjectURL(old);
            return url;
          });
        }
      };
      rec.start();
      setRecording(true);
    } catch {
      setRecordError("无法访问麦克风，请检查浏览器麦克风权限。");
    }
  }

  const playGen = useRef(0);
  const stateRef = useRef({
    items,
    index,
    exampleIdx,
    voice,
    speed,
    autoNext,
    loopOne,
  });
  stateRef.current = {
    items,
    index,
    exampleIdx,
    voice,
    speed,
    autoNext,
    loopOne,
  };

  useEffect(() => {
    let cancelled = false;
    stopPronunciation();
    playGen.current += 1;
    setPlaying(false);
    setLoading(true);
    setError("");
    api(`/listening/playlist?scope=${scope}&limit=${limit}`)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items || []);
        setIndex(0);
        setExampleIdx(0);
        setRevealed(false);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message || "读取听力播放单失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      stopPronunciation();
      playGen.current += 1;
      clearRecording();
    };
  }, [scope, limit]);

  const current = items[index] || null;
  const allExamples = current
    ? [
        { en: current.en, zh: current.zh, source: current.example_source },
        ...(current.extra_examples || []),
      ]
    : [];
  const activeExample = allExamples[exampleIdx] || allExamples[0] || null;

  async function playAt(targetIdx: number, targetExIdx = 0) {
    const list = stateRef.current.items;
    const item = list[targetIdx];
    if (!item) {
      setPlaying(false);
      return;
    }
    const exs = [
      { en: item.en, zh: item.zh, source: item.example_source },
      ...(item.extra_examples || []),
    ];
    const ex = exs[targetExIdx] || exs[0];
    if (!ex?.en) return;

    const gen = ++playGen.current;
    clearRecording();
    setIndex(targetIdx);
    setExampleIdx(targetExIdx);
    setRevealed(false);
    setPlaying(true);

    // Prefetch next sentence silently for gapless playback
    const nextItem = list[targetIdx + 1];
    if (nextItem?.en) {
      const nextVoice = resolveVoice(stateRef.current.voice, targetIdx + 1);
      void prefetchUsPronunciation(nextItem.en, "sentence", {
        voice: nextVoice,
        speed: stateRef.current.speed,
      });
    }

    const useVoice = resolveVoice(stateRef.current.voice, targetIdx);
    const completed = await playUsPronunciation(ex.en, "sentence", {
      voice: useVoice,
      speed: stateRef.current.speed,
    });
    if (gen !== playGen.current) return;

    if (!completed) {
      setPlaying(false);
      return;
    }
    if (stateRef.current.loopOne) {
      setTimeout(() => {
        if (gen === playGen.current) void playAt(targetIdx, targetExIdx);
      }, 450);
    } else if (
      stateRef.current.autoNext &&
      targetIdx + 1 < stateRef.current.items.length
    ) {
      setTimeout(() => {
        if (gen === playGen.current) void playAt(targetIdx + 1, 0);
      }, 650);
    } else {
      setPlaying(false);
    }
  }

  function stopPlayback() {
    playGen.current += 1;
    stopPronunciation();
    setPlaying(false);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (card || document.querySelector('[role="dialog"]')) return;
      const t = e.target as HTMLElement | null;
      if (t && t.closest("input, textarea, select, button")) return;
      if (e.key === " ") {
        e.preventDefault();
        if (playing) stopPlayback();
        else void playAt(index, exampleIdx);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        void playAt(index, exampleIdx);
      } else if (e.key === "ArrowLeft" && index > 0) {
        e.preventDefault();
        void playAt(index - 1, 0);
      } else if (e.key === "ArrowRight" && index + 1 < items.length) {
        e.preventDefault();
        void playAt(index + 1, 0);
      } else if (e.key === "v" || e.key === "V") {
        e.preventDefault();
        setRevealed((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, index, exampleIdx, items.length, card]);

  const showEn = subtitle === "en" || subtitle === "both" || revealed;
  const showZh = subtitle === "both" || revealed;

  return (
    <section className="listening-page">
      <div className="title-row">
        <div>
          <h1>听力精练 · 例句连播</h1>
          <p className="muted">
            优先围绕你最近学过和易错的词练真实语流，100% 本机离线，不影响 A
            模式复习排期。
          </p>
        </div>
        <button className="study-button" onClick={onOpenDictation}>
          🎧 切换到听音拼写
        </button>
      </div>

      <section className="panel">
        <div className="word-filters">
          <label>
            选词来源
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as Scope)}
            >
              <option value="recent">最近学习的相关单词（推荐）</option>
              <option value="weak">易错与不会重点词</option>
              <option value="phrases">P · 短语与表达</option>
              <option value="stable">A 稳定掌握词（泛听）</option>
            </select>
          </label>
          <label>
            本组句数
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
            >
              <option value={10}>10 句</option>
              <option value={20}>20 句</option>
              <option value={30}>30 句</option>
            </select>
          </label>
          <label>
            播音音色
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value as VoiceChoice)}
            >
              <option value="af_heart">美式女声（默认）</option>
              <option value="am_michael">美式男声</option>
              <option value="bf_emma">英式女声（CAE 适应）</option>
              <option value="bm_george">英式男声（CAE 适应）</option>
              <option value="mix">美英四音色随机混播</option>
            </select>
          </label>
          <label>
            语速
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              <option value={0.85}>0.85x · 慢速精听</option>
              <option value={1.0}>1.0x · 标准语速</option>
              <option value={1.15}>1.15x · 快语速 / CAE</option>
            </select>
          </label>
        </div>

        <div className="review-controls-bar" style={{ marginTop: 8 }}>
          <div className="row wrap">
            <button
              type="button"
              className={`pill-toggle${subtitle === "blind" ? " is-on" : ""}`}
              onClick={() => setSubtitle("blind")}
            >
              纯盲听
            </button>
            <button
              type="button"
              className={`pill-toggle${subtitle === "en" ? " is-on" : ""}`}
              onClick={() => setSubtitle("en")}
            >
              只看英文
            </button>
            <button
              type="button"
              className={`pill-toggle${subtitle === "both" ? " is-on" : ""}`}
              onClick={() => setSubtitle("both")}
            >
              中英对照
            </button>
          </div>
          <div className="row wrap">
            <button
              type="button"
              className={`pill-toggle${autoNext ? " is-on" : ""}`}
              onClick={() => setAutoNext((v) => !v)}
            >
              自动连播：{autoNext ? "开" : "关"}
            </button>
            <button
              type="button"
              className={`pill-toggle${loopOne ? " is-on" : ""}`}
              onClick={() => setLoopOne((v) => !v)}
            >
              单句循环：{loopOne ? "开" : "关"}
            </button>
          </div>
        </div>
      </section>

      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      {loading && <p role="status">正在整理你的最近学习例句…</p>}
      {!loading && !items.length && (
        <div className="empty">当前范围暂无可播放例句，试试切换其他范围。</div>
      )}

      {!loading && current && activeExample && (
        <section className="panel listening-stage">
          <div className="title-row">
            <div className="row wrap">
              <span className="tag">
                第 {index + 1} / {items.length} 句
              </span>
              {current.tag && <span className="tag">{current.tag}</span>}
              {activeExample.source && (
                <span className="small muted">{activeExample.source}</span>
              )}
            </div>
            {current.can_card && (
              <button
                className="study-button"
                onClick={() =>
                  void run(async () =>
                    setCard(await api(`/words/${current.word_id}/card`)),
                  )
                }
              >
                查看词卡
              </button>
            )}
          </div>

          <div className="listening-card-body">
            {showEn ? (
              <>
                <p className="listening-target-word">
                  <strong>{current.word}</strong>
                  {current.ipa && <span className="muted"> {current.ipa}</span>}
                  {current.pos && (
                    <span className="small muted"> · {current.pos}</span>
                  )}
                </p>
                <p className="listening-sentence" lang="en">
                  {activeExample.en}
                </p>
              </>
            ) : (
              <p className="listening-blind-hint">
                🎧 盲听中… 专注捕捉语流与关键词（按 V
                或点击下方按钮随时核对文本）
              </p>
            )}
            {showZh && (
              <p className="listening-zh">
                {activeExample.zh || current.meaning}
              </p>
            )}
          </div>

          <div className="row wrap">
            {playing ? (
              <button className="primary" onClick={stopPlayback}>
                ⏸ 暂停 · Space
              </button>
            ) : (
              <button
                className="primary"
                onClick={() => void playAt(index, exampleIdx)}
              >
                ▶ 播放本句 · Space
              </button>
            )}
            <button onClick={() => void playAt(index, exampleIdx)}>
              ↻ 重播 · R
            </button>
            <button
              disabled={index <= 0}
              onClick={() => void playAt(index - 1, 0)}
            >
              ← 上一句
            </button>
            <button
              disabled={index + 1 >= items.length}
              onClick={() => void playAt(index + 1, 0)}
            >
              下一句 →
            </button>
            {subtitle === "blind" && (
              <button onClick={() => setRevealed((v) => !v)}>
                {revealed ? "重新隐藏文本" : "核对本句文本 · V"}
              </button>
            )}
            {allExamples.length > 1 && (
              <button
                onClick={() => {
                  const nextEx = (exampleIdx + 1) % allExamples.length;
                  void playAt(index, nextEx);
                }}
              >
                换一条例句 ({exampleIdx + 1}/{allExamples.length})
              </button>
            )}
            <button
              type="button"
              className={recording ? "btn-caution" : "study-button"}
              onClick={() => void toggleShadowRecord()}
              title="纯浏览器本地录音，0 模型、0 内存负担，录完可与原音对照"
            >
              {recording ? "⏹ 停止跟读录音" : "🎙️ 跟读录一句"}
            </button>
            {recordUrl && (
              <button
                type="button"
                className="study-button"
                onClick={() => {
                  stopPlayback();
                  void new Audio(recordUrl).play();
                }}
              >
                ▶ 听自己录音
              </button>
            )}
          </div>
          {recordError && (
            <p className="small warning" role="alert" style={{ marginTop: 8 }}>
              {recordError}
            </p>
          )}
        </section>
      )}

      {!loading && items.length > 0 && (
        <section className="panel">
          <h3>本组播放清单（点击任意句跳播）</h3>
          <div className="listening-playlist">
            {items.map((item, i) => (
              <button
                key={`${item.word_id}-${i}`}
                type="button"
                className={`listening-row${i === index ? " is-active" : ""}`}
                onClick={() => void playAt(i, 0)}
              >
                <span className="listening-num">{i + 1}</span>
                <span className="listening-row-text">
                  {subtitle === "blind" && !(i === index && revealed) ? (
                    <span className="muted">
                      盲听条目 · {item.tag || "例句"}
                    </span>
                  ) : (
                    <>
                      <strong>{item.word}</strong> — {item.en}
                    </>
                  )}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {card && (
        <CardViewer
          card={card}
          wordState={words.find((w: Row) => w.id === card.id)}
          ids={items.filter((i) => i.can_card).map((i) => i.word_id)}
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
        />
      )}
    </section>
  );
}
