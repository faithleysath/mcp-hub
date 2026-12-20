#!/usr/bin/env node
import { existsSync, readFileSync, lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  dir,
  prepare,
  attachOrStart,
  control,
  save,
  pair,
  mount,
  vault,
  backend,
  publish,
  type Mount,
} from "@mcp-hub/node-core";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
const [cmd, op, id, ...args] = process.argv.slice(2);
const input = createInterface({
  input: process.stdin,
  output: new Writable({
    write(_c, _e, done) {
      done();
    },
  }),
  terminal: !!process.stdin.isTTY,
});
const lines = input[Symbol.asyncIterator]();
async function secret(prompt: string) {
  if (process.stdin.isTTY) process.stderr.write(prompt + "：");
  const line = await lines.next();
  if (process.stdin.isTTY) process.stderr.write("\n");
  if (line.done || !line.value) throw Error("input");
  return line.value.trim();
}
const device = join(dir, "device.json"),
  config = join(dir, "mounts.json"),
  enabled = join(dir, "bilibili");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
async function main() {
  if (["auth", "pair", "mount", "doctor", "run"].includes(cmd)) prepare();
  if (cmd === "pair" && !op) {
    if (existsSync(device)) throw Error("paired");
    const d = await pair(await secret("配对码"));
    save(device, JSON.stringify(d));
    console.log("已配对", d.deviceId);
    return;
  }
  const password = async () =>
    backend() === "file" ? secret("加密文件口令") : undefined;
  if (cmd === "auth" && id === "bilibili") {
    if (
      op === "set" &&
      (!args.length || args.join(" ") === "--confirm-encrypted-file")
    ) {
      const cookie = await secret("Cookie");
      const pass = args.length
        ? await secret("确认使用加密文件，口令至少 12 位")
        : await password();
      if (existsSync(enabled) && args.length && backend() !== "file")
        throw Error("clear first");
      await vault("set", cookie, pass);
      if ((await vault("get", "", pass)) !== cookie) throw Error("write");
      save(enabled, "1");
      console.log("已保存");
      return;
    }
    if (op === "clear") {
      await vault("clear");
      rmSync(enabled, { force: true });
      console.log("已清除");
      return;
    }
    if (op === "status") {
      console.log(
        backend(),
        existsSync(enabled) && (await vault("get", "", await password()))
          ? "已配置"
          : "未配置",
      );
      return;
    }
  }
  if (cmd === "status" || cmd === "stop" || cmd === "reload") {
    console.log(await control(cmd));
    return;
  }
  if (cmd === "run") {
    const handle = await attachOrStart(password);
    input.close();
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
      process.once(signal, () => void handle.detach());
    console.log("已挂接本机 Core");
    await handle.closed;
    return;
  }
  const mounts: Mount[] = existsSync(config)
    ? mount.array().parse(read(config))
    : [];
  if (cmd === "mount") {
    if (op === "list") {
      for (const m of mounts) console.log(m.id, m.tools.join(","));
      return;
    }
    if (!id) throw Error("id");
    const next = mounts.filter((m) => m.id !== id);
    if (op === "add") {
      const [names, ...target] = args;
      next.push(
        mount.parse({
          id,
          tools: names.split(","),
          target:
            target.length === 1 && target[0].startsWith("http:")
              ? target[0]
              : target,
        }),
      );
    } else if (op !== "remove") throw Error("op");
    save(config, JSON.stringify(next));
    return;
  }
  if (cmd === "doctor") {
    console.log(
      process.version,
      backend(),
      existsSync(device) ? "已配对" : "未配对",
    );
    for (const path of [dir, device, config, join(dir, "core.lock")])
      if (existsSync(path)) {
        const st = lstatSync(path);
        console.log(path, (st.mode & 0o777).toString(8));
        if (st.isSymbolicLink() || st.mode & 0o077) throw Error("permissions");
      }
    if (Number(process.versions.node.split(".")[0]) < 24) throw Error("node");
    console.log("可发布工具", (await publish(mounts, false)).tools.length);
    return;
  }
  console.error(
    "pair | auth set/status/clear bilibili | mount add ID TOOL,... URL或命令 | mount remove ID | mount list | run | status | reload | stop | doctor",
  );
  process.exitCode = 2;
}
try {
  await main();
} catch {
  console.error("操作失败，请检查输入、设备配对、锁和钥匙串。");
  process.exitCode = 1;
} finally {
  input.close();
}
