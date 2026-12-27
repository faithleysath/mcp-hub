export function qrPathData(matrix: readonly (readonly boolean[])[]): {
  d: string;
  size: number;
} {
  if (!matrix.length) throw new Error("Empty QR matrix");
  const size = matrix.length;
  let d = "";
  for (let y = 0; y < size; y++) {
    const row = matrix[y]!;
    let x = 0;
    while (x < size) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && row[x]) x++;
      const run = x - start;
      d += `M${start} ${y}h${run}v1h-${run}z`;
    }
  }
  return { d, size };
}

export function renderQrSvg(
  matrix: readonly (readonly boolean[])[],
): SVGSVGElement {
  const { d, size } = qrPathData(matrix);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("width", String(size * 6));
  svg.setAttribute("height", String(size * 6));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "扫码登录二维码");
  svg.setAttribute("shape-rendering", "crispEdges");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
