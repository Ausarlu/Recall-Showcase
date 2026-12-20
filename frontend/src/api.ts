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
  return request(path, options);
}

export class RejectedRequest extends Error {}
async function request(path: string, options: RequestInit) {
  let response: Response;
  let result: any;
  try {
    response = await fetch("/api" + path, options);
    result = await response.json();
  } catch {
    throw new Error(
      options.method
        ? "未收到保存确认。请检查本机服务并核对记录后再试。"
        : "无法读取数据，请检查本机服务是否已启动。",
    );
  }
  if (!response.ok) {
    const Failure = response.status >= 500 ? Error : RejectedRequest;
    throw new Failure(
      typeof result.detail === "string"
        ? result.detail
        : "请求未完成，请核对输入并重试。",
    );
  }
  return result;
}
export async function upload(path: string, file: File): Promise<any> {
  const body = new FormData();
  body.append("file", file);
  return request(path, { method: "POST", body });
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
