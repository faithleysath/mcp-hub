import { current } from "../scripts/migrations";
const { targets } = current();
export const bindings = targets.map((t) => t.binding);
export function migrations(binding: string) {
  const target = targets.find((t) => t.binding === binding);
  if (!target) throw Error("Missing migration binding");
  return target.files.map((f) => f.sql.toString());
}
export async function migrate(
  db: { exec(sql: string): Promise<unknown> },
  binding: string,
) {
  for (const sql of migrations(binding))
    await db.exec(
      sql
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join(" "),
    );
}
