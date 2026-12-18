import React, { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { PartOfSpeech } from "./PartOfSpeech";

type Row = Record<string, any>;
const drafts = (entries: Row[]) =>
  entries.map((e) => ({ ...e, answerText: e.answers.join("；") }));

export function MeaningEditor({ id, refresh, close, Modal }: Row) {
  const [record, setRecord] = useState<Row | null>(null);
  const [entries, setEntries] = useState<Row[]>([]);
  const [preview, setPreview] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const perform = (task: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    void task()
      .catch((e) => setError((e as Error).message))
      .finally(() => {
        locked.current = false;
        setBusy(false);
      });
  };
  useEffect(() => {
    perform(async () => {
      const r = await api(`/words/${id}/meanings`);
      setRecord(r);
      setEntries(drafts(r.entries));
    });
  }, [id]);
  const propose = (value: Row[]) => {
    setPreview(null);
    perform(async () =>
      setPreview(
        await api(`/words/${id}/meanings`, {
          entries: value,
          expected_revision: record!.revision,
          commit: false,
        }),
      ),
    );
  };
  const change = (index: number, patch: Row) => {
    setEntries(entries.map((e, i) => (i === index ? { ...e, ...patch } : e)));
    setPreview(null);
  };
  return (
    <Modal
      title="补充个人中文释义"
      close={close}
      className="meaning-editor"
      footer={
        <>
          <button onClick={close}>取消</button>
          {record &&
            (preview ? (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  perform(async () => {
                    await api(`/words/${id}/meanings`, {
                      entries: preview.entries,
                      expected_revision: record.revision,
                      commit: true,
                    });
                    await refresh();
                    close();
                  })
                }
              >
                确认保存个人释义
              </button>
            ) : (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  propose(
                    entries.map((e) => ({
                      pos: e.pos,
                      meaning: e.meaning,
                      enabled: e.enabled,
                      answers: (e.answerText.trim() || e.meaning)
                        .split(/[，,；;、\n]+/)
                        .map((s: string) => s.trim())
                        .filter(Boolean),
                    })),
                  )
                }
              >
                预览释义修改
              </button>
            ))}
        </>
      }
    >
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!record ? (
        <p>正在读取个人释义…</p>
      ) : (
        <>
          <h3>{record.word}</h3>
          <p>
            词库原释义：{record.original_pos} {record.original}（保留）
          </p>
          <p className="small muted">
            补充任一常用意思即可，词性可不填。默认按整词测试，不限定词性。请按可信词典填写；不同词性的发音可能不同，顶部音标不会随补充义项自动切换，请按词典核对。
          </p>
          {entries.map((entry, index) => (
            <fieldset className="meaning-entry" key={index} disabled={busy}>
              <legend>个人义项 {index + 1}</legend>
              <label className="meaning-entry-pos">
                词性（可选）
                <PartOfSpeech
                  value={entry.pos}
                  onChange={(e) => change(index, { pos: e.target.value })}
                />
              </label>
              <label>
                中文释义
                <input
                  value={entry.meaning}
                  onChange={(e) => change(index, { meaning: e.target.value })}
                  placeholder="例如 适中的；温和的"
                />
              </label>
              <label>
                可接受表达（用分号分开，留空则使用上面的释义）
                <textarea
                  rows={3}
                  value={entry.answerText}
                  onChange={(e) =>
                    change(index, { answerText: e.target.value })
                  }
                  placeholder="例如 适中的；温和的；适中；温和"
                />
              </label>
              <div className="meaning-entry-actions">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={entry.enabled}
                    onChange={(e) =>
                      change(index, { enabled: e.target.checked })
                    }
                  />
                  参与之后新题的自动批改
                </label>
                <button
                  onClick={() => {
                    setEntries(entries.filter((_, i) => i !== index));
                    setPreview(null);
                  }}
                >
                  移除此义项
                </button>
              </div>
            </fieldset>
          ))}
          <div className="row wrap">
            <button
              disabled={busy || entries.length >= 50}
              onClick={() => {
                setEntries([
                  ...entries,
                  { pos: "", meaning: "", answerText: "", enabled: true },
                ]);
                setPreview(null);
              }}
            >
              添加一个义项
            </button>

            <button
              disabled={busy || !record.events.length}
              onClick={() => {
                const value = record.events.at(-1).before;
                setEntries(drafts(value));
                propose(value);
              }}
            >
              撤销上次释义修改
            </button>
            <button
              disabled={busy || !record.entries.length}
              onClick={() => {
                setEntries([]);
                propose([]);
              }}
            >
              恢复仅词库释义
            </button>
          </div>
          {preview && (
            <section className="ipa-preview">
              <h3>确认 {record.word} 的个人补充</h3>
              {preview.entries.length ? (
                preview.entries.map((e: Row, i: number) => (
                  <p key={i}>
                    {e.pos} {e.meaning} ·{" "}
                    {e.enabled
                      ? `参与批改：${e.answers.join("；")}`
                      : "仅作笔记，不参与批改"}
                  </p>
                ))
              ) : (
                <p>移除所有个人补充，恢复仅词库释义。</p>
              )}
              <p>之后新题全部可接受表达：{preview.accepted.join("；")}</p>
              <p className="small muted">
                不改已有会话、历史评分、掌握度或日期。完整ZIP保存补充和修改历史。
              </p>
            </section>
          )}
          <details className="secondary-details">
            <summary>个人释义修改历史（{record.events.length}条）</summary>
            {[...record.events].reverse().map((e: Row) => (
              <div className="review-row" key={e.id}>
                <div>
                  <small>{new Date(e.at).toLocaleString()}</small>
                  <p>
                    {e.value
                      .map((v: Row) => `${v.pos} ${v.meaning}`)
                      .join("；") || "仅词库释义"}
                  </p>
                </div>
                <button
                  disabled={busy}
                  onClick={() => {
                    setEntries(drafts(e.value));
                    propose(e.value);
                  }}
                >
                  预览恢复此版本
                </button>
              </div>
            ))}
          </details>
        </>
      )}
    </Modal>
  );
}
