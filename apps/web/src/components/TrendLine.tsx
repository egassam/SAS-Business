import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { shortDate } from "../lib/dates";

const W = 320;
const H = 120;
const PAD = { l: 8, r: 8, t: 12, b: 10 };

/**
 * One number over time. Point at it (or use the arrow keys) to read any day; the same numbers are in the table below it.
 * One line in the business's color, so there's nothing to tell apart by color.
 */
export function TrendLine({ label, unit, points }: { label: string; unit: string; points: Array<{ day: string; value: number }> }) {
  const [at, setAt] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  if (points.length < 2) return null;
  const t = points.map((p) => Date.parse(p.day));
  const v = points.map((p) => p.value);
  const [t0, t1, lo, hi] = [Math.min(...t), Math.max(...t), Math.min(...v), Math.max(...v)];
  const x = (i: number) => PAD.l + ((t[i]! - t0) / (t1 - t0 || 1)) * (W - PAD.l - PAD.r);
  const y = (i: number) => (hi === lo ? H / 2 : PAD.t + (1 - (v[i]! - lo) / (hi - lo)) * (H - PAD.t - PAD.b));
  const shown = at ?? points.length - 1;
  const move = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    points.forEach((_, i) => {
      if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    });
    setAt(best);
  };
  const key = (e: KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    setAt(Math.min(points.length - 1, Math.max(0, shown + by)));
  };
  const text = (i: number) => `${points[i]!.value} ${unit}, ${shortDate(points[i]!.day)}`;
  return (
    <div className="trend">
      <p style={{ margin: 0 }} aria-hidden="true">
        <strong>{points[shown]!.value} {unit}</strong> <span className="muted">{shortDate(points[shown]!.day)}</span>
      </p>
      <div
        className="trend-plot"
        role="slider"
        tabIndex={0}
        aria-label={`${label} over time`}
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={shown}
        aria-valuetext={text(shown)}
        onKeyDown={key}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => setAt(null)}
      >
        <svg ref={svg} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
          <line x1={PAD.l} x2={W - PAD.r} y1={H - 1} y2={H - 1} className="trend-axis" />
          <line x1={x(shown)} x2={x(shown)} y1={0} y2={H} className="trend-axis" />
          <polyline points={points.map((_, i) => `${x(i)},${y(i)}`).join(" ")} className="trend-line" />
          <circle cx={x(shown)} cy={y(shown)} r="5" className="trend-dot" />
        </svg>
      </div>
      <p className="row muted" style={{ justifyContent: "space-between", margin: 0, fontSize: "0.9rem" }} aria-hidden="true">
        <span>{shortDate(points[0]!.day)}</span>
        <span>{shortDate(points.at(-1)!.day)}</span>
      </p>
      <details>
        <summary>All the numbers<span className="visually-hidden"> for {label}</span></summary>
        <ul className="workout-lines" style={{ marginTop: "0.5rem" }}>
          {points.map((p, i) => (
            <li key={p.day}>{shortDate(p.day)}: <strong>{p.value} {unit}</strong>{i > 0 && p.value === hi && v.indexOf(hi) === i ? " (highest)" : ""}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
