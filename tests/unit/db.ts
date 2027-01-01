import { services } from "../../shared/services";
import { migrations } from "../migrations";
import { sqliteD1 } from "../support/d1";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
const tokens = new Map(
  ["/mcp", ...services.map((s) => "/mcp/" + s.slug)].map((path) => [
    path,
    "mcp_oat_" + randomBytes(32).toString("base64url"),
  ]),
);
export const oauth = (path: string) => ({
  Authorization: "Bearer " + tokens.get(path)!,
});
export const auth = oauth("/mcp");
const schema = migrations("DB").join("\n");
export function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  db.exec(
    "INSERT INTO oauth_clients VALUES('client',0,'test','[]','none',NULL,0)",
  );
  for (const [path, token] of tokens) {
    db.prepare(
      "INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,last_used_at) VALUES(?,'client',?,'mcp:use','','',0,9999999999999,NULL)",
    ).run(path, "https://mcp.isok.dev" + path);
    db.prepare(
      "INSERT INTO oauth_tokens VALUES(?,?,'access',9999999999999,NULL)",
    ).run(createHash("sha256").update(token).digest("hex"), path);
  }
  const DB = sqliteD1(db);
  return { db, DB };
}
