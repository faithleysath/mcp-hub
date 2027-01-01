import { z } from "zod";
import {
  domain,
  o,
  lit,
  str,
  text,
  ok,
  id,
  qrEnv,
} from "./primitives";

const auth = domain("auth");

export const authSpecs = [
  auth(
    "register",
    o({ username: text }),
    o({ code: ok, userId: id.optional() }),
    { quirks: ["NQ-03"] },
  ),
  auth(
    "qrStart",
    o({ type: lit(1) }),
    o({ code: ok, unikey: text }),
    { quirks: ["NQ-03"] },
  ),
  auth(
    "qrPoll",
    o({ key: text, type: lit(1) }),
    z.union([
      o({ code: lit(800), reason: z.null().optional() }),
      o({ code: lit(801), reason: z.null().optional() }),
      o({ code: lit(802), reason: z.null().optional() }),
      o({ code: lit(803), reason: z.null().optional() }),
    ]),
    { envelope: qrEnv, quirks: ["NQ-04"] },
  ),
  auth(
    "verify",
    o({}),
    o({
      code: ok,
      profile: o({
        userId: id,
        nickname: str.nullable(),
        vipType: z.int().nullish(),
      }),
    }),
    { quirks: ["NQ-03"] },
  ),
  auth(
    "refresh",
    o({}),
    o({ code: ok, bizCode: z.union([lit(200), lit("200")]) }),
    { quirks: ["NQ-03"] },
  ),
];
