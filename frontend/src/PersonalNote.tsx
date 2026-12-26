import React, { lazy, Suspense, useRef, useState } from "react";
import { api } from "./api";
import "./personalNote.css";
type Row = Record<string, any>;
const Markdown = lazy(() => import("./NoteMarkdown"));
class SafeText extends React.Component<{ text: string }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    const { text } = this.props;
    if (this.state.failed) return text;
    return (
      <Suspense fallback={text}>
        <Markdown text={text} />
      </Suspense>
    );
  }
}
export function PersonalNote({ card, setCard, Modal }: Row) {
  const note = card.personal_note;
  const text: string = note?.text || "";
  const [mode, setMode] = useState<"read" | "edit" | "preview" | null>(null);
  const [expanded, expand] = useState(false);
  const [raw, setRaw] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const revision = useRef<string | null>(null);
  const lock = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const long = text.length > 140 || text.split("\n").length > 4;
  function edit() {
    revision.current = note?.revision ?? null;
    setDraft(text);
    setError("");
    setDiscard(false);
    setMode("edit");
  }
  React.useEffect(() => {
    if (mode === "edit") editor.current?.focus();
  }, [mode]);
  function close() {
    if (lock.current) return;
    if (mode !== "read" && draft !== text) {
      setDiscard(true);
      return;
    }
    setMode(null);
  }
  async function save() {
    if (lock.current || draft.length > 5000) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await api(
        "/words/" + card.id + "/note",
        { text: draft, expected_revision: revision.current },
        "PUT",
      );
      setCard((current: Row | null) =>
        current?.id === card.id
          ? { ...current, personal_note: saved }
          : current,
      );
      expand(false);
      setMode(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const reading = mode === "read";
  const content = reading ? text : draft;
  return (
    <section className="word-journal">
      <div className="card-section-heading">
        <h3>个人备注</h3>
        <div className="row wrap">
          {text && (
            <button
              className="card-action"
              onClick={() => {
                setRaw(false);
                setMode("read");
              }}
            >
              全文阅读
            </button>
          )}
          <button className="card-action" onClick={edit}>
            编辑备注
          </button>
        </div>
      </div>
      {text ? (
        <>
          {long && !expanded ? (
            <div className="journal-excerpt">
              {text.replace(/[*`#]/g, "").replace(/\s+/g, " ").slice(0, 96)}…
            </div>
          ) : (
            <article className="journal-copy">
              <SafeText text={text} />
            </article>
          )}
          {long && (
            <button
              className="journal-toggle"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              {expanded ? "收起备注" : "展开备注"}
            </button>
          )}
        </>
      ) : (
        <p className="muted">暂无备注</p>
      )}
      {mode && (
        <Modal
          className="journal-window"
          title={
            <>
              {card.word} ·{" "}
              {reading
                ? "个人备注"
                : mode === "preview"
                  ? "预览备注"
                  : "编辑备注"}
            </>
          }
          close={close}
          footer={
            <>
              {reading ? (
                <>
                  <button onClick={() => setRaw(!raw)}>
                    {raw ? "排版阅读" : "查看原文"}
                  </button>
                  <button className="primary" onClick={edit}>
                    编辑备注
                  </button>
                </>
              ) : discard ? (
                <>
                  <span role="status">放弃未保存的修改？</span>
                  <button
                    onClick={() => {
                      setDiscard(false);
                      setMode(null);
                    }}
                  >
                    放弃修改
                  </button>
                  <button className="primary" onClick={() => setDiscard(false)}>
                    继续编辑
                  </button>
                </>
              ) : (
                <>
                  <small className="journal-count">{draft.length} / 5000</small>
                  <button disabled={busy} onClick={close}>
                    取消
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      setMode(mode === "edit" ? "preview" : "edit")
                    }
                  >
                    {mode === "edit" ? "预览" : "返回编辑"}
                  </button>
                  <button
                    disabled={busy || draft.length > 5000}
                    className="primary"
                    onClick={save}
                  >
                    {busy ? "保存中…" : "保存备注"}
                  </button>
                </>
              )}
            </>
          }
        >
          {mode === "edit" ? (
            <>
              <p className="journal-hint">
                可直接粘贴 Markdown，支持标题、加粗和列表。
              </p>
              <textarea
                ref={editor}
                aria-label="个人备注"
                rows={13}
                value={draft}
                disabled={busy || discard}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="写下记忆线索、常用搭配或例句…"
              />
            </>
          ) : (
            <article key={mode} className="journal-copy">
              {reading && raw ? content : <SafeText text={content} />}
            </article>
          )}
          {draft.length > 5000 && !reading && (
            <p role="alert">
              超过上限 {draft.length - 5000} 个字符，请精简后保存。内容未截断。
            </p>
          )}
          {error && !reading && <p role="alert">{error}</p>}
        </Modal>
      )}
    </section>
  );
}
