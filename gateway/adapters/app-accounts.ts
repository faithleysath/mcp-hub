import type { AccountSlug } from "../../shared/services";
import type { Env } from "../env";
import { appAccountHttp } from "../apps/http";
import type { AppAccountProvider } from "../apps/provider";
import { TomatoAccountProvider } from "./tomato-account";

export const appAccountProviders: {
  [S in AccountSlug]: AppAccountProvider & { slug: S };
} = {
  "tomato-novel": new TomatoAccountProvider(),
};

export function appAccountRoute(
  r: Request,
  env: Env,
  user: { hash: string },
): Promise<Response> {
  return appAccountHttp(r, env, user, appAccountProviders);
}
