import React, { useMemo, useRef, useState } from "react";
import { RejectedRequest, api, results, kinds } from "./api";
import { filterWords } from "./wordFilters";
import { CardViewer } from "./LearningCard";
import { ManualWord } from "./ManualWord";
import { WordDisplay } from "./WordDisplay";
import { PronounceButton } from "./Pronounce";

type Row = Record<string, any>;
const key = "v1.association.receipt";
let memory: Row | null = null;
function remember(value: Row | null) {
  memory = value;
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {}
}
function recall() {
  try {
    return memory ?? JSON.parse(sessionStorage.getItem(key) || "null");
  } catch {
    return memory;
  }
}
export function Association({
  loadingLibrary,
  words,
  start,
  active,
  Modal,
  close,
  refresh,
  saved,
  run,
  today,
}: Row) {
  const [search, setSearch] = useState(start.query || "");
  const [selected, select] = useState<Row | null>(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Row | null>(null);
  const [card, setCard] = useState<Row | null>(null);
  const lock = useRef(false);
  const [limit, setLimit] = useState(12);
  const [receipt, setReceipt] = useState<Row | null>(recall);
  const pending = useRef<Row | null>(receipt);
  const [undo, setUndo] = useState("");
  const input = useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!selected && !card) input.current?.focus({ preventScroll: true });
  }, [selected, card]);
  const blocked = new Set([
    ...start.blocked,
    ...(active?.questions || [])
      .filter((q: Row) => !q.graded)
      .map((q: Row) => q.ipa_word_id),
  ]);
  const matches = useMemo(
    () =>
      search.trim()
        ? filterWords(words as (Row & { word: string })[], {
            search,
            mastery: "all",
            onlyDue: false,
            today,
          })
        : [],
    [words, search, today],
  );
  const perform = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const reset = () => {
    setLimit(12);
    setUndo("");
    select(null);
    setAnswer("");
    setResult(null);
    setError("");
    if (pending.current) remember(null);
    pending.current = null;
    setSearch("");
    requestAnimationFrame(() => input.current?.focus());
  };
  const showCard = async (id: string) =>
    setCard(await api("/words/" + id + "/card"));
  const submit = (action: string) =>
    void perform(async () => {
      if (!selected) return;
      const body = {
        action,
        answer: action === "unknown" ? "" : answer,
        request_id:
          pending.current?.request_id ??
          crypto.randomUUID().replaceAll("-", ""),
      };
      const ticket = { id: selected.id, request_id: body.request_id };
      pending.current = ticket;
      remember(ticket);
      let next;
      try {
        next = await api("/words/" + selected.id + "/associate", body);
      } catch (e) {
        if (e instanceof RejectedRequest) {
          pending.current = null;
          remember(null);
          throw e;
        }
        setReceipt(ticket);
        throw new Error("未收到确认，请先核对保存结果。");
      }
      finish(next);
      if (next.projection_pending) await sync(selected.id);
    });
  function finish(next: Row) {
    remember(null);
    pending.current = null;
    setReceipt(null);
    saved(next);
    setResult(next.questions[0]);
  }
  async function sync(id: string) {
    try {
      await refresh({ wordId: id });
    } catch {
      setError("已保存，显示待刷新。");
    }
  }
  const recover = () =>
    void perform(async () => {
      if (!receipt) return;
      const w = words.find((w: Row) => w.id === receipt.id);
      if (!w) throw new Error("当前词库找不到原词，请核对学习历史。");
      const { session } = await api(
        "/association-receipt/" + receipt.request_id,
      );
      select(w);
      if (session) finish(session);
      else {
        setReceipt(null);
        setError("暂未查到记录。请核对答案后重新提交，系统会沿用原编号。");
      }
    });
  React.useEffect(() => {
    if (receipt) recover();
  }, []);
  const correct = (add: boolean) =>
    void perform(async () => {
      if (!selected || !result) return;
      const r = undo
        ? await api("/corrections/" + undo + "/undo", {})
        : await api("/questions/" + result.id + "/quick-correction", {
            add_answer: add,
          });
      setResult({ ...result, result: undo ? "pending" : "correct" });
      setUndo(undo ? "" : r.correction_id);
      await sync(selected.id);
    });
  const exit = () => {
    if (!lock.current) close();
  };
  return (
    <>
      <Modal
        title="联想学习"
        close={exit}
        className="association"
        footer={
          <>
            {error && (
              <span role="alert" className="assoc-error">
                {error}
              </span>
            )}
            <button disabled={busy} onClick={exit}>
              返回原页面
            </button>
          </>
        }
      >
        {receipt ? (
          <button disabled={busy} onClick={recover}>
            核对上次保存结果
          </button>
        ) : !selected ? (
          <>
            <label>
              想到了哪个词？
              <input
                ref={input}
                autoFocus
                value={search}
                disabled={busy}
                placeholder="搜英文、部分拼写或已解锁的中文释义"
                onChange={(e) => {
                  setLimit(12);
                  setSearch(e.target.value);
                  setError("");
                }}
              />
            </label>
            <p className="small muted">查看卡片不计分，联想题单独结算。</p>
            {loadingLibrary || (
              <>
                {search.trim() && (
                  <p className="small" role="status">
                    共 {matches.length} 个匹配
                  </p>
                )}
                <div className="assoc-matches">
                  {matches.slice(0, limit).map((w) => {
                    const due = w.A?.due && w.A.due <= today;
                    return (
                      <div key={w.id} className="assoc-row">
                        <strong lang="en">{w.word}</strong>
                        {blocked.has(w.id) ? (
                          <span className="muted small">本组待完成</span>
                        ) : (
                          <>
                            {w.can_card && (
                              <button
                                disabled={busy}
                                onClick={() =>
                                  void perform(() => showCard(w.id))
                                }
                              >
                                查看卡片
                              </button>
                            )}
                            <button
                              className="assoc-learn"
                              disabled={busy}
                              onClick={() =>
                                void perform(async () => {
                                  await api("/words/" + w.id + "/associate");
                                  select(w);
                                })
                              }
                            >
                              {due
                                ? "立即复习"
                                : w.can_card
                                  ? "练习一下"
                                  : "立即学习"}
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })}
                  {matches.length > limit && (
                    <button
                      disabled={busy}
                      onClick={() => setLimit(limit + 12)}
                    >
                      显示更多（已显示 {limit} 个）
                    </button>
                  )}
                </div>
                {search.trim() && !matches.length && (
                  <p>没有匹配结果，可换个拼写或手动加词。</p>
                )}
              </>
            )}
            <ManualWord
              refresh={refresh}
              initialWord={
                /^[a-zA-Z'-]+$/.test(search.trim()) ? search.trim() : ""
              }
              onAdded={setSearch}
            />
          </>
        ) : (
          <>
            <div className="assoc-prompt pronounce-inline">
              <WordDisplay
                word={selected.word}
                ipa={selected.ipa}
                wordId={selected.id}
              />
              <PronounceButton text={selected.word} label="美音" />
            </div>
            {result ? (
              <div className="assoc-result">
                <p role="status">
                  已保存 · {kinds[result.kind]} · {results[result.result]}
                </p>
                <p>你的回答　{result.draft || "不会"}</p>
                <p>
                  <strong>参考释义　{result.snapshot.meaning}</strong>
                </p>
                <div className="row wrap">
                  {undo ? (
                    <button disabled={busy} onClick={() => correct(false)}>
                      撤销纠正
                    </button>
                  ) : (
                    result.result === "pending" &&
                    result.draft && (
                      <>
                        <button disabled={busy} onClick={() => correct(false)}>
                          判为正确
                        </button>
                        <button disabled={busy} onClick={() => correct(true)}>
                          判为正确并收录答案
                        </button>
                      </>
                    )
                  )}
                  <button
                    onClick={() => void perform(() => showCard(selected.id))}
                  >
                    查看卡片
                  </button>
                  <button className="primary" disabled={busy} onClick={reset}>
                    继续联想
                  </button>
                </div>
              </div>
            ) : (
              <>
                <label>
                  输入一个常用中文含义
                  <input
                    autoFocus
                    placeholder="Enter 提交"
                    maxLength={10000}
                    value={answer}
                    disabled={busy}
                    onChange={(e) => {
                      setAnswer(e.target.value);
                      setError("");
                    }}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229 &&
                        !e.repeat &&
                        answer.trim()
                      ) {
                        e.preventDefault();
                        submit("submit");
                      }
                    }}
                  />
                </label>
                <div className="row wrap">
                  <button
                    className="primary"
                    disabled={busy || !answer.trim()}
                    onClick={() => submit("submit")}
                  >
                    提交答案
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      submit("unknown");
                    }}
                  >
                    不会
                  </button>
                  <button disabled={busy} onClick={reset}>
                    重新选词
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </Modal>
      {card && (
        <CardViewer
          card={card}
          ids={[card.id]}
          wordState={words.find((w: Row) => w.id === card.id)}
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
          continueAssociation={() => {
            setCard(null);
            reset();
          }}
        />
      )}
    </>
  );
}
