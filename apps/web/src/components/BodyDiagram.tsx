import { BODY_REGIONS } from "@sas/core";

/**
 * Areas treated. The checkboxes are the real controls (keyboard and screen
 * reader friendly); the drawing beside them shows the chosen areas and can be
 * tapped as a shortcut.
 */

type Shape = { x: number; y: number; w: number; h: number; r?: number };

// A simple figure on a 100 x 220 grid; each view is drawn at its own offset.
const FRONT: Record<string, Shape> = {
  head: { x: 38, y: 2, w: 24, h: 26, r: 12 },
  neck_front: { x: 44, y: 28, w: 12, h: 8 },
  shoulder_l: { x: 60, y: 36, w: 16, h: 12, r: 6 },
  shoulder_r: { x: 24, y: 36, w: 16, h: 12, r: 6 },
  chest: { x: 34, y: 36, w: 32, h: 26 },
  abdomen: { x: 36, y: 62, w: 28, h: 26 },
  arm_l: { x: 68, y: 48, w: 10, h: 44, r: 5 },
  arm_r: { x: 22, y: 48, w: 10, h: 44, r: 5 },
  hand_l: { x: 68, y: 92, w: 10, h: 14, r: 4 },
  hand_r: { x: 22, y: 92, w: 10, h: 14, r: 4 },
  hip_l: { x: 50, y: 88, w: 16, h: 14 },
  hip_r: { x: 34, y: 88, w: 16, h: 14 },
  thigh_front_l: { x: 51, y: 102, w: 14, h: 40, r: 6 },
  thigh_front_r: { x: 35, y: 102, w: 14, h: 40, r: 6 },
  knee_l: { x: 51, y: 142, w: 14, h: 12, r: 6 },
  knee_r: { x: 35, y: 142, w: 14, h: 12, r: 6 },
  shin_l: { x: 52, y: 154, w: 12, h: 42, r: 5 },
  shin_r: { x: 36, y: 154, w: 12, h: 42, r: 5 },
  foot_l: { x: 52, y: 196, w: 14, h: 12, r: 4 },
  foot_r: { x: 34, y: 196, w: 14, h: 12, r: 4 },
};
const BACK: Record<string, Shape> = {
  neck_back: { x: 44, y: 28, w: 12, h: 8 },
  upper_back: { x: 32, y: 36, w: 36, h: 22 },
  mid_back: { x: 34, y: 58, w: 32, h: 18 },
  lower_back: { x: 36, y: 76, w: 28, h: 14 },
  glute_r: { x: 50, y: 90, w: 16, h: 18, r: 6 },
  glute_l: { x: 34, y: 90, w: 16, h: 18, r: 6 },
  hamstring_r: { x: 51, y: 108, w: 14, h: 40, r: 6 },
  hamstring_l: { x: 35, y: 108, w: 14, h: 40, r: 6 },
  calf_r: { x: 52, y: 152, w: 12, h: 42, r: 5 },
  calf_l: { x: 36, y: 152, w: 12, h: 42, r: 5 },
};

function Figure({ shapes, offset, label, selected, onToggle, disabled }: { shapes: Record<string, Shape>; offset: number; label: string; selected: string[]; onToggle: (id: string) => void; disabled?: boolean }) {
  return (
    <g transform={`translate(${offset} 0)`}>
      <text x="50" y="218" textAnchor="middle" className="diagram-label">
        {label}
      </text>
      {/* outline */}
      <circle cx="50" cy="15" r="12" className="diagram-body" />
      <rect x="30" y="34" width="40" height="58" rx="10" className="diagram-body" />
      <rect x="20" y="40" width="12" height="66" rx="6" className="diagram-body" />
      <rect x="68" y="40" width="12" height="66" rx="6" className="diagram-body" />
      <rect x="33" y="88" width="34" height="122" rx="8" className="diagram-body" />
      {Object.entries(shapes).map(([id, s]) => (
        <rect
          key={id}
          x={s.x}
          y={s.y}
          width={s.w}
          height={s.h}
          rx={s.r ?? 3}
          className={selected.includes(id) ? "diagram-area selected" : "diagram-area"}
          onClick={disabled ? undefined : () => onToggle(id)}
        />
      ))}
    </g>
  );
}

export function BodyDiagram({ selected, onChange, disabled }: { selected: string[]; onChange: (areas: string[]) => void; disabled?: boolean }) {
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((a) => a !== id) : [...selected, id]);
  return (
    <div className="body-diagram">
      <svg viewBox="0 0 220 224" aria-hidden="true" focusable="false" className="diagram-svg">
        <Figure shapes={FRONT} offset={0} label="Front" selected={selected} onToggle={toggle} disabled={disabled} />
        <Figure shapes={BACK} offset={115} label="Back" selected={selected} onToggle={toggle} disabled={disabled} />
      </svg>
      <div className="stack">
        {(["front", "back"] as const).map((view) => (
          <fieldset key={view} disabled={disabled}>
            <legend className="legend">{view === "front" ? "Front of body" : "Back of body"}</legend>
            <div className="area-grid">
              {BODY_REGIONS.filter((r) => r.view === view).map((r) => (
                <label key={r.id} className="choice compact">
                  <input type="checkbox" checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
                  <span>{r.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
    </div>
  );
}
