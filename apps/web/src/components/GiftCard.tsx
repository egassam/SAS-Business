import { GIFT_BAND_HEIGHT, GIFT_BAND_WIDTH, formatCents, giftLook, type GiftShape, reachBy } from "@sas/core";

/** One decorated band (decoration only: hidden from screen readers). */
export function GiftBand({ shapes, className }: { shapes: GiftShape[]; className?: string }) {
  return (
    <svg className={className} viewBox={`0 0 ${GIFT_BAND_WIDTH} ${GIFT_BAND_HEIGHT}`} aria-hidden="true" focusable="false">
      {shapes.map((s, i) => (
        <path
          key={i}
          d={s.d}
          transform={`translate(${s.x} ${s.y})${s.r ? ` rotate(${s.r})` : ""}${s.s && s.s !== 1 ? ` scale(${s.s})` : ""}`}
          fill={s.fill ?? "none"}
          stroke={s.stroke}
          strokeWidth={s.stroke ? (s.w ?? 1) : undefined}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={s.o}
        />
      ))}
    </svg>
  );
}

export interface GiftCardProps {
  design: string;
  brandColor?: string | null;
  business: string;
  logoUrl?: string | null;
  headline: string;
  amountCents: number | null;
  goodFor: string;
  recipient: string;
  from: string;
  message: string;
  /** The real code, or null in a preview (the code is made when the sale is saved). */
  code: string | null;
  phone?: string | null;
  phoneVia?: string;
}

/**
 * The gift certificate as it is printed, emailed (as a PDF) and shown while selling.
 * The words sit on a light panel in every design, so they always read clearly.
 */
export function GiftCard(p: GiftCardProps) {
  const look = giftLook(p.design, p.brandColor);
  return (
    <div
      className="gift-card"
      style={{ ["--gift-bg" as string]: look.background, ["--gift-panel" as string]: look.panel, ["--gift-ink" as string]: look.ink, ["--gift" as string]: look.accent }}
    >
      <GiftBand shapes={look.top} className="gift-band" />
      <div className="gift-panel">
        {p.logoUrl && <img src={p.logoUrl} alt="" className="gift-logo" />}
        <p className="gift-business">{p.business}</p>
        {p.headline && <p className="gift-headline">{p.headline}</p>}
        <p className="gift-eyebrow">Gift certificate</p>
        <p className="gift-amount">{p.amountCents ? formatCents(p.amountCents) : "$0.00"}</p>
        {p.goodFor && <p className="gift-line">Good for {p.goodFor}</p>}
        <p className="gift-line">
          For <strong>{p.recipient || "…"}</strong> · From <strong>{p.from || "…"}</strong>
        </p>
        {p.message && <p className="gift-message">“{p.message}”</p>}
        <p className="gift-code">{p.code ?? "GFT-····-····-····"}</p>
        <p className="gift-howto">
          {p.phone ? `To book, ${reachBy(p.phoneVia, p.phone)} and mention your gift certificate. ` : ""}Show this code when you book or check out. This certificate does not expire.
        </p>
      </div>
      <GiftBand shapes={look.bottom} className="gift-band" />
    </div>
  );
}
