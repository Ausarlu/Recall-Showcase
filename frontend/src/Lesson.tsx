import React, { useState } from "react";
import { api } from "./api";
import { PronounceButton } from "./Pronounce";
import "./lesson.css";
type Item = {
  pos: string;
  name: string;
  pattern: string;
  why: string;
  en: string;
  zh: string;
};
type Data = {
  word: string;
  depth: number;
  intro: string;
  tip: string;
  items: Item[];
};
export function Lesson({
  id,
  depth,
  example,
  translation,
}: {
  id: string;
  depth: number;
  example?: string;
  translation?: string;
}) {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [hide, setHide] = useState(false);
  const load = async () => {
    if (data || busy) return;
    setBusy(true);
    setError("");
    try {
      setData(await api("/words/" + encodeURIComponent(id) + "/lesson"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details
      className="lesson"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>
        单词详解{" "}
        <small>{["", "用法提示", "分场景理解", "重点精讲"][depth]}</small>
      </summary>
      {busy && <p role="status">读取中…</p>}
      {error && (
        <p role="alert">
          {error} <button onClick={() => void load()}>重试</button>
        </p>
      )}
      {data && (
        <div className="lesson-body">
          {!data.intro && !data.items?.length && !data.tip && (
            <p className="small muted">暂无更多详解提示。</p>
          )}
          {data.intro && <p>{data.intro}</p>}
          {depth > 1 && (
            <label>
              <input
                type="checkbox"
                checked={hide}
                onChange={(e) => setHide(e.target.checked)}
              />
              隐藏例句译文
            </label>
          )}
          {Array.from(new Set(data.items.map((a) => a.pos))).map((pos) => (
            <section key={pos}>
              <h3>{pos}</h3>
              {data.items
                .filter((a) => a.pos === pos)
                .map((x) => (
                  <div className="scene" key={x.name}>
                    {x.name !== "用法提示" && <b>{x.name}</b>}
                    <strong lang="en">{x.pattern}</strong>
                    <p>{x.why}</p>
                    {depth === 1 && x.en === example && x.zh === translation ? (
                      <small>例句见上方词卡</small>
                    ) : (
                      <>
                        <div className="pronounce-sentence-row">
                          <blockquote lang="en">{x.en}</blockquote>
                          <PronounceButton text={x.en} kind="sentence" />
                        </div>
                        {!hide && <p className="muted">{x.zh}</p>}
                      </>
                    )}
                  </div>
                ))}
            </section>
          ))}
          {data.tip && <div className="lesson-tip">{data.tip}</div>}
          <small>学习参考 · 不参与判分</small>
        </div>
      )}
    </details>
  );
}
