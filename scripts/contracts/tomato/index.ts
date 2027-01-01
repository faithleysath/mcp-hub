import {
  ALL_UPSTREAM_IDS,
  type TomatoId,
} from "../../../servers/tomato-novel/protocol/catalog-ids";
import type { Variant } from "../registry";
import { catalog } from "./catalog";
import { reader } from "./reader";
import { community } from "./community";
import { shelfSpecs as shelf } from "./shelf";
import { account } from "./account";
import { activitySpecs as activity } from "./activity";
export type { EndpointSpec } from "./primitives";
export const specs = [
  ...catalog,
  ...reader,
  ...community,
  ...shelf,
  ...account,
  ...activity,
];
const unresolved = new Set<TomatoId>([
  "API-146",
  "API-149",
  "API-150",
  "API-151",
  "API-152",
]);
export const tomatoVariants = ALL_UPSTREAM_IDS.flatMap<Variant>((id) => {
  if (unresolved.has(id))
    return [
      {
        service: "tomato",
        id,
        variant: "unresolved",
        lane: "unresolved",
        effect: "auth",
        reason: "auth_primitive",
        source:
          id === "API-146" || id === "API-149"
            ? "gateway/adapters/tomato-account.ts"
            : "servers/tomato-novel/protocol/device.ts",
        resolution:
          "Require an explicit catalog ID to route association in source or a numbered transport test.",
      },
    ];
  const result = specs.filter((v) => v.id === id);
  if (!result.length) throw Error("Missing " + id);
  return result;
});
