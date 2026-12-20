import { execFile } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  lstatSync,
  chmodSync,
  renameSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
export const dir = join(homedir(), ".mcp-hub");
export function prepare() {
  mkdirSync(dir, { mode: 0o700, recursive: true });
  if (!lstatSync(dir).isDirectory()) throw Error("directory");
  chmodSync(dir, 0o700);
}
export function save(path: string, data: string | Buffer) {
  const tmp = path + "." + randomBytes(8).toString("hex");
  writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
}
export function lock() {
  const path = join(dir, "core.lock");
  writeFileSync(path, String(process.pid), { mode: 0o600, flag: "wx" });
  const release = () => {
    process.off("exit", release);
    rmSync(path, { force: true });
  };
  process.once("exit", release);
  return release;
}
function pipe(program: string, args: string[], input = "") {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      program,
      args,
      { timeout: 30000, maxBuffer: 65536, windowsHide: true },
      (err, out, stderr) => {
        if (
          err ||
          /SecKeychain.*:|could not be found|unknown command/i.test(stderr)
        )
          reject(Error("keychain"));
        else resolve(out.trim());
      },
    );
    child.stdin!.on("error", () => reject(Error("stdin")));
    child.stdin!.end(input);
  });
}
export function seal(text: string, password: string) {
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    scryptSync(password, salt, 32),
    iv,
  );
  return Buffer.concat([
    salt,
    iv,
    cipher.update(text),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
export function open(data: Buffer, password: string) {
  const cipher = createDecipheriv(
    "aes-256-gcm",
    scryptSync(password, data.subarray(0, 16), 32),
    data.subarray(16, 28),
  );
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([
    cipher.update(data.subarray(28, -16)),
    cipher.final(),
  ]).toString();
}
const encrypted = join(dir, "credentials.enc"),
  dpapi = join(dir, "credentials.dpapi");
export const backend = () =>
  existsSync(encrypted)
    ? "file"
    : process.platform === "darwin"
      ? "security"
      : process.platform === "win32"
        ? "DPAPI"
        : "secret-tool";
export async function vault(
  op: "set" | "get" | "clear",
  value = "",
  password?: string,
) {
  if (
    op === "set" &&
    (!/^[\x20-\x7e]{1,8192}$/.test(value) ||
      !/(?:^|;\s*)SESSDATA=[^;]+/.test(value))
  )
    throw Error("cookie");
  if (password !== undefined || existsSync(encrypted)) {
    if (op === "clear") {
      rmSync(encrypted, { force: true });
      return "";
    }
    if (!password || password.length < 12) throw Error("password");
    if (op === "set") {
      save(encrypted, seal(value, password));
      return "";
    }
    return open(readFileSync(encrypted), password);
  }
  const data = Buffer.from(value).toString("base64");
  let out = "";
  if (process.platform === "darwin") {
    const command =
      op === "get"
        ? "find-generic-password"
        : op === "clear"
          ? "delete-generic-password"
          : "add-generic-password -U";
    const line =
      command +
      " -s mcp-hub -a bilibili" +
      (op === "set" ? " -w " + data : op === "get" ? " -w" : "") +
      "\n";
    if (Buffer.byteLength(line) > 4095)
      throw Error("钥匙串命令超过 4095 字节，请只粘贴核心 B 站 Cookie 字段");
    out = await pipe("/usr/bin/security", ["-i"], line);
  } else if (process.platform === "win32") {
    if (op === "clear") {
      rmSync(dpapi, { force: true });
      return "";
    }
    const method = op === "set" ? "Protect" : "Unprotect";
    out = await pipe(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}([Convert]::FromBase64String([Console]::In.ReadToEnd()),$null,'CurrentUser'))`,
      ],
      op === "set" ? data : readFileSync(dpapi, "utf8"),
    );
    if (op === "set") save(dpapi, out);
  } else
    out = await pipe(
      "secret-tool",
      [
        ...(op === "set"
          ? ["store", "--label=MCP Hub"]
          : [op === "get" ? "lookup" : "clear"]),
        "service",
        "mcp-hub",
        "profile",
        "bilibili",
      ],
      data,
    );
  if (op !== "get") return "";
  const cookie = Buffer.from(out, "base64").toString();
  if (!cookie.includes("SESSDATA=")) throw Error("keychain");
  return cookie;
}
