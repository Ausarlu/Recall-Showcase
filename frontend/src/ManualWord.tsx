import React, { useRef, useState } from "react";
import { api } from "./api";
import { PartOfSpeech } from "./PartOfSpeech";

export function ManualWord({
  refresh,
  initialWord = "",
  onAdded,
}: {
  initialWord?: string;
  onAdded?: (word: string) => void;
  refresh: (options: Record<string, any>) => Promise<unknown>;
}) {
  const nextSense = useRef(1);
  const submitLock = useRef(false);
  const [senseIds, setSenseIds] = useState([0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitLock.current) return;
    submitLock.current = true;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const read = (key: string) => String(fields.get(key) ?? "");
    const split = (value: string) =>
      value
        .split(/[;；\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
    setSaving(true);
    setError("");
    setSaved("");
    try {
      const saved = await api("/words/manual", {
        word: read("word"),
        ipa: read("ipa"),
        note: read("note"),
        senses: senseIds.map((id) => ({
          pos: read(`pos-${id}`),
          meaning: read(`meaning-${id}`),
          answers: split(read(`answers-${id}`)),
          example: read(`example-${id}`),
          example_zh: read(`example_zh-${id}`),
        })),
        collocations: split(read("collocations")),
      });
      form.reset();
      setSenseIds([0]);
      setSaved(
        onAdded
          ? "已加入词库，可在上方选词学习。"
          : `已加入 ${read("word")}。可在下方主动选词学习中搜索。`,
      );
      await refresh({ wordId: saved.id });
      onAdded?.(read("word"));
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };
  return (
    <details className="secondary-details action-disclosure">
      <summary>手动新增单词</summary>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset className="form-grid manual-word-fields" disabled={saving}>
          <label className="full-field">
            单词（必填）
            <input
              defaultValue={initialWord}
              name="word"
              required
              maxLength={100}
            />
          </label>
          <label className="full-field">
            美式音标（选填）
            <input name="ipa" maxLength={100} placeholder="例如 /sɔlv/" />
          </label>
          {senseIds.map((id, index) => (
            <fieldset key={id} className="full-field manual-sense">
              <legend>义项 {index + 1}</legend>
              <label>
                词性（选填）
                <PartOfSpeech name={`pos-${id}`} />
              </label>
              <label>
                中文释义（必填）
                <input name={`meaning-${id}`} required maxLength={2000} />
              </label>
              <label>
                可接受中文答案（选填，用分号分隔）
                <input name={`answers-${id}`} />
              </label>
              <details className="manual-optional-fields">
                <summary>例句与译文（选填）</summary>
                <label>
                  英文例句（选填）
                  <textarea name={`example-${id}`} rows={3} maxLength={2000} />
                </label>
                <label>
                  例句译文（选填）
                  <textarea
                    name={`example_zh-${id}`}
                    rows={3}
                    maxLength={2000}
                  />
                </label>
              </details>
              {senseIds.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setSenseIds(senseIds.filter((value) => value !== id))
                  }
                >
                  移除此义项
                </button>
              )}
            </fieldset>
          ))}
          <div className="full-field">
            <button
              type="button"
              disabled={senseIds.length >= 50}
              onClick={() => setSenseIds([...senseIds, nextSense.current++])}
            >
              添加一个义项
            </button>
          </div>
          <details className="full-field manual-optional-fields">
            <summary>搭配与个人备注（选填）</summary>
            <label>
              搭配（选填，用分号分隔）
              <input name="collocations" />
            </label>
            <label>
              个人备注（选填，只在词卡查看）
              <textarea name="note" rows={3} maxLength={5000} />
            </label>
          </details>
        </fieldset>
        <p className="small muted">
          只将明确填写的可接受答案用于自动批改。留空时，未匹配的作答可人工确认。
        </p>
        <button className="primary" disabled={saving}>
          加入词库
        </button>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        {saved && (
          <p className="notice" role="status">
            {saved}
          </p>
        )}
      </form>
    </details>
  );
}
