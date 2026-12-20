import { useEffect, useRef, useState } from "react";
import { AssociationButton } from "./ActiveLearning";
import { api } from "./api";

type Card = { id: string; word: string };

export function StableCheck({
  active,
  refresh,
}: {
  active: boolean;
  refresh: (options: Record<string, any>) => Promise<unknown>;
}) {
  const [count, setCount] = useState(10);
  const [words, setWords] = useState<Card[] | null>(null);
  const [index, setIndex] = useState(0);
  const [forgotten, setForgotten] = useState(0);
  const [available, setAvailable] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [due, setDue] = useState("");
  const know = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const current = words?.[index];

  useEffect(() => {
    if (current) know.current?.focus();
  }, [current, busy]);

  async function act(operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function next() {
    if (locked.current) return;
    setIndex(index + 1);
  }

  return (
    <details className="secondary-details action-disclosure stable-check">
      <summary>稳定掌握词快速抽查</summary>
      {words === null ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const result = await api("/stable-check", { count });
              setWords(result.words);
              setAvailable(result.available);
              setIndex(0);
              setForgotten(0);
              setDue("");
            });
          }}
        >
          <p>只看英文，在心里回想词义。不会的词安排明天优先学习。</p>
          <label>
            抽查数量
            <input
              type="number"
              min={1}
              max={500}
              required
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
            />
          </label>
          {active && (
            <p className="small muted">请先完成或结束当前学习会话。</p>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              active ||
              !Number.isInteger(count) ||
              count < 1 ||
              count > 500
            }
          >
            开始抽查
          </button>
        </form>
      ) : (
        <div
          onKeyDown={(e) => {
            if (
              e.target !== know.current ||
              e.key !== "Enter" ||
              e.shiftKey ||
              e.ctrlKey ||
              e.altKey ||
              e.metaKey ||
              e.nativeEvent.isComposing ||
              !current
            )
              return;
            e.preventDefault();
            if (!e.repeat) next();
          }}
        >
          <AssociationButton blocked={words.slice(index).map((w) => w.id)} />
          {available < count && (
            <p>现有 {available} 个稳定掌握词，按实际数量抽查。</p>
          )}
          {current ? (
            <>
              <p>
                第 {index + 1} / {words.length} 词
              </p>
              <h2 lang="en" className="stable-check-word">
                {current.word}
              </h2>
              <div className="row wrap">
                <button
                  data-assoc-return=""
                  ref={know}
                  className="primary"
                  disabled={busy}
                  onClick={next}
                >
                  会 · Enter
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const result = await api(
                        `/stable-check/${current.id}/relearn`,
                        {},
                      );
                      setForgotten(forgotten + 1);
                      setDue(result.due);
                      setIndex(index + 1);
                      await refresh({ wordId: current.id });
                    })
                  }
                >
                  不会 · 明天重学
                </button>
              </div>
            </>
          ) : (
            <p role="status">
              {words.length
                ? `抽查完成，共 ${words.length} 词，${forgotten} 词安排重学。`
                : "暂无可抽查的稳定掌握词。"}
            </p>
          )}
          <p className="small stable-check-feedback" role="status">
            {due ? `已安排 ${due} 优先学习` : current ? "在心里回想词义" : ""}
          </p>
          <button
            disabled={busy}
            onClick={() => {
              setError("");
              setWords(null);
            }}
          >
            {current ? "结束抽查" : "返回抽查设置"}
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
