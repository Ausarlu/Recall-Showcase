import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { playUsPronunciation, PronounceButton } from "./Pronounce";
import { CardViewer } from "./LearningCard";

type Row = Record<string, any>;

type Scope = "learned" | "stable" | "phrases" | "all";

type Attempt = {
  word: Row;
  input: string;
  correct: boolean;
  matchedVariant?: string;
};

function normEnglish(value: string): string {
  return value
    .normalize("NFKC")
    .replaceAll("’", "'")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function shuffle<T>(list: T[]): T[] {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function renderDiff(expected: string, actual: string) {
  const exp = expected.trim();
  const act = actual.trim();
  const maxLen = Math.max(exp.length, act.length);
  const chars: React.ReactNode[] = [];
  for (let i = 0; i < maxLen; i++) {
    const e = exp[i] ?? "";
    const a = act[i] ?? "";
    const same = e.toLowerCase() === a.toLowerCase() && e !== "";
    if (e) {
      chars.push(
        <span key={i} className={same ? "diff-ok" : "diff-miss"}>
          {e}
        </span>,
      );
    }
  }
  return (
    <span className="dictation-diff" lang="en">
      {chars}
    </span>
  );
}

export function Dictation({
  words,
  close,
  run,
  refresh,
  Modal,
}: {
  words: Row[];
  close: () => void;
  run: (fn: () => Promise<void>) => Promise<void>;
  refresh: (opts?: Row) => Promise<void>;
  Modal: React.ComponentType<any>;
}) {
  const [scope, setScope] = useState<Scope>("learned");
  const [count, setCount] = useState(10);
  const [hideMeaning, setHideMeaning] = useState(false);
  const [phraseIds, setPhraseIds] = useState<Set<string> | null>(null);
  const [loadingScope, setLoadingScope] = useState(false);

  const [queue, setQueue] = useState<Row[]>([]);
  const [index, setIndex] = useState(0);
  const [input, setInput] = useState("");
  const [checked, setChecked] = useState<Attempt | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [finished, setFinished] = useState(false);
  const [card, setCard] = useState<Row | null>(null);
  const [meaningMap, setMeaningMap] = useState<Record<string, string>>({});
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (scope !== "phrases" || phraseIds !== null) return;
    setLoadingScope(true);
    api("/dashboard/members?tier=5&primary=true")
      .then((res) => setPhraseIds(new Set(res.ids || [])))
      .catch(() => setPhraseIds(new Set()))
      .finally(() => setLoadingScope(false));
  }, [scope, phraseIds]);

  const pool = useMemo(() => {
    if (scope === "phrases") {
      if (!phraseIds) return [];
      return words.filter((w) => phraseIds.has(w.id));
    }
    if (scope === "stable") {
      return words.filter((w) => w.A?.level === 4);
    }
    if (scope === "learned") {
      return words.filter(
        (w) => (w.A?.level ?? 0) >= 1 || w.a_activity?.learned,
      );
    }
    return words;
  }, [words, scope, phraseIds]);

  const current = queue[index] || null;
  const started = queue.length > 0;

  useEffect(() => {
    if (!started || finished || !current) return;
    void playUsPronunciation(current.word, "word");
    inputRef.current?.focus();
    // Ensure meaning text is available for current word if unlocked
    if (!meaningMap[current.id]) {
      const quick = current.search_meanings?.join("；") || "";
      if (quick) {
        setMeaningMap((prev) => ({ ...prev, [current.id]: quick }));
      } else if (current.can_card) {
        api(`/words/${current.id}/card`)
          .then((c) => {
            if (c?.meaning) {
              setMeaningMap((prev) => ({
                ...prev,
                [current.id]: `${c.pos ? c.pos + " " : ""}${c.meaning}`,
              }));
            }
          })
          .catch(() => {});
      }
    }
  }, [started, finished, current?.id, index]);

  function startSession(customPool?: Row[]) {
    const source = customPool || pool;
    const picked = shuffle(source).slice(0, Math.min(count, source.length));
    if (!picked.length) return;
    setQueue(picked);
    setIndex(0);
    setInput("");
    setChecked(null);
    setAttempts([]);
    setFinished(false);
  }

  function submitCurrent() {
    if (!current) return;
    if (checked) {
      nextWord();
      return;
    }
    const typed = normEnglish(input);
    const target = normEnglish(current.word);
    const variants: string[] = current.variant_forms || [];
    const matchedVariant = variants.find((v) => normEnglish(v) === typed);
    const isCorrect = typed === target || Boolean(matchedVariant);
    const record: Attempt = {
      word: current,
      input: input.trim(),
      correct: isCorrect,
      matchedVariant,
    };
    setChecked(record);
    setAttempts((prev) => [...prev, record]);
  }

  function nextWord() {
    if (index + 1 >= queue.length) {
      setFinished(true);
      setChecked(null);
      return;
    }
    setIndex((i) => i + 1);
    setInput("");
    setChecked(null);
  }

  function retryCurrent() {
    if (!current) return;
    setChecked(null);
    setInput("");
    setAttempts((prev) => prev.slice(0, -1));
    void playUsPronunciation(current.word, "word");
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  const wrongAttempts = attempts.filter((a) => !a.correct);
  const correctCount = attempts.filter((a) => a.correct).length;

  return (
    <Modal
      title="🎧 听音拼写 · 练英文"
      close={close}
      className="dictation-modal"
    >
      <p className="small muted">
        专项拼写练习：听美式发音并输入英文单词或短语，不影响现有 A
        模式掌握度与复习排期。
      </p>

      {!started && (
        <div className="dictation-setup">
          <div className="word-filters">
            <label>
              抽词范围
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as Scope)}
              >
                <option value="learned">已学过的词（推荐）</option>
                <option value="stable">仅 A 稳定掌握词</option>
                <option value="phrases">P · 短语与表达</option>
                <option value="all">全库词条</option>
              </select>
            </label>
            <label>
              本组题数
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
              >
                <option value={10}>10 词</option>
                <option value={20}>20 词</option>
                <option value={50}>50 词</option>
              </select>
            </label>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={hideMeaning}
              onChange={(e) => setHideMeaning(e.target.checked)}
            />
            盲听模式：隐藏中文释义（仅凭发音拼写；注意同音词可能存在多解）
          </label>
          <p className="small muted">
            {loadingScope
              ? "正在读取短语列表…"
              : `当前范围共 ${pool.length} 条可抽词。`}
          </p>
          <div className="row wrap">
            <button
              className="primary"
              disabled={loadingScope || pool.length === 0}
              onClick={() => startSession()}
            >
              开始听音拼写（{Math.min(count, pool.length)} 词）
            </button>
            <button onClick={close}>返回首页</button>
          </div>
        </div>
      )}

      {started && !finished && current && (
        <div className="dictation-stage">
          <div className="review-controls-bar">
            <span className="tag">
              第 {index + 1} / {queue.length} 词
            </span>
            <div className="row wrap">
              <button
                type="button"
                className={`pill-toggle${!hideMeaning ? " is-on" : ""}`}
                onClick={() => setHideMeaning((v) => !v)}
              >
                中文提示：{hideMeaning ? "隐藏" : "显示"}
              </button>
              <PronounceButton text={current.word} label="重听美音" />
            </div>
          </div>

          <div className="dictation-prompt">
            {!hideMeaning ? (
              <p className="dictation-meaning">
                {meaningMap[current.id] ||
                  "（该词尚未解锁释义，请结合美式发音拼写）"}
              </p>
            ) : (
              <p className="muted">盲听模式：请听美音直接拼写英文</p>
            )}
          </div>

          <label>
            请输入英文拼写
            <input
              ref={inputRef}
              type="text"
              lang="en"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="输入英文单词或短语，Enter 核对"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitCurrent();
                } else if (
                  (e.ctrlKey || e.altKey) &&
                  (e.key === "r" || e.key === "R")
                ) {
                  e.preventDefault();
                  void playUsPronunciation(current.word, "word");
                }
              }}
            />
          </label>

          {!checked ? (
            <div className="row wrap">
              <button className="primary" onClick={submitCurrent}>
                核对拼写 · Enter
              </button>
              <button
                onClick={() => {
                  setInput("");
                  const record: Attempt = {
                    word: current,
                    input: "",
                    correct: false,
                  };
                  setChecked(record);
                  setAttempts((prev) => [...prev, record]);
                }}
              >
                不会，看拼写
              </button>
              <button className="btn-caution" onClick={() => setFinished(true)}>
                提前结束并查看结果
              </button>
            </div>
          ) : (
            <div
              className={`dictation-feedback ${checked.correct ? "is-ok" : "is-wrong"}`}
            >
              <div className="title-row">
                <strong>
                  {checked.correct
                    ? checked.matchedVariant
                      ? `拼写正确（英美变体 ${checked.matchedVariant}，主词头：${current.word}）`
                      : `拼写正确 · ${current.word}`
                    : "拼写有误，对照看看："}
                </strong>
                <PronounceButton text={current.word} compact />
              </div>
              {!checked.correct && (
                <div className="dictation-compare">
                  <p>
                    正确拼写：{renderDiff(current.word, checked.input)}
                    {current.ipa && (
                      <span className="muted"> {current.ipa}</span>
                    )}
                  </p>
                  <p className="small muted">
                    你的输入：{checked.input || "（未输入）"}
                  </p>
                </div>
              )}
              <div className="row wrap">
                <button className="primary" onClick={nextWord}>
                  {index + 1 >= queue.length
                    ? "查看本组结果 · Enter"
                    : "下一词 · Enter"}
                </button>
                {!checked.correct && (
                  <button onClick={retryCurrent}>再默写一遍</button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {started && finished && (
        <div className="dictation-summary">
          <h2>
            拼写完成：正确 {correctCount} / {attempts.length}（
            {attempts.length
              ? Math.round((correctCount / attempts.length) * 100)
              : 0}
            %）
          </h2>
          <div className="row wrap">
            {wrongAttempts.length > 0 && (
              <button
                className="primary"
                onClick={() => startSession(wrongAttempts.map((a) => a.word))}
              >
                重练拼错的 {wrongAttempts.length} 词
              </button>
            )}
            <button onClick={() => startSession()}>再来一组</button>
            <button onClick={() => setQueue([])}>重新选词范围</button>
            <button onClick={close}>关闭</button>
          </div>
          <div className="dictation-list">
            {attempts.map((a, idx) => (
              <div className="history-item" key={`${a.word.id}-${idx}`}>
                <div className="title-row">
                  <div className="pronounce-inline">
                    <strong>{a.word.word}</strong>
                    <PronounceButton text={a.word.word} compact />
                    <span className="tag">{a.correct ? "正确" : "拼错"}</span>
                  </div>
                  {a.word.can_card && (
                    <button
                      className="study-button"
                      onClick={() =>
                        void run(async () =>
                          setCard(await api(`/words/${a.word.id}/card`)),
                        )
                      }
                    >
                      查看卡片
                    </button>
                  )}
                </div>
                {!a.correct && (
                  <p className="small muted">
                    你的输入：{a.input || "（未输入）"}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {card && (
        <CardViewer
          card={card}
          wordState={words.find((w: Row) => w.id === card.id)}
          ids={attempts.filter((a) => a.word.can_card).map((a) => a.word.id)}
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
        />
      )}
    </Modal>
  );
}
