import { z } from "zod";
// Disable the eval probe before any schema is constructed under strict CSP.
z.config({ jitless: true });
