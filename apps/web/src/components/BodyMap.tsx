import { useId, useRef, useState, type PointerEvent, type Ref } from "react";
import { BODY_MAP_HEIGHT, BODY_MAP_WIDTH, BODY_REGIONS, ALL_MARK_KINDS, CLIENT_MARK_KINDS, MARK_KINDS, MARK_LABELS, MAX_MARKS, MAX_STROKE_POINTS, MAX_STROKES, regionLabel, type BodyMark, type BodyStroke, type MarkKind } from "@sas/core";
import { BACK, FRONT, type Shape } from "./BodyDiagram";

/**
 * The body map (owner, 2026-12-20): areas treated, marks for what was found (pain, tension or knot,
 * trigger point, numbness or tingling) with a short note each, and freehand drawing. On the intake
 * form the client marks only pain, tension and numbness.
 *
 * The drawing is a shortcut: every mark can also be added, read and removed from the list beside it
 * (keyboard and screen reader friendly). Freehand drawing is pointer-only by nature; the marks and
 * notes say the same things in words.
 */

const BACK_OFFSET = 115;
const shapeOf = (id: string): { s: Shape; dx: number } | null => (FRONT[id] ? { s: FRONT[id]!, dx: 0 } : BACK[id] ? { s: BACK[id]!, dx: BACK_OFFSET } : null);
const centerOf = (id: string) => {
  const f = shapeOf(id);
  return f ? { x: f.s.x + f.s.w / 2 + f.dx, y: f.s.y + f.s.h / 2 } : { x: 0, y: 0 };
};
/** The area under a point on the drawing, or the nearest one close by. */
function regionAt(x: number, y: number): string | null {
  const back = x >= BACK_OFFSET - 5;
  const shapes = back ? BACK : FRONT;
  const lx = back ? x - BACK_OFFSET : x;
  let best: string | null = null;
  let bestD = 10;
  for (const [id, s] of Object.entries(shapes)) {
    if (lx >= s.x && lx <= s.x + s.w && y >= s.y && y <= s.y + s.h) return id;
    const d = Math.hypot(lx - (s.x + s.w / 2), y - (s.y + s.h / 2)) - Math.min(s.w, s.h) / 2;
    if (d < bestD) [best, bestD] = [id, d];
  }
  return best;
}

/** Each kind's symbol, drawn around (x, y). */
function Symbol({ kind, x, y, r = 3.2 }: { kind: MarkKind; x: number; y: number; r?: number }) {
  const cls = `mark-symbol mark-${kind}`;
  if (kind === "pain") return <circle cx={x} cy={y} r={r} className={cls} />;
  if (kind === "tension") return <polygon points={`${x},${y - r * 1.15} ${x + r * 1.1},${y + r * 0.8} ${x - r * 1.1},${y + r * 0.8}`} className={cls} />;
  if (kind === "trigger")
    return (
      <g className={cls}>
        <line x1={x - r} y1={y - r} x2={x + r} y2={y + r} />
        <line x1={x - r} y1={y + r} x2={x + r} y2={y - r} />
      </g>
    );
  if (kind === "injury")
    return (
      <g className={cls}>
        <line x1={x - r} y1={y} x2={x + r} y2={y} />
        <line x1={x} y1={y - r} x2={x} y2={y + r} />
      </g>
    );
  if (kind === "surgery") return <rect x={x - r * 0.8} y={y - r * 0.8} width={r * 1.6} height={r * 1.6} className={cls} />;
  return <rect x={x - r * 0.85} y={y - r * 0.85} width={r * 1.7} height={r * 1.7} transform={`rotate(45 ${x} ${y})`} className={cls} />;
}

function MarkKey({ kinds }: { kinds: readonly MarkKind[] }) {
  return (
    <ul className="mark-key" aria-label="Key">
      {kinds.map((k) => (
        <li key={k}>
          <svg viewBox="0 0 10 10" width="16" height="16" aria-hidden="true" focusable="false">
            <Symbol kind={k} x={5} y={5} r={3.4} />
          </svg>
          {MARK_LABELS[k]}
        </li>
      ))}
    </ul>
  );
}

const strokePath = (line: BodyStroke) => line.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ") + (line.length === 1 ? " l0.01 0" : "");

function Drawing({
  areas = [],
  marks,
  strokes = [],
  svgRef,
  onTap,
  pen,
  className = "diagram-svg",
}: {
  areas?: string[];
  marks: BodyMark[];
  strokes?: BodyStroke[];
  svgRef?: Ref<SVGSVGElement>;
  onTap?: (x: number, y: number) => void;
  pen?: { down: (e: PointerEvent<SVGSVGElement>) => void; move: (e: PointerEvent<SVGSVGElement>) => void; up: () => void; live: BodyStroke | null };
  className?: string;
}) {
  const figure = (shapes: Record<string, Shape>, dx: number, label: string) => (
    <g transform={`translate(${dx} 0)`}>
      <text x="50" y="218" textAnchor="middle" className="diagram-label">
        {label}
      </text>
      <circle cx="50" cy="15" r="12" className="diagram-body" />
      <rect x="30" y="34" width="40" height="58" rx="10" className="diagram-body" />
      <rect x="20" y="40" width="12" height="66" rx="6" className="diagram-body" />
      <rect x="68" y="40" width="12" height="66" rx="6" className="diagram-body" />
      <rect x="33" y="88" width="34" height="122" rx="8" className="diagram-body" />
      {Object.entries(shapes).map(([id, s]) => (
        <rect key={id} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.r ?? 3} className={areas.includes(id) ? "diagram-area selected" : "diagram-area"} />
      ))}
    </g>
  );
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${BODY_MAP_WIDTH} ${BODY_MAP_HEIGHT}`}
      aria-hidden="true"
      focusable="false"
      className={`${className}${pen ? " drawing-on" : ""}${onTap ? " tappable" : ""}`}
      onClick={onTap ? (e) => onTap(e.clientX, e.clientY) : undefined}
      onPointerDown={pen?.down}
      onPointerMove={pen?.move}
      onPointerUp={pen?.up}
      onPointerCancel={pen?.up}
    >
      {figure(FRONT, 0, "Front")}
      {figure(BACK, BACK_OFFSET, "Back")}
      {[...strokes, ...(pen?.live ? [pen.live] : [])].map((line, i) => (
        <path key={i} d={strokePath(line)} className="map-stroke" />
      ))}
      {marks.map((m, i) => {
        const p = m.x !== undefined && m.y !== undefined ? { x: m.x, y: m.y } : centerOf(m.region);
        return <Symbol key={i} kind={m.kind} x={p.x} y={p.y} />;
      })}
    </svg>
  );
}

/** The marks in words (for a signed note, the form view or a comparison). */
export function MarkList({ marks }: { marks: BodyMark[] }) {
  if (!marks.length) return null;
  return (
    <ul className="mark-list">
      {marks.map((m, i) => (
        <li key={i}>
          <strong>{MARK_LABELS[m.kind]}</strong>: {regionLabel(m.region)}
          {m.note ? ` (${m.note})` : ""}
        </li>
      ))}
    </ul>
  );
}

/** A read-only body map with its marks in words. */
export function BodyMapView({ areas = [], marks, strokes = [], small, hideAreaList }: { areas?: string[]; marks: BodyMark[]; strokes?: BodyStroke[]; small?: boolean; hideAreaList?: boolean }) {
  const kinds = ALL_MARK_KINDS.filter((k) => marks.some((m) => m.kind === k));
  return (
    <div className="stack" style={{ gap: "0.5rem" }}>
      <Drawing areas={areas} marks={marks} strokes={strokes} className={small ? "diagram-svg small" : "diagram-svg"} />
      {kinds.length > 0 && <MarkKey kinds={kinds} />}
      {areas.length > 0 && !hideAreaList && (
        <p style={{ margin: 0 }}>
          <strong>Areas treated:</strong> {areas.map(regionLabel).join(", ")}
        </p>
      )}
      <MarkList marks={marks} />
      {strokes.length > 0 && <p className="hint" style={{ margin: 0 }}>Has a drawing ({strokes.length === 1 ? "1 line" : `${strokes.length} lines`}).</p>}
    </div>
  );
}

type Tool = "areas" | MarkKind | "draw";

/**
 * The editable body map. `areas` and `strokes` are only offered on SOAP notes (pass `forClient` on
 * the intake form: marks only, client kinds, no notes). `only` picks other kinds of mark for a client map (personal training).
 */
export function BodyMap({
  areas = [],
  marks,
  strokes = [],
  onChange,
  forClient,
  only,
  listTitle = "Where it hurts",
}: {
  areas?: string[];
  marks: BodyMark[];
  strokes?: BodyStroke[];
  onChange: (v: { areas: string[]; marks: BodyMark[]; strokes: BodyStroke[] }) => void;
  forClient?: boolean;
  only?: readonly MarkKind[];
  listTitle?: string;
}) {
  const group = useId();
  const kinds = only ?? (forClient ? CLIENT_MARK_KINDS : MARK_KINDS);
  const [tool, setTool] = useState<Tool>(forClient ? "pain" : "areas");
  const [addRegion, setAddRegion] = useState("");
  const [addKind, setAddKind] = useState<MarkKind>("pain");
  const [notice, setNotice] = useState("");
  const [live, setLive] = useState<BodyStroke | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const emit = (v: Partial<{ areas: string[]; marks: BodyMark[]; strokes: BodyStroke[] }>) => onChange({ areas, marks, strokes, ...v });

  const toPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return null;
    const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
    const clamp = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v * 10) / 10));
    return { x: clamp(p.x, BODY_MAP_WIDTH), y: clamp(p.y, BODY_MAP_HEIGHT) };
  };

  const addMark = (mark: BodyMark) => {
    if (marks.length >= MAX_MARKS) return setNotice(`Up to ${MAX_MARKS} marks.`);
    emit({ marks: [...marks, mark] });
    setNotice(`Added ${MARK_LABELS[mark.kind].toLowerCase()}: ${regionLabel(mark.region).toLowerCase()}.`);
  };

  const onTap = (cx: number, cy: number) => {
    if (tool === "draw") return;
    const p = toPoint(cx, cy);
    if (!p) return;
    const region = regionAt(p.x, p.y);
    if (!region) return setNotice("Tap on the body.");
    if (tool === "areas") {
      const on = !areas.includes(region);
      emit({ areas: on ? [...areas, region] : areas.filter((a) => a !== region) });
      setNotice(`${regionLabel(region)} ${on ? "marked as treated" : "no longer marked as treated"}.`);
      return;
    }
    addMark({ region, kind: tool, x: p.x, y: p.y });
  };

  const pen =
    tool === "draw" && !forClient
      ? {
          live,
          down: (e: PointerEvent<SVGSVGElement>) => {
            if (strokes.length >= MAX_STROKES) return setNotice(`Up to ${MAX_STROKES} lines.`);
            const p = toPoint(e.clientX, e.clientY);
            if (!p) return;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            setLive([[p.x, p.y]]);
          },
          move: (e: PointerEvent<SVGSVGElement>) => {
            if (!live || live.length >= MAX_STROKE_POINTS) return;
            const p = toPoint(e.clientX, e.clientY);
            const last = live[live.length - 1]!;
            if (p && Math.hypot(p.x - last[0], p.y - last[1]) >= 0.8) setLive([...live, [p.x, p.y]]);
          },
          up: () => {
            if (live) emit({ strokes: [...strokes, live] });
            setLive(null);
          },
        }
      : undefined;

  const tools: Array<{ id: Tool; label: string }> = [
    ...(forClient ? [] : [{ id: "areas" as const, label: "Mark areas treated" }]),
    ...kinds.map((k) => ({ id: k, label: MARK_LABELS[k] })),
    ...(forClient ? [] : [{ id: "draw" as const, label: "Draw" }]),
  ];

  return (
    <div className="body-diagram">
      <div className="stack body-map-draw" style={{ gap: "0.5rem" }}>
        {tools.length > 1 && <fieldset>
          <legend className="legend">{forClient ? "Tap the drawing to mark" : "Tap the drawing to"}</legend>
          <div className="tool-grid">
            {tools.map((t) => (
              <label key={t.id} className="choice compact">
                <input type="radio" name={`${group}tool`} checked={tool === t.id} onChange={() => setTool(t.id)} />
                <span>{t.label}</span>
              </label>
            ))}
          </div>
          {tool === "draw" && <p className="hint">Draw on the figure with your finger or mouse.</p>}
        </fieldset>}
        <Drawing areas={areas} marks={marks} strokes={strokes} svgRef={svgRef} onTap={tool === "draw" ? undefined : onTap} pen={pen} />
        <MarkKey kinds={kinds} />
        {!forClient && strokes.length > 0 && (
          <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-secondary" onClick={() => emit({ strokes: strokes.slice(0, -1) })}>
              Undo last line
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => emit({ strokes: [] })}>
              Clear drawing
            </button>
          </div>
        )}
        <p role="status" className="hint" style={{ margin: 0, minHeight: "1.2em" }}>
          {notice}
        </p>
      </div>

      <div className="stack">

        {!forClient &&
          (["front", "back"] as const).map((view) => (
            <fieldset key={view}>
              <legend className="legend">Areas treated: {view === "front" ? "front of body" : "back of body"}</legend>
              <div className="area-grid">
                {BODY_REGIONS.filter((r) => r.view === view).map((r) => (
                  <label key={r.id} className="choice compact">
                    <input type="checkbox" checked={areas.includes(r.id)} onChange={() => emit({ areas: areas.includes(r.id) ? areas.filter((a) => a !== r.id) : [...areas, r.id] })} />
                    <span>{r.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}

        <fieldset className="stack" style={{ gap: "0.5rem" }}>
          <legend className="legend">{forClient ? listTitle : "Marks"}</legend>
          {marks.length === 0 ? (
            <p className="hint" style={{ margin: 0 }}>
              {forClient ? "Nothing marked yet." : "No marks yet."}
            </p>
          ) : (
            <ul className="mark-edit-list">
              {marks.map((m, i) => {
                const name = `${MARK_LABELS[m.kind]}, ${regionLabel(m.region).toLowerCase()}`;
                return (
                  <li key={i} className="stack" style={{ gap: "0.35rem" }}>
                    <div className="row" style={{ gap: "0.5rem", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
                      <span className="row" style={{ gap: "0.4rem", alignItems: "center" }}>
                        <svg viewBox="0 0 10 10" width="16" height="16" aria-hidden="true" focusable="false">
                          <Symbol kind={m.kind} x={5} y={5} r={3.4} />
                        </svg>
                        <span>
                          <strong>{MARK_LABELS[m.kind]}</strong>: {regionLabel(m.region)}
                        </span>
                      </span>
                      <button type="button" className="btn btn-secondary" aria-label={`Remove ${name}`} onClick={() => emit({ marks: marks.filter((_, j) => j !== i) })}>
                        Remove
                      </button>
                    </div>
                    {!forClient && (
                      <label className="field">
                        <span className="visually-hidden">Note for {name}</span>
                        <input value={m.note ?? ""} maxLength={200} placeholder="Note (optional)" onChange={(e) => emit({ marks: marks.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)) })} />
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mark-add">
            <label className="field">
              <span>Area</span>
              <select value={addRegion} onChange={(e) => setAddRegion(e.target.value)}>
                <option value="">Choose an area</option>
                {BODY_REGIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            {kinds.length > 1 && <label className="field">
              <span>Kind</span>
              <select value={addKind} onChange={(e) => setAddKind(e.target.value as MarkKind)}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {MARK_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>}
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!addRegion}
              onClick={() => {
                addMark({ region: addRegion, kind: addKind });
                setAddRegion("");
              }}
            >
              Add mark
            </button>
          </div>
        </fieldset>
      </div>
    </div>
  );
}

/** One sore spot: tap the figure, or choose from the list (the same thing in words). */
export function SpotPicker({ value, onChange, error }: { value: string; onChange: (region: string) => void; error?: string }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const tap = (clientX: number, clientY: number) => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r) return;
    // The drawing keeps its shape inside its box: centered when the box is wider or taller.
    const k = Math.min(r.width / BODY_MAP_WIDTH, r.height / BODY_MAP_HEIGHT);
    const hit = regionAt((clientX - r.left - (r.width - BODY_MAP_WIDTH * k) / 2) / k, (clientY - r.top - (r.height - BODY_MAP_HEIGHT * k) / 2) / k);
    if (hit) onChange(hit);
  };
  return (
    <div className="stack">
      <Drawing areas={value ? [value] : []} marks={value ? [{ region: value, kind: "pain" }] : []} svgRef={svgRef} onTap={tap} />
      <div className="field">
        <label htmlFor="sore-spot">Where does it hurt?</label>
        <span className="hint" id="sore-spot-hint">
          Tap the drawing, or choose here.
        </span>
        <select id="sore-spot" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? "sore-spot-hint sore-spot-error" : "sore-spot-hint"}>
          <option value="">Choose a spot</option>
          {(["front", "back"] as const).map((v) => (
            <optgroup key={v} label={v === "front" ? "Front of body" : "Back of body"}>
              {BODY_REGIONS.filter((r) => r.view === v).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {error && (
          <span id="sore-spot-error" className="error-text">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}
