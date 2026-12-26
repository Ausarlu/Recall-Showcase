import React, { useState } from "react";
import { api } from "./api";
import { PronounceButton } from "./Pronounce";
import { CardViewer } from "./LearningCard";
import { ManualWord } from "./ManualWord";

type Row = Record<string, any>;

export function Reading({
  words,
  run,
  refresh,
  Modal,
}: {
  words: Row[];
  run: (fn: () => Promise<void>) => Promise<void>;
  refresh: (opts?: Row) => Promise<void>;
  Modal: React.ComponentType<any>;
}) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Row | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [copiedMsg, setCopiedMsg] = useState("");
  const [card, setCard] = useState<Row | null>(null);
  const [capture, setCapture] = useState<{
    word: string;
    sentence: string;
  } | null>(null);
  const [showUnknown, setShowUnknown] = useState(true);
  const [showLearning, setShowLearning] = useState(true);

  async function analyze(sourceText?: string) {
    const raw = (sourceText ?? text).trim();
    if (!raw) return;
    setAnalyzing(true);
    setError("");
    try {
      const data = await api("/reading/analyze", { text: raw });
      setResult(data);
    } catch (e) {
      setError((e as Error).message || "文本分析失败");
    } finally {
      setAnalyzing(false);
    }
  }

  async function copyForGemini(sentence: string) {
    const prompt = `请用简明中文拆解下面这句英文的核心语法结构、地道表达和语域（正式/口语），如果有易错点或 CAE C1 级别值得积累的搭配也请顺便指出：\n\n"${sentence}"`;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedMsg("已复制句子拆解 Prompt，直接粘贴去问 Gemini 即可。");
      setTimeout(() => setCopiedMsg(""), 3000);
    } catch {
      setCopiedMsg("浏览器阻止了自动复制，请手动复制该句。");
    }
  }

  function captureSelection() {
    const sel = window.getSelection()?.toString().trim() || "";
    if (!sel) return;
    const cleaned = sel
      .replace(/\s+/g, " ")
      .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
    if (!cleaned || cleaned.length > 80) return;
    // Try to locate the sentence containing this selection
    const sent =
      result?.sentences?.find((s: Row) =>
        s.text.toLowerCase().includes(cleaned.toLowerCase()),
      )?.text || "";
    setCapture({ word: cleaned, sentence: sent });
  }

  return (
    <section className="reading-page">
      <div className="title-row">
        <div>
          <h1>阅读捕词 · 真实语料对照</h1>
          <p className="muted">
            粘贴 X 帖子、新闻、外贸邮件或 SRT/VTT 字幕，秒级对照你的 10,425
            词掌握度；不懂的语法点「问 AI」一键复制去问在线 Gemini。
          </p>
        </div>
      </div>

      <section className="panel">
        <label>
          粘贴英文材料或视频字幕（自动清洗 SRT/VTT 时间轴）
          <textarea
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如粘贴一条英文 X 帖子、外贸客户邮件或 YouTube 字幕…"
          />
        </label>
        <div className="row wrap">
          <button
            className="primary"
            disabled={analyzing || !text.trim()}
            onClick={() => void analyze()}
          >
            {analyzing ? "分析中…" : "分析并对照词库"}
          </button>
          <button
            disabled={!text && !result}
            onClick={() => {
              setText("");
              setResult(null);
              setError("");
            }}
          >
            清空
          </button>
          {result && (
            <button
              type="button"
              className="study-button"
              onClick={captureSelection}
              title="在下方阅读区用鼠标选中任意短语或生词后点击"
            >
              + 收录鼠标选中的词/短语
            </button>
          )}
        </div>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        {copiedMsg && (
          <p className="notice small" role="status">
            {copiedMsg}
          </p>
        )}
      </section>

      {result && (
        <>
          <section className="panel">
            <div className="review-controls-bar">
              <div className="row wrap">
                <span className="tag">共 {result.stats.sentences} 句</span>
                <span className="tag reading-tag-phrase">
                  P 轨短语 {result.stats.phrase_count}
                </span>
                <span className="tag reading-tag-learning">
                  库内未稳定 {result.stats.learning_count}
                </span>
                <span className="tag reading-tag-unknown">
                  库外生词 {result.stats.unknown_count}
                </span>
              </div>
              <div className="row wrap">
                <button
                  type="button"
                  className={`pill-toggle${showLearning ? " is-on" : ""}`}
                  onClick={() => setShowLearning((v) => !v)}
                >
                  标出未稳定词
                </button>
                <button
                  type="button"
                  className={`pill-toggle${showUnknown ? " is-on" : ""}`}
                  onClick={() => setShowUnknown((v) => !v)}
                >
                  标出库外生词
                </button>
              </div>
            </div>
            <p className="small muted" style={{ marginTop: 8 }}>
              点击紫色/红色词看原词卡；点击黄色生词直接收录并自动带入当前原句；已稳定掌握的词保持纯白无干扰。
            </p>

            <div className="reading-sentences">
              {result.sentences.map((sent: Row, sIdx: number) => (
                <article className="reading-sentence-card" key={sIdx}>
                  <p className="reading-sentence-text" lang="en">
                    {sent.tokens.map((tok: Row, tIdx: number) => {
                      if (tok.kind === "phrase") {
                        return (
                          <button
                            key={tIdx}
                            type="button"
                            className="reading-tok tok-phrase"
                            title={`P 轨短语 · ${tok.lemma}：${tok.meaning}`}
                            onClick={() => {
                              if (tok.can_card) {
                                void run(async () =>
                                  setCard(
                                    await api(`/words/${tok.word_id}/card`),
                                  ),
                                );
                              } else {
                                setCopiedMsg(
                                  `${tok.lemma}：${tok.meaning}（尚未正式解锁词卡）`,
                                );
                              }
                            }}
                          >
                            {tok.text}
                          </button>
                        );
                      }
                      if (tok.kind === "learning" && showLearning) {
                        return (
                          <button
                            key={tIdx}
                            type="button"
                            className="reading-tok tok-learning"
                            title={`${tok.lemma} ${tok.ipa || ""}：${tok.meaning}`}
                            onClick={() => {
                              if (tok.can_card) {
                                void run(async () =>
                                  setCard(
                                    await api(`/words/${tok.word_id}/card`),
                                  ),
                                );
                              } else {
                                setCopiedMsg(
                                  `${tok.lemma} ${tok.ipa || ""}：${tok.meaning}（尚未解锁词卡）`,
                                );
                              }
                            }}
                          >
                            {tok.text}
                          </button>
                        );
                      }
                      if (tok.kind === "unknown" && showUnknown) {
                        return (
                          <button
                            key={tIdx}
                            type="button"
                            className="reading-tok tok-unknown"
                            title={`库外生词 · 点击收录 "${tok.text}" 并带入本句`}
                            onClick={() =>
                              setCapture({
                                word: tok.text,
                                sentence: sent.text,
                              })
                            }
                          >
                            {tok.text}
                          </button>
                        );
                      }
                      return (
                        <React.Fragment key={tIdx}>{tok.text}</React.Fragment>
                      );
                    })}
                  </p>
                  <div className="reading-sentence-actions">
                    <PronounceButton text={sent.text} kind="sentence" />
                    <button
                      type="button"
                      className="pronounce-btn"
                      onClick={() => void copyForGemini(sent.text)}
                      title="复制本句与语法拆解提示词，粘去在线 Gemini 提问"
                    >
                      📋 问 AI
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {(result.unknown_words.length > 0 ||
            result.phrases.length > 0 ||
            result.learning_words.length > 0) && (
            <section className="panel">
              <h3>本篇词汇速览</h3>
              {result.unknown_words.length > 0 && (
                <details open>
                  <summary>
                    库外生词（{result.unknown_words.length} 个 · 点词一键入库）
                  </summary>
                  <div className="row wrap" style={{ marginTop: 8 }}>
                    {result.unknown_words.map((item: Row) => (
                      <button
                        key={item.lemma}
                        type="button"
                        className="pill-toggle"
                        onClick={() =>
                          setCapture({
                            word: item.word,
                            sentence: item.sentence,
                          })
                        }
                      >
                        + {item.word}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              {result.phrases.length > 0 && (
                <details style={{ marginTop: 10 }}>
                  <summary>
                    命中的 P 轨短语（{result.phrases.length} 条）
                  </summary>
                  <ul className="small">
                    {result.phrases.map((p: Row) => (
                      <li key={p.word_id}>
                        <strong>{p.word}</strong> — {p.meaning}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {result.learning_words.length > 0 && (
                <details style={{ marginTop: 10 }}>
                  <summary>
                    库内未稳定词（{result.learning_words.length} 个）
                  </summary>
                  <ul className="small">
                    {result.learning_words.map((w: Row) => (
                      <li key={w.word_id}>
                        <strong>{w.word}</strong>{" "}
                        <span className="muted">{w.ipa}</span> — {w.meaning}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}
        </>
      )}

      {capture && (
        <Modal
          title={`收录到词库：${capture.word}`}
          close={() => setCapture(null)}
        >
          <p className="small muted">
            已自动带入原句作为英文例句；可点「自动填美音」并选择归入 L1–L4 或 P
            · 短语与表达。
          </p>
          <ManualWord
            key={`${capture.word}:${capture.sentence}`}
            initialWord={capture.word}
            initialExample={capture.sentence}
            openByDefault
            refresh={refresh}
            onAdded={() => {
              setCapture(null);
              void analyze();
            }}
          />
        </Modal>
      )}

      {card && (
        <CardViewer
          card={card}
          wordState={words.find((w: Row) => w.id === card.id)}
          ids={
            result?.learning_words
              ?.filter((w: Row) => w.can_card)
              .map((w: Row) => w.word_id) || [card.id]
          }
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
        />
      )}
    </section>
  );
}
