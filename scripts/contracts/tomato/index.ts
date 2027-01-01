import { ALL_UPSTREAM_IDS } from "../../../servers/tomato-novel/protocol/catalog-ids";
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
export const tomatoVariants = ALL_UPSTREAM_IDS.flatMap<Variant>((id) => {
  const result = specs.filter((v) => v.id === id);
  if (!result.length) throw Error("Missing " + id);
  return result;
});
