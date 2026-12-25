const icons = {
  arrow: "M3 12h18m-7-7 7 7-7 7",
  up: "M5 19 19 5M6 5h13v13",
  back: "M21 12H3m7-7-7 7 7 7",
  copy: "M9 8h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V10q0-2 2-2ZM16 5V4q0-2-2-2H5Q3 2 3 4v11q0 2 2 2",
  x: "M5 5l14 14M19 5 5 19",
  plus: "M4 12h16M12 4v16",
  search: "M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0zm-2 5 6 6",
  person: "M16 7a4 4 0 1 0-8 0 4 4 0 1 0 8 0M4 21a8 7 0 0 1 16 0",
  plug: "M5 8h14v3a7 7 0 0 1-14 0zM9 8V2m6 6V2m-3 16v4",
  down: "M5 9l7 7 7-7",
};
export type IconId = keyof typeof icons;
type ToolIcon = "plus" | "copy";
export function Icon({
  id,
  n = 20,
  definition,
}: {
  id: IconId;
  n?: number;
  definition?: string;
}) {
  return (
    <svg
      id={definition}
      aria-hidden="true"
      width={n}
      height={n}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={icons[id]} />
    </svg>
  );
}
export function ToolIconDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true">
      <defs>
        <Icon id="plus" definition="tool-plus" />
        <Icon id="copy" definition="tool-copy" />
      </defs>
    </svg>
  );
}
export function ToolIconUse({ id }: { id: ToolIcon }) {
  return (
    <svg aria-hidden="true" width="20" height="20">
      <use href={"#tool-" + id} />
    </svg>
  );
}
