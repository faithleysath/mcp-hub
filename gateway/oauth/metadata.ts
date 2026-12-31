import { services } from "../../shared/services";
import { origin } from "../account/identity";
import { methods } from "./clients";
export function resourcePath(path: string) {
  return path === "/mcp" || services.some((s) => path === "/mcp/" + s.slug);
}
import { slugSchema } from "../upstreams/model";
export async function externalResource(db: D1Database, path: string) {
  const slug = path.slice(5);
  if (!path.startsWith("/mcp/") || !slugSchema.safeParse(slug).success)
    return null;
  return db
    .prepare("SELECT id,name FROM upstreams WHERE slug=?")
    .bind(slug)
    .first<{ id: string; name: string }>();
}
export function metadata(path: string, external = false) {
  if (path === "/.well-known/oauth-authorization-server")
    return Response.json({
      issuer: origin,
      authorization_endpoint: origin + "/authorize",
      token_endpoint: origin + "/token",
      registration_endpoint: origin + "/register",
      revocation_endpoint: origin + "/revoke",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: ["mcp:use", "offline_access"],
      token_endpoint_auth_methods_supported: methods,
      revocation_endpoint_auth_methods_supported: methods,
    });
  const prefix = "/.well-known/oauth-protected-resource",
    target = path.slice(prefix.length);
  if (!path.startsWith(prefix) || (!external && !resourcePath(target)))
    return new Response(null, { status: 404 });
  return Response.json({
    resource: origin + target,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp:use"],
  });
}
