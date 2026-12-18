export async function api(
  path: string,
  data?: unknown,
  method = "POST",
): Promise<any> {
  const options: RequestInit =
    data === undefined
      ? {}
      : {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        };
  const response = await fetch("/api" + path, options);
  const text = await response.text();
  let result: any;
  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    throw new Error("本地服务返回了无法读取的响应，请检查服务状态。");
  }
  if (!response.ok)
    throw new Error(
      typeof result.detail === "string"
        ? result.detail
        : JSON.stringify(result.detail || result.error || result),
    );
  return result;
}
export async function upload(path: string, file: File): Promise<any> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch("/api" + path, { method: "POST", body });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      typeof result.detail === "string"
        ? result.detail
        : JSON.stringify(result.detail || result),
    );
  return result;
}
export const display = (value: unknown): string =>
  value == null || value === ""
    ? "待补充"
    : typeof value === "string"
      ? value
      : JSON.stringify(value);
export const results: Record<string, string> = {
  correct: "正确",
  wrong: "错误",
  unknown: "不会",
  pending: "待人工确认",
  unanswered: "未完成",
  unmeasurable: "不可测",
};
export const kinds: Record<string, string> = {
  baseline: "A摸底",
  supplement: "B补充",
  review: "到期复习",
  practice: "学习后练习",
};
