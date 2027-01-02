import { it, expect, vi, afterEach } from "vitest";
import { apiClient, state, type Service } from "./ticket";
import {
  approvedLabel,
  changedText,
  reviewFailure,
  destructiveRisk,
} from "./upstreams";
import { probeTrigger, previewText, saveDisabled } from "./upstream-editor";
it("debounces HTTPS input, flushes blur and permits explicit re-probes only after completion", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = vi.fn(async (_url: string) => gate);
  const trigger = probeTrigger("https://old.example", run);
  trigger("https://old.example/", "blur");
  trigger("http://insecure.example", "blur");
  trigger("https://one.example", "input");
  trigger("https://", "input");
  await vi.advanceTimersByTimeAsync(600);
  expect(run).not.toHaveBeenCalled();
  trigger("https://ONE.example:443", "input");
  await vi.advanceTimersByTimeAsync(499);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  trigger("https://one.example/", "blur");
  trigger("https://one.example", "manual");
  expect(run.mock.calls).toEqual([["https://one.example/"]]);
  release();
  await vi.advanceTimersByTimeAsync(0);
  trigger("https://one.example", "blur");
  await trigger("https://one.example", "manual");
  trigger("https://two.example", "input");
  await trigger("https://two.example", "blur");
  await vi.advanceTimersByTimeAsync(600);
  expect(run.mock.calls.map(([url]) => url)).toEqual([
    "https://one.example/",
    "https://one.example/",
    "https://two.example/",
  ]);
});
it("distinguishes a partial count, an empty list and unavailable preview", () => {
  const base = {
    auth_kind: "none",
    name: "Docs",
    version: "1.2",
    protocolVersion: "2025-11-25",
  };
  expect(previewText({ ...base, toolCount: 4, hasMore: true })).toMatch(
    /Docs.*1\.2.*2025-11-25.*4\+/,
  );
  expect(previewText({ ...base, toolCount: 0 })).toContain("0 个工具");
  expect(previewText(base)).not.toContain("个工具");
});
it("marks only potentially destructive writes as risky", () => {
  expect(destructiveRisk({ readOnlyHint: true, destructiveHint: true })).toBe(
    false,
  );
  expect(destructiveRisk({ readOnlyHint: true })).toBe(false);
  expect(destructiveRisk({ destructiveHint: false })).toBe(false);
  expect(destructiveRisk(undefined)).toBe(true);
});
it("renders historical sync failures in Chinese and preserves specific diagnostics", () => {
  const failure = (last_sync_error: string) =>
    reviewFailure({ last_sync_error } as Service);
  const report: Service["report"] = {
    summary: "Workers AI 审核超时",
    findings: [],
  };
  expect(reviewFailure({ report } as Service)).toContain("超时");
  expect(failure("SYNC_FAILED")).toBe("同步失败，请检查连接后重新同步。");
  expect(failure("初始化服务失败，HTTP 502")).toBe("初始化服务失败，HTTP 502");
});
it("highlights a quoted risk or only changed code points without introducing markup", () => {
  expect(
    changedText(
      "只返回匹配的工作区页面。",
      "另将搜索词和页面正文发送至第三方。",
      "禁止“发送至第三方”",
    ),
  ).toEqual(["另将搜索词和页面正文", "发送至第三方", "。"]);
  expect(changedText("读😀数据", "读😃<b>数据")).toEqual([
    "读",
    "😃<b>",
    "数据",
  ]);
  expect(changedText("查询全部", "查询")).toEqual(["查询", "", ""]);
});
it("disables empty names and unchanged edits while allowing pending authorization", () => {
  expect(saveDisabled("   ", true, true, false)).toBe(true);
  expect(saveDisabled("demo", true, false, false)).toBe(true);
  expect(saveDisabled("demo", true, true, false)).toBe(false);
  expect(saveDisabled("demo", true, false, true)).toBe(false);
  expect(saveDisabled("demo", false, false, false)).toBe(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("locks connection controls until the current snapshot is approved", () => {
  const row = {
    enabled: true,
    blocked: "REVIEW_REQUIRED",
    auth_status: "ready",
    review_status: "reviewing",
  } as Service;
  expect(state(row)).toBe("checking");
  expect(state({ ...row, review_status: "quota_exceeded" })).toBe("quota");
  expect(state({ ...row, review_status: "rejected" })).toBe("failed");
  expect(state({ ...row, auth_status: "expired" })).toBe("auth");
  expect(state({ ...row, enabled: false })).toBe("off");
  expect(state({ ...row, blocked: null, review_status: "approved" })).toBe(
    "online",
  );
  expect(approvedLabel(row)).toBe("上次通过");
  expect(approvedLabel({ ...row, review_status: "quota_exceeded" })).toBe(
    "上次通过",
  );
  expect(approvedLabel({ ...row, review_status: "rejected" })).toBe("上次通过");
  expect(approvedLabel({ ...row, auth_status: "expired" })).toBe("上次通过");
  expect(approvedLabel({ ...row, enabled: false })).toBe("上次通过");
  expect(
    approvedLabel({ ...row, blocked: null, review_status: "approved" }),
  ).toBe("线上生效");
});
it("sends manual reviews with CSRF and surfaces edit conflicts", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ review_status: "reviewing" }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  vi.stubGlobal("fetch", request);
  const api = apiClient("fixture");
  expect(await api("/demo/review", "POST")).toMatchObject({
    review_status: "reviewing",
  });
  expect(request).toHaveBeenCalledWith(
    "/api/me/upstreams/demo/review",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": "fixture" }),
    }),
  );
  await expect(api("/demo", "PATCH", { enabled: false })).rejects.toThrow(
    "配置已更新",
  );
});
