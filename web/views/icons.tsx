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
  eye: "M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  pen: "M4 16 17 3q1-1 3 1t1 3L8 20l-5 1zM15 5l4 4",
  risk: "M10.4 4q1.6-3 3.2 0l8.4 15q1 2-1 2H3q-2 0-1-2ZM12 9v4m0 3v.2",
  down: "M5 9l7 7 7-7",
};
export type IconId = keyof typeof icons;
type ToolIcon = "plus" | "eye" | "pen" | "risk";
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
        <Icon id="eye" n={15} definition="tool-eye" />
        <Icon id="pen" n={15} definition="tool-pen" />
        <Icon id="risk" n={15} definition="tool-risk" />
      </defs>
    </svg>
  );
}
export function ToolIconUse({ id }: { id: ToolIcon }) {
  return (
    <svg
      aria-hidden="true"
      width={id === "plus" ? 20 : 15}
      height={id === "plus" ? 20 : 15}
    >
      <use href={"#tool-" + id} />
    </svg>
  );
}
