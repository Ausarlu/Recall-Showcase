import { useState } from "react";
import { WordDisplay, useWordIpa } from "./WordDisplay";
import { readReviewIpa, saveReviewIpa } from "./reviewIpaPreference";

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function useReviewIpa() {
  const [visible, setVisible] = useState(() => readReviewIpa(storage()));
  const [saved, setSaved] = useState(true);
  const [revision, setRevision] = useState(0);
  const setVisibility = (next: boolean) => {
    setRevision((value) => value + 1);
    setVisible(next);
    setSaved(saveReviewIpa(storage(), next));
  };
  const toggle = () => setVisibility(!visible);
  return { visible, saved, toggle, setVisibility, revision };
}

export function ReviewIpaControl({
  visible,
  saved,
  toggle,
  setVisibility,
  settlement = false,
}: {
  visible: boolean;
  saved: boolean;
  toggle: () => void;
  setVisibility: (next: boolean) => void;
  settlement?: boolean;
}) {
  if (!settlement) {
    return (
      <div className="review-ipa-compact">
        <button
          type="button"
          className={`pill-toggle review-ipa-toggle${visible ? " is-on" : ""}`}
          onClick={toggle}
          aria-pressed={visible}
          title="记住这个浏览器的复习音标偏好；主动学习不受影响"
        >
          音标：{visible ? "显示" : "隐藏"}
        </button>
        {!saved && (
          <span className="small warning" role="status">
            偏好未保存
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="review-ipa-settings">
      <div className="review-ipa-toolbar">
        <span className="small muted">
          复习音标 · {visible ? "整组显示" : "整组隐藏"}
        </span>
        <button
          type="button"
          className="study-button review-ipa-toggle"
          onClick={() => setVisibility(true)}
        >
          全组显示音标
        </button>
        <button
          type="button"
          className="study-button review-ipa-toggle"
          onClick={() => setVisibility(false)}
        >
          全组隐藏音标
        </button>
      </div>
      <details className="ipa-help">
        <summary>偏好说明</summary>记住这个浏览器的复习偏好；主动学习不受影响。
      </details>
      {!saved && (
        <p className="small warning" role="status">
          浏览器暂时无法保存偏好，本页仍可使用。
        </p>
      )}
    </div>
  );
}

// Only mounted by explicit review entry points. Active learning stays unchanged.
// The caller keys this by session/question/status/preference: a temporary reveal
// cannot survive the next question, pause/resume, a new group, or reload.
export function ReviewIpaWord({
  word,
  ipa,
  wordId,
  visible,
  headingClassName,
}: {
  word: string;
  ipa?: string | null;
  wordId?: string;
  visible: boolean;
  headingClassName?: string;
}) {
  const [peek, setPeek] = useState(false);
  const pronunciation = useWordIpa(ipa, wordId);
  return (
    <div className="review-ipa-word">
      <h2 className={headingClassName}>
        <WordDisplay
          word={word}
          ipa={ipa}
          wordId={wordId}
          showIpa={visible || peek}
        />
      </h2>
      {!visible && pronunciation && (
        <div className="review-ipa-peek">
          <button
            type="button"
            className="study-button"
            onClick={() => setPeek(!peek)}
          >
            {peek ? "收起本词音标" : "查看本词音标"}
          </button>
          {peek && <span className="small muted">仅本题显示</span>}
        </div>
      )}
    </div>
  );
}

export function ReviewIpaInline({
  word,
  ipa,
  wordId,
  visible,
}: {
  word: string;
  ipa?: string | null;
  wordId?: string;
  visible: boolean;
}) {
  const [override, setOverride] = useState<boolean | null>(null);
  const shown = override ?? visible;
  const pronunciation = useWordIpa(ipa, wordId);
  return (
    <span className="review-ipa-inline">
      <WordDisplay word={word} ipa={ipa} wordId={wordId} showIpa={shown} />
      {pronunciation && (
        <button
          type="button"
          className="study-button"
          onClick={() => setOverride(!shown)}
        >
          {shown ? "收起本词音标" : "查看本词音标"}
        </button>
      )}
    </span>
  );
}
