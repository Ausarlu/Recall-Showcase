import { useEffect, useState } from "react";
import { api } from "./api";
import { DashboardRankings } from "./DashboardRankings";

type Counts = { total: number; levels: number[]; manual_stable: number };
type Summary = {
  today: {
    day: string;
    new: number;
    review: number;
    total: number;
    other: number;
    self_review?: number;
    refresh_after: number;
  };
  total: Counts;
  tiers: (Counts & { tier: number })[];
  phrases?: Counts;
  unassigned: Counts;
  excluded_cards: number;
};
const names = ["未测试", "未掌握", "不稳定", "基本掌握", "稳定掌握"];
const titles = [
  "",
  "高频日常基础",
  "综合中级",
  "高级与 C1 相关",
  "商务与实用专题",
];
const order = [4, 3, 2, 1, 0];
const number = (n: number) => n.toLocaleString("zh-CN");
const percent = (n: number, total: number) =>
  total ? `${((n / total) * 100).toFixed(1)}%` : "0.0%";

function Progress({
  counts,
  tier,
  onSelect,
}: {
  counts: Counts;
  tier: string;
  onSelect: (tier: string, level: number) => void;
}) {
  return (
    <>
      <div
        className="dashboard-bar"
        role="group"
        aria-label={order
          .map((n) => `${names[n]} ${counts.levels[n]} 个`)
          .join("，")}
      >
        {order.map(
          (n) =>
            counts.levels[n] > 0 && (
              <button
                type="button"
                onClick={() => onSelect(tier, n)}
                aria-label={`查看${tier === "all" ? "全库" : tier === "unassigned" ? "未分层" : tier === "5" ? "短语与表达" : "L" + tier}${names[n]} ${counts.levels[n]} 个词元`}
                key={n}
                className={`dashboard-level-${n}`}
                style={{ width: `${(counts.levels[n] / counts.total) * 100}%` }}
                title={`${names[n]}：${number(counts.levels[n])}`}
              />
            ),
        )}
      </div>
      <div className="dashboard-legend">
        {order.map((n) => (
          <button
            key={n}
            onClick={() => onSelect(tier, n)}
            aria-label={`筛选${tier === "all" ? "全库" : tier === "unassigned" ? "未分层" : tier === "5" ? "短语与表达" : "L" + tier}${names[n]}`}
          >
            <i className={`dashboard-level-${n}`} />
            {names[n]} <strong>{number(counts.levels[n])}</strong>
          </button>
        ))}
      </div>
    </>
  );
}

export function Dashboard({
  revision,
  onSelect,
  words,
  run,
  refresh,
  Modal,
}: Record<string, any>) {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [promptMsg, setPromptMsg] = useState("");
  async function copyWritingPrompt() {
    setPromptMsg("");
    try {
      const [recent, phrases] = await Promise.all([
        api("/listening/playlist?scope=recent&limit=4"),
        api("/listening/playlist?scope=phrases&limit=2"),
      ]);
      const picked = [
        ...(recent.items || []).slice(0, 3),
        ...(phrases.items || []).slice(0, 2),
      ].map((x: Record<string, any>) => `${x.word}（${x.meaning}）`);
      if (!picked.length) {
        setPromptMsg("暂无近期学习词可抽取。");
        return;
      }
      const prompt = `我正在准备剑桥 C1 Advanced (CAE) 与日常/外贸商务沟通。请用下面这 ${picked.length} 个我近期学过的词和短语，给我出 1 道 80–120 词的实用微写作题目（如外贸客户邮件或职场观点回复），并在我写完后按 CAE 维度帮我逐句润色：\n\n${picked.map((w, i) => `${i + 1}. ${w}`).join("\n")}`;
      await navigator.clipboard.writeText(prompt);
      setPromptMsg(
        `已复制 ${picked.length} 个近期词的写作 Prompt，直接粘贴给在线 Gemini 即可练笔！`,
      );
      setTimeout(() => setPromptMsg(""), 4500);
    } catch {
      setPromptMsg("生成或复制写作 Prompt 失败，请稍后重试。");
    }
  }
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api("/dashboard")
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message || "统计读取失败，请重试。");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [revision, reload]);
  useEffect(() => {
    const visibleRefresh = () => {
      if (document.visibilityState === "visible") setReload((n) => n + 1);
    };
    document.addEventListener("visibilitychange", visibleRefresh);
    window.addEventListener("focus", visibleRefresh);
    return () => {
      document.removeEventListener("visibilitychange", visibleRefresh);
      window.removeEventListener("focus", visibleRefresh);
    };
  }, []);
  useEffect(() => {
    if (!data?.today.refresh_after) return;
    const timer = window.setTimeout(
      () => {
        if (document.visibilityState === "visible") setReload((n) => n + 1);
      },
      Math.max(1000, data.today.refresh_after - Date.now() + 100),
    );
    return () => window.clearTimeout(timer);
  }, [data?.today.refresh_after, reload]);
  return (
    <section className="dashboard" aria-busy={loading}>
      <div className="title-row">
        <div>
          <h1>数据看板</h1>
          <p className="muted">看看已经积累了多少，再稳稳向前。</p>
        </div>
        <div className="row wrap">
          <button
            type="button"
            className="study-button"
            onClick={() => void copyWritingPrompt()}
            title="抽取近期刚学的词与短语，一键拼好 CAE/商务微写作 Prompt 粘给在线 Gemini"
          >
            📋 抽词练写 Prompt
          </button>
          <button disabled={loading} onClick={() => setReload((n) => n + 1)}>
            {loading ? "读取统计…" : "刷新统计"}
          </button>
        </div>
      </div>
      {promptMsg && (
        <p className="notice small" role="status">
          {promptMsg}
        </p>
      )}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <p>当前统计未更新，请点击刷新重试。</p>
        </div>
      )}
      {!data && loading && <p role="status">正在读取掌握进度…</p>}
      {data && (
        <>
          <section className="panel dashboard-today">
            <h2>
              今日学习成果 <span className="small muted">{data.today.day}</span>
            </h2>
            <p className="small muted">
              其中快速复习自评涉及 {data.today.self_review || 0}{" "}
              词，与中文输入测试区分。
            </p>
            <div className="dashboard-today-counts">
              <div>
                <strong>{number(data.today.new)}</strong>
                <span>新学词</span>
              </div>
              <div>
                <strong>{number(data.today.review)}</strong>
                <span>复习词</span>
              </div>
              <div>
                <strong>{number(data.today.total)}</strong>
                <span>合计词数（去重）</span>
              </div>
            </div>
            <p className="small muted">
              仅计已提交并批改的 A
              题。新学指首次学习日，复习沿用原题类型；同词可能同时在两项中，合计按并集去重。另有{" "}
              {data.today.other} 个词仅作练习或复测。
            </p>
          </section>
          <section className="panel dashboard-overall">
            <h2>全库掌握进度</h2>
            <div className="dashboard-score">
              <strong>{number(data.total.levels[4])}</strong>
              <span> / {number(data.total.total)} 个词元稳定掌握</span>
              <b>{percent(data.total.levels[4], data.total.total)}</b>
            </div>
            <Progress counts={data.total} tier="all" onSelect={onSelect} />
            <p className="muted small">
              稳定掌握中含 {number(data.total.manual_stable)} 个手动标记词。
            </p>
          </section>
          <section className="panel dashboard-courses">
            <h2>四层课程进度</h2>
            <p className="muted">
              按当前 A 模式掌握度统计；L4 是并行专题，无须等学完 L3。
            </p>
            {data.tiers.map((row) => (
              <article className="dashboard-course" key={row.tier}>
                <div className="dashboard-course-title">
                  <h3>
                    <span>L{row.tier}</span> {titles[row.tier]}
                  </h3>
                  <div>
                    <strong>{percent(row.levels[4], row.total)}</strong>
                    <span>
                      {number(row.levels[4])} / {number(row.total)} 稳定掌握
                    </span>
                  </div>
                </div>
                <Progress
                  counts={row}
                  tier={String(row.tier)}
                  onSelect={onSelect}
                />
                <p className="muted small">
                  {row.total === 0
                    ? "这个课程层级暂时没有已分配词元。"
                    : `稳定掌握中含 ${number(row.manual_stable)} 个手动标记词。`}
                </p>
              </article>
            ))}
            {data.unassigned.total > 0 && (
              <div className="dashboard-course">
                <h3>未分层 · {number(data.unassigned.total)} 个词元</h3>
                <Progress
                  counts={data.unassigned}
                  tier="unassigned"
                  onSelect={onSelect}
                />
              </div>
            )}
          </section>
          {data.phrases && data.phrases.total > 0 && (
            <section className="panel dashboard-courses">
              <h2>短语与表达进度（P 轨）</h2>
              <p className="muted">
                独立于万词主词元统计，覆盖高频短语动词、CAE 话语表达与强搭配。
              </p>
              <article className="dashboard-course">
                <div className="dashboard-course-title">
                  <h3>
                    <span>P</span> 高频短语与表达
                  </h3>
                  <div>
                    <strong>
                      {percent(data.phrases.levels[4], data.phrases.total)}
                    </strong>
                    <span>
                      {number(data.phrases.levels[4])} /{" "}
                      {number(data.phrases.total)} 稳定掌握
                    </span>
                  </div>
                </div>
                <Progress counts={data.phrases} tier="5" onSelect={onSelect} />
                <p className="muted small">
                  稳定掌握中含 {number(data.phrases.manual_stable)}{" "}
                  个手动标记项。
                </p>
              </article>
            </section>
          )}
          <DashboardRankings
            revision={revision}
            reload={reload}
            words={words}
            run={run}
            refresh={refresh}
            Modal={Modal}
          />
          <p className="muted small">
            按独立词元的主卡统计，派生词分别计数；{number(data.excluded_cards)}{" "}
            张比较词形或拼写变体附属卡不重复计入。手动标记计入稳定掌握，不代表有答题成绩。
          </p>
        </>
      )}
    </section>
  );
}
