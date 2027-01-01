import type { AccountSlug } from "../../shared/services";
import type { Env } from "../env";
import { appAccountHttp } from "../apps/http";
import type { AppAccountProvider } from "../apps/provider";
import { musicAccount } from "./netease-music/account";
import { TomatoAccountProvider } from "./tomato-account";

export const appAccountProviders = {
  "netease-music": musicAccount,
  "tomato-novel": new TomatoAccountProvider(),
} satisfies { [S in AccountSlug]: AppAccountProvider & { slug: S } };

export function appAccountRoute(
  r: Request,
  env: Env,
  user: { hash: string },
): Promise<Response> {
  return appAccountHttp(r, env, user, appAccountProviders);
}
