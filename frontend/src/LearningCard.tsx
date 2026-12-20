import { Lesson } from "./Lesson";
import React, { useRef, useState } from "react";
import { api, display } from "./api";
import { WordDisplay } from "./WordDisplay";
import { AssociationButton } from "./ActiveLearning";
import { StableMark } from "./StableMark";
import { MeaningEditor } from "./MeaningEditor";
type Row = Record<string, any>;

export function IpaEditor({ id, run, refresh, close, Modal }: Row) {
  const [record, setRecord] = useState<Row | null>(null);
  const [value, setValue] = useState("");
  const [preview, setPreview] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const perform = (task: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setError("");
    setLoading(true);
    void task()
      .catch((e) => setError((e as Error).message))
      .finally(() => {
        locked.current = false;
        setLoading(false);
      });
  };
  React.useEffect(() => {
    perform(async () => {
      const r = await api(`/words/${id}/ipa`);
      setRecord(r);
      setValue(r.display || "");
    });
  }, [id]);
  const propose = (ipa: string | null) => {
    setPreview(null);
    perform(async () => {
      setPreview(
        await api(`/words/${id}/ipa`, {
          ipa,
          expected_revision: record!.revision,
          commit: false,
        }),
      );
    });
  };
  return (
    <Modal
      title="编辑个人显示音标"
      close={close}
      className="ipa-editor"
      footer={
        <>
          <button onClick={close}>取消</button>
          {record &&
            (preview ? (
              <button
                className="primary"
                disabled={loading}
                onClick={() => {
                  perform(async () => {
                    const saved = await api(`/words/${id}/ipa`, {
                      ipa: preview.value,
                      expected_revision: record.revision,
                      commit: true,
                    });
                    setRecord(saved);
                    setPreview(null);
                    await refresh();
                    close();
                  });
                }}
              >
                确认保存个人音标
              </button>
            ) : (
              <button
                className="primary"
                disabled={loading}
                onClick={() => propose(value)}
              >
                预览修改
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
        <p>正在读取音标历史…</p>
      ) : (
        <>
          <h3>{record.word}</h3>
          <p>词库原始音标：{record.original || "未提供"}（始终保留）</p>
          <label>
            个人音标
            <input
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setPreview(null);
              }}
              placeholder="例如 /sɔlv/"
            />
          </label>
          <p className="small muted">
            请按可信词典填写。格式检查不能保证发音正确，也不能识别所有贴错词的情况。个人修改不代表原音标错误。
            单引号式重音标记会在预览时统一为 ˈ。
          </p>
          <div className="row wrap">
            <button
              disabled={loading || !record.events.length}
              onClick={() => propose(record.events.at(-1).before)}
            >
              撤销上次修改
            </button>
            <button
              disabled={loading || record.personal === null}
              onClick={() => propose(null)}
            >
              恢复原始音标
            </button>
          </div>
          {preview && (
            <section className="ipa-preview">
              <h3>确认修改的是 {record.word}</h3>
              {preview.converted_stress && (
                <p className="small">
                  已将单引号式重音标记统一为 ˈ，请核对后保存。
                </p>
              )}
              <div className="answer-comparison">
                <div>
                  <small>当前显示</small>
                  <p>{preview.before.display || "无音标"}</p>
                </div>
                <div>
                  <small>修改后显示</small>
                  <p>{preview.after || "无音标"}</p>
                </div>
              </div>
              <p className="small">
                只修改显示偏好，不改变原始音标、判分、掌握度和复习日期。
              </p>
            </section>
          )}
          <details>
            <summary>个人音标修改历史（{record.events.length}条）</summary>
            <p className="small muted">
              恢复旧版本会追加记录，不删除原有轨迹。完整备份包含这些记录；重新导入词库不覆盖个人设置。
            </p>
            {[...record.events].reverse().map((event: Row) => (
              <div className="review-row" key={event.id}>
                <div>
                  <small>{new Date(event.at).toLocaleString()}</small>
                  <p>{event.value ?? "使用词库原始音标"}</p>
                </div>
                <button disabled={loading} onClick={() => propose(event.value)}>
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

function CardIcon({
  name,
}: {
  name: "edit" | "add" | "back" | "next" | "done";
}) {
  const paths = {
    edit: "M4 14.5V18h3.5L18 7.5 14.5 4 4 14.5ZM12.5 6l3.5 3.5",
    add: "M6 12h12m-6-6v12",
    back: "m14 6-6 6 6 6",
    next: "m10 6 6 6-6 6",
    done: "m5 12 4 4L19 6",
  };
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function PersonalNote({ card, setCard }: Row) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saveLock = useRef(false);
  const note = card.personal_note;
  return (
    <section className="card-notes">
      <div className="card-section-heading">
        <h3>个人备注</h3>
        {!editing && (
          <button
            className="card-action"
            onClick={() => {
              setDraft(note?.text || "");
              setError("");
              setEditing(true);
            }}
          >
            编辑备注
          </button>
        )}
      </div>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (saveLock.current) return;
            saveLock.current = true;
            setBusy(true);
            setError("");
            void api(
              `/words/${card.id}/note`,
              {
                text: draft,
                expected_revision: note?.revision ?? null,
              },
              "PUT",
            )
              .then((saved) => {
                setCard((current: Row | null) =>
                  current?.id === card.id
                    ? { ...current, personal_note: saved }
                    : current,
                );
                setEditing(false);
              })
              .catch((e: Error) => setError(e.message))
              .finally(() => {
                saveLock.current = false;
                setBusy(false);
              });
          }}
        >
          <textarea
            aria-label="个人备注"
            autoFocus
            rows={4}
            maxLength={5000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="row wrap">
            <button className="primary" disabled={busy}>
              保存备注
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              取消
            </button>
          </div>
        </form>
      ) : (
        <>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {note?.text || "暂无备注"}
          </p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function CardViewer({
  card,
  continueAssociation,
  wordState,
  ids,
  setCard,
  close,
  onRead,
  run,
  refresh,
  Modal,
}: Row) {
  const [editing, setEditing] = useState(false);
  const [editingMeaning, setEditingMeaning] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [relearnOn, setRelearnOn] = useState("");
  const relearnLock = useRef(false);
  const [relearning, setRelearning] = useState(false);
  const [pendingDisplay, setPendingDisplay] = useState(false);
  const refreshContent = async () => {
    const patch = await refresh({ wordId: card.id, contentOnly: true });
    if (patch) {
      setCard(patch.card);
      setPendingDisplay(false);
    } else setPendingDisplay(true);
  };
  const index = ids.indexOf(card.id);
  const move = (next: number, read = false) => {
    if (moving) return;
    setMoving(true);
    setMoveError("");
    setRelearnOn("");
    void (async () => {
      if (read && onRead) await onRead(card.id);
      if (next >= ids.length) {
        close();
        return;
      }
      setCard(await api(`/words/${ids[next]}/card`));
    })()
      .catch((e) => setMoveError((e as Error).message))
      .finally(() => setMoving(false));
  };
  React.useEffect(() => {
    const arrow = (e: KeyboardEvent) => {
      if (
        !["ArrowLeft", "ArrowRight"].includes(e.key) ||
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        editing ||
        editingMeaning ||
        moving ||
        relearning ||
        relearnOn ||
        pendingDisplay ||
        index < 0
      )
        return;
      const dialog = (e.target as HTMLElement)?.closest?.(
        "dialog.learning-card",
      );
      if (
        !dialog ||
        (e.target as HTMLElement).matches("input,select,textarea,audio") ||
        dialog.querySelector(
          "textarea, [contenteditable=true], details[open], button[aria-busy=true]",
        ) ||
        document.querySelector("dialog[open]:not(.learning-card)")
      )
        return;
      const next = index + (e.key === "ArrowLeft" ? -1 : 1);
      if (next < 0 || next >= ids.length) return;
      e.preventDefault();
      move(next);
    };
    document.addEventListener("keydown", arrow);
    return () => document.removeEventListener("keydown", arrow);
  });
  return (
    <Modal
      title={
        <>
          <WordDisplay word={card.word} ipa={card.ipa} wordId={card.id} />
          {card.pos && <small className="card-pos">{card.pos}</small>}
        </>
      }
      close={close}
      className="learning-card"
    >
      <div className="card-content" key={card.id}>
        {moveError && (
          <p className="alert" role="alert">
            {moveError}
          </p>
        )}
        <div className="card-tools row wrap">
          <button className="card-action" onClick={() => setEditing(true)}>
            <CardIcon name="edit" />
            编辑音标
          </button>
          <button
            className="card-action card-relearn"
            disabled={relearning}
            onClick={() => {
              if (relearnLock.current) return;
              if (
                !window.confirm(
                  "把这个词重置为未测试，从明天起优先学习？过往答题记录会保留。",
                )
              )
                return;
              relearnLock.current = true;
              setRelearning(true);
              setMoveError("");
              void (async () => {
                const result = await api(`/words/${card.id}/relearn`, {});
                setRelearnOn(result.due);
                await refresh({ wordId: card.id });
              })()
                .catch((e: Error) => setMoveError(e.message))
                .finally(() => {
                  relearnLock.current = false;
                  setRelearning(false);
                });
            }}
          >
            重新学习
          </button>
          {relearnOn && <p role="status">已安排从 {relearnOn} 起优先学习。</p>}
          {continueAssociation ? (
            <button onClick={continueAssociation}>继续联想</button>
          ) : (
            <AssociationButton />
          )}
          {wordState && <StableMark word={wordState} refresh={refresh} />}
          {wordState?.A?.level === 4 && (
            <p className="small muted">
              A 稳定掌握 · 下次复习 {wordState.A.due || "未安排"}
            </p>
          )}
        </div>
        <div className="card-reading">
          <section className="card-meaning">
            <div className="card-section-heading">
              <h3>中文释义</h3>
              <button
                className="card-action"
                onClick={() => setEditingMeaning(true)}
              >
                <CardIcon name="add" />
                补充释义
              </button>
            </div>
            {card.manual_senses?.length ? (
              card.manual_senses.map((sense: Row, i: number) => (
                <div className="card-manual-sense" key={i}>
                  <p className="card-definition">
                    {sense.pos && (
                      <span className="card-note-pos">{sense.pos}</span>
                    )}
                    {sense.meaning}
                  </p>
                  {sense.example && (
                    <p className="card-example" lang="en">
                      {sense.example}
                    </p>
                  )}
                  {sense.example_zh && (
                    <p className="card-translation">{sense.example_zh}</p>
                  )}
                </div>
              ))
            ) : (
              <p className="card-definition">
                {card.original_meaning || card.meaning}
              </p>
            )}
            {!!card.personal_meanings?.length && (
              <div className="card-notes">
                <h4>个人补充</h4>
                {card.personal_meanings.map((entry: Row, i: number) => (
                  <p key={i}>
                    {entry.pos && (
                      <span className="card-note-pos">{entry.pos}</span>
                    )}
                    {entry.meaning}
                    {!entry.enabled && <small>仅作笔记</small>}
                  </p>
                ))}
              </div>
            )}
          </section>
          {((!card.manual_senses?.length &&
            (card.example || card.example_zh)) ||
            !!card.collocations?.length) && (
            <section className="card-usage">
              {!card.manual_senses?.length &&
                (card.example || card.example_zh) && (
                  <>
                    <h3>例句</h3>
                    <p
                      className="card-example"
                      lang={card.example ? "en" : undefined}
                    >
                      {card.example || "暂无例句"}
                    </p>
                    {card.example_zh && (
                      <p className="card-translation">{card.example_zh}</p>
                    )}
                  </>
                )}
              {!!card.collocations?.length && (
                <>
                  <h3 className="card-collocation-heading">常见搭配</h3>
                  <ul className="card-collocations">
                    {card.collocations.map((value: string, i: number) => (
                      <li key={i}>{value}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
        </div>
        {card.lesson_depth > 0 && (
          <Lesson
            key={card.id}
            id={card.id}
            depth={card.lesson_depth}
            example={card.manual_senses?.length ? undefined : card.example}
            translation={card.example_zh}
          />
        )}
        <PersonalNote key={card.id} card={card} setCard={setCard} />
        <details className="secondary-details card-source">
          <summary>来源与其他信息</summary>
          <h3>可接受答案</h3>
          <p>{card.answers?.join("；") || "待人工确认"}</p>
          <h3>易混淆</h3>
          <p>
            {card.confusables?.join("；") ||
              card.confusables_status ||
              "非核心内容待补充"}
          </p>
          <h3>来源</h3>
          <p>{card.source || "未提供"}</p>
          <p className="small muted">
            {card.content_review_status === "reference_checked_model_reviewed"
              ? "审核方式：资料核验＋模型复核，非人工专家逐词审校。"
              : "审核方式以实际导入记录为准。"}
          </p>
          <details>
            <summary>完整授权与原始出处</summary>
            <p>{display(card.license)}</p>
            <pre>{display(card.content_provenance)}</pre>
            <pre>{display(card.audio_attribution)}</pre>
          </details>
          {card.audio_id ? (
            <audio
              controls
              muted={new URLSearchParams(location.search).get("silent") === "1"}
              src={`/api/audio/${card.audio_id}`}
              preload="none"
            />
          ) : (
            <p className="small muted">
              A学习无需内置音频，可使用外部词典听发音；B模式暂缓。
            </p>
          )}
        </details>
      </div>
      <div className="card-navigation">
        <button
          className="card-action card-prev"
          disabled={moving || index <= 0}
          onClick={() => move(index - 1)}
        >
          <CardIcon name="back" />
          上一张
        </button>
        <div className="card-progress">
          <span aria-live="polite">
            第 {index + 1} 张 / 共 {ids.length} 张{" "}
            {ids.length > 1 && <small> · ← → 浏览</small>}
          </span>
          <progress
            aria-label="学习卡片进度"
            value={index + 1}
            max={ids.length}
          />
        </div>
        <button
          className="primary card-next"
          disabled={moving}
          onClick={() => move(index + 1, true)}
        >
          {index === ids.length - 1 ? "看完并返回" : "看完，下一张"}
          <CardIcon name={index === ids.length - 1 ? "done" : "next"} />
        </button>
      </div>
      {pendingDisplay && (
        <p role="status">
          已保存，显示待刷新。
          <button onClick={() => void refreshContent()}>更新当前词卡</button>
        </p>
      )}
      {editing && (
        <IpaEditor
          id={card.id}
          run={run}
          refresh={refreshContent}
          close={() => setEditing(false)}
          Modal={Modal}
        />
      )}
      {editingMeaning && (
        <MeaningEditor
          id={card.id}
          refresh={refreshContent}
          close={() => setEditingMeaning(false)}
          Modal={Modal}
        />
      )}
    </Modal>
  );
}
