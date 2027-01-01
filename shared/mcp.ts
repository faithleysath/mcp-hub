import { z } from "zod";

type Definition<
  N extends string,
  I extends z.ZodObject,
  O extends z.ZodObject,
> = {
  name: N;
  title: string;
  description: string;
  input: I;
  output: O;
  openWorld: boolean;
};
type WriteOptions = {
  destructive: boolean;
  idempotent: boolean;
  confirmation: "caller" | "caller_and_precondition";
};
function define<N extends string, I extends z.ZodObject, O extends z.ZodObject>(
  { input, output, name, title, description, openWorld }: Definition<N, I, O>,
  write?: WriteOptions,
) {
  const annotations = {
    readOnlyHint: !write,
    destructiveHint: write?.destructive ?? false,
    idempotentHint: write?.idempotent ?? true,
    openWorldHint: openWorld,
  };
  return {
    name,
    title,
    description,
    inputSchemaObj: input,
    output,
    annotations,
    effect: {
      openWorld,
      write: write && {
        destructive: write.destructive,
        idempotent: write.idempotent,
        confirmation: write.confirmation,
      },
    },
  };
}
export function readTool<
  N extends string,
  I extends z.ZodObject,
  O extends z.ZodObject,
>(def: Definition<N, I, O>) {
  return define(def);
}
export function writeTool<
  N extends string,
  I extends z.ZodObject,
  O extends z.ZodObject,
>(def: Definition<N, I, O> & WriteOptions) {
  return define(def, def);
}

export function toolPolicy(hints: { readOnlyHint: boolean }) {
  // Business idempotence cannot prove that an earlier attempt had no effect.
  return { bypassCache: !hints.readOnlyHint, allowReplay: hints.readOnlyHint };
}
export type ToolDef = ReturnType<typeof define>;
export type Handlers<
  T extends readonly ToolDef[],
  C,
  Injected extends string = never,
> = {
  [D in T[number] as D["name"]]: (
    args: z.output<D["inputSchemaObj"]>,
    ctx: C,
  ) => Promise<Omit<z.input<D["output"]>, Injected>>;
};
export type ServiceManifest<S extends string = string> = {
  slug: S;
  serverInfo: { name: string; version: string };
  instructions?: string;
  tools: readonly ToolDef[];
};
function stripBounds({
  jsonSchema: s,
}: {
  jsonSchema: Record<string, unknown>;
}) {
  if (s.minimum === Number.MIN_SAFE_INTEGER) delete s.minimum;
  if (s.maximum === Number.MAX_SAFE_INTEGER) delete s.maximum;
}
export function toToolSchema(tool: ToolDef) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    annotations: tool.annotations,
    inputSchema: z.toJSONSchema(tool.inputSchemaObj, {
      io: "input",
      override: stripBounds,
    }),
    outputSchema: z.toJSONSchema(tool.output, { override: stripBounds }),
  };
}
