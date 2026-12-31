import { sql } from "../../shared/d1";
import { Buffer } from "node:buffer";
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import type { SafeAccountDto, QrPollDto } from "../../shared/app-account-types";
import type { Env } from "../env";
import { createLeasePort, dbNow, type Lease } from "./leases";
import type { AccountSlug } from "../../shared/services";

type Identity<C> = {
  account_id: string;
  display_name: string | null;
  credentials: C;
};
type Revision = { binding_epoch: number; row_version: number };
type Account = Revision &
  Omit<SafeAccountDto, "connected"> & {
    credentials_enc: string | null;
    last_refreshed_at: number | null;
  };
type Attempt = {
  status: QrPollDto["status"] | "starting";
  secret_enc: string | null;
  next_poll_at: number;
  expires_at: number;
  base_binding_epoch: number;
  result_json: string | null;
};
type Poll<C, Q> =
  | { status: "new" | "scanned" | "expired" | "failed"; secret?: Q }
  | { status: "confirmed"; identity: Identity<C> };
type Schema<T> = { parse(value: unknown): T };
const superseded = "SUPERSEDED_BY_NEWER_LOGIN";
const pending = sql`status IN ('starting','new','scanned')`;
const alive = sql`EXISTS(SELECT 1 FROM web_sessions WHERE session_hash=owner_hash AND expires_at>${dbNow})`;
const safe = (a: Account): SafeAccountDto => ({
  connected: a.session_status === "active",
  session_status: a.session_status,
  auth_method: a.auth_method ?? null,
  account_id: a.account_id,
  display_name: a.display_name,
  connected_at: a.connected_at,
  last_verified_at: a.last_verified_at,
  last_error_code: a.last_error_code,
});
function vault<T>(
  master: Buffer,
  slug: string,
  purpose: "credentials" | "qr" | "flow",
  schema: Schema<T>,
  namespace = "mcp-hub/app",
) {
  const domain = JSON.stringify([namespace, slug, purpose, 1]);
  const key = Buffer.from(
    hkdfSync("sha256", master, Buffer.from(namespace), Buffer.from(domain), 32),
  );
  const aad = (id: unknown[]) => Buffer.from(JSON.stringify([domain, ...id]));
  return {
    seal(value: T, ...id: unknown[]) {
      try {
        const iv = randomBytes(12),
          c = createCipheriv("aes-256-gcm", key, iv);
        c.setAAD(aad(id));
        return (
          "1." +
          Buffer.concat([
            iv,
            c.update(Buffer.from(JSON.stringify(schema.parse(value)))),
            c.final(),
            c.getAuthTag(),
          ]).toString("base64")
        );
      } catch {
        throw Error("INVALID_CREDENTIAL");
      }
    },
    open(data: string, ...id: unknown[]) {
      try {
        const bytes = Buffer.from(data.slice(2), "base64");
        if (data !== "1." + bytes.toString("base64") || bytes.length <= 28)
          throw Error();
        const c = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        c.setAAD(aad(id));
        c.setAuthTag(bytes.subarray(-16));
        return schema.parse(
          JSON.parse(
            Buffer.concat([
              c.update(bytes.subarray(12, -16)),
              c.final(),
            ]).toString(),
          ),
        );
      } catch {
        throw Error("CREDENTIAL_UNAVAILABLE");
      }
    },
  };
}
export function upstreamVault<T>(
  env: Env,
  id: string,
  schema: Schema<T>,
  purpose: "credentials" | "flow" = "credentials",
) {
  const raw = env.CREDENTIAL_ENC_KEY ?? "",
    master = Buffer.from(raw, "base64");
  if (master.length !== 32 || master.toString("base64") !== raw)
    throw Error("VAULT_UNAVAILABLE");
  return vault(master, id, purpose, schema, "mcp-hub/upstream");
}
export const cleanExpiredAuthSessions = (db: D1Database) =>
  sql`DELETE FROM app_auth_sessions WHERE expires_at<=${dbNow}`
    .prepare(db)
    .run();
export function vaultConfigured(env: Env) {
  return !!env.CREDENTIAL_ENC_KEY;
}
export function createAppAccountPort<C, Q>(
  env: Pick<Env, "DB" | "CREDENTIAL_ENC_KEY">,
  slug: AccountSlug,
  schemas: { credentials: Schema<C>; qr: Schema<Q> },
) {
  const db = env.DB,
    raw = env.CREDENTIAL_ENC_KEY ?? "",
    master = Buffer.from(raw, "base64");
  if (master.length !== 32 || master.toString("base64") !== raw)
    throw Error("VAULT_UNAVAILABLE");
  const permanent = vault(master, slug, "credentials", schemas.credentials),
    temporary = vault(master, slug, "qr", schemas.qr);
  const init = () =>
    sql`INSERT OR IGNORE INTO app_accounts(slug,updated_at) VALUES(${slug},${dbNow})`.prepare(
      db,
    );
  async function read() {
    let row = await sql`SELECT * FROM app_accounts WHERE slug=${slug}`
      .prepare(db)
      .first<Account>();
    if (!row) {
      await init().run();
      row = await sql`SELECT * FROM app_accounts WHERE slug=${slug}`
        .prepare(db)
        .first<Account>();
    }
    if (!row) throw Error("ACCOUNT_UNAVAILABLE");
    return row;
  }
  const retire = (condition = sql`1`) =>
    sql`UPDATE app_auth_sessions SET status='failed',secret_enc=NULL,result_json=${JSON.stringify(superseded)},updated_at=${dbNow} WHERE slug=${slug} AND ${pending} AND ${condition}`.prepare(
      db,
    );
  async function replace(
    epoch: number,
    user: Identity<C>,
    qr?: { owner: string; id: string; claim: number },
  ) {
    const enc = permanent.seal(user.credentials, epoch + 1, user.account_id);
    const match = sql`EXISTS(SELECT 1 FROM app_accounts WHERE slug=${slug} AND credentials_enc=${enc})`;
    const guard = qr
      ? sql`AND EXISTS(SELECT 1 FROM app_auth_sessions WHERE slug=${slug} AND owner_hash=${qr.owner} AND attempt_id=${qr.id} AND base_binding_epoch=${epoch} AND status IN ('new','scanned') AND next_poll_at=${qr.claim} AND expires_at>${dbNow} AND ${alive})`
      : sql``;
    const update =
      sql`UPDATE app_accounts SET binding_epoch=binding_epoch+1,row_version=row_version+1,session_status='active',auth_method=${qr ? "qr" : "cookie"},credentials_enc=${enc},account_id=${user.account_id},display_name=${user.display_name},connected_at=${dbNow},last_verified_at=${dbNow},last_refreshed_at=NULL,last_error_code=NULL,updated_at=${dbNow} WHERE slug=${slug} AND binding_epoch=${epoch} ${guard}`.prepare(
        db,
      );
    // The fresh ciphertext ties consumption to this batch even if the CAS affected zero rows.
    const finish = qr
      ? sql`UPDATE app_auth_sessions SET status='confirmed',secret_enc=NULL,result_json=${JSON.stringify({ binding_epoch: epoch + 1 })},updated_at=${dbNow} WHERE slug=${slug} AND attempt_id=${qr.id} AND ${match}`.prepare(
          db,
        )
      : retire(match);
    const [result] = await db.batch([update, finish]);
    return result?.meta.changes === 1;
  }
  async function startQr(
    owner: string,
    start: () => Promise<{ secret: Q; url: string; expiresAt?: number }>,
    ttl = 180000,
  ) {
    const id = crypto.randomUUID();
    await db.batch([
      init(),
      retire(),
      sql`INSERT INTO app_auth_sessions(slug,attempt_id,owner_hash,base_binding_epoch,status,expires_at,next_poll_at,updated_at) SELECT slug,${id},${owner},binding_epoch,'starting',${dbNow}+${ttl},0,${dbNow} FROM app_accounts WHERE slug=${slug}`.prepare(
        db,
      ),
    ]);
    const { secret, url, expiresAt } = await start();
    const expires_at =
      await sql`UPDATE app_auth_sessions SET secret_enc=${temporary.seal(secret, id, owner)},expires_at=min(expires_at,${expiresAt ?? Number.MAX_SAFE_INTEGER}),status='new',updated_at=${dbNow} WHERE slug=${slug} AND owner_hash=${owner} AND attempt_id=${id} AND status='starting' AND expires_at>${dbNow} AND ${alive} RETURNING expires_at`
        .prepare(db)
        .first<number>("expires_at");
    if (!expires_at) throw Error(superseded);
    return { attempt_id: id, url, expires_at };
  }
  async function pollQr(
    owner: string,
    id: string,
    poll: (secret: Q) => Promise<Poll<C, Q>>,
  ): Promise<QrPollDto> {
    const where = sql`slug=${slug} AND owner_hash=${owner} AND attempt_id=${id} AND ${alive}`;
    const claimed =
      await sql`UPDATE app_auth_sessions SET next_poll_at=${dbNow}+30000,updated_at=${dbNow} WHERE ${where} AND status IN ('new','scanned') AND expires_at>${dbNow} AND next_poll_at<=${dbNow} RETURNING *`
        .prepare(db)
        .first<Attempt>();
    if (claimed?.secret_enc) {
      const claim = claimed.next_poll_at;
      const release = (set: ReturnType<typeof sql>) =>
        sql`UPDATE app_auth_sessions SET ${set},updated_at=${dbNow},next_poll_at=${dbNow}+1800 WHERE ${where} AND next_poll_at=${claim} AND ${pending}`
          .prepare(db)
          .run();
      let result: Poll<C, Q>;
      try {
        result = await poll(temporary.open(claimed.secret_enc, id, owner));
      } catch (error) {
        await release(sql`status=status`);
        throw error;
      }
      if (result.status === "confirmed")
        await replace(claimed.base_binding_epoch, result.identity, {
          owner,
          id,
          claim,
        });
      else if (result.status === "failed" || result.status === "expired")
        await release(sql`status=${result.status},secret_enc=NULL`);
      else
        await release(
          sql`status=CASE WHEN status='scanned' THEN status ELSE ${result.status} END,secret_enc=coalesce(${
            result.secret === undefined
              ? null
              : temporary.seal(result.secret, id, owner)
          },secret_enc)`,
        );
    }
    const attempt = await sql`SELECT * FROM app_auth_sessions WHERE ${where}`
      .prepare(db)
      .first<Attempt>();
    const dto: QrPollDto = {
      attempt_id: id,
      status: "expired",
      expires_at: attempt?.expires_at ?? 0,
      account: null,
      error_code: null,
    };
    if (!attempt || attempt.expires_at <= Date.now()) {
      if (attempt)
        await sql`UPDATE app_auth_sessions SET status='expired',secret_enc=NULL WHERE ${where} AND ${pending}`
          .prepare(db)
          .run();
      return dto;
    }
    if (attempt.status === "confirmed") {
      const row = await read();
      if (
        row.binding_epoch === attempt.base_binding_epoch + 1 &&
        row.session_status === "active"
      )
        return { ...dto, status: "confirmed", account: safe(row) };
      return { ...dto, status: "failed", error_code: superseded };
    }
    if (attempt.status === "failed")
      return {
        ...dto,
        status: "failed",
        error_code:
          attempt.result_json === JSON.stringify(superseded)
            ? superseded
            : "LOGIN_FAILED",
      };
    return {
      ...dto,
      status: attempt.status === "starting" ? "new" : attempt.status,
    };
  }
  async function commit(rev: Revision, user: Identity<C>, lease?: Lease) {
    if (lease && lease.key !== `app:${slug}:refresh`)
      throw Error("INVALID_LEASE");
    const enc = lease
      ? permanent.seal(user.credentials, rev.binding_epoch, user.account_id)
      : null;
    const leaseGuard = lease
      ? sql`AND EXISTS(SELECT 1 FROM leases WHERE key=${lease.key} AND holder=${lease.holder} AND expires_at>${dbNow})`
      : sql``;
    const result =
      await sql`UPDATE app_accounts SET display_name=${user.display_name},credentials_enc=coalesce(${enc},credentials_enc),last_refreshed_at=CASE WHEN ${lease?.holder ?? null} IS NULL THEN last_refreshed_at ELSE ${dbNow} END,last_verified_at=${dbNow},session_status='active',last_error_code=NULL,updated_at=${dbNow},row_version=row_version+1 WHERE slug=${slug} AND binding_epoch=${rev.binding_epoch} AND row_version=${rev.row_version} AND account_id=${user.account_id} AND session_status='active' ${leaseGuard}`
        .prepare(db)
        .run();
    return result.meta.changes === 1;
  }
  function decode(row: Account, expectedEpoch?: number) {
    if (
      (expectedEpoch !== undefined && row.binding_epoch !== expectedEpoch) ||
      row.session_status !== "active" ||
      !row.credentials_enc
    )
      return null;
    return {
      binding_epoch: row.binding_epoch,
      row_version: row.row_version,
      account: safe(row),
      last_refreshed_at: row.last_refreshed_at,
      credentials: permanent.open(
        row.credentials_enc,
        row.binding_epoch,
        row.account_id,
      ),
    };
  }
  async function current(expectedEpoch?: number) {
    return decode(await read(), expectedEpoch);
  }
  async function refreshIfDue(
    due: (last: number) => boolean,
    refresh: (value: C, signal: AbortSignal) => Promise<Identity<C>>,
    signal: AbortSignal,
  ) {
    const initial = await current();
    if (
      !initial ||
      !due(initial.last_refreshed_at ?? initial.account.connected_at ?? 0)
    )
      return initial;
    const lease = await createLeasePort(db, slug)("refresh", 30000);
    if (!lease) throw Error("BUSY");
    try {
      const live = await current();
      if (!live || live.binding_epoch !== initial.binding_epoch)
        throw Error("BINDING_CHANGED");
      if (!due(live.last_refreshed_at ?? live.account.connected_at ?? 0))
        return live;
      await lease.check();
      const linked = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(1, lease.deadline - Date.now())),
      ]);
      linked.throwIfAborted();
      const identity = await refresh(live.credentials, linked);
      if (!(await commit(live, identity, lease)))
        throw Error("BINDING_CHANGED");
      const updated = await current();
      if (updated?.binding_epoch !== live.binding_epoch)
        throw Error("BINDING_CHANGED");
      return updated;
    } finally {
      await lease.release();
    }
  }
  return {
    startQr,
    pollQr,
    cancelQr: (owner: string, id: string) =>
      retire(sql`owner_hash=${owner} AND attempt_id=${id}`).run(),
    status: async () => safe(await read()),
    async binding() {
      const row = await read();
      return {
        epoch: row.binding_epoch,
        account: safe(row),
        open: () => decode(row),
      };
    },
    async updateCredentials(
      rev: Revision,
      user: Identity<C>,
      verified = false,
    ) {
      if (slug !== "tomato-novel") throw Error("INVALID_LEASE");
      const enc = permanent.seal(
        user.credentials,
        rev.binding_epoch,
        user.account_id,
      );
      const verifiedFields = verified
        ? sql`,display_name=${user.display_name},last_verified_at=${dbNow}`
        : sql``;
      const result =
        await sql`UPDATE app_accounts SET credentials_enc=${enc},row_version=row_version+1,last_refreshed_at=${dbNow},updated_at=${dbNow}${verifiedFields} WHERE slug=${slug} AND binding_epoch=${rev.binding_epoch} AND row_version=${rev.row_version} AND account_id=${user.account_id} AND session_status='active'`
          .prepare(db)
          .run();
      return result.meta.changes === 1;
    },
    current,
    refreshIfDue,
    async connectCookie(verify: () => Promise<Identity<C>>) {
      const row = await read();
      return replace(row.binding_epoch, await verify());
    },
    verify: (rev: Revision, user: Identity<C>) => commit(rev, user),
    refresh: (rev: Revision, user: Identity<C>, lease: Lease) =>
      commit(rev, user, lease),
    async invalidate(rev: Revision) {
      return (
        (
          await sql`UPDATE app_accounts SET session_status='expired',row_version=row_version+1,last_error_code='AUTH_EXPIRED',updated_at=${dbNow} WHERE slug=${slug} AND binding_epoch=${rev.binding_epoch} AND row_version=${rev.row_version} AND session_status='active'`
            .prepare(db)
            .run()
        ).meta.changes === 1
      );
    },
    async disconnect() {
      await db.batch([
        init(),
        sql`UPDATE app_accounts SET binding_epoch=binding_epoch+1,row_version=row_version+1,session_status='unbound',credentials_enc=NULL,account_id=NULL,display_name=NULL,auth_method=NULL,connected_at=NULL,last_verified_at=NULL,last_refreshed_at=NULL,last_error_code=NULL,updated_at=${dbNow} WHERE slug=${slug}`.prepare(
          db,
        ),
        retire(),
      ]);
    },
  };
}
