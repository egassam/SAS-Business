/**
 * A business's cancellation policy, as the server writes it from the business's
 * fee settings and the owner's own words. Shown wherever clients book or change a visit.
 */
export function CancelPolicy({ lines, id = "cancel-policy", heading = "h2" }: { lines: string[] | undefined; id?: string; heading?: "h2" | "h3" }) {
  if (!lines?.length) return null;
  const H = heading;
  return (
    <section className="policy-box stack" aria-labelledby={`${id}-title`} id={id}>
      <H id={`${id}-title`} className="policy-title">
        Cancellation policy
      </H>
      {lines.map((l, i) => (
        <p key={i}>{l}</p>
      ))}
    </section>
  );
}
