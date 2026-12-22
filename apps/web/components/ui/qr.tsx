import { create } from "qrcode";

/** A code for a phone's camera. It's always dark on light, because many cameras can't read the other way around. */
export function QrCode({ text, label }: { readonly text: string; readonly label: string }) {
  const { modules } = create(text, { errorCorrectionLevel: "M" });
  const { size } = modules;
  let path = "";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (modules.get(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`-3 -3 ${size + 6} ${size + 6}`}
      shapeRendering="crispEdges"
      className="size-52 border border-line"
    >
      <path d={`M-3-3h${size + 6}v${size + 6}h-${size + 6}z`} fill="#ffffff" />
      <path d={path} fill="#171a21" />
    </svg>
  );
}
