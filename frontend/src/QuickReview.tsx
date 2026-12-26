import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ReviewIpaControl, ReviewIpaWord, ReviewIpaInline } from "./ReviewIpa";
import {
  AudioMaskWord,
  AutoSpeakControl,
  HideSpellingControl,
  PronounceButton,
  useAutoSpeak,
  useAutoSpeakEffect,
  useHideSpelling,
  useReplayShortcut,
} from "./Pronounce";
import { AssociationButton } from "./ActiveLearning";
import { CardViewer } from "./LearningCard";
type Row = Record<string, any>;

export async function beginQuickReview(count: number) {
  try {
    return await api("/quick-review", { count });
  } catch (error) {
    try {
      const recovered = await api("/quick-review/active");
      if (recovered.session) return recovered.session;
    } catch {
      /* Preserve the original failure and allow retry. */
    }
    throw error;
  }
}

export function QuickReview({
  session: s,
  refresh,
  onHome,
  run,
  Modal,
  words,
  dueCount,
  reviewIpa,
}: Row) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [pending, setPending] = useState<"know" | "unknown" | null>(null);
  const [filter, setFilter] = useState("all"),
    [card, setCard] = useState<Row | null>(null);
  const lock = useRef(false),
    keyHeld = useRef(false),
    know = useRef<HTMLButtonElement>(null);
  const current = s.questions.find((q: Row) => q.id === s.cursor);
  const ended = s.status === "ended";
  const autoSpeak = useAutoSpeak();
  const hideSpelling = useHideSpelling();
  useAutoSpeakEffect(
    current?.word,
    (autoSpeak.enabled || hideSpelling.hidden) &&
      !ended &&
      s.status === "active" &&
      !card,
    current ? `${s.id}:${current.id}:${s.status}` : undefined,
  );
  useReplayShortcut(current?.word, !ended && s.status === "active" && !card);
  useEffect(() => {
    setFilter("all");
    setError("");
    setPending(null);
  }, [s.id]);
  useEffect(() => {
    if (current && !busy && !pending && !card && s.status === "active")
      know.current?.focus();
  }, [current?.id, busy, pending, card, s.status, reviewIpa.visible]);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (
        e.key !== "Enter" ||
        e.shiftKey ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.isComposing ||
        e.repeat ||
        keyHeld.current
      )
        return;
      if (
        !current ||
        busy ||
        pending ||
        card ||
        s.status !== "active" ||
        lock.current
      )
        return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target !== know.current &&
        target.closest(
          "button, a, input, textarea, select, summary, [contenteditable='true']",
        )
      )
        return;
      e.preventDefault();
      keyHeld.current = true;
      choose("know");
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Enter") keyHeld.current = false;
    };
    const blur = () => {
      keyHeld.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [current?.id, busy, pending, card, s.status]);
  async function act(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const apply = async (value: Row) => {
    await refresh({ quickSession: value });
  };
  function choose(choice: "know" | "unknown") {
    if (!current || pending || s.status !== "active" || lock.current) return;
    setPending(choice);
    void act(async () => {
      const value = await api(`/questions/${current.id}/submit`, {
        action: choice,
      });
      await apply(value);
      setPending(null);
    });
  }
  const sync = () =>
    void act(async () => {
      await apply(await api(`/sessions/${s.id}`));
      setPending(null);
    });
  const control = (action: string) =>
    void act(async () => {
      await apply(await api(`/sessions/${s.id}/action`, { action }));
      setPending(null);
    });
  const graded = s.questions.filter((q: Row) => q.graded);
  const visible = graded.filter(
    (q: Row) => filter === "all" || q.result === filter,
  );
  const counts = {
    correct: graded.filter((q: Row) => q.result === "correct").length,
    unknown: graded.filter((q: Row) => q.result === "unknown").length,
  };
  return (
    <section className="quick-review">
      <div className="title-row quick-title">
        <div>
          <span className="tag">快速复习 · 自评</span>
          <h1>
            {ended
              ? "本轮复习回顾"
              : s.status === "paused"
                ? "快速复习已暂停"
                : "先回想，再判断会不会"}
          </h1>
        </div>
        <AssociationButton />
      </div>
      {!ended &&
        (s.messages || []).map((message: string, i: number) => (
          <p className="muted small" key={i}>
            {message}
          </p>
        ))}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <p>提交或调整结果尚未确认。请同步进度，避免用不同选择重复提交。</p>
          <button disabled={busy} onClick={sync}>
            同步进度
          </button>
        </div>
      )}
      {!ended && (
        <section className="panel quick-review-question">
          <p>
            {s.questions.filter((q: Row) => q.status === "submitted").length} /{" "}
            {s.target} 已选择
          </p>
          <div className="review-controls-bar">
            <ReviewIpaControl {...reviewIpa} />
            <AutoSpeakControl {...autoSpeak} />
            <HideSpellingControl {...hideSpelling} />
          </div>
          {current &&
            (hideSpelling.hidden ? (
              <AudioMaskWord
                word={current.word}
                mode="self_review"
                resetKey={`${s.id}:${current.id}:${s.status}`}
              >
                <div className="pronounce-word-row">
                  <ReviewIpaWord
                    key={`${s.id}:${current.id}:${s.status}:${reviewIpa.visible}`}
                    word={current.word}
                    ipa={current.ipa}
                    wordId={current.ipa_word_id}
                    visible={reviewIpa.visible}
                  />
                  <PronounceButton text={current.word} label="美音 · R" />
                </div>
              </AudioMaskWord>
            ) : (
              <div className="pronounce-word-row">
                <ReviewIpaWord
                  key={`${s.id}:${current.id}:${s.status}:${reviewIpa.visible}`}
                  word={current.word}
                  ipa={current.ipa}
                  wordId={current.ipa_word_id}
                  visible={reviewIpa.visible}
                />
                <PronounceButton text={current.word} label="美音 · R" />
              </div>
            ))}
          <p className="muted">
            在心里回忆中文含义，释义统一在本轮结束后回顾。
          </p>
          {s.status === "active" && (
            <div
              className="row wrap quick-review-choices"
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.target !== know.current) return;
                e.preventDefault();
                if (
                  e.shiftKey ||
                  e.altKey ||
                  e.ctrlKey ||
                  e.metaKey ||
                  e.nativeEvent.isComposing ||
                  e.repeat ||
                  keyHeld.current
                )
                  return;
                keyHeld.current = true;
                choose("know");
              }}
            >
              <button
                data-assoc-return=""
                ref={know}
                className="primary"
                disabled={busy || !!pending}
                onClick={(e) => {
                  if (e.detail <= 1) choose("know");
                }}
              >
                会 · Enter
              </button>
              <button
                disabled={busy || !!pending}
                onClick={(e) => {
                  if (e.detail <= 1) choose("unknown");
                }}
              >
                不会
              </button>
            </div>
          )}
          {pending && !busy && (
            <div className="notice">
              <p>
                上次选择“{pending === "know" ? "会" : "不会"}”的结果尚未确认。
              </p>
              <button
                onClick={() =>
                  void act(async () => {
                    const value = await api(`/questions/${current.id}/submit`, {
                      action: pending,
                    });
                    await apply(value);
                    setPending(null);
                  })
                }
              >
                重试同一选择
              </button>
              <button onClick={sync}>同步进度</button>
            </div>
          )}
          <div className="row wrap">
            <button
              disabled={busy || !!pending}
              onClick={() =>
                control(s.status === "paused" ? "resume" : "pause")
              }
            >
              {s.status === "paused" ? "继续本组" : "暂停本组"}
            </button>
            <button
              className="btn-caution"
              disabled={busy || !!pending}
              onClick={() => control("end")}
            >
              结束本组并回顾
            </button>
          </div>
          <p className="small muted">
            选择先保存；本组完成或结束后统一结算排期。未复习到的词保留原计划。
          </p>
        </section>
      )}
      {ended && (
        <>
          <section className="panel quick-summary">
            <ReviewIpaControl {...reviewIpa} settlement />
            <h2>
              自评会 {counts.correct} · 不会 {counts.unknown}
            </h2>
            <p className="muted">自评结果可对照释义调整。</p>
            <div className="row wrap">
              {dueCount > 0 ? (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void act(async () =>
                      apply(await beginQuickReview(s.requested || 10)),
                    )
                  }
                >
                  继续下一组（{Math.min(dueCount, s.requested || 10)}词）
                </button>
              ) : (
                <span>
                  {s.projection_pending ? "待同步复习状态" : "当前无到期词"}
                </span>
              )}
              <button
                className={!dueCount ? "primary" : ""}
                disabled={busy}
                onClick={onHome}
              >
                结束，回首页
              </button>
            </div>
            <label>
              回顾筛选
              <select
                aria-label="快速复习回顾筛选"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">全部（{graded.length}）</option>
                <option value="correct">会（{counts.correct}）</option>
                <option value="unknown">不会（{counts.unknown}）</option>
              </select>
            </label>
            <p className="small muted" role="status">
              匹配 {visible.length} 词；未作选择或未抽到的词不计自评会/不会。
            </p>
            {!visible.length && <div className="empty">当前筛选下没有词。</div>}
            {visible.map((q: Row) => (
              <article className="quick-review-result" key={q.id}>
                <div className="title-row">
                  <h3>
                    <span className="pronounce-inline">
                      <ReviewIpaInline
                        key={`${s.id}:${q.id}:${reviewIpa.visible}:${reviewIpa.revision}`}
                        word={q.word}
                        ipa={q.ipa}
                        wordId={q.word_id}
                        visible={reviewIpa.visible}
                      />
                      <PronounceButton text={q.word} compact />
                    </span>
                  </h3>
                  <span className="tag">
                    {q.result === "correct"
                      ? "会"
                      : q.result === "unknown"
                        ? "不会"
                        : "未选择"}
                  </span>
                </div>
                <p>{q.snapshot?.meaning}</p>
                {q.snapshot?.manual_senses?.map((sense: Row, i: number) => (
                  <p key={i}>
                    {sense.pos} {sense.meaning}
                  </p>
                ))}
                {q.snapshot?.personal_meanings?.map((sense: Row, i: number) => (
                  <p key={i}>
                    {sense.pos} {sense.meaning}
                  </p>
                ))}
                <p className="small muted">
                  当前A：{s.word_projections[q.word_id]?.A?.name || "未测"} ·
                  下次复习：
                  {s.word_projections[q.word_id]?.A?.due || "暂无日期"}
                </p>
                <div className="row wrap">
                  {q.result !== "unanswered" && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await api(`/questions/${q.id}/correction`, {
                            result:
                              q.result === "correct" ? "unknown" : "correct",
                            reason: "快速复习自评误点调整",
                            commit: true,
                            expected_revision: q.correction_revision,
                          });
                          await apply(await api(`/sessions/${s.id}`));
                        })
                      }
                    >
                      {q.result === "correct" ? "改为不会" : "改为会"}
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(async () =>
                        setCard(await api(`/words/${q.word_id}/card`)),
                      )
                    }
                  >
                    查看学习卡片
                  </button>
                </div>
              </article>
            ))}
          </section>
        </>
      )}
      {busy && <p role="status">正在保存，请稍候…</p>}
      {card && (
        <CardViewer
          card={card}
          wordState={words.find((w: Row) => w.id === card.id)}
          ids={graded.map((q: Row) => q.word_id)}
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
