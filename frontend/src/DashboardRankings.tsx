import { useEffect, useState } from "react";
import { api, results } from "./api";
import { CardViewer } from "./LearningCard";
type Row = Record<string, any>;
const levels = ["未测试", "未掌握", "不稳定", "基本掌握", "稳定掌握"];
const metrics = [
  ["wrong", "答错最多"],
  ["unknown", "不会最多"],
  ["learning", "学习次数最多"],
  ["pending", "人工确认最多"],
];
export function DashboardRankings({
  revision,
  reload,
  words,
  run,
  refresh,
  Modal,
}: Row) {
  const [metric, setMetric] = useState("wrong"),
    [scope, setScope] = useState("stable"),
    [period, setPeriod] = useState("all"),
    [limit, setLimit] = useState(10);
  const [data, setData] = useState<Row | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [retry, setRetry] = useState(0),
    [card, setCard] = useState<Row | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api(
      `/dashboard/rankings?metric=${metric}&scope=${scope}&period=${period}&limit=${limit}`,
    )
      .then((value) => {
        if (!cancelled) setData(value);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message || "榜单读取失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [metric, scope, period, limit, revision, reload, retry]);
  return (
    <section className="panel dashboard-rankings">
      <h2>重点关注词汇</h2>
      <p className="muted">
        回顾已稳定掌握、以前却容易出错的词，再加深一次印象。
      </p>
      <div className="word-filters">
        <label>
          榜单
          <select
            aria-label="词汇榜单"
            value={metric}
            onChange={(e) => setMetric(e.target.value)}
          >
            {metrics.map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          当前掌握范围
          <select
            aria-label="榜单掌握范围"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="stable">稳定掌握</option>
            <option value="all">全部词</option>
            <option value="unstable">尚未稳定掌握</option>
          </select>
        </label>
        <label>
          作答时间
          <select
            aria-label="榜单时间"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          >
            <option value="all">全部历史</option>
            <option value="30">近30天</option>
          </select>
        </label>
        <label>
          显示数量
          <select
            aria-label="榜单数量"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          >
            <option value={10}>前10</option>
            <option value={20}>前20</option>
          </select>
        </label>
      </div>
      {error ? (
        <p role="alert">
          {error}{" "}
          <button onClick={() => setRetry((n) => n + 1)}>重试榜单</button>
        </p>
      ) : !data ? (
        <p role="status">正在读取榜单…</p>
      ) : (
        <div className={loading ? "is-loading" : undefined}>
          <p className="small muted" role={loading ? "status" : undefined}>
            {loading
              ? "正在更新榜单…"
              : `符合条件 ${data.matched} 词，显示 ${data.items.length} 词。次数、总学习次数和最近学习日期均按所选时间范围统计。`}
          </p>
          {!data.items.length ? (
            <div className="empty">
              当前范围没有符合条件的词，可以切换榜单或掌握范围。
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>单词</th>
                    <th>榜单次数</th>
                    <th>不会 / 总学习次数</th>
                    <th>当前掌握度</th>
                    <th>最近学习</th>
                    {metric === "pending" && <th>最后待确认题的当前结果</th>}
                    <th>学习卡片</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row: Row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.word}</strong>
                      </td>
                      <td>{row[metric]}</td>
                      <td>
                        {row.unknown} / {row.learning}
                        {row.self_review > 0 && (
                          <small>其中自评 {row.self_review} 次</small>
                        )}
                      </td>
                      <td>{levels[row.level || 0]}</td>
                      <td>{row.last_day || "日期未记录"}</td>
                      {metric === "pending" && (
                        <td>
                          {results[row.last_pending_result] ||
                            row.last_pending_result ||
                            "暂无"}
                        </td>
                      )}
                      <td>
                        <button
                          disabled={!row.can_card}
                          title={
                            row.can_card
                              ? "打开对应学习卡片"
                              : "请先完成本组测试并批改"
                          }
                          onClick={() =>
                            void run(async () =>
                              setCard(await api(`/words/${row.id}/card`)),
                            )
                          }
                        >
                          查看学习卡片
                        </button>
                        {!row.can_card && <small>本组未结算或尚未解锁</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <p className="muted small">
        学习次数按已提交并批改的 A
        题计数，含学习后练习；查看卡片不计。答错按纠正后的有效结果，“不会”按原始选择，曾需人工确认按题去重。重复提交、纠正和撤销不叠加次数。
      </p>
      {card && (
        <CardViewer
          card={card}
          wordState={words.find((w: Row) => w.id === card.id)}
          ids={(data?.items || [])
            .filter((w: Row) => w.can_card)
            .map((w: Row) => w.id)}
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
