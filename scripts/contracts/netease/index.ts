import {
  endpoints,
  type Endpoint,
} from "../../../servers/netease-music/protocol/endpoints";
import type { Variant } from "../registry";
import { authSpecs } from "./auth";
import { discoverySpecs } from "./discovery";
import { catalogSpecs } from "./catalog";
import { librarySpecs } from "./library";
import { messageSpecs } from "./messages";
import { mutationSpecs } from "./mutations";

export type { NeteaseSpec } from "./primitives";

export const specs = [
  ...authSpecs,
  ...discoverySpecs,
  ...catalogSpecs,
  ...librarySpecs,
  ...messageSpecs,
  ...mutationSpecs,
];

const seen = new Set<string>();
for (const s of specs) {
  if (seen.has(s.id)) throw Error("Duplicate netease spec " + s.id);
  seen.add(s.id);
}

export const neteaseVariants: Variant[] = (
  Object.keys(endpoints) as Endpoint[]
).map((id) => {
  const spec = specs.find((s) => s.id === id);
  if (!spec) throw Error("Missing netease spec " + id);
  return spec;
});
