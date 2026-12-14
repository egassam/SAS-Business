import { useRef, useState, type PointerEvent } from "react";
import { SIGNATURE_BOX } from "@sas/core";

const r = (n: number) => Math.round(Math.max(0, n) * 10) / 10;

/**
 * Draw a signature with a finger, pen or mouse. The strokes are kept as "M x y L x y ..."
 * in a 300 by 100 box (no picture file). Anyone who can't draw chooses to type their name instead.
 */
export function SignaturePad({ id, value, onChange, error, describedBy }: { id: string; value: string; onChange: (d: string) => void; error?: string; describedBy?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const drawing = useRef(false);
  const [path, setPathState] = useState(value);
  const current = useRef(value);
  const setPath = (f: (p: string) => string) => {
    current.current = f(current.current);
    setPathState(current.current);
  };
  const point = (e: PointerEvent) => {
    const b = svg.current!.getBoundingClientRect();
    return `${r(((e.clientX - b.left) / b.width) * SIGNATURE_BOX.width)} ${r(((e.clientY - b.top) / b.height) * SIGNATURE_BOX.height)}`;
  };
  function down(e: PointerEvent<SVGSVGElement>) {
    e.preventDefault();
    svg.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    setPath((p) => `${p ? `${p} ` : ""}M${point(e)}`);
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (!drawing.current) return;
    setPath((p) => `${p} L${point(e)}`);
  }
  function up() {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(current.current);
  }
  const errId = `${id}-error`;
  return (
    <div className="stack" style={{ gap: "0.5rem" }}>
      <svg
        id={id}
        ref={svg}
        className={`signature-pad${error ? " has-error" : ""}`}
        viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`}
        role="img"
        aria-label={path ? "Your drawn signature" : "Signature box: draw your signature here"}
        aria-describedby={[describedBy, error ? errId : null].filter(Boolean).join(" ") || undefined}
        tabIndex={-1}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <line x1="12" x2={SIGNATURE_BOX.width - 12} y1="80" y2="80" className="signature-line" />
        {path && <path d={path} className="signature-ink" />}
      </svg>
      {error && (
        <span id={errId} className="error-text">
          {error}
        </span>
      )}
      <button
        type="button"
        className="btn btn-secondary"
        style={{ justifySelf: "start" }}
        disabled={!path}
        onClick={() => {
          setPath(() => "");
          onChange("");
        }}
      >
        Clear and draw again
      </button>
    </div>
  );
}

/** A drawn signature, read-only (staff screens and printouts). */
export function SignatureImage({ drawing, name }: { drawing: string; name: string }) {
  return (
    <svg className="signature-pad signature-shown" viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`} role="img" aria-label={`Signature drawn by ${name}`}>
      <path d={drawing} className="signature-ink" />
    </svg>
  );
}
