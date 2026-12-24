import { z } from "zod";

export const bv = /^BV[0-9A-Za-z]{10}$/;

export const limit = (max = 20, def = 10) =>
  z.int().min(1).max(max).default(def).describe("Number of results to return");
