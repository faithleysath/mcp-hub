import type { Env } from "../env";
import { appAccountHttp } from "../apps/http";
import type { AppAccountProvider } from "../apps/provider";
import { TomatoAccountProvider } from "./tomato-account";

export const appAccountProviders: Record<string, AppAccountProvider> = {
  "tomato-novel": new TomatoAccountProvider(),
};

export function appAccountRoute(
  r: Request,
  env: Env,
  user: { hash: string },
): Promise<Response> {
  return appAccountHttp(r, env, user, appAccountProviders);
}
