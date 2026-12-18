import { useRef, useState } from "react";
import { api } from "./api";

type Row = Record<string, any>;

export function StableMark({
  word,
  refresh,
}: {
  word: Row;
  refresh: (options: Row) => Promise<any>;
}) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  const update = async () => {
    const patch = await refresh({ wordId: word.id });
    setPending(!patch);
  };
  const act = async (action: "mark" | "undo") => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await api(`/words/${word.id}/stable-mark`, {
        action,
        expected_revision: word.stable_mark?.revision ?? null,
      });
      await update();
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="stable-mark">
      {pending ? (
        <button disabled={busy} onClick={() => void update()}>
          刷新标记状态
        </button>
      ) : (
        <>
          {word.A?.level !== 4 && (
            <button
              className="study-button"
              disabled={busy}
              title="直接进入 A 稳定复习，默认 14 天后复习；原评分保留"
              onClick={() => void act("mark")}
            >
              标为稳定掌握
            </button>
          )}
          {word.stable_mark?.mark_id && (
            <>
              <small>已手动标记 · A</small>
              <button
                className="study-button"
                disabled={busy}
                onClick={() => void act("undo")}
              >
                撤销手动标记
              </button>
            </>
          )}
        </>
      )}
      {error && (
        <p className="small warning" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
