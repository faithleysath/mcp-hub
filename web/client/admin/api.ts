export async function api(path: string, method = "GET", data = {}) {
  let res;
  try {
    res = await fetch("/api/admin/" + path, {
      method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", "X-Admin-CSRF": "1" },
      body: method === "GET" ? undefined : JSON.stringify(data),
    });
    if (
      res.status === 403 ||
      res.status === 401 ||
      !res.status ||
      (res.ok && !res.headers.get("Content-Type")?.includes("application/json"))
    )
      throw Error();
  } catch {
    throw Error("Access 会话过期或网络中断，请刷新重新鉴权");
  }
  if (!res.ok)
    throw Error(
      res.status === 400
        ? "请检查输入范围"
        : res.status === 404
          ? "记录不存在或已撤销"
          : "服务暂不可用",
    );
  return res.json();
}
