import React, { useRef, useState } from "react";
import { api } from "./api";
import { PartOfSpeech } from "./PartOfSpeech";

export function ManualWord({
  refresh,
  initialWord = "",
  initialExample = "",
  openByDefault = false,
  onAdded,
}: {
  initialWord?: string;
  initialExample?: string;
  openByDefault?: boolean;
  onAdded?: (word: string) => void;
  refresh: (options: Record<string, any>) => Promise<unknown>;
}) {
  const nextSense = useRef(1);
  const submitLock = useRef(false);
  const [senseIds, setSenseIds] = useState([0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [wordText, setWordText] = useState(initialWord);
  const [ipaText, setIpaText] = useState("");
  const [courseTier, setCourseTier] = useState(() =>
    initialWord.trim().includes(" ") ? "5" : "",
  );
  const [lookingUpIpa, setLookingUpIpa] = useState(false);
  const [ipaHint, setIpaHint] = useState("");
  const lookupIpa = async () => {
    const q = wordText.trim();
    if (!q || lookingUpIpa) return;
    setLookingUpIpa(true);
    setIpaHint("");
    try {
      const res = await api(`/ipa/lookup?word=${encodeURIComponent(q)}`);
      if (res.found && res.ipa) {
        setIpaText(res.ipa);
        setIpaHint("已自动填入欧陆美式音标");
      } else {
        setIpaHint("未查到对应词条美式音标（短语可留空）");
      }
    } catch {
      setIpaHint("查询失败，可手动填写或留空");
    } finally {
      setLookingUpIpa(false);
    }
  };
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
        course_tier: read("course_tier") || undefined,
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
      setWordText("");
      setIpaText("");
      setCourseTier("");
      setIpaHint("");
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
    <details
      className="secondary-details action-disclosure"
      open={openByDefault || undefined}
    >
      <summary>手动新增单词</summary>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset className="form-grid manual-word-fields" disabled={saving}>
          <label className="full-field">
            单词或短语（必填）
            <input
              name="word"
              required
              maxLength={100}
              value={wordText}
              onChange={(e) => {
                const next = e.target.value;
                setWordText(next);
                if (!courseTier && next.trim().includes(" "))
                  setCourseTier("5");
              }}
            />
          </label>
          <label>
            归入课程层级（选填）
            <select
              name="course_tier"
              value={courseTier}
              onChange={(e) => setCourseTier(e.target.value)}
            >
              <option value="">暂不分层</option>
              <option value="1">L1 高频日常基础</option>
              <option value="2">L2 综合中级</option>
              <option value="3">L3 高级与 C1 相关</option>
              <option value="4">L4 商务与实用专题</option>
              <option value="5">P · 短语与表达</option>
            </select>
          </label>
          <label>
            美式音标（选填）
            <div className="row">
              <input
                name="ipa"
                maxLength={100}
                placeholder="例如 /sɔlv/"
                value={ipaText}
                onChange={(e) => setIpaText(e.target.value)}
              />
              <button
                type="button"
                className="study-button"
                disabled={!wordText.trim() || lookingUpIpa}
                onClick={() => void lookupIpa()}
              >
                {lookingUpIpa ? "查询中…" : "自动填美音"}
              </button>
            </div>
            {ipaHint && <small className="muted">{ipaHint}</small>}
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
              <details
                className="manual-optional-fields"
                open={index === 0 && Boolean(initialExample) ? true : undefined}
              >
                <summary>例句与译文（选填）</summary>
                <label>
                  英文例句（选填）
                  <textarea
                    name={`example-${id}`}
                    rows={3}
                    maxLength={2000}
                    defaultValue={index === 0 ? initialExample : ""}
                  />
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
