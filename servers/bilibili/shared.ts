import { z } from "zod";
export const id = z
  .union([z.string().regex(/^[1-9]\d{0,19}$/), z.number().int().positive()])
  .transform(String);
export const bv = /^BV[0-9A-Za-z]{10}$/;
export const video = z
  .union([z.string().regex(bv), z.string().regex(/^av[1-9]\d{0,19}$/i), id])
  .describe("BV or AV code, or numeric aid");
export const limit = (max = 20, def = 10) =>
  z.int().min(1).max(max).default(def).describe("Number of results to return");
