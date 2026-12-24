import { $, button, el, input, row, confirmButton, vault } from "./ui";
import { models, upstreams } from "../../shared/models";
import { api } from "./account";
export const catalogInfo = () =>
  Array.from(
    $<HTMLTemplateElement>("#services").content.querySelectorAll("a"),
  ).map((a) => ({
    slug: a.dataset.slug!,
    title: a.textContent.trim(),
    link: a.cloneNode(true),
    count: a.dataset.count!,
  }));
export function toggle(
  label: string,
  active: boolean,
  change: () => Promise<void>,
) {
  const b = button("", change);
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", String(active));
  b.setAttribute("aria-label", label);
  return b;
}
export async function settings(
  root: HTMLElement,
  draft?: { models: Record<string, string>; ttl: string },
) {
  const [health, config] = await Promise.all([
    api("/api/me/services"),
    api("/api/me/config"),
  ]);
  const pending = draft ?? {
    models: { ...config.models },
    ttl: String(config.file_ttl_sec),
  };
  const applySwitch = async (patch: object) => {
    await api("/api/me/config", "PUT", { ...config, ...patch });
    await settings(root, pending);
  };
  const title = row(
    el("h2", "服务状态"),
    button("重新检查 ↗", () => settings(root), "plain blue"),
  );
  title.classList.add("spread");
  const healthList = el("div", "", "health");
  for (const s of catalogInfo()) {
    const line = el("div", "", "healthrow"),
      active = config.services[s.slug]?.enabled !== false;
    const ok = health[s.slug]?.ok,
      media = s.slug === "bilibili" ? health.hk_media?.ok : true;
    line.append(
      s.link,
      el(
        "span",
        !active ? "已关闭" : !ok ? "服务异常" : !media ? "媒体异常" : "在线",
        "tag status " + (active && ok && media ? "online" : ""),
      ),
      el("small", s.count + " 个工具"),
      toggle(s.title, active, async () => {
        await applySwitch({
          services: {
            ...config.services,
            [s.slug]: { ...config.services[s.slug], enabled: !active },
          },
        });
      }),
    );
    healthList.append(line);
  }
  const providers = el("div", "", "health");
  const titles = {
    workers_ai: "Workers AI",
    r2: "Cloudflare R2",
    hk_media: "香港媒体",
    elevenlabs: "ElevenLabs",
  };
  for (const key of upstreams) {
    const state = health[key],
      active = config.upstreams[key] !== false;
    const line = el("div", "", "healthrow");
    line.append(
      el("strong", titles[key]),
      el(
        "span",
        !active ? "已关闭" : state?.ok ? "就绪" : "异常",
        "tag status " + (active && state?.ok ? "online" : ""),
      ),
      el("small", (state?.latency_ms ?? "—") + " ms"),
      toggle(titles[key], active, async () => {
        await applySwitch({
          upstreams: { ...config.upstreams, [key]: !active },
        });
      }),
    );
    providers.append(line);
  }
  const grid = el("div", "", "model-grid");
  const labels = {
    summary: "文本摘要",
    vision: "图片理解",
    embedding: "文本向量化",
    rerank: "文档重排",
    transcription: "语音转写",
  };
  for (const key of Object.keys(models) as (keyof typeof models)[]) {
    const label = el("label", labels[key]),
      select = el("select");
    for (const model of models[key]) select.append(new Option(model, model));
    select.value = pending.models[key];
    select.onchange = () => {
      pending.models[key] = select.value;
    };
    label.append(select);
    grid.append(label);
  }
  const ttl = input("默认保留秒数", pending.ttl);
  ttl.oninput = () => {
    pending.ttl = ttl.value;
  };
  ttl.type = "number";
  ttl.min = "60";
  ttl.max = "2592000";
  ttl.required = true;
  const retention = el("label", "默认保留时间（秒）");
  retention.append(ttl);
  grid.append(
    retention,
    button(
      "保存设置",
      async () => {
        if (!ttl.reportValidity()) return;
        await api("/api/me/config", "PUT", {
          ...config,
          models: pending.models,
          file_ttl_sec: ttl.valueAsNumber,
        });
        await settings(root);
      },
      "primary",
    ),
  );
  const locker = el("section", "", "locker"),
    store = health.storage;
  const progress = el("progress");
  progress.max = store.max_bytes;
  progress.value = store.used_bytes;
  progress.setAttribute("aria-label", "储物柜使用量");
  const panel = el("details"),
    list = el("div"),
    upload = el("input");
  upload.type = "file";
  upload.setAttribute("aria-label", "选择小文件");
  panel.append(
    el("summary", "文件与短链管理"),
    row(
      upload,
      button("上传 ≤ 4 MiB", async () => {
        const f = upload.files?.[0];
        if (!f || !f.size || f.size > 4194304)
          throw Error("请选择不超过 4 MiB 的文件");
        await api(
          "/api/me/files?name=" + encodeURIComponent(f.name),
          "POST",
          f,
        );
        await settings(root);
      }),
    ),
    list,
  );
  async function refresh(cursor = "") {
    const page = await api(
      "/api/me/files" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
    );
    list.replaceChildren();
    for (const f of page.items) {
      const path = "/api/me/files/" + f.file_id,
        block = el("details");
      block.append(
        el("summary", f.name + " · " + f.size_bytes + " B"),
        el("small", new Date(f.expires_at).toLocaleString() + " 到期"),
        row(
          confirmButton("创建短链", async () => {
            const { link } = await api(path + "/links", "POST", {});
            await refresh(cursor);
            list.prepend(vault(link.url));
          }),
          confirmButton("删除文件", async () => {
            await api(path, "DELETE");
            await settings(root);
          }),
        ),
      );
      for (const l of f.links)
        block.append(
          row(
            el(
              "small",
              l.filename + " · " + new Date(l.expires_at).toLocaleString(),
            ),
            confirmButton("撤销短链", async () => {
              await api("/api/me/file-links/" + l.link_id, "DELETE");
              await refresh(cursor);
            }),
          ),
        );
      list.append(block);
    }
    if (!page.items.length) list.append(el("p", "暂无文件"));
    if (cursor) list.append(button("返回首页", () => refresh()));
    if (page.next_cursor)
      list.append(button("下一页", () => refresh(page.next_cursor)));
  }
  panel.ontoggle = () => {
    if (panel.open)
      refresh().catch(() =>
        list.replaceChildren(el("p", "暂时无法读取储物柜")),
      );
    else list.replaceChildren();
  };
  locker.append(
    el("h2", "临时储物柜"),
    el(
      "small",
      store.file_count +
        " / " +
        store.max_files +
        " 个文件 · " +
        (store.used_bytes / 1048576).toFixed(2) +
        " MiB / 10 GiB",
    ),
    progress,
    panel,
  );
  root.replaceChildren(
    title,
    healthList,
    el("h2", "上游健康与开关", "group-title"),
    providers,
    el("h2", "默认模型与保留时间", "group-title"),
    grid,
    locker,
  );
}
