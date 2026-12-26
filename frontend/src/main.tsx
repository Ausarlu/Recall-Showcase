import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useId,
} from "react";
import { createRoot } from "react-dom/client";
import { api, upload, display, results, kinds } from "./api";
import "./style.css";
import { backupReminder } from "./backupReminder";
import { useLearnedDays } from "./LearnedDays";
import { ManualWord } from "./ManualWord";
import {
  ReviewIpaControl,
  ReviewIpaWord,
  ReviewIpaInline,
  useReviewIpa,
} from "./ReviewIpa";
import { WordDisplay, PersonalIpaContext } from "./WordDisplay";
import { filterWords, masteryOptions, type MasteryFilter } from "./wordFilters";

import { paginate } from "./pagination";
import { filterStudyResults, type StudyResultFilter } from "./studyResults";
import { Dashboard } from "./Dashboard";
import { mergeSession, mergeWords } from "./localState";
import { QuickReview, beginQuickReview } from "./QuickReview";
import { StableCheck } from "./StableCheck";
import { StableMark } from "./StableMark";
import { Association } from "./Association";
import { AssociationButton, AssociationContext } from "./ActiveLearning";
import { CardViewer } from "./LearningCard";
import { Dictation } from "./Dictation";
import { Listening } from "./Listening";
import { Reading } from "./Reading";
import {
  AudioMaskWord,
  AutoSpeakControl,
  HideSpellingControl,
  PronounceButton,
  useAutoSpeak,
  useAutoSpeakEffect,
  useHideSpelling,
  useReplayShortcut,
} from "./Pronounce";
import { groupHistory, formatHistoryTime } from "./historyGroups";
import { reviewAttention } from "./reviewAttention";
import {
  ActiveLearning,
  ActiveLearningContext,
  LearnWordButton,
} from "./ActiveLearning";

type Row = Record<string, any>;
// Current approved delivery scope. Historical B data and backend remain intact.
const B_DEFERRED = true;
const IPA_PREVIEW = import.meta.env.VITE_IPA_PREVIEW === "1";
const ACTIVE_DIMENSIONS = B_DEFERRED ? ["A"] : ["A", "B"];
// Explicit development test mode; no system audio settings are changed.
const SILENT_TEST =
  new URLSearchParams(window.location.search).get("silent") === "1";
const confs = [
  ["certain", "确定"],
  ["vague", "模糊"],
  ["guess", "猜测"],
];
const levels = ["未测", "未掌握", "不稳定", "基本掌握", "稳定掌握"];
const sections = [
  ["home", "学习首页", "01"],
  ["listening", "听力精练", "02"],
  ["reading", "阅读捕词", "03"],
  ["library", "我的词库", "04"],
  ["history", "学习历史", "05"],
  ["import", "词库导入", "06"],
  ["dashboard", "数据看板", "07"],
  ["backup", "备份与设置", "08"],
];

function App() {
  const learnedDays = useLearnedDays();
  const [libraryView, setLibraryView] = useState<Row>({
    search: "",
    onlyDue: false,
    mastery: "all",
    pageNumber: 1,
    pageSize: 50,
    course: "all",
    primaryOnly: false,
  });
  const openDashboardWords = (course: string, level: number) => {
    setLibraryView((old: Row) => ({
      ...old,
      course,
      mastery: level === 0 ? "untested" : String(level),
      primaryOnly: true,
      search: "",
      onlyDue: false,
      pageNumber: 1,
    }));
    setPage("library");
  };
  const draftFlush = useRef<() => Promise<void>>(async () => {});
  const [page, setPage] = useState("home"),
    [boot, setBoot] = useState<Row>({ words: [], sessions: [], settings: {} });
  const [bootReady, setBootReady] = useState(false);
  const [dictationOpen, setDictationOpen] = useState(false);
  const [session, setSession] = useState<Row | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [loading, setLoading] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<Row | null>(null);
  const refresh = async (options: boolean | Row = false): Promise<any> => {
    if (typeof options === "object") {
      if (options.sessionId) {
        try {
          return await refresh({
            sessionUpdate: await api(`/sessions/${options.sessionId}`),
          });
        } catch (problem) {
          setPendingUpdate(options);
          setNotice(
            "已保存，显示待刷新。请重试更新显示，无需再次提交。" +
              (problem as Error).message,
          );
          return null;
        }
      }
      if (options.sessionUpdate || options.quickSession) {
        const next = options.sessionUpdate || options.quickSession;
        setSession(next);
        setBoot((old: Row) => mergeSession(old, next));
        if (next.projection_pending) {
          setPendingUpdate({ sessionId: next.id });
          setNotice("已保存，显示待刷新。请重试更新词条状态，无需再次提交。");
        } else {
          setPendingUpdate(null);
          setNotice((old) => (old.startsWith("已保存，显示待刷新") ? "" : old));
        }
        return next;
      }
      if (options.settings) {
        setBoot((old: Row) => ({ ...old, settings: options.settings }));
        return options.settings;
      }
      const { wordId, contentOnly = false, includeHistory = false } = options;
      try {
        const patch = await api(
          `/local-update/${wordId}?content_only=${contentOnly}&include_history=${includeHistory}`,
        );
        setBoot((old: Row) => ({
          ...old,
          words: mergeWords(old.words, patch.words, contentOnly),
          sessions: old.sessions.map(
            (row: Row) =>
              patch.sessions.find((updated: Row) => updated.id === row.id) ||
              row,
          ),
          active: old.active
            ? (() => {
                const next =
                  patch.sessions.find((row: Row) => row.id === old.active.id) ||
                  old.active;
                return next.status === "ended" ? null : next;
              })()
            : null,
        }));
        setSession((old: Row | null) =>
          old
            ? patch.sessions.find((row: Row) => row.id === old.id) || old
            : old,
        );
        setPendingUpdate(null);
        setNotice((old) => (old.startsWith("已保存，显示待刷新") ? "" : old));
        return patch;
      } catch (problem) {
        setPendingUpdate(options);
        setNotice(
          "已保存，显示待刷新。请重试更新显示，无需再次保存。" +
            (problem as Error).message,
        );
        return null;
      }
    }
    const syncSession = options;

    const b = await api("/bootstrap?compact=true&home=true");
    setBoot(b);
    setBootReady(true);
    if (syncSession) setSession(b.active || null);
    return b;
  };
  const run = async (fn: () => Promise<any>) => {
    setError("");
    setLoading(true);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void run(async () => {
      const b = await refresh();
      setSession(b.active);
    });
  }, []);
  // Reset only on section navigation, after React commits the new page.
  // Answer saves, filtering and bootstrap refreshes must not move the viewport.
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [page]);
  useEffect(() => {
    if (
      ![
        "复习日期已保存。",
        "设置已保存，仅影响后续作答。",
        "已开始指定词：先回忆，提交或点不会后即可查看卡片。",
      ].includes(notice)
    )
      return;
    const timer = window.setTimeout(
      () => setNotice((old) => (old === notice ? "" : old)),
      4200,
    );
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [reviewSize, setReviewSize] = useState(10);
  const [reviewPreset, setReviewPreset] = useState("10");
  const openLearningPlan = (resume = false) =>
    run(async () => {
      await draftFlush.current();
      // Reconcile with saved progress, including changes from another window.
      // Ended results stay in history; they must not hide the new-plan form.
      const b = await refresh(true);
      if (!resume)
        setNotice(
          b.active
            ? "已保留未完成进度，请先继续或结束当前会话，再建立新计划。"
            : "",
        );
      setPage("test");
    });
  const openPendingReview = async (b: Row) => {
    if (b.active) {
      setNotice("请先继续当前会话并批改已提交答案，再处理待确认记录。");
      setPage("test");
      return;
    }
    const ids = b.words
      .filter((w: Row) => w.A?.due && w.A.due <= today)
      .map((w: Row) => w.id);
    const pending = reviewAttention(
      b.sessions,
      ids.filter(
        (id: string) => !b.words.find((w: Row) => w.id === id)?.A?.relearn_on,
      ),
    ).pending[0];
    if (!pending) {
      setNotice("待确认状态已更新，请按首页最新数量继续。");
      return;
    }
    setSession(await api(`/sessions/${pending.session_id}`));
    setNotice(
      "这些词已经答过，答案仍待人工确认。请点击“处理待确认答案”，无需反复重答。",
    );
    setPage("test");
  };
  const startReview = (requested = reviewSize) =>
    run(async () => {
      if (!Number.isInteger(requested) || requested < 1 || requested > 500)
        throw new Error("每组词数须为1至500");
      await draftFlush.current();
      const b = await refresh(true);
      if (b.active) {
        setNotice("请先继续或结束上次会话，未新建复习组。");
        setPage("test");
        return;
      }
      const ids = b.words
        .filter((w: Row) => w.A?.due && w.A.due <= today)
        .map((w: Row) => w.id);
      if (
        ids.length &&
        reviewAttention(
          b.sessions,
          ids.filter(
            (id: string) =>
              !b.words.find((w: Row) => w.id === id)?.A?.relearn_on,
          ),
        ).pending.length === ids.length
      ) {
        await openPendingReview(b);
        return;
      }
      const n = await api("/sessions", {
        dimension: "A",
        kind: "review",
        count: requested,
        mode: "batch",
      });
      setReviewSize(requested);
      await refresh({ sessionUpdate: n });
      setPage("test");
    });
  const words: Row[] = boot.words || [];
  const [association, setAssociation] = useState<Row | null>(null);
  const openAssociation = (blocked: string[], query = "") =>
    setAssociation({ blocked, query });
  const [libraryError, setLibraryError] = useState("");
  const [libraryRetry, retryLibrary] = useState(0);
  useEffect(() => {
    if (!boot.light || !(page === "library" || association)) return;
    let cancelled = false;
    setLibraryError("");
    api("/library")
      .then((rows) => {
        if (!cancelled)
          setBoot((old: Row) => ({ ...old, light: false, words: rows }));
      })
      .catch((e) => {
        if (!cancelled) setLibraryError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [page, association, boot.light, libraryRetry, boot.words]);
  const libraryWait = (
    <div role="status">
      {libraryError ? (
        <>
          {libraryError}{" "}
          <button onClick={() => retryLibrary((x) => x + 1)}>
            重新加载词库
          </button>
        </>
      ) : (
        "正在加载词库…"
      )}
    </div>
  );
  const learnWord = async (id: string): Promise<boolean> => {
    if (boot.active) {
      openAssociation([], words.find((w) => w.id === id)?.word);
      return true;
    }
    const opened = await run(async () => {
      await draftFlush.current();
      const b = await refresh(true);
      if (b.active) {
        openAssociation([], words.find((w) => w.id === id)?.word);
        return true;
      }
      const next = await api(`/words/${id}/learn`, {});
      await refresh({ sessionUpdate: next });
      setNotice("已开始指定词：先回忆，提交或点不会后即可查看卡片。");
      setPage("test");
      return true;
    });
    return opened === true;
  };
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: boot.settings?.timezone || "Asia/Shanghai",
  }).format(new Date());
  const due = words.filter((w) =>
    ACTIVE_DIMENSIONS.some((d) => w[d]?.due && w[d].due <= today),
  );
  const attention = reviewAttention(
    boot.sessions || [],
    due.filter((w) => !w.A?.relearn_on).map((w) => w.id),
  );
  const activeSection = page === "test" ? "home" : page;
  const content = (
    <PersonalIpaContext.Provider
      value={Object.fromEntries(words.map((w) => [w.id, w.personal_ipa]))}
    >
      <div className="app">
        <aside>
          <div className="brand">
            <span className="brand-icon">Aa</span>
            <div>
              英语词汇<span>LOCAL LEARNING · V1.0</span>
            </div>
          </div>
          <div className="aside-caption">我的学习空间</div>
          <nav>
            {sections.map(([id, label, num]) => (
              <button
                key={id}
                className={activeSection === id ? "active" : ""}
                aria-current={activeSection === id ? "page" : undefined}
                onClick={() =>
                  void run(async () => {
                    await draftFlush.current();
                    setPage(id);
                  })
                }
              >
                <span>{num}</span>
                {label}
              </button>
            ))}
          </nav>
          <div className="local-badge">
            <span className="green-dot" />
            本机学习 · 请定期备份<p>无账号 · 核心流程离线</p>
          </div>
        </aside>
        <main>
          <header>
            <span>一点积累，每天都有进步</span>
            <span>
              {today}{" "}
              <b className="tag">{SILENT_TEST ? "静音测试" : "本地模式"}</b>
            </span>
          </header>
          {IPA_PREVIEW && (
            <div className="ipa-preview-banner" role="note">
              隔离交互示例 · 仅合成数据 · 不连接正式 V1 学习库
            </div>
          )}
          {error && (
            <div role="alert" className="alert">
              {error}
              <button onClick={() => setError("")}>关闭</button>
            </div>
          )}
          {notice && (
            <div role="status" className="notice">
              {notice}
              {pendingUpdate && (
                <button onClick={() => void refresh(pendingUpdate)}>
                  重试更新显示
                </button>
              )}
              <button onClick={() => setNotice("")}>关闭</button>
            </div>
          )}
          {!bootReady && (
            <section className="panel" aria-live="polite">
              <h1>
                {error ? "暂时无法读取本机数据" : "正在读取本机词库与学习记录…"}
              </h1>
              <p className="muted">读取完成后会显示实际词数和上次学习进度。</p>
              {!loading && error && (
                <button
                  className="primary"
                  onClick={() => void run(() => refresh(true))}
                >
                  重试读取
                </button>
              )}
            </section>
          )}
          {bootReady && page === "home" && (
            <>
              {IPA_PREVIEW && (
                <section className="panel ipa-preview-guide">
                  <p className="eyebrow">复习音标显隐 · 待体验示例</p>
                  <h2>先从快速复习开始</h2>
                  <p>
                    本次仅体验快速复习题目区。主动学习作为对照，其他页面还没有扩展。
                  </p>
                  <div className="row wrap">
                    <button
                      className="primary"
                      disabled={loading}
                      onClick={() =>
                        void run(async () => {
                          const next = await beginQuickReview(3);
                          await refresh({ quickSession: next });
                          setPage("test");
                        })
                      }
                    >
                      进入快速复习示例
                    </button>
                    <button
                      className="study-button"
                      disabled={loading}
                      onClick={() => {
                        const word = words.find(
                          (row: Row) => row.word === "garden",
                        );
                        if (word) void learnWord(word.id);
                      }}
                    >
                      主动学这个词 · garden
                    </button>
                  </div>
                  <p className="small muted">
                    对照入口请在本组结束后体验；已有会话会先保留，不会被打断。
                  </p>
                </section>
              )}
              <div className="title-row">
                <div>
                  <h1>把认识的词，变成熟悉的词。</h1>
                  {learnedDays !== null && (
                    <p className="tag">已学习 {learnedDays} 天</p>
                  )}
                  <p className="muted">
                    复习优先安排逾期和掌握度较低的词，未复习的词保留原日期。
                  </p>
                </div>
              </div>
              <div className="metrics">
                <Metric value={words.length} label="词库词条" />
                <Metric value={due.length} label="今日 A 待复习词" />
                <Metric
                  value={words.filter((w) => w.A?.level === 4).length}
                  label="A 稳定掌握"
                />
              </div>
              <div className="row wrap home-primary-actions">
                {" "}
                <div className="row wrap group-size">
                  <label>
                    每组词数
                    <select
                      value={reviewPreset}
                      onChange={(e) => {
                        setReviewPreset(e.target.value);
                        if (e.target.value !== "custom")
                          setReviewSize(Number(e.target.value));
                      }}
                    >
                      <option value="10">10词</option>
                      <option value="20">20词</option>
                      <option value="50">50词</option>
                      <option value="custom">自定义</option>
                    </select>
                  </label>
                  {reviewPreset === "custom" && (
                    <label>
                      自定义词数
                      <input
                        type="number"
                        min="1"
                        max="500"
                        value={reviewSize}
                        onChange={(e) => setReviewSize(Number(e.target.value))}
                      />
                    </label>
                  )}
                </div>
                {session && session.status !== "ended" && (
                  <button
                    className="primary"
                    disabled={loading}
                    onClick={() => void openLearningPlan(true)}
                  >
                    继续学习
                  </button>
                )}
                <button
                  className={
                    session && session.status !== "ended" ? "" : "primary"
                  }
                  disabled={
                    loading ||
                    !due.length ||
                    !Number.isInteger(reviewSize) ||
                    reviewSize < 1 ||
                    reviewSize > 500
                  }
                  onClick={() => void startReview()}
                >
                  {due.length
                    ? attention.pending.length === due.length
                      ? "先处理待确认答案 →"
                      : "开始复习"
                    : "今天的复习已完成"}
                </button>
                <button
                  disabled={
                    loading ||
                    !due.length ||
                    !Number.isInteger(reviewSize) ||
                    reviewSize < 1 ||
                    reviewSize > 500
                  }
                  onClick={() =>
                    void run(async () => {
                      await draftFlush.current();
                      const next = await beginQuickReview(reviewSize);
                      await refresh({ quickSession: next });
                      setPage("test");
                    })
                  }
                >
                  快速复习（自评）
                </button>
                <button
                  disabled={loading}
                  onClick={() => void openLearningPlan()}
                >
                  学新词／自选测试
                </button>
                <button
                  disabled={loading || !words.length}
                  onClick={() => setDictationOpen(true)}
                >
                  🎧 听音拼写（练英文）
                </button>
              </div>
              {session?.status === "ended" &&
                session.assessment !== "self_review" && (
                  <button disabled={loading} onClick={() => setPage("test")}>
                    返回本组结算
                  </button>
                )}
              {boot.sessions.some(
                (row: Row) =>
                  row.assessment === "self_review" && row.status === "ended",
              ) && (
                <button
                  disabled={loading}
                  onClick={() =>
                    void run(async () => {
                      const previous = [...boot.sessions]
                        .reverse()
                        .find(
                          (row: Row) =>
                            row.assessment === "self_review" &&
                            row.status === "ended",
                        );
                      await refresh({
                        quickSession: await api(`/sessions/${previous.id}`),
                      });
                      setPage("test");
                    })
                  }
                >
                  回顾最近一轮快速复习
                </button>
              )}
              <div className="home-tools">
                <StableCheck
                  active={Boolean(
                    boot.active || (session && session.status !== "ended"),
                  )}
                  refresh={refresh}
                />
                <ActiveLearning />
                <ManualWord refresh={refresh} />
              </div>
              {(attention.awaitingGrade.length > 0 ||
                attention.pending.length > 0) && (
                <section>
                  {attention.awaitingGrade.length > 0 && (
                    <div className="notice small">
                      <p>
                        其中 {attention.awaitingGrade.length}{" "}
                        词已提交、尚未批改。点“不会”也会先保存，整组批改后才更新复习日期。
                      </p>
                      <button
                        disabled={loading}
                        onClick={() =>
                          void run(async () => {
                            await draftFlush.current();
                            await refresh(true);
                            setPage("test");
                          })
                        }
                      >
                        去批改本组答案
                      </button>
                    </div>
                  )}
                  {attention.pending.length > 0 && (
                    <div className="notice small">
                      <p>
                        其中 {attention.pending.length}{" "}
                        词已答过、待人工确认。答案未匹配不代表答错，确认评分后才更新日期。
                      </p>
                      <button
                        disabled={loading}
                        onClick={() =>
                          void run(async () => {
                            await draftFlush.current();
                            const b = await refresh(true);
                            await openPendingReview(b);
                          })
                        }
                      >
                        查看待确认答案
                      </button>
                    </div>
                  )}
                </section>
              )}{" "}
              <div className="notice small">
                本地保存不等于自动永久备份。删除数据目录或磁盘损坏可能丢失记录，请定期导出完整备份到你选定的目录。
              </div>
              <details className="panel secondary-details">
                <summary>版本范围、数据来源与历史说明</summary>
                <p className="small muted">
                  当前聚焦 A 模式看词识义；历史 B
                  模式记录已完整保留（B历史稳定掌握：
                  {words.filter((w) => w.B?.level === 4).length}词）。
                </p>
                <h3>数据与音源验证</h3>
                <p className="small muted">
                  导入数量不代表数据已通过质量验收。来源、许可、发音和离线可用性需要分别核验。
                </p>
                {boot.data_validation && (
                  <details>
                    <summary>查看候选数据验证记录</summary>
                    <pre className="small">{display(boot.data_validation)}</pre>
                  </details>
                )}
              </details>
            </>
          )}
          {bootReady && page === "library" && (
            <section className="panel" id="word-library">
              <h1>
                我的词库{" "}
                <span className="small muted">掌握度与未测分别记录</span>
              </h1>
              {boot.light ? (
                libraryWait
              ) : (
                <WordTable
                  view={libraryView}
                  setView={setLibraryView}
                  words={words}
                  today={today}
                  run={run}
                  refresh={refresh}
                  onNotice={setNotice}
                />
              )}
            </section>
          )}
          {bootReady && page === "test" && (
            <Study
              session={session}
              setSession={setSession}
              boot={boot}
              run={run}
              refresh={refresh}
              flushRef={draftFlush}
              onHome={() => setPage("home")}
              onReview={startReview}
            />
          )}
          {bootReady && page === "import" && (
            <Importer run={run} refresh={refresh} notify={setNotice} />
          )}
          {bootReady && page === "history" && (
            <History run={run} refresh={refresh} boot={boot} />
          )}
          {bootReady && page === "backup" && (
            <Backup
              settings={boot.settings || {}}
              run={run}
              refresh={refresh}
              notify={setNotice}
              onRestore={() => refresh(true)}
            />
          )}
          {bootReady && page === "dashboard" && (
            <Dashboard
              revision={boot.words}
              words={words}
              run={run}
              refresh={refresh}
              Modal={Modal}
              onSelect={openDashboardWords}
            />
          )}
          {bootReady && page === "listening" && (
            <Listening
              words={words}
              run={run}
              refresh={refresh}
              Modal={Modal}
              onOpenDictation={() => setDictationOpen(true)}
            />
          )}
          {bootReady && page === "reading" && (
            <Reading words={words} run={run} refresh={refresh} Modal={Modal} />
          )}
          <footer>
            英语词汇学习工具 V1.0 <span>只和昨天的自己比较。</span>
            {loading && <span role="status">正在处理…</span>}
          </footer>
        </main>
      </div>
      {association && (
        <Association
          words={words}
          start={association}
          loadingLibrary={boot.light ? libraryWait : null}
          active={boot.active}
          Modal={Modal}
          close={() => {
            setAssociation(null);
            requestAnimationFrame(() => {
              if (!document.querySelector("dialog[open]")) {
                document
                  .querySelector<HTMLElement>("[data-assoc-return]")
                  ?.focus({ preventScroll: true });
              }
            });
          }}
          refresh={refresh}
          run={run}
          today={today}
          saved={(next: Row) => setBoot((old: Row) => mergeSession(old, next))}
        />
      )}
      {dictationOpen && (
        <Dictation
          words={words}
          close={() => setDictationOpen(false)}
          run={run}
          refresh={refresh}
          Modal={Modal}
        />
      )}
    </PersonalIpaContext.Provider>
  );
  return (
    <ActiveLearningContext.Provider value={{ words, learn: learnWord }}>
      <AssociationContext.Provider value={openAssociation}>
        {content}
      </AssociationContext.Provider>
    </ActiveLearningContext.Provider>
  );
}
function Metric({ value, label }: { value: number; label: string }) {
  return (
    <section className="metric">
      <strong>{value}</strong>
      <span>{label}</span>
    </section>
  );
}
function BackupReminder({ settings }: { settings: Row }) {
  const { lastDay, remind, future } = backupReminder(
    settings.last_backup_at,
    settings.timezone || "Asia/Shanghai",
  );
  return (
    <div className={remind ? "notice small" : "small muted"}>
      {lastDay
        ? `最近生成完整备份：${lastDay}。`
        : "尚未记录完整备份生成时间。"}
      {future
        ? "备份日期晚于当前日期，请检查系统时钟并核对备份文件。"
        : remind
          ? "建议现在导出完整备份。"
          : "有数据变化时建议至少每 7 天导出一次。"}
      <span>
        生成记录不代表已下载或另存成功，请自行核对文件；此提醒只在本机页面显示。
      </span>
    </div>
  );
}
function WordTable({
  words,
  today,
  run,
  refresh,
  onNotice,
  view,
  setView,
}: Row) {
  const {
    search: filter,
    onlyDue,
    mastery,
    pageNumber,
    pageSize,
    course,
    primaryOnly,
  } = view;
  const update = (key: string, value: unknown) =>
    setView((old: Row) => ({ ...old, [key]: value }));
  const setFilter = (v: string) => update("search", v);
  const setOnlyDue = (v: boolean) => update("onlyDue", v);
  const setMastery = (v: MasteryFilter) => update("mastery", v);
  const setPageNumber = (v: number) => update("pageNumber", v);
  const setPageSize = (v: number) => update("pageSize", v);
  const [card, setCard] = useState<Row | null>(null);
  const [scopeIds, setScopeIds] = useState<string[] | null>(null);
  const [scopeProjections, setScopeProjections] = useState<Row>({});
  const [scopeError, setScopeError] = useState("");
  const [scopeLoading, setScopeLoading] = useState(false);
  const [scopeRetry, setScopeRetry] = useState(0);
  const needsScope = course !== "all" || primaryOnly;
  useEffect(() => {
    let cancelled = false;
    setScopeIds(null);
    setScopeError("");
    if (!needsScope) {
      setScopeLoading(false);
      return;
    }
    setScopeLoading(true);
    api(`/dashboard/members?tier=${course}&primary=${primaryOnly}`)
      .then((data) => {
        if (!cancelled) {
          setScopeIds(data.ids);
          setScopeProjections(data.projections);
        }
      })
      .catch((e) => {
        if (!cancelled) setScopeError(e.message);
      })
      .finally(() => {
        if (!cancelled) setScopeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [course, primaryOnly, needsScope, words, scopeRetry]);
  const scopedWords = React.useMemo(() => {
    if (!needsScope) return words;
    const ids = new Set(scopeIds || []);
    return words
      .filter((word: Row) => ids.has(word.id))
      .map((word: Row) => ({ ...word, ...scopeProjections[word.id] }));
  }, [words, scopeIds, needsScope, scopeProjections]);
  const earliest = (w: Row) =>
    ACTIVE_DIMENSIONS.map((d) => w[d]?.due)
      .filter(Boolean)
      .sort()[0] || "9999";
  const visible = filterWords(scopedWords, {
    search: filter,
    mastery,
    onlyDue,
    today,
    tieBreak: (a: Row, b: Row) =>
      earliest(a).localeCompare(earliest(b)) ||
      Math.min(...ACTIVE_DIMENSIONS.map((d) => a[d]?.level || 5)) -
        Math.min(...ACTIVE_DIMENSIONS.map((d) => b[d]?.level || 5)),
  });
  const paged = paginate(visible, pageNumber, pageSize);
  const [plan, setPlan] = useState<Row | null>(null);
  const [date, setDate] = useState("");
  return (
    <>
      {primaryOnly && (
        <p className="notice small">
          来自数据看板：仅统计主词元。进入时已清除搜索与到期条件，使数量与进度条一致；可以继续叠加筛选。
        </p>
      )}
      {scopeLoading && <p role="status">正在读取课程范围…</p>}
      {scopeError && (
        <p role="alert">
          {scopeError}{" "}
          <button onClick={() => setScopeRetry((n) => n + 1)}>
            重试课程范围
          </button>
        </p>
      )}
      <div className="word-filters">
        <label>
          课程范围
          <select
            aria-label="课程范围"
            value={course}
            onChange={(e) => {
              update("course", e.target.value);
              setPageNumber(1);
            }}
          >
            <option value="all">全部课程</option>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={String(n)}>
                L{n}
              </option>
            ))}
            <option value="5">P · 短语与表达</option>
            <option value="unassigned">未分层</option>
          </select>
        </label>
        <label>
          搜索词库
          <input
            aria-label="搜索词库"
            placeholder="输入英文开头、近似拼写或中文关键词"
            aria-describedby="word-search-hint"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPageNumber(1);
            }}
          />
          <small id="word-search-hint" className="muted">
            中文可搜已解锁卡片的释义，例如「日程表」。
          </small>
        </label>
        <label>
          A 掌握度筛选
          <select
            aria-label="A 掌握度筛选"
            value={mastery}
            onChange={(e) => {
              setMastery(e.target.value as MasteryFilter);
              setPageNumber(1);
            }}
          >
            {masteryOptions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          每页词数
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPageNumber(1);
            }}
          >
            {[20, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={primaryOnly}
          onChange={(e) => {
            update("primaryOnly", e.target.checked);
            setPageNumber(1);
          }}
        />
        仅主词元（与看板一致）
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={onlyDue}
          onChange={(e) => {
            setOnlyDue(e.target.checked);
            setPageNumber(1);
          }}
        />
        只看 A 已到期词（逾期及低掌握度优先）
      </label>
      <p className="small muted" role="status" aria-live="polite">
        {scopeLoading
          ? "正在读取课程范围…"
          : `当前显示：${visible.length} / ${scopedWords.length} 词 · 本页 ${paged.first}—${paged.last}`}
      </p>
      {!scopeLoading && !!visible.length && (
        <div className="row pagination">
          <span>
            第 {paged.page} / {paged.pages} 页
          </span>
          <button
            disabled={paged.page === 1}
            onClick={() => setPageNumber(paged.page - 1)}
          >
            上一页
          </button>
          <button
            disabled={paged.page === paged.pages}
            onClick={() => setPageNumber(paged.page + 1)}
          >
            下一页
          </button>
        </div>
      )}
      {scopeLoading ? (
        <div className="empty is-loading" role="status">
          <p>正在加载课程范围内的词条，请稍候…</p>
        </div>
      ) : !words.length ? (
        <div className="empty">还没有词条。导入后，学习记录会出现在这里。</div>
      ) : !visible.length ? (
        <div className="empty">
          <p>没有符合当前条件的单词，试试调整筛选条件。</p>
          <button
            onClick={() => {
              setView((old: Row) => ({
                ...old,
                search: "",
                mastery: "all",
                onlyDue: false,
                pageNumber: 1,
                course: "all",
                primaryOnly: false,
              }));
            }}
          >
            恢复全部
          </button>
        </div>
      ) : (
        <div className="library-scroll-area">
          <p className="small muted library-scroll-hint">
            窄窗口可左右滚动，查看掌握度和复习计划。
          </p>
          <div
            className="table-wrap library-table"
            role="region"
            aria-label="词库列表，可左右滚动"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th>词条 / 来源</th>
                  <th>难度</th>
                  <th>A 看词识义</th>
                  {!B_DEFERRED && <th>B 听音辨词</th>}
                  <th>复习计划</th>
                </tr>
              </thead>
              <tbody>
                {paged.items.map((w: Row) => (
                  <tr key={w.id}>
                    <td>
                      <strong className="pronounce-inline">
                        <WordDisplay word={w.word} ipa={w.ipa} wordId={w.id} />
                        <PronounceButton text={w.word} compact />
                      </strong>
                      <details className="small">
                        <summary>来源</summary>
                        {w.source || "来源待补充"}
                      </details>
                      <div className="study-button-group">
                        {w.can_card && (
                          <button
                            className="study-button study-button-open"
                            onClick={() =>
                              void run(async () =>
                                setCard(await api(`/words/${w.id}/card`)),
                              )
                            }
                          >
                            查看学习卡片
                          </button>
                        )}
                        <LearnWordButton id={w.id} />
                        <details className="word-more-actions">
                          <summary>更多操作</summary>
                          <StableMark word={w} refresh={refresh} />
                        </details>
                      </div>
                    </td>
                    <td>{(w.layers || []).join(" · ") || "未分层"}</td>
                    {ACTIVE_DIMENSIONS.map((d) => (
                      <td key={d}>
                        {w[d]?.name || levels[w[d]?.level || 0]}
                        {w[d]?.review && (
                          <span className="warning"> 待复核</span>
                        )}
                        <small>{w[d]?.due || "暂无日期"}</small>
                        {d === "A" && w[d]?.level === 4 && (
                          <small>
                            稳定复习间隔：{w[d].stable_interval || 14} 天
                            {w[d].manual_due ? "（手动日期优先）" : ""}
                          </small>
                        )}
                        {d === "A" &&
                          w.A?.initial_correct_days !== undefined && (
                            <small>
                              初学巩固：{w.A.initial_correct_days} / 3 天
                              {w.A.initial_correct_days === 3
                                ? "（已完成）"
                                : ""}
                            </small>
                          )}
                      </td>
                    ))}
                    <td>
                      <button
                        className="text"
                        onClick={() => {
                          setPlan({ word: w, dimension: "A" });
                          setDate(w.A?.manual_due || w.A?.due || "");
                        }}
                      >
                        改日期
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {card && (
        <CardViewer
          card={card}
          wordState={words.find((word: Row) => word.id === card.id)}
          ids={visible.filter((w: Row) => w.can_card).map((w: Row) => w.id)}
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
        />
      )}
      {plan && (
        <Modal
          title={
            <>
              <WordDisplay
                word={plan.word.word}
                ipa={plan.word.ipa}
                wordId={plan.word.id}
              />{" "}
              · 手动复习日期
            </>
          }
          close={() => setPlan(null)}
        >
          <label>
            维度
            <select
              value={plan.dimension}
              onChange={(e) => {
                setPlan({ ...plan, dimension: e.target.value });
                setDate(
                  plan.word[e.target.value]?.manual_due ||
                    plan.word[e.target.value]?.due ||
                    "",
                );
              }}
            >
              <option>A</option>
              <option value="B" disabled={B_DEFERRED}>
                B（暂缓）
              </option>
            </select>
          </label>
          <label>
            日期
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <p className="small muted">
            手动日期优先。下一次有效批改后恢复自动排期。
          </p>
          <button
            className="primary"
            onClick={() =>
              void run(async () => {
                await api("/plan", {
                  word_id: plan.word.id,
                  dimension: plan.dimension,
                  due: date || null,
                });
                const patch = await refresh({ wordId: plan.word.id });
                setPlan(null);
                if (patch) onNotice("复习日期已保存。");
              })
            }
          >
            保存日期
          </button>
        </Modal>
      )}
    </>
  );
}

const courseOptions = [
  [1, "高频日常基础"],
  [2, "综合中级"],
  [3, "高级与 C1 相关"],
  [4, "商务与实用专题"],
  [5, "短语与表达"],
] as const;

function Study({
  session: s,
  setSession,
  boot,
  run,
  refresh,
  flushRef,
  onReview,
  onHome,
}: Row) {
  const reviewIpa = useReviewIpa();
  // Explicit word learning records selected_words even when the word is due.
  // Never hide that entry just because its backend kind happens to be review.
  const ordinaryReview =
    s?.dimension === "A" && s?.kind === "review" && !s?.selected_words;
  const savedPlan = boot.settings?.study_plan;
  const [dimension, setDimension] = useState("A"),
    [count, setCount] = useState<number>(savedPlan?.count ?? 10),
    [reviewCount, setReviewCount] = useState(10),
    [mode, setMode] = useState("batch"),
    [kind, setKind] = useState("baseline"),
    [courseTiers, setCourseTiers] = useState<number[]>(
      savedPlan?.tiers ?? [1, 2, 3],
    ),
    [source, setSource] = useState(""),
    [goal, setGoal] = useState(""),
    [card, setCard] = useState<Row | null>(null),
    [end, setEnd] = useState(false),
    [grading, setGrading] = useState<Row | null>(null);
  const usesCourseTiers = dimension === "A" && kind !== "review";
  const unassignedOnly =
    usesCourseTiers &&
    boot.has_course_catalog === false &&
    boot.words.length > 0;
  const requested = usesCourseTiers ? count : reviewCount;
  const validCount =
    Number.isInteger(requested) && requested >= 1 && requested <= 500;
  const canStart =
    validCount &&
    (!usesCourseTiers || unassignedOnly || courseTiers.length > 0);
  const [quickResults, setQuickResults] = useState<Record<string, Row>>({});
  const [gradingBusy, setGradingBusy] = useState(false);
  const gradingLock = useRef(false);
  const quickAction = async (qid: string, add: boolean, undo?: string) => {
    if (gradingLock.current) return;
    gradingLock.current = true;
    setGradingBusy(true);
    try {
      await run(async () => {
        const evidence = undo
          ? await api(`/corrections/${undo}/undo`, {})
          : await api(`/questions/${qid}/quick-correction`, {
              add_answer: add,
            });
        setQuickResults((old) => {
          const next = { ...old };
          if (undo) delete next[qid];
          else next[qid] = evidence;
          return next;
        });
        await refresh({ wordId: questions.find((q) => q.id === qid)!.word_id });
      });
    } finally {
      gradingLock.current = false;
      setGradingBusy(false);
    }
  };
  const [resultFilter, setResultFilter] = useState<StudyResultFilter>("all");
  useEffect(() => setResultFilter("all"), [s?.id]);
  const action = (action: string, extra: Row = {}) =>
    run(async () => {
      await flushRef.current();
      const n = await api(`/sessions/${s.id}/action`, { action, ...extra });
      await refresh({ sessionUpdate: n });
    });
  const questions: Row[] = s?.questions || [];
  const filteredResults = filterStudyResults(questions, resultFilter);
  const current = questions.find((q) => q.id === s?.cursor);
  const submitted = questions.filter((q) => q.status === "submitted").length;
  const studyToday = new Intl.DateTimeFormat("sv-SE", {
    timeZone: boot.settings?.timezone || "Asia/Shanghai",
  }).format(new Date());
  const dueIds = new Set(
    (boot.words || [])
      .filter((w: Row) => w.A?.due && w.A.due <= studyToday)
      .map((w: Row) => w.id),
  );
  const dueCount = dueIds.size;
  const pendingAnswers = questions.filter(
    (q) => q.graded && q.result === "pending",
  );
  const firstPending =
    pendingAnswers.find((q) => dueIds.has(q.word_id)) ||
    pendingAnswers[0] ||
    null;
  if (s?.assessment === "self_review")
    return (
      <QuickReview
        session={s}
        refresh={refresh}
        onHome={onHome}
        run={run}
        Modal={Modal}
        words={boot.words}
        dueCount={dueCount}
        reviewIpa={reviewIpa}
      />
    );
  return (
    <>
      <h1 className="study-title">测试与学习</h1>
      <div className="study-entry-tools">
        <AssociationButton />
        {!s && <ActiveLearning />}
        <details className="secondary-details study-guide">
          <summary>学习规则与说明</summary>
          <p>记得牢就输入释义；不认识或记不牢，直接点“不会”。</p>
          {(!s || s.initial_version === 1) && (
            <p className="small muted">
              新词先跨3个学习日答对：前两次后次日复习，第3次后隔3天。错或不会重新累计，漏学保留次数；同一天重复练习不累计。
            </p>
          )}
          {B_DEFERRED && (
            <p className="small muted">
              当前使用 A 看词识义，无需内置音频，可自行使用外部词典听发音。B
              与混合模式暂缓，已有历史及备份保留。
            </p>
          )}
        </details>
      </div>
      {s && (s.rule_version || 1) === 1 && s.status !== "ended" && (
        <p className="notice small">
          这是更新前的会话，继续按原方式选择确信度；新建的 A 会话不再需要选择。
        </p>
      )}
      {s && (
        <>
          <section className="panel study-session">
            <div className="title-row">
              <div>
                <span className="tag">
                  {s.dimension} · {kinds[s.kind] || s.kind}
                </span>
                <h2>
                  {s.status === "paused"
                    ? "会话已暂停"
                    : s.status === "ended"
                      ? "本次学习记录"
                      : "正在积累有效证据"}
                </h2>
              </div>
              <div className="row">
                <span>
                  {submitted} / {s.target} 题
                </span>
                {s.status === "active" &&
                  questions.some(
                    (q) => q.status === "submitted" && !q.graded,
                  ) && (
                    <button onClick={() => void action("grade")}>
                      提前批改已提交
                    </button>
                  )}
                {s.status === "active" && (
                  <button onClick={() => void action("pause")}>暂停保存</button>
                )}
                {s.status === "paused" && (
                  <button
                    className="primary"
                    onClick={() => void action("resume")}
                  >
                    恢复会话
                  </button>
                )}
                {s.status !== "ended" && (
                  <button onClick={() => setEnd(true)}>结束本次</button>
                )}
              </div>
            </div>
            <progress max={Math.max(s.target || 1, 1)} value={submitted} />
            {ordinaryReview && s.status !== "ended" && (
              <ReviewIpaControl {...reviewIpa} />
            )}
            {(s.messages || []).map((m: any, i: number) => (
              <p className="notice small" key={i}>
                {display(m)}
              </p>
            ))}
            {s.status === "active" && current && (
              <Question
                key={current.id}
                q={current}
                reviewIpa={ordinaryReview ? reviewIpa : null}
                session={s}
                setSession={setSession}
                refresh={refresh}
                run={run}
                flushRef={flushRef}
              />
            )}
            {s.status === "active" && !current && (
              <div className="empty">
                <p>
                  {s.mode === "instant"
                    ? "本轮已逐题批改，可以完成本组并查看反馈。"
                    : "答案已保存，但尚未批改。请点下方“批改本组答案”，掌握度和复习日期才会更新；点“不会”的词也一样。"}
                </p>
                <button
                  className="primary"
                  onClick={() => void action("grade")}
                >
                  {s.mode === "instant" ? "完成本组" : "批改本组答案"}
                </button>
              </div>
            )}
          </section>
          {s.stats &&
            (s.status === "ended" || questions.some((q) => q.graded)) && (
              <section className="panel study-summary">
                <h2>本次结果</h2>
                {ordinaryReview && s.status === "ended" && (
                  <ReviewIpaControl {...reviewIpa} settlement />
                )}
                {(() => {
                  const initial = (boot.words || []).filter(
                    (w: Row) =>
                      questions.some((q) => q.graded && q.word_id === w.id) &&
                      w.A?.initial_correct_days !== undefined,
                  );
                  return initial.length ? (
                    <details className="initial-days">
                      <summary>
                        初学巩固与下次复习（{initial.length} 词）
                      </summary>
                      {initial.map((w: Row) => (
                        <p className="notice small" key={w.id}>
                          {w.word} · 初学巩固 {w.A.initial_correct_days} / 3 天
                          {w.A.initial_correct_days === 3 ? "（已完成）" : ""} ·
                          下次复习：{w.A.due || "暂无日期"}
                          {w.A.manual_due ? "（手动日期）" : ""}
                        </p>
                      ))}
                    </details>
                  ) : null;
                })()}
                {s.status === "ended" && (
                  <div className="group-complete">
                    <h3>本组已完成</h3>
                    <p>{dueCount > 0 && <>当前仍有 {dueCount} 词待复习。</>}</p>
                    {questions.some(
                      (q) => q.graded && q.result === "pending",
                    ) && (
                      <div className="notice small">
                        <p>
                          本组有{" "}
                          {
                            questions.filter(
                              (q) => q.graded && q.result === "pending",
                            ).length
                          }{" "}
                          条答案待人工确认，复习日期暂未更新。请对照释义确认评分，无需反复输入相同答案。
                        </p>
                        <button
                          className="primary"
                          onClick={() => setGrading(firstPending)}
                        >
                          处理待确认答案
                        </button>
                      </div>
                    )}
                    {dueCount > 0 ? (
                      <button
                        className="primary"
                        onClick={() => void onReview(s.requested || 10)}
                      >
                        继续下一组到期复习 →
                      </button>
                    ) : (
                      <span>
                        {s.projection_pending
                          ? "待同步复习状态"
                          : "当前无到期词"}
                      </span>
                    )}
                    <button
                      className={!dueCount ? "primary" : ""}
                      onClick={onHome}
                    >
                      结束，回首页
                    </button>
                    <p className="small muted">
                      本组记录已保存，未复习词的原日期不变。
                    </p>
                  </div>
                )}

                <div className="stats-row">
                  {Object.entries(results).map(([key, label]) => (
                    <div key={key}>
                      <strong>{s.stats[key] ?? 0}</strong>
                      <small>{label}</small>
                    </div>
                  ))}
                </div>
                <p className="muted">
                  准确率：
                  {s.accuracy == null
                    ? "暂无有效分母"
                    : typeof s.accuracy === "number"
                      ? `${Math.round(s.accuracy <= 1 ? s.accuracy * 100 : s.accuracy)}%`
                      : display(s.accuracy)}{" "}
                  · 分母仅含正确、错误、不会
                </p>
                {s.dimension === "A" && (
                  <p className="small">
                    {Object.entries(s.a_levels || {})
                      .map(([k, v]) => `${k} ${v}`)
                      .join(" · ")}
                    ；B未参加或无有效证据时仍为未测。
                  </p>
                )}
                {s.dimension === "AB" && (
                  <div className="small">
                    {Object.entries(s.by_dimension || {}).map(
                      ([dim, counts]) => (
                        <p key={dim}>
                          {dim}：
                          {Object.entries(counts as Row)
                            .map(
                              ([key, value]) =>
                                `${results[key] || key} ${value}`,
                            )
                            .join(" · ")}
                        </p>
                      ),
                    )}
                    <p>两维度分别计分与排期；本次总题数按维度题计。</p>
                  </div>
                )}
                {s.dimension === "A" &&
                  s.kind === "baseline" &&
                  !s.recommended_layer && (
                    <p className="small muted">
                      摸底难度建议暂定：有效证据不足，不推断未测词掌握度。
                    </p>
                  )}
                {s.recommended_layer && (
                  <p>
                    A 摸底难度建议（旧三档）：{display(s.recommended_layer)}
                    {s.recommendation_provisional ? "（证据不足，暂定）" : ""}
                  </p>
                )}
                {s.dimension === "A" && s.kind === "baseline" && (
                  <div>
                    <h3>优先复习词</h3>
                    <p className="small muted">
                      根据本次有效结果，待复核及低掌握度优先；待人工确认和未答不推断掌握度。
                    </p>
                    {s.priority_review?.length ? (
                      <ul>
                        {s.priority_review.map((item: Row) => (
                          <li key={`${item.word_id}:${item.dimension}`}>
                            <WordDisplay
                              word={item.word}
                              ipa={item.ipa}
                              wordId={item.word_id}
                            />{" "}
                            · {item.dimension} · {item.state.name}
                            {item.state.review ? " · 待复核" : ""}
                            {item.state.due ? ` · ${item.state.due}` : ""}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="small">
                        暂无有效的优先复习建议；待确认答案请先人工确认。
                      </p>
                    )}
                  </div>
                )}
                {s.by_kind && (
                  <details>
                    <summary>按测试类型查看</summary>
                    <pre>{display(s.by_kind)}</pre>
                  </details>
                )}
              </section>
            )}
          {questions.some((q) => q.graded) && (
            <section className="panel">
              <h2>批改与学习卡片</h2>
              <p className="small muted">
                未批改题不展示释义。看卡片与学习后练习不会升级。
              </p>
              <div className="row wrap" role="group" aria-label="筛选批改结果">
                {(
                  [
                    ["all", "全部"],
                    ["pending", "待人工批改"],
                    ["unknown", "不会"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    aria-pressed={resultFilter === value}
                    onClick={() => setResultFilter(value)}
                  >
                    {label}（{filterStudyResults(questions, value).length}）
                  </button>
                ))}
              </div>
              <p className="small muted" role="status" aria-live="polite">
                当前显示 {filteredResults.length} /{" "}
                {filterStudyResults(questions, "all").length} 条已批改记录
              </p>
              {!filteredResults.length && (
                <p className="small muted">当前筛选没有匹配记录。</p>
              )}
              {questions
                .filter(
                  (q) =>
                    filteredResults.includes(q) ||
                    (resultFilter === "pending" && quickResults[q.id]),
                )
                .map((q) => (
                  <div className="review-row result-row" key={q.id}>
                    <div>
                      <strong>
                        {ordinaryReview ? (
                          <ReviewIpaInline
                            key={`${s.id}:${q.id}:${reviewIpa.visible}:${reviewIpa.revision}`}
                            word={q.snapshot?.word || q.word || "词条"}
                            ipa={q.snapshot?.ipa ?? q.ipa}
                            wordId={q.word_id || q.ipa_word_id}
                            visible={reviewIpa.visible}
                          />
                        ) : (
                          <WordDisplay
                            word={q.snapshot?.word || q.word || "词条"}
                            ipa={q.snapshot?.ipa ?? q.ipa}
                            wordId={q.word_id || q.ipa_word_id}
                          />
                        )}
                      </strong>
                      <small>
                        {q.dimension} · {results[q.result] || q.result} ·{" "}
                        {q.result !== "pending" && display(q.snapshot?.meaning)}
                      </small>
                    </div>
                    {q.dimension === "A" &&
                      q.result === "pending" &&
                      q.draft?.trim() &&
                      !quickResults[q.id] && (
                        <div>
                          <div className="answer-comparison">
                            <div>
                              <small>我的答案</small>
                              <p>{q.draft}</p>
                            </div>
                            <div>
                              <small>参考释义</small>
                              <p>{display(q.snapshot?.meaning)}</p>
                            </div>
                          </div>
                          <div className="row wrap">
                            <button
                              className="primary"
                              disabled={gradingBusy}
                              onClick={() => void quickAction(q.id, false)}
                            >
                              判正确
                            </button>
                            <button
                              disabled={gradingBusy}
                              onClick={() => void quickAction(q.id, true)}
                            >
                              判正确并收录答案
                            </button>
                          </div>
                        </div>
                      )}
                    {quickResults[q.id] && (
                      <div className="row wrap" role="status">
                        <span className="small">
                          已判正确
                          {quickResults[q.id].added_answer
                            ? "并收录答案"
                            : ""}{" "}
                          · 复习日期 {quickResults[q.id].before.due || "未安排"}{" "}
                          → {quickResults[q.id].after.due || "未安排"}
                        </span>
                        <button
                          disabled={gradingBusy}
                          onClick={() =>
                            void quickAction(
                              q.id,
                              false,
                              quickResults[q.id].correction_id,
                            )
                          }
                        >
                          撤销
                        </button>
                      </div>
                    )}
                    <div className="study-button-group">
                      {q.dimension === "A" && (
                        <StableMark
                          word={
                            boot.words.find(
                              (word: Row) => word.id === q.word_id,
                            ) || { id: q.word_id }
                          }
                          refresh={refresh}
                        />
                      )}
                      {!q.audio_failed && q.result !== "unmeasurable" && (
                        <button
                          className="study-button"
                          onClick={() => setGrading(q)}
                        >
                          更多批改选项
                        </button>
                      )}
                      <button
                        className="study-button study-button-open"
                        onClick={() =>
                          void run(async () => {
                            const c = await api(`/words/${q.word_id}/card`);
                            setCard({ ...c, word_id: q.word_id });
                          })
                        }
                      >
                        {(s.read || []).includes(q.word_id)
                          ? "已看完 · 再查看"
                          : "学习卡片"}
                      </button>
                    </div>
                  </div>
                ))}
            </section>
          )}
        </>
      )}
      {grading && (
        <GradeCorrection
          q={grading}
          run={run}
          close={() => setGrading(null)}
          done={async () => {
            await refresh({ wordId: grading.word_id });
          }}
        />
      )}
      {end && (
        <Modal title="结束本次会话？" close={() => setEnd(false)}>
          <p>
            已提交 {submitted} 道，未提交{" "}
            {Math.max(0, (s.target || 0) - submitted)}{" "}
            道。未答、稍后和待确认不会判错。
          </p>
          <p>结束后保留记录；未批改答案请先批改，以便完整查看结果。</p>
          <button
            className="primary"
            onClick={() =>
              void run(async () => {
                await flushRef.current();
                const n = await api(`/sessions/${s.id}/action`, {
                  action: "end",
                });
                await refresh({ sessionUpdate: n });
                setEnd(false);
              })
            }
          >
            确认结束并保存
          </button>
        </Modal>
      )}
      {card && (
        <CardViewer
          card={card}
          wordState={boot.words.find((word: Row) => word.id === card.id)}
          ids={[
            ...new Set(questions.filter((q) => q.graded).map((q) => q.word_id)),
          ]}
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
          onRead={async (id: string) => {
            const n = await api(`/sessions/${s.id}/action`, {
              action: "read",
              read_word_id: id,
            });
            await refresh({ sessionUpdate: n });
          }}
        />
      )}
      {(!s || s.status === "ended") && (
        <details className="panel next-plan" open={!s || undefined}>
          <summary>{s ? "建立下一次自选学习计划" : "建立一次学习计划"}</summary>
          <section>
            <h2>建立一次学习计划</h2>
            <div className="form-grid">
              <label>
                测试维度
                <select
                  value={dimension}
                  onChange={(e) => {
                    setDimension(e.target.value);
                    setKind(
                      e.target.value === "A"
                        ? "baseline"
                        : e.target.value === "AB"
                          ? "review"
                          : "supplement",
                    );
                  }}
                >
                  <option value="A">A · 看词识义</option>
                  <option value="B" disabled={B_DEFERRED}>
                    B · 听音辨词（暂缓）
                  </option>
                  <option value="AB" disabled={B_DEFERRED}>
                    A/B · 同组到期复习（暂缓）
                  </option>
                </select>
              </label>
              <label>
                测试类型
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  {(dimension === "AB"
                    ? ["review"]
                    : dimension === "A"
                      ? ["baseline", "review", "practice"]
                      : ["supplement", "review", "practice"]
                  ).map((k) => (
                    <option value={k} key={k}>
                      {kinds[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                题数
                <input
                  type="number"
                  min="1"
                  max="500"
                  value={requested}
                  onChange={(e) =>
                    (usesCourseTiers ? setCount : setReviewCount)(
                      Number(e.target.value),
                    )
                  }
                />
              </label>
              <label>
                批改方式
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="batch">整组批改</option>
                  <option value="instant">即时批改</option>
                </select>
              </label>
              <label>
                来源
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="">全部来源</option>
                  {Array.from(
                    new Set(
                      (boot.words || [])
                        .map((w: Row) => w.source)
                        .filter(Boolean),
                    ),
                  ).map((x) => (
                    <option key={String(x)}>{String(x)}</option>
                  ))}
                </select>
              </label>
              <label>
                学习目标
                <input
                  value={goal}
                  placeholder="全部目标"
                  onChange={(e) => setGoal(e.target.value)}
                />
              </label>
            </div>
            {unassignedOnly && (
              <p className="small notice">
                未分级词库 · 当前没有课程分级，将从符合条件的未分级词中抽题。
              </p>
            )}
            {usesCourseTiers && !unassignedOnly && (
              <>
                <fieldset className="row wrap">
                  <legend>选择学习词库</legend>
                  {courseOptions.map(([tier, name]) => (
                    <label className="check" key={tier}>
                      <input
                        type="checkbox"
                        checked={courseTiers.includes(tier)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setCourseTiers((tiers) =>
                            checked
                              ? [...tiers, tier]
                              : tiers.filter((value) => value !== tier),
                          );
                        }}
                      />
                      {tier === 5 ? `P ${name}` : `L${tier} ${name}`}
                    </label>
                  ))}
                </fieldset>
                {courseTiers.length === 0 && (
                  <p className="small notice">请至少选择一个课程等级。</p>
                )}
              </>
            )}
            <p className="small">
              A 摸底仅用有效 A 结果调整后续难度；B
              不参与。练习不改变掌握度与排期。
            </p>
            {dimension === "AB" && (
              <p className="small notice">
                仅包含已到期的维度；题数按维度题计。同词 A/B 均到期时先 B 后
                A，独立记录。无本地音频的 B 不纳入。
              </p>
            )}
            <button
              className="primary"
              disabled={!canStart}
              onClick={() =>
                void run(async () => {
                  const n = await api("/sessions", {
                    dimension,
                    count: requested,
                    mode,
                    kind,
                    filters: {
                      ...(unassignedOnly
                        ? { unassigned_only: true }
                        : usesCourseTiers
                          ? { course_tiers: courseTiers }
                          : {}),
                      source,
                      goal,
                    },
                  });
                  await refresh({ sessionUpdate: n });
                })
              }
            >
              开始 {dimension} 测试 →
            </button>
          </section>
        </details>
      )}
    </>
  );
}

function StateComparison({ preview: p }: { preview: Row }) {
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>状态</th>
              <th>当前</th>
              <th>纠正后</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["掌握度", "name"],
              ["下次复习", "due"],
              ["手动日期", "manual_due"],
              ["稳定复习间隔（日）", "stable_interval"],
              ...(p.before.initial_correct_days !== undefined ||
              p.after.initial_correct_days !== undefined
                ? [["初学巩固正确天数（共3天）", "initial_correct_days"]]
                : []),
            ].map(([label, k]) => (
              <tr key={k}>
                <td>{label}</td>
                <td>{p.before[k] ?? "未设置"}</td>
                <td>{p.after[k] ?? "未设置"}</td>
              </tr>
            ))}
            <tr>
              <td>待复核</td>
              <td>{p.before.review ? "是" : "否"}</td>
              <td>{p.after.review ? "是" : "否"}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        将重算 {p.affected.length} 条相关答题记录；
        {p.manual_preserved
          ? "保留当前手动日期。"
          : "按原测试日期重算自动排期。"}
      </p>
    </>
  );
}

function GradeCorrection({ q, run, close, done }: Row) {
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const perform = async (task: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await run(task);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const [result, setResult] = useState(
      q.result === "correct" ? "wrong" : "correct",
    ),
    [reason, setReason] = useState(""),
    [add, setAdd] = useState(false),
    [preview, setPreview] = useState<Row | null>(null);
  return (
    <Modal
      title={
        <>
          人工判定 ·{" "}
          <WordDisplay
            word={q.snapshot?.word || q.word}
            ipa={q.snapshot?.ipa ?? q.ipa}
            wordId={q.word_id || q.ipa_word_id}
          />
        </>
      }
      close={close}
      footer={
        <>
          <button onClick={close}>取消</button>
          {preview ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await api(`/questions/${q.id}/correction`, {
                    result,
                    reason,
                    add_answer: add,
                    commit: true,
                  });
                  await done();
                  close();
                })
              }
            >
              确认纠正并重算
            </button>
          ) : (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void perform(async () =>
                  setPreview(
                    await api(`/questions/${q.id}/correction`, {
                      result,
                      reason,
                      add_answer: add,
                      commit: false,
                    }),
                  ),
                )
              }
            >
              预览受影响状态
            </button>
          )}
        </>
      }
    >
      <div className="answer-comparison">
        <div>
          <small>我的答案</small>
          <p>{q.draft || q.selection || "未填写"}</p>
        </div>
        <div>
          <small>参考释义</small>
          <p>{q.snapshot?.meaning || "未提供"}</p>
        </div>
      </div>
      <p>
        原答案：{display(q.draft || q.selection)}；原始判定：
        {results[q.original_result] || q.original_result}
      </p>
      <label>
        有效评分
        <select
          value={result}
          onChange={(e) => {
            setResult(e.target.value);
            setPreview(null);
          }}
        >
          <option value="correct">正确</option>
          <option value="wrong">错误</option>
        </select>
      </label>
      <label>
        原因（可选）
        <textarea
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setPreview(null);
          }}
        />
      </label>
      {q.dimension === "A" && result === "correct" && (
        <label className="check">
          <input
            type="checkbox"
            checked={add}
            onChange={(e) => {
              setAdd(e.target.checked);
              setPreview(null);
            }}
          />
          将此表达加入后续可接受答案
        </label>
      )}
      <p className="small muted">
        保留原答题与纠正轨迹；当前手动日期优先。可在历史详情撤销。
      </p>
      {preview && <StateComparison preview={preview} />}
    </Modal>
  );
}

function Question({
  q,
  session: s,
  setSession,
  run,
  refresh,
  flushRef,
  reviewIpa,
}: Row) {
  const needsConfidence = (q.rule_version || 1) === 1;
  const [draft, setDraft] = useState(q.draft || ""),
    [confidence, setConfidence] = useState(q.confidence || ""),
    [selection, setSelection] = useState(q.selection ?? ""),
    [save, setSave] = useState("已保存"),
    [audioOK, setAudioOK] = useState(!!q.audio_ok),
    [failed, setFailed] = useState(!!q.audio_failed),
    [busy, setBusy] = useState(false);
  const autoSpeak = useAutoSpeak();
  const hideSpelling = useHideSpelling();
  useAutoSpeakEffect(
    q.word,
    q.dimension === "A" &&
      (autoSpeak.enabled || hideSpelling.hidden) &&
      s.status === "active",
    q.dimension === "A" ? `${s.id}:${q.id}:${s.status}` : undefined,
  );
  useReplayShortcut(q.word, q.dimension === "A" && s.status === "active");
  const submitting = useRef(false);
  const uncertainSubmission = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelAutosave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
  };
  const composing = useRef(false);
  const initial = useRef(true),
    generation = useRef(0),
    pending = useRef<Promise<any> | null>(null),
    audio = useRef<HTMLAudioElement>(null);
  const values = useRef({ draft, confidence, selection });
  values.current = { draft, confidence, selection };
  const persist = async () => {
    cancelAutosave();
    const seq = ++generation.current;
    setSave("正在保存…");
    const body = { ...values.current };
    const prior = pending.current;
    const task = (async () => {
      if (prior) await prior.catch(() => {});
      return await api(`/questions/${q.id}/draft`, body, "PUT");
    })();
    pending.current = task;
    try {
      await task;
      if (seq === generation.current) setSave("已保存");
    } catch (e) {
      if (seq === generation.current)
        setSave("保存失败：" + (e as Error).message);
      throw e;
    } finally {
      if (pending.current === task) pending.current = null;
    }
  };
  useEffect(() => {
    flushRef.current = persist;
    return () => {
      flushRef.current = async () => {};
    };
  }, []);
  useEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    setSave("等待保存…");
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      if (!submitting.current) void persist().catch(() => {});
    }, 500);
    return cancelAutosave;
  }, [draft, confidence, selection]);
  const submit = async (action: string) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      cancelAutosave();
      await run(async () => {
        const reconcile = async () => {
          const saved = await api(`/sessions/${s.id}`);
          const question = saved.questions.find((row: Row) => row.id === q.id);
          if (
            question?.status === "submitted" ||
            saved.cursor !== q.id ||
            (action === "later" && question?.status === "later")
          ) {
            await refresh({ sessionUpdate: saved });
            uncertainSubmission.current = false;
            return true;
          }
          uncertainSubmission.current = false;
          return false;
        };
        if (uncertainSubmission.current && (await reconcile())) return;
        if (pending.current) await pending.current;
        await persist();
        uncertainSubmission.current = true;
        try {
          const n = await api(`/questions/${q.id}/submit`, { action });
          uncertainSubmission.current = false;
          await refresh({ sessionUpdate: n });
        } catch (problem) {
          // A lost response can follow a committed answer. Reconcile with GET;
          // never overwrite the locked draft or submit a second answer event.
          try {
            if (await reconcile()) return;
          } catch {
            /* retain uncertainty */
          }
          throw problem;
        }
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const exportDraft = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            format: "vocabulary-current-draft-v1",
            qid: q.id,
            sessionid: s.id,
            ...values.current,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `当前草稿-${q.id}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const restoreDraft = (file: File) =>
    run(async () => {
      const data = JSON.parse(await file.text());
      if (
        data.format !== "vocabulary-current-draft-v1" ||
        data.qid !== q.id ||
        data.sessionid !== s.id
      )
        throw new Error(
          "草稿与当前题目或会话不匹配，请回到对应未提交题目恢复。",
        );
      if (
        typeof data.draft !== "string" ||
        typeof data.selection !== "string" ||
        !["", "certain", "vague", "guess"].includes(data.confidence)
      )
        throw new Error("草稿格式无效。");
      values.current = {
        draft: data.draft,
        selection: data.selection,
        confidence: data.confidence,
      };
      await persist();
      setDraft(data.draft);
      setSelection(data.selection);
      setConfidence(data.confidence);
    });
  const playback = async (success: boolean) => {
    if (!success) {
      setFailed(true);
      setAudioOK(false);
    }
    await run(async () => {
      const n = await api(`/questions/${q.id}/playback`, { success });
      if (success && !failed) setAudioOK(true);
      if (n.questions) setSession(n);
    });
  };
  return (
    <div className="question">
      {q.kind === "practice" && (
        <p className="notice small">学习后练习：此题不改变掌握度或复习日期。</p>
      )}
      <div className="question-top">
        <span className="eyebrow">
          {q.dimension === "A" ? "看词识义" : "听音辨词"}
        </span>
        <span
          className={save.startsWith("保存失败") ? "warning" : "small muted"}
          role="status"
        >
          {save}
        </span>
      </div>
      {q.dimension === "A" ? (
        <>
          <div className="review-controls-bar pronounce-question-bar">
            <AutoSpeakControl {...autoSpeak} />
            <HideSpellingControl {...hideSpelling} />
          </div>
          {hideSpelling.hidden ? (
            <AudioMaskWord
              word={q.word}
              resetKey={`${s.id}:${q.id}:${s.status}`}
            >
              {reviewIpa ? (
                <div className="pronounce-word-row">
                  <ReviewIpaWord
                    headingClassName="word"
                    key={`${s.id}:${q.id}:${s.status}:${reviewIpa.visible}`}
                    word={q.word}
                    ipa={q.ipa}
                    wordId={q.ipa_word_id}
                    visible={reviewIpa.visible}
                  />
                  <PronounceButton text={q.word} label="美音" />
                </div>
              ) : (
                <div className="pronounce-word-row">
                  <h2 className="word">
                    <WordDisplay
                      word={q.word}
                      ipa={q.ipa}
                      wordId={q.ipa_word_id}
                    />
                  </h2>
                  <PronounceButton text={q.word} label="美音" />
                </div>
              )}
            </AudioMaskWord>
          ) : reviewIpa ? (
            <div className="pronounce-word-row">
              <ReviewIpaWord
                headingClassName="word"
                key={`${s.id}:${q.id}:${s.status}:${reviewIpa.visible}`}
                word={q.word}
                ipa={q.ipa}
                wordId={q.ipa_word_id}
                visible={reviewIpa.visible}
              />
              <PronounceButton text={q.word} label="美音" />
            </div>
          ) : (
            <div className="pronounce-word-row">
              <h2 className="word">
                <WordDisplay word={q.word} ipa={q.ipa} wordId={q.ipa_word_id} />
              </h2>
              <PronounceButton text={q.word} label="美音" />
            </div>
          )}
          <label>
            请输入一个常用中文含义
            <textarea
              data-assoc-return=""
              autoFocus
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  event.shiftKey ||
                  event.ctrlKey ||
                  event.altKey ||
                  event.metaKey ||
                  event.defaultPrevented
                )
                  return;
                if (
                  composing.current ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229
                )
                  return;
                event.preventDefault();
                if (
                  !event.repeat &&
                  draft.trim() &&
                  (!needsConfidence || confidence)
                )
                  void submit("submit");
              }}
              placeholder="用自己的话写下词义"
            />
          </label>
          <p className="small muted">Enter 提交 · Shift + Enter 换行</p>
          {needsConfidence && (
            <fieldset>
              <legend>你有多确定？</legend>
              {confs.map(([id, label]) => (
                <label
                  className={`confidence ${confidence === id ? "selected" : ""}`}
                  key={id}
                >
                  <input
                    type="radio"
                    name={`confidence-${q.id}`}
                    value={id}
                    checked={confidence === id}
                    onChange={() => setConfidence(id)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
        </>
      ) : (
        <>
          <h2>听清发音，再选出英文词形</h2>
          {q.audio_url ? (
            <>
              <audio
                muted={SILENT_TEST}
                ref={audio}
                src={q.audio_url}
                onEnded={() => void playback(true)}
                onError={() => void playback(false)}
                preload="none"
              />
              <button
                className="audio-button"
                onClick={() => {
                  audio.current?.play().catch(() => void playback(false));
                }}
              >
                ▶ 播放美式音频
              </button>
            </>
          ) : (
            <p className="warning">本题缺少音频，不可测且不计错。</p>
          )}
          <p className="small muted">
            可以重复播放。完整播放成功后才产生有效评分。
          </p>
          {failed && (
            <p role="alert" className="alert">
              本次播放失败，此题不可测；可跳过换题后重试，即使提交或选择不会也不扣分。
            </p>
          )}
          <div className="options">
            {(q.options || []).map((option: any, i: number) => {
              const value =
                typeof option === "string"
                  ? option
                  : (option.id ?? option.word ?? option.value);
              return (
                <label
                  key={i}
                  className={selection === value ? "selected" : ""}
                >
                  <input
                    type="radio"
                    name={`option-${q.id}`}
                    checked={selection === value}
                    onChange={() => setSelection(value)}
                  />
                  <b>{String.fromCharCode(65 + i)}</b>
                  {typeof option === "string"
                    ? option
                    : option.word || option.label || option.value}
                </label>
              );
            })}
          </div>
        </>
      )}
      <div className="question-actions">
        <button
          className="primary"
          disabled={
            busy ||
            (q.dimension === "A"
              ? !draft.trim() || (needsConfidence && !confidence)
              : !selection || (!audioOK && !failed))
          }
          onClick={() => void submit("submit")}
        >
          提交答案
        </button>
        <button
          disabled={busy || (q.dimension === "B" && !audioOK && !failed)}
          onClick={() => void submit("unknown")}
        >
          不会
        </button>
        <button
          className="quiet-action"
          disabled={busy}
          onClick={() => void submit("later")}
        >
          稍后再答
        </button>
        <button
          className="text"
          disabled={busy}
          onClick={() => void submit("skip")}
        >
          跳过 / 未答
        </button>
      </div>{" "}
      {q.dimension === "A" && q.answer_version >= 2 && (
        <p className="small muted">
          不限词性，填写任一已收录的有效义项即可。多个意思可用
          {q.answer_version >= 3 ? "空格、" : ""}
          分号、逗号、顿号或换行分开，每项均需完整匹配。
        </p>
      )}
      <div className="draft-rescue">
        {save.startsWith("保存失败") && (
          <div className="alert">
            <p>当前答案尚未成功写入。可导出当前草稿，恢复后继续保存。</p>
            <button onClick={exportDraft}>导出当前草稿 JSON</button>
          </div>
        )}
        <details>
          <summary>恢复当前题目的草稿文件</summary>
          <p className="small muted">
            仅包含当前题目尚未写入的答案、确信度和选项；不包含完整学习数据。完整数据请另行导出备份。文件在本机读取，题目和会话匹配后通过普通草稿保存。
          </p>
          <input
            type="file"
            aria-label="选择当前题目草稿文件"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void restoreDraft(file);
              e.target.value = "";
            }}
          />
        </details>
      </div>
      <p className="small muted">
        无法可靠匹配的中文答案进入人工确认。不会、稍后和未答分别记录。
      </p>
    </div>
  );
}
const fields = [
  "id",
  "content_review_status",
  "audio_review_status",
  "candidate_answers",
  "case_sensitive",
  "word",
  "meaning",
  "answers",
  "layers",
  "source",
  "goal",
  "pos",
  "ipa",
  "example",
  "example_zh",
  "collocations",
  "confusables",
  "audio_id",
  "license",
  "audio_attribution",
  "content_provenance",
  "confusables_status",
];
function Importer({ run, refresh, notify }: Row) {
  const [text, setText] = useState(""),
    [format, setFormat] = useState("json"),
    [mapping, setMapping] = useState<Row>({}),
    [preview, setPreview] = useState<Row | null>(null),
    [choices, setChoices] = useState<Row>({}),
    [uploads, setUploads] = useState<Row[]>([]),
    [done, setDone] = useState<Row | null>(null);
  const invalidate = () => {
    setPreview(null);
    setDone(null);
    setChoices({});
  };
  const importText = () => {
    if (format !== "json") return text;
    try {
      const rows = JSON.parse(text);
      if (!Array.isArray(rows)) return text;
      return JSON.stringify(
        rows.map((r: Row) => {
          const name = String(r.audio_path || "")
            .split(/[\\/]/)
            .pop();
          const found = uploads.find((a) => a.filename === name);
          return found ? { ...r, audio_id: found.id } : r;
        }),
      );
    } catch {
      return text;
    }
  };
  return (
    <>
      <p className="eyebrow">YOUR OWN WORD COLLECTION</p>
      <h1>让词库有据可查</h1>
      <p className="muted">
        先预览，再确认导入。重复导入保留学习记录；冲突由你决定。
      </p>
      <section className="panel">
        <h2>1. 选择词库文件</h2>
        <div className="row">
          <select
            aria-label="文件格式"
            value={format}
            onChange={(e) => {
              setFormat(e.target.value);
              invalidate();
            }}
          >
            <option value="json">JSON</option>
            <option value="csv">UTF-8 CSV</option>
          </select>
          <input
            type="file"
            aria-label="选择词库文件"
            accept=".json,.csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f)
                void run(async () => {
                  setText(await f.text());
                  setFormat(f.name.endsWith(".csv") ? "csv" : "json");
                  invalidate();
                });
            }}
          />
        </div>
        <label>
          文件内容
          <textarea
            rows={9}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              invalidate();
            }}
            placeholder="导入自己的词库内容"
          />
        </label>
        <p className="small muted">
          JSON 使用记录数组；CSV 使用
          UTF-8。answers、layers、collocations、confusables 多值字段使用 JSON
          数组文本；CSV 需转义引号。基础难度层级填 1 / 2 /
          3（对应旧三档难度，与看板中的 L1–L4 课程分类独立）。
        </p>
        <details>
          <summary>字段映射（目标字段 → 源列名）</summary>
          <div className="form-grid">
            {fields.map((f) => (
              <label key={f}>
                {f}
                <input
                  value={mapping[f] || ""}
                  placeholder={f}
                  onChange={(e) => {
                    setMapping({ ...mapping, [f]: e.target.value });
                    invalidate();
                  }}
                />
              </label>
            ))}
          </div>
        </details>
        <div className="row">
          <button
            className="primary"
            disabled={!text.trim()}
            onClick={() =>
              void run(async () => {
                setPreview(
                  await api("/import/preview", {
                    text: importText(),
                    format,
                    mapping: {
                      ...Object.fromEntries(fields.map((f) => [f, f])),
                      ...Object.fromEntries(
                        Object.entries(mapping).filter(([, v]) => v),
                      ),
                    },
                  }),
                );
                setDone(null);
              })
            }
          >
            检查并预览
          </button>
          <button
            onClick={() => {
              setText("");
              setMapping({});
              invalidate();
            }}
          >
            取消本次导入
          </button>
        </div>
      </section>
      {preview && (
        <section className="panel">
          <h2>2. 检查导入结果</h2>
          <p>
            新增 {preview.counts?.new || 0} · 重复{" "}
            {preview.counts?.duplicate || 0} · 冲突{" "}
            {preview.counts?.conflict || 0} · 无效{" "}
            {preview.counts?.invalid || 0}
          </p>
          {(preview.records || []).some((r: Row) => r.status === "invalid") && (
            <button
              onClick={() => {
                const errors = preview.records
                  .filter((r: Row) => r.status === "invalid")
                  .map((r: Row) => ({
                    line: r.line,
                    word: r.row?.word || "",
                    error: r.error || "无效条目",
                  }));
                const url = URL.createObjectURL(
                  new Blob(
                    [
                      JSON.stringify(
                        { format: "vocabulary-import-errors-v1", errors },
                        null,
                        2,
                      ),
                    ],
                    { type: "application/json" },
                  ),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = "词库导入错误清单.json";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              导出错误清单 JSON
            </button>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>行号</th>
                  <th>词条</th>
                  <th>状态 / 说明</th>
                  <th>冲突处理</th>
                </tr>
              </thead>
              <tbody>
                {(preview.records || []).map((r: Row) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>
                      <WordDisplay
                        word={r.row?.word || display(r.row)}
                        ipa={r.row?.ipa}
                      />
                    </td>
                    <td>
                      {
                        (
                          {
                            new: "新增",
                            duplicate: "重复",
                            conflict: "冲突",
                            invalid: "无效",
                          } as Row
                        )[r.status]
                      }
                      <small>{r.error || display(r.conflicts || "")}</small>
                      {r.matches && <pre>{display(r.matches)}</pre>}
                      {r.conflicts?.length > 0 && (
                        <details>
                          <summary>比较已有值与导入值</summary>
                          {r.conflicts.map((k: string) => (
                            <p className="small" key={k}>
                              {k}：{display(r.existing?.[k])} →{" "}
                              {display(r.row?.[k])}
                            </p>
                          ))}
                        </details>
                      )}
                    </td>
                    <td>
                      {r.status === "conflict" && (
                        <select
                          aria-label={`第 ${r.line} 行 ${r.row?.word || "词条"} 的冲突处理`}
                          value={choices[r.line] || ""}
                          onChange={(e) =>
                            setChoices({ ...choices, [r.line]: e.target.value })
                          }
                        >
                          <option value="">请选择</option>
                          <option value="keep">保留已有值</option>
                          <option value="replace">替换冲突内容</option>
                          <option value="separate">另存词条</option>
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">
            更新不重置掌握度、历史、手动计划与未完成会话。无效行不会导入，可修正后重试；本次确认只提交有效项。
          </p>
          <button
            className="primary"
            disabled={
              (preview.records || []).every(
                (r: Row) => r.status === "invalid",
              ) ||
              (preview.records || []).some(
                (r: Row) => r.status === "conflict" && !choices[r.line],
              )
            }
            onClick={() =>
              void run(async () => {
                setDone(
                  await api("/import/commit", {
                    text: importText(),
                    format,
                    mapping: {
                      ...Object.fromEntries(fields.map((f) => [f, f])),
                      ...Object.fromEntries(
                        Object.entries(mapping).filter(([, v]) => v),
                      ),
                    },
                    choices,
                  }),
                );
                setPreview(null);
                await refresh();
                notify("词库已导入，已有学习记录保留。");
              })
            }
          >
            确认导入有效项
          </button>
        </section>
      )}
      {done && (
        <section className="panel">
          <h2>导入已完成</h2>
          <pre>{display(done)}</pre>
        </section>
      )}
      <section className="panel">
        <details>
          <summary>本地音频管理（B暂缓，保留原功能）</summary>{" "}
          <h2>本地音频上传</h2>
          <p>
            先上传音频，再预览词库。JSON 词条的 audio_path
            文件名与已上传文件名相同时，自动关联对应
            audio_id。仅上传有权使用的本地美式发音。将返回的 audio_id
            填入词条后再预览导入。
          </p>
          <input
            type="file"
            aria-label="上传本地音频"
            accept="audio/*"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              void run(async () => {
                for (const f of files) {
                  const item = await upload("/audio", f);
                  setUploads((prev) => [
                    ...prev.filter((a) => a.filename !== f.name),
                    { ...item, filename: f.name },
                  ]);
                  setPreview(null);
                }
              });
            }}
          />
          {uploads.map((a, i) => (
            <div className="review-row" key={i}>
              <div>
                <strong>{a.filename}</strong>
                <small>audio_id：{a.id}</small>
              </div>
              <audio
                muted={SILENT_TEST}
                controls
                preload="none"
                src={`/api/audio/${a.id}`}
              />
            </div>
          ))}
          <p className="small muted">
            可播放仅说明解码成功，不等同于来源、许可和发音质量已核验。
          </p>
        </details>
      </section>
    </>
  );
}
function History({ run, refresh, boot }: Row) {
  const timezone = boot.settings?.timezone || "Asia/Shanghai";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(
    new Date(),
  );
  const [card, setCard] = useState<Row | null>(null);
  const [rows, setRows] = useState<Row[]>([]),
    [query, setQuery] = useState(""),
    [date, setDate] = useState(today),
    [dimension, setDimension] = useState(""),
    [result, setResult] = useState(""),
    [status, setStatus] = useState(""),
    [correction, setCorrection] = useState<Row | null>(null),
    [newResult, setNewResult] = useState("correct"),
    [reason, setReason] = useState(""),
    [add, setAdd] = useState(false),
    [preview, setPreview] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [pendingWord, setPendingWord] = useState<string | null>(null);
  const perform = async (task: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await run(task);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const updateWord = async (wordId: string) => {
    const patch = await refresh({ wordId });
    if (patch) {
      setPendingWord(null);
    } else setPendingWord(wordId);
  };
  const [page, setPage] = useState(1),
    [size, setSize] = useState(50);
  const [meta, setMeta] = useState({ page: 1, pages: 1, total: 0, groups: 0 });
  const [fetching, setFetching] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const filters = JSON.stringify([
    date,
    query,
    dimension,
    result,
    status,
    size,
  ]);
  const prior = useRef(filters);
  useEffect(() => {
    if (prior.current !== filters) {
      prior.current = filters;
      if (page !== 1) {
        setPage(1);
        return;
      }
    }
    let cancelled = false;
    setFetching(true);
    setLoadError("");
    const params = new URLSearchParams({
      date,
      query,
      dimension,
      result,
      status,
      page: String(page),
      size: String(size),
    });
    const timer = setTimeout(
      () => {
        api("/history/page?" + params)
          .then((r) => {
            if (cancelled) return;
            setRows(r.rows);
            setMeta(r);
            if (r.page !== page) setPage(r.page);
          })
          .catch((e) => {
            if (!cancelled) setLoadError(e.message);
          })
          .finally(() => {
            if (!cancelled) setFetching(false);
          });
      },
      query ? 180 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [filters, page, retry, boot.sessions]);
  const filtered = rows;
  const grouped = groupHistory(filtered);
  const cardAllowed = new Set(
    (boot.words || []).filter((w: Row) => w.can_card).map((w: Row) => w.id),
  );
  const cardIds = grouped
    .map((g) => g.wordId)
    .filter((id): id is string => Boolean(id && cardAllowed.has(id)));
  return (
    <>
      <p className="eyebrow">EVERY ANSWER HAS A HISTORY</p>
      <h1>学习历史</h1>
      {pendingWord && (
        <button onClick={() => void perform(() => updateWord(pendingWord))}>
          重试更新当前历史
        </button>
      )}
      <p className="muted">
        默认回顾今天，同一词条合并展示；每次答题和纠正记录都保留。
      </p>
      <section className="panel">
        <div className="row wrap">
          <input
            placeholder="搜索词条"
            aria-label="搜索历史词条"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <input
            type="date"
            aria-label="提交日期"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <button aria-pressed={date === today} onClick={() => setDate(today)}>
            今天
          </button>
          <button aria-pressed={!date} onClick={() => setDate("")}>
            全部日期
          </button>
          <select
            aria-label="维度"
            value={dimension}
            onChange={(e) => setDimension(e.target.value)}
          >
            <option value="">全部维度</option>
            <option>A</option>
            <option>B</option>
          </select>
          <select
            aria-label="结果"
            value={result}
            onChange={(e) => setResult(e.target.value)}
          >
            <option value="">全部结果</option>
            {Object.entries(results).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            aria-label="状态"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">全部会话状态</option>
            <option value="active">进行中</option>
            <option value="paused">已暂停</option>
            <option value="ended">已结束</option>
          </select>
          <a className="button" href="/api/export/history.csv" download>
            导出完整历史 CSV
          </a>
        </div>
        <p className="small muted">
          CSV 仅供阅读分析，不含音频，不能代替完整备份。
        </p>
        <p role="status">
          当前筛选：{meta.groups} 个词条 · {meta.total} 条记录
        </p>
        <div className="row wrap history-pages">
          <label>
            每页{" "}
            <select
              aria-label="历史每页词数"
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
            >
              {[20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n} 词
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={fetching || meta.page <= 1}
            onClick={() => setPage(meta.page - 1)}
          >
            上一页
          </button>
          <span>
            {meta.page} / {meta.pages}
          </span>
          <button
            disabled={fetching || meta.page >= meta.pages}
            onClick={() => setPage(meta.page + 1)}
          >
            下一页
          </button>
          {fetching && <span role="status">正在读取…</span>}
        </div>
        {loadError && (
          <p role="alert">
            {loadError}{" "}
            <button onClick={() => setRetry((n) => n + 1)}>重试读取</button>
          </p>
        )}
        {!filtered.length ? (
          fetching || loadError ? null : (
            <div className="empty">没有符合条件的学习记录。</div>
          )
        ) : (
          grouped.map((group) => (
            <article className="history-item" key={group.key}>
              <div className="title-row">
                <div>
                  <strong>
                    <WordDisplay
                      word={
                        group.latest.word ||
                        group.latest.snapshot?.word ||
                        "未揭晓词条"
                      }
                      ipa={group.latest.snapshot?.ipa ?? group.latest.ipa}
                      wordId={group.wordId || undefined}
                    />
                  </strong>
                  <p className="small muted">
                    最近匹配记录：
                    <time
                      title={
                        group.latest.submitted_at ||
                        group.latest.created_at ||
                        ""
                      }
                    >
                      {formatHistoryTime(
                        group.latest.submitted_at || group.latest.created_at,
                      )}
                    </time>{" "}
                    ·{" "}
                    {group.latest.graded
                      ? group.latest.assessment === "self_review"
                        ? `快速复习自评·${group.latest.result === "correct" ? "会" : group.latest.result === "unknown" ? "不会" : "未选择"}`
                        : results[group.latest.result] || group.latest.result
                      : "未批改"}{" "}
                    · 共 {group.records.length} 条匹配记录
                  </p>
                </div>
                <button
                  className="study-button study-button-open"
                  disabled={!group.wordId || !cardAllowed.has(group.wordId)}
                  title={
                    !group.wordId || !cardAllowed.has(group.wordId)
                      ? "请先完成本组测试并批改后查看，避免提前泄题"
                      : undefined
                  }
                  onClick={() =>
                    void perform(async () =>
                      setCard(await api(`/words/${group.wordId}/card`)),
                    )
                  }
                >
                  查看学习卡片
                </button>
              </div>
              <details>
                <summary>
                  查看本词答题与纠正记录（{group.records.length} 条）
                  {group.records.some((r) => r.result === "pending")
                    ? " · 含待人工确认"
                    : ""}
                </summary>
                {group.records.map((r) => (
                  <div className="history-item" key={r.id}>
                    <div className="title-row">
                      <div>
                        <span className="tag">
                          {r.dimension} ·{" "}
                          {r.assessment === "self_review"
                            ? "快速复习·自评"
                            : kinds[r.kind] || r.kind}
                        </span>
                        <p className="small muted">
                          <time title={r.submitted_at || r.at || ""}>
                            {formatHistoryTime(r.submitted_at || r.at)}
                          </time>{" "}
                          ·{" "}
                          {r.graded ? results[r.result] || r.result : "未批改"}{" "}
                          · 原始：
                          {results[r.original_result] ||
                            r.original_result ||
                            "—"}
                        </p>
                      </div>
                      {r.graded && (
                        <button
                          disabled={
                            !!r.audio_failed ||
                            r.result === "unmeasurable" ||
                            (r.assessment === "self_review" && !r.self_choice)
                          }
                          title={
                            r.audio_failed || r.result === "unmeasurable"
                              ? "音频失败或不可测题不能改为评分证据，请重新测试。"
                              : undefined
                          }
                          onClick={() => {
                            setCorrection(r);
                            setNewResult(
                              r.result === "correct"
                                ? r.assessment === "self_review"
                                  ? "unknown"
                                  : "wrong"
                                : "correct",
                            );
                            setReason("");
                            setAdd(false);
                            setPreview(null);
                          }}
                        >
                          人工确认 / 纠正
                        </button>
                      )}
                    </div>
                    <p className="small">
                      答案：{display(r.draft || r.selection)}
                      {(r.rule_version || 1) === 1 && (
                        <>
                          {" "}
                          · 确信度：
                          {(
                            {
                              certain: "确定",
                              vague: "模糊",
                              guess: "猜测",
                            } as Row
                          )[r.confidence] || "—"}
                        </>
                      )}
                    </p>
                    <details>
                      <summary>原题快照、状态变化与纠正轨迹</summary>
                      <pre>
                        {display({
                          snapshot: r.snapshot,
                          before: r.state_before,
                          after: r.state_after,
                        })}
                      </pre>
                      {(r.audio_failed || r.result === "unmeasurable") && (
                        <p className="small warning">
                          音频失败或不可测题不能改为评分证据，请重新测试。
                        </p>
                      )}
                      {(r.corrections || []).map((c: Row) => (
                        <div className="review-row" key={c.id}>
                          <pre>{display(c)}</pre>
                          {!c.undone && !c.is_undo && !c.undo_of && (
                            <button
                              disabled={busy}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    "撤销纠正并按原事件日期重算？轨迹仍保留。",
                                  )
                                )
                                  void perform(async () => {
                                    await api(`/corrections/${c.id}/undo`, {});
                                    await updateWord(r.word_id);
                                  });
                              }}
                            >
                              撤销纠正
                            </button>
                          )}
                        </div>
                      ))}
                    </details>
                  </div>
                ))}
              </details>
            </article>
          ))
        )}
      </section>
      {card && (
        <CardViewer
          card={card}
          wordState={boot.words.find((word: Row) => word.id === card.id)}
          ids={cardIds}
          setCard={setCard}
          close={() => setCard(null)}
          run={run}
          refresh={refresh}
          Modal={Modal}
        />
      )}
      {correction && (
        <Modal
          title={
            <>
              人工判定 ·{" "}
              <WordDisplay
                word={correction.word || correction.snapshot?.word || "词条"}
                ipa={correction.snapshot?.ipa ?? correction.ipa}
                wordId={correction.word_id || correction.ipa_word_id}
              />
            </>
          }
          close={() => setCorrection(null)}
          footer={
            <>
              {" "}
              {preview ? (
                <>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await api(`/questions/${correction.id}/correction`, {
                          result: newResult,
                          ...(correction.assessment === "self_review"
                            ? {
                                expected_revision:
                                  correction.correction_revision,
                              }
                            : {}),
                          reason,
                          add_answer: add,
                          commit: true,
                        });
                        setCorrection(null);
                        await updateWord(correction.word_id);
                      })
                    }
                  >
                    确认纠正并重算
                  </button>
                </>
              ) : (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () =>
                      setPreview(
                        await api(`/questions/${correction.id}/correction`, {
                          result: newResult,
                          ...(correction.assessment === "self_review"
                            ? {
                                expected_revision:
                                  correction.correction_revision,
                              }
                            : {}),
                          reason,
                          add_answer: add,
                          commit: false,
                        }),
                      ),
                    )
                  }
                >
                  预览受影响状态
                </button>
              )}
            </>
          }
        >
          <div className="answer-comparison">
            <div>
              <small>我的答案</small>
              <p>
                {correction.assessment === "self_review"
                  ? `快速复习自评：${correction.self_choice === "know" ? "会" : correction.self_choice === "unknown" ? "不会" : "未选择"}`
                  : correction.draft || correction.selection || "未填写"}
              </p>
            </div>
            <div>
              <small>参考释义</small>
              <p>{correction.snapshot?.meaning || "未提供"}</p>
            </div>
          </div>
          <label>
            最终结果
            <select
              value={newResult}
              onChange={(e) => {
                setNewResult(e.target.value);
                setPreview(null);
              }}
            >
              <option value="correct">正确</option>
              <option
                value={
                  correction.assessment === "self_review" ? "unknown" : "wrong"
                }
              >
                {correction.assessment === "self_review"
                  ? "不会（自评）"
                  : "错误"}
              </option>
            </select>
          </label>
          <label>
            纠正理由（可选）
            <textarea
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setPreview(null);
              }}
              rows={3}
            />
          </label>
          {correction.assessment !== "self_review" &&
            correction.dimension === "A" &&
            newResult === "correct" && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={add}
                  onChange={(e) => {
                    setAdd(e.target.checked);
                    setPreview(null);
                  }}
                />
                将此中文表达加入后续可接受答案，不批量重判历史
              </label>
            )}
          <p className="small muted">
            按原日期重放，保留手动日期。过期计划显示为逾期。
          </p>
          {preview && (
            <>
              <h3>重算预览</h3>
              <StateComparison preview={preview} />
            </>
          )}
        </Modal>
      )}
    </>
  );
}
function Backup({ settings, run, refresh, notify, onRestore }: Row) {
  const [intervals, setIntervals] = useState<number[]>(
      settings.intervals || [1, 3, 7, 14],
    ),
    [timezone, setTimezone] = useState(settings.timezone || "Asia/Shanghai"),
    [preview, setPreview] = useState<Row | null>(null),
    [restoreFile, setRestoreFile] = useState<File | null>(null),
    [previewBusy, setPreviewBusy] = useState(false),
    [snapshot, setSnapshot] = useState(""),
    [confirm, setConfirm] = useState(false);
  useEffect(() => {
    setIntervals(settings.intervals || [1, 3, 7, 14]);
    setTimezone(settings.timezone || "Asia/Shanghai");
  }, [settings]);
  return (
    <>
      <p className="eyebrow">KEEP YOUR PROGRESS SAFE</p>
      <h1>备份与设置</h1>
      <div className="notice small">
        本地保存不等于自动永久备份。删除数据目录或磁盘损坏可能丢失记录，请定期导出完整备份到你选定的目录。
      </div>
      <p className="muted">
        完整备份带走词库、学习记录、未完成会话和实际本地音频。
      </p>
      <div className="grid two backup-grid">
        <section className="panel">
          <h2>导出完整备份</h2>
          <p>下载校验包，另存到你控制的安全位置。</p>
          <a className="button primary" href="/api/backup" download>
            下载完整 ZIP 备份
          </a>
          <a className="button" href="/api/backup?migration=true" download>
            迁移备份（含单词详解）
          </a>
          <p className="small muted">
            换机请选迁移备份，在新版 V1
            中预览并核对详解数量。普通备份不主动打包本机独立详解文件。两种备份都含个人记录，请妥善保管。
          </p>
          <BackupReminder settings={settings} />
        </section>
        <section className="panel backup-restore">
          <h2>从完整备份恢复</h2>
          <p>先校验再预览。全量替换前保留快照；失败回滚。</p>
          <label htmlFor="backup-restore-file">1. 选择 ZIP 文件</label>
          <input
            type="file"
            aria-label="选择完整备份文件"
            id="backup-restore-file"
            accept=".zip"
            disabled={previewBusy}
            onChange={(e) => {
              setRestoreFile(e.target.files?.[0] ?? null);
              setPreview(null);
              setConfirm(false);
            }}
          />
          <button
            disabled={!restoreFile || previewBusy}
            onClick={() => {
              if (!restoreFile || previewBusy) return;
              setPreview(null);
              setConfirm(false);
              setPreviewBusy(true);
              void run(async () =>
                setPreview(await upload("/restore/preview", restoreFile)),
              ).finally(() => setPreviewBusy(false));
            }}
          >
            2. 预览备份
          </button>
          {preview && (
            <>
              <h3>核对备份预览</h3>
              <p>备份时间：{preview.manifest.created_at}</p>
              <p>
                {preview.manifest.lesson_count
                  ? "内含单词详解 " +
                    preview.manifest.lesson_count +
                    " 份，将随学习库一起恢复。"
                  : "本备份未附详解。恢复后将使用本机独立详解文件（若有）。"}
              </p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>内容</th>
                      <th>数量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(preview.manifest.counts || {}).map(
                      ([k, v]) => (
                        <tr key={k}>
                          <td>
                            {(
                              {
                                word: "词条",
                                version: "词库版本",
                                audio: "本地音频",
                                question: "题目与草稿",
                                session: "学习会话",
                                correction: "评分纠正",
                                plan: "手动计划",
                                setting: "设置",
                                ipa_edit: "个人音标修改历史",
                                exposure: "学习与揭晓记录",
                              } as Row
                            )[k] || k}
                          </td>
                          <td>{String(v)}</td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
              <p className="small muted">
                已通过版本、完整性、词条关联与实际音频校验。将完整替换当前数据，不合并备份。
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={confirm}
                  onChange={(e) => setConfirm(e.target.checked)}
                />
                我确认用此备份完整替换当前数据
              </label>
              <div className="row">
                <button
                  className="primary"
                  disabled={!confirm}
                  onClick={() =>
                    void run(async () => {
                      const r = await api("/restore/commit", {
                        token: preview.token,
                        confirmed: true,
                      });
                      setSnapshot(r.snapshot);
                      setPreview(null);
                      await onRestore();
                      notify("恢复完成；恢复前快照已保留。");
                    })
                  }
                >
                  3. 确认恢复
                </button>
                <button onClick={() => setPreview(null)}>取消</button>
              </div>
            </>
          )}
          {snapshot && (
            <div className="notice">
              <p>恢复前快照：{snapshot}</p>
              <button
                onClick={() => {
                  if (window.confirm("撤回刚才的恢复，回到恢复前快照？"))
                    void run(async () => {
                      await api("/restore/undo", { snapshot, confirmed: true });
                      setSnapshot("");
                      await onRestore();
                      notify("已撤回至恢复前快照。");
                    });
                }}
              >
                撤回本次恢复
              </button>
            </div>
          )}
        </section>
      </div>
      <section className="panel">
        <h2>复习排期</h2>
        <div className="form-grid">
          {intervals.map((v, i) => (
            <label key={i}>
              {levels[i + 1]} · {i === 3 ? "旧版会话间隔（日）" : "间隔（日）"}
              <input
                type="number"
                min="1"
                max="365"
                value={v}
                onChange={(e) =>
                  setIntervals(
                    intervals.map((n, j) =>
                      j === i ? Number(e.target.value) : n,
                    ),
                  )
                }
              />
            </label>
          ))}
          <label>
            本地日历时区
            <input
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
            />
          </label>
        </div>
        <p className="small muted">
          新版 A 达到稳定掌握后从 14 天开始，每次跨日到期复习答对增加 1
          天；答错或不会回到未掌握。稳定掌握输入框仅用于旧版会话及 B
          历史规则。只影响后续有效作答，不追改历史。时区决定新证据的同日 /
          另一天边界。
        </p>
        <button
          className="primary"
          disabled={intervals.some(
            (n) => !Number.isInteger(n) || n < 1 || n > 365,
          )}
          onClick={() =>
            void run(async () => {
              const saved = await api(
                "/settings",
                { intervals, timezone },
                "PUT",
              );
              await refresh({ settings: saved });
              notify("设置已保存，仅影响后续作答。");
            })
          }
        >
          保存设置
        </button>
      </section>
    </>
  );
}
function Modal({
  title,
  close,
  children,
  className,
  footer,
}: {
  title: React.ReactNode;
  close: () => void;
  children: React.ReactNode;
  className?: string;
  footer?: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => {
      ref.current?.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      className={footer ? `editor-dialog ${className || ""}` : className}
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (
          !ref.current ||
          (e.target as HTMLElement).closest("dialog") !== ref.current
        )
          return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
          return;
        }
        if (e.key !== "Tab") return;
        const controls = Array.from(
          ref.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), details > summary:first-of-type, [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.getClientRects().length > 0);
        const first = controls[0],
          last = controls.at(-1);
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.stopPropagation();
        e.preventDefault();
        close();
      }}
    >
      <div className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        <button aria-label="关闭对话框" onClick={close}>
          ×
        </button>
      </div>
      {footer ? (
        <>
          <div className="editor-dialog-body">{children}</div>
          <div className="editor-dialog-footer row wrap">{footer}</div>
        </>
      ) : (
        children
      )}
    </dialog>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
