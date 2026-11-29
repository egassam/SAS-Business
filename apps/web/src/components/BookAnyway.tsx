import { useEffect, useRef, type FormEvent } from "react";

/** Outside working hours or during time off: explain, and let the person book anyway on purpose. */
export function BookAnyway({ message, onConfirm }: { message: string; onConfirm: (e: FormEvent) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    box.current?.scrollIntoView({ block: "center" });
  }, [message]);
  return (
    <div ref={box} tabIndex={-1} className="focus-target">
      <div className="alert alert-error stack" role="alert">
        <p style={{ margin: 0 }}>
          <strong>Outside available time.</strong> {message}
        </p>
        <button type="button" className="btn btn-secondary" onClick={(e) => onConfirm(e as unknown as FormEvent)}>
          Book anyway
        </button>
      </div>
    </div>
  );
}
