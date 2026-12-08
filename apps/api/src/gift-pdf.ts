import PDFDocument from "pdfkit";
import { GIFT_BAND_HEIGHT, GIFT_BAND_WIDTH, formatCents, giftLook, type GiftShape, reachBy } from "@sas/core";
import { pdfSafe } from "./invoice-pdf.js";

export interface GiftCardData {
  business: string;
  phone: string | null;
  phoneVia?: string | null;
  recipient: string;
  from: string;
  message: string;
  headline: string;
  goodFor: string;
  cents: number;
  code: string;
  design: string;
  brandColor: string | null;
  logo?: { bytes: Buffer; mime: string } | null;
}

/** How the recipient uses it, the same words everywhere. */
export const giftHowTo = (phone: string | null, via?: string | null) =>
  `${phone ? `To book, ${reachBy(via, phone)} and mention your gift certificate. ` : ""}Show this code when you book or check out. This certificate does not expire.`;

/** The designed certificate on a US Letter page, to print at home or keep on a phone. */
export function giftPdf(v: GiftCardData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const t = pdfSafe;
    const look = giftLook(v.design, v.brandColor);
    const doc = new PDFDocument({ size: "LETTER", margin: 36, info: { Title: t(`Gift certificate from ${v.business}`), Author: t(v.business) } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const x0 = 36;
    const W = doc.page.width - 72;
    const k = W / GIFT_BAND_WIDTH;
    const band = GIFT_BAND_HEIGHT * k;
    const pad = 28;
    const inner = W - 36 - pad * 2;

    // ---- Measure the words, so the panel fits them ----
    type Line = { text: string; font: string; size: number; color: string; gap: number; spacing?: number };
    const lines: Line[] = [
      { text: t(v.business), font: "Helvetica-Bold", size: 13, color: look.ink, gap: 6 },
      ...(v.headline ? [{ text: t(v.headline), font: "Times-BoldItalic", size: 30, color: look.accent, gap: 2 }] : []),
      { text: "GIFT CERTIFICATE", font: "Helvetica-Bold", size: 10, color: look.accent, gap: 4, spacing: 2 },
      { text: formatCents(v.cents), font: "Helvetica-Bold", size: 42, color: look.accent, gap: 4 },
      ...(v.goodFor ? [{ text: t(`Good for ${v.goodFor}`), font: "Helvetica", size: 13, color: look.ink, gap: 8 }] : []),
      { text: t(`For ${v.recipient}  ·  From ${v.from}`), font: "Helvetica", size: 13, color: look.ink, gap: 8 },
      ...(v.message ? [{ text: t(`“${v.message}”`), font: "Times-Italic", size: 13, color: look.ink, gap: 10 }] : []),
    ];
    const height = (l: Line) => doc.font(l.font).fontSize(l.size).heightOfString(l.text, { width: inner, align: "center", characterSpacing: l.spacing ?? 0 });
    const logo = v.logo && (v.logo.mime === "image/png" || v.logo.mime === "image/jpeg") ? v.logo : null;
    const logoH = logo ? 44 : 0;
    const codeH = 34;
    const howTo = t(giftHowTo(v.phone, v.phoneVia));
    const howH = doc.font("Helvetica").fontSize(9.5).heightOfString(howTo, { width: inner, align: "center" });
    const panelH = pad + logoH + lines.reduce((s, l) => s + height(l) + l.gap, 0) + 6 + codeH + 10 + howH + pad;
    const y0 = 40;
    const H = band * 2 + panelH - 24;

    // ---- Background, bands and panel ----
    doc.roundedRect(x0, y0, W, H, 16).fill(look.background);
    const drawBand = (shapes: GiftShape[], top: number) => {
      doc.save();
      doc.rect(x0, top, W, band).clip();
      doc.lineCap("round").lineJoin("round");
      for (const s of shapes) {
        doc.save();
        doc.translate(x0 + s.x * k, top + s.y * k);
        if (s.r) doc.rotate(s.r);
        doc.scale(k * (s.s ?? 1));
        doc.path(s.d);
        if (s.fill) doc.fillOpacity(s.o ?? 1).fill(s.fill);
        else doc.lineWidth(s.w ?? 1).strokeOpacity(s.o ?? 1).stroke(s.stroke ?? look.ink);
        doc.restore();
      }
      doc.restore();
    };
    doc.save();
    doc.roundedRect(x0, y0, W, H, 16).clip();
    drawBand(look.top, y0);
    drawBand(look.bottom, y0 + H - band);
    doc.restore();
    doc.fillOpacity(1).strokeOpacity(1);
    const px = x0 + 18;
    const py = y0 + band - 12;
    doc.roundedRect(px, py, W - 36, panelH, 12).fill(look.panel);

    // ---- Words ----
    let y = py + pad;
    const tx = px + pad;
    if (logo) {
      try {
        doc.image(logo.bytes, tx + inner / 2 - 80, y, { fit: [160, 38], align: "center" });
      } catch {
        /* a logo that can't be read is left out */
      }
      y += logoH;
    }
    for (const l of lines) {
      doc.font(l.font).fontSize(l.size).fillColor(l.color).text(l.text, tx, y, { width: inner, align: "center", characterSpacing: l.spacing ?? 0 });
      y += height(l) + l.gap;
    }
    y += 6;
    const codeW = 260;
    doc.roundedRect(tx + inner / 2 - codeW / 2, y, codeW, codeH, 8).fill("#f3f4f6");
    doc.font("Courier-Bold").fontSize(17).fillColor("#111827").text(t(v.code), tx, y + 9, { width: inner, align: "center", characterSpacing: 1 });
    y += codeH + 10;
    doc.font("Helvetica").fontSize(9.5).fillColor("#4b5563").text(howTo, tx, y, { width: inner, align: "center" });

    doc.font("Helvetica").fontSize(8).fillColor("#6b7280").text("Powered by No SAS Business", x0, y0 + H + 10, { width: W, align: "center" });
    doc.end();
  });
}

export const giftPdfName = (code: string) => `Gift certificate ${code.slice(-4)}.pdf`;
