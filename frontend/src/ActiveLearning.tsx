import React, { createContext, useContext, useState } from "react";
import { WordDisplay } from "./WordDisplay";

type Word = Record<string, any>;
export const ActiveLearningContext = createContext<{
  words: Word[];
  learn: (id: string) => Promise<boolean>;
}>({ words: [], learn: async () => false });

export function LearnWordButton({ id }: { id: string }) {
  const { learn } = useContext(ActiveLearningContext);
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="study-button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void learn(id).finally(() => setBusy(false));
      }}
    >
      主动学这个词
    </button>
  );
}

export function ActiveLearning({ close }: { close?: () => void }) {
  const { words, learn } = useContext(ActiveLearningContext);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const term = search.trim().toLocaleLowerCase();
  const matches = term
    ? words
        .filter((w) => w.word.toLocaleLowerCase().includes(term))
        .sort(
          (a, b) =>
            Number(b.word.toLocaleLowerCase() === term) -
              Number(a.word.toLocaleLowerCase() === term) ||
            a.word.localeCompare(b.word),
        )
    : [];
  return (
    <details className="secondary-details active-learning action-disclosure">
      <summary>主动选词学习</summary>
      <p className="small muted">
        例如学过 demand 后搜索
        command。先回忆一道题，再看学习卡片；有未完成会话时先继续原进度。
      </p>
      <label>
        搜索想学的英文词
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="例如 command"
        />
      </label>
      {term && (
        <p className="small muted">
          匹配 {matches.length} 词
          {matches.length > 10 ? "，显示前10词，请缩小搜索范围" : ""}。
        </p>
      )}
      {matches.slice(0, 10).map((w) => (
        <div className="review-row" key={w.id}>
          <WordDisplay word={w.word} ipa={w.ipa} wordId={w.id} />
          <button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setMessage("");
              void learn(w.id)
                .then((opened) => {
                  if (opened) close?.();
                  else
                    setMessage(
                      "未新建学习。请关闭卡片查看页面提示；已有会话时先完成或结束原会话，再选择这个词。",
                    );
                })
                .finally(() => setBusy(false));
            }}
          >
            学习 {w.word}
          </button>
        </div>
      ))}
      {message && (
        <p className="notice small" role="status">
          {message}
        </p>
      )}
      {term && !matches.length && (
        <p className="small">
          词库暂未收录，请换一个词；这里不会自动导入新词。
        </p>
      )}
    </details>
  );
}
