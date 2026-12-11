import { designFormat, themeColors, type DesignFields, type ThemeColors } from "@sas/core";
import { api } from "./api";

export interface Design {
  id: string;
  kind: string;
  format: string;
  theme: string;
  fields: DesignFields;
  updatedAt: string;
}

export interface MarketingProfile {
  name: string;
  templateId: string;
  phone: string;
  brandColor: string | null;
  logoUrl: string | null;
  bookingPath: string | null;
  joinPath?: string | null;
}

const b = (id: string) => `/api/businesses/${id}`;
export const designs = {
  profile: (id: string) => api<MarketingProfile>(`${b(id)}/marketing/profile`),
  qr: (id: string, url: string) => api<{ rows: string[] }>(`${b(id)}/marketing/qr?url=${encodeURIComponent(url)}`),
  list: (id: string) => api<{ designs: Design[] }>(`${b(id)}/designs`),
  get: (id: string, designId: string) => api<Design>(`${b(id)}/designs/${designId}`),
  create: (id: string, body: Omit<Design, "id" | "updatedAt">) => api<{ id: string }>(`${b(id)}/designs`, { body }),
  update: (id: string, designId: string, body: Omit<Design, "id" | "updatedAt">) => api(`${b(id)}/designs/${designId}`, { method: "PUT", body }),
  remove: (id: string, designId: string) => api(`${b(id)}/designs/${designId}`, { method: "DELETE" }),
};

/** Loads an image (the business logo), or null if it can't be loaded. */
export function loadImage(src: string | null): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export interface RenderInput {
  format: string;
  theme: string;
  fields: DesignFields;
  business: string;
  brandColor: string | null;
  logo: HTMLImageElement | null;
  /** QR code squares, row by row ("1" is dark). */
  qr: string[] | null;
}

const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const SERIF = 'Georgia, "Times New Roman", serif';

/** Splits text into lines that fit `width`, keeping the line breaks people typed. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= width || !line) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out.filter((l, i, all) => l || (i > 0 && i < all.length - 1));
}

/** Text in the largest size (up to `max`) that fits in `maxLines` lines. Returns the lines and the size. */
function fit(ctx: CanvasRenderingContext2D, text: string, font: (size: number) => string, width: number, max: number, maxLines: number): { lines: string[]; size: number } {
  for (let size = max; size > 12; size -= 2) {
    ctx.font = font(size);
    const lines = wrap(ctx, text, width);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= width)) return { lines, size };
  }
  ctx.font = font(12);
  return { lines: wrap(ctx, text, width).slice(0, maxLines), size: 12 };
}

function drawLines(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, lineHeight: number, align: CanvasTextAlign = "left"): number {
  ctx.textAlign = align;
  ctx.textBaseline = "top";
  for (const l of lines) {
    ctx.fillText(l, x, y);
    y += lineHeight;
  }
  return y;
}

function pill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function drawLogo(ctx: CanvasRenderingContext2D, logo: HTMLImageElement, x: number, y: number, maxW: number, maxH: number): number {
  const k = Math.min(maxW / logo.naturalWidth, maxH / logo.naturalHeight);
  const w = logo.naturalWidth * k;
  ctx.drawImage(logo, x, y, w, logo.naturalHeight * k);
  return w;
}

/** A QR code on a white square (so phones can read it on any background). */
function drawQr(ctx: CanvasRenderingContext2D, rows: string[], x: number, y: number, size: number) {
  const n = rows.length;
  const quiet = size * 0.08;
  ctx.fillStyle = "#ffffff";
  pill(ctx, x, y, size, size, size * 0.06);
  const cell = (size - quiet * 2) / n;
  ctx.fillStyle = "#000000";
  rows.forEach((row, r) => {
    for (let c = 0; c < n; c++) if (row[c] === "1") ctx.fillRect(x + quiet + c * cell, y + quiet + r * cell, Math.ceil(cell), Math.ceil(cell));
  });
}

/** Draws the design on the canvas at its full size (for example 1080 x 1080 for a square post). */
export function renderDesign(canvas: HTMLCanvasElement, v: RenderInput): void {
  const f = designFormat(v.format);
  canvas.width = f.width;
  canvas.height = f.height;
  const ctx = canvas.getContext("2d")!;
  const c = themeColors(v.theme, v.brandColor);
  if (v.format === "card") return drawCard(ctx, f.width, f.height, c, v);

  const W = f.width;
  const H = f.height;
  const u = Math.min(W, H) / 1080;
  const wide = W / H > 1.4;
  const pad = 80 * u;
  const font = (weight: number, serif = c.serif) => (size: number) => `${weight} ${size}px ${serif ? SERIF : SANS}`;

  // Background and soft shapes.
  ctx.fillStyle = c.background;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = c.shape;
  ctx.beginPath();
  ctx.arc(W - 120 * u, 140 * u, 340 * u, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(60 * u, H - 40 * u, 220 * u, 0, Math.PI * 2);
  ctx.fill();

  const textW = wide ? W * 0.6 - pad : W - pad * 2;
  const qrSize = v.qr ? (wide ? H * 0.42 : 230 * u) : 0;

  // Top: logo and the business name.
  let y = pad;
  let x = pad;
  if (v.logo) {
    x += drawLogo(ctx, v.logo, pad, y, 260 * u, 110 * u) + 28 * u;
  }
  ctx.fillStyle = c.text;
  const nameFit = fit(ctx, v.business, font(700, false), (wide ? W * 0.6 : W) - x - pad, 44 * u, 2);
  ctx.font = font(700, false)(nameFit.size);
  const nameBlockH = nameFit.lines.length * nameFit.size * 1.2;
  drawLines(ctx, nameFit.lines, x, y + Math.max(0, (110 * u - nameBlockH) / 2), nameFit.size * 1.2);
  y += Math.max(110 * u, nameBlockH) + (wide ? 50 * u : 90 * u);

  // Bottom: contact line, and the QR code if any.
  const bottom = H - pad;
  let footerTop = bottom;
  let qrTop: number = H;
  if (v.fields.contact) {
    ctx.fillStyle = c.muted;
    const cf = fit(ctx, v.fields.contact, font(500, false), textW, 38 * u, 2);
    ctx.font = font(500, false)(cf.size);
    footerTop = bottom - cf.lines.length * cf.size * 1.25;
    drawLines(ctx, cf.lines, pad, footerTop, cf.size * 1.25);
  }
  if (v.qr) {
    const qx = W - pad - qrSize;
    const qy = bottom - qrSize - (wide ? 0 : 46 * u);
    if (!wide) qrTop = qy;
    drawQr(ctx, v.qr, qx, qy, qrSize);
    if (!wide) {
      ctx.fillStyle = c.muted;
      ctx.font = font(600, false)(30 * u);
      ctx.textAlign = "center";
      ctx.fillText("Scan to book", qx + qrSize / 2, bottom - 34 * u);
    }
  }

  // The call to action, above the contact line.
  let ctaTop = footerTop;
  if (v.fields.cta) {
    ctx.font = font(700, false)(44 * u);
    const tw = Math.min(ctx.measureText(v.fields.cta).width, textW - 80 * u);
    const h = 96 * u;
    ctaTop = footerTop - (v.fields.contact ? 36 * u : 0) - h;
    ctx.fillStyle = c.accent;
    pill(ctx, pad, ctaTop, tw + 80 * u, h, h / 2);
    ctx.fillStyle = c.accentText;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(v.fields.cta, pad + 40 * u, ctaTop + h / 2, textW - 80 * u);
  }

  // Middle: badge, headline and message, sized for the space left and centered in it on tall designs.
  const tall = H / W > 1.2;
  const top = y;
  // The words end above the button, and above the QR code when it sits under them.
  const middleBottom = Math.min(ctaTop, qrTop) - 50 * u;
  const room = middleBottom - top;
  const headMax = (tall ? 160 : wide ? 100 : 124) * u;
  const bodyMax = (tall ? 58 : 46) * u;
  let badgeH = 0;
  let badgeW = 0;
  if (v.fields.badge) {
    ctx.font = font(800, false)((tall ? 56 : 48) * u);
    badgeW = Math.min(ctx.measureText(v.fields.badge).width + 64 * u, textW);
    badgeH = (tall ? 96 : 84) * u;
  }
  const head = fit(ctx, v.fields.headline, font(800), textW, headMax, tall ? 5 : Math.max(1, Math.floor((room * 0.6) / (headMax * 1.08)) || 1));
  const headH = head.lines.length * head.size * 1.08;
  const bodyRoom = room - (badgeH ? badgeH + 44 * u : 0) - headH - 28 * u;
  const body = v.fields.body ? fit(ctx, v.fields.body, font(400, false), textW, bodyMax, Math.max(1, Math.floor(bodyRoom / (bodyMax * 1.35)))) : null;
  const total = (badgeH ? badgeH + 44 * u : 0) + headH + (body ? 28 * u + body.lines.length * body.size * 1.35 : 0);
  y = tall ? top + Math.max(0, (room - total) / 2) : top;
  if (badgeH) {
    ctx.font = font(800, false)((tall ? 56 : 48) * u);
    ctx.fillStyle = c.accent;
    pill(ctx, pad, y, badgeW, badgeH, 18 * u);
    ctx.fillStyle = c.accentText;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(v.fields.badge, pad + 32 * u, y + badgeH / 2, textW - 64 * u);
    y += badgeH + 44 * u;
  }
  ctx.font = font(800)(head.size);
  ctx.fillStyle = c.text;
  y = drawLines(ctx, head.lines, pad, y, head.size * 1.08) + 28 * u;
  if (body) {
    ctx.font = font(400, false)(body.size);
    ctx.fillStyle = c.muted;
    drawLines(ctx, body.lines, pad, y, body.size * 1.35);
  }
}

function drawCard(ctx: CanvasRenderingContext2D, W: number, H: number, c: ThemeColors, v: RenderInput) {
  const font = (weight: number, serif = c.serif) => (size: number) => `${weight} ${size}px ${serif ? SERIF : SANS}`;
  const pad = 60;
  ctx.fillStyle = c.background;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = c.shape;
  ctx.beginPath();
  ctx.arc(W - 40, -20, 260, 0, Math.PI * 2);
  ctx.fill();
  const qrSize = v.qr ? 230 : 0;
  const textW = W - pad * 2 - (qrSize ? qrSize + 40 : 0);
  let y = pad;
  let x = pad;
  if (v.logo) x += drawLogo(ctx, v.logo, pad, y, 170, 90) + 22;
  ctx.fillStyle = c.text;
  const nf = fit(ctx, v.business, font(700, false), W - x - pad - (qrSize ? qrSize + 20 : 0), 40, 2);
  ctx.font = font(700, false)(nf.size);
  drawLines(ctx, nf.lines, x, y + Math.max(0, (90 - nf.lines.length * nf.size * 1.2) / 2), nf.size * 1.2);
  y += 90 + 50;
  if (v.fields.person) {
    const pf = fit(ctx, v.fields.person, font(800), textW, 58, 1);
    ctx.font = font(800)(pf.size);
    ctx.fillStyle = c.text;
    y = drawLines(ctx, pf.lines, pad, y, pf.size * 1.15);
  }
  if (v.fields.title) {
    const tf = fit(ctx, v.fields.title, font(500, false), textW, 32, 1);
    ctx.font = font(500, false)(tf.size);
    ctx.fillStyle = c.muted;
    y = drawLines(ctx, tf.lines, pad, y + 4, tf.size * 1.25);
  }
  const contact = [v.fields.contact, v.fields.body].filter(Boolean).join("\n");
  if (contact) {
    const cf = fit(ctx, contact, font(500, false), textW, 30, 4);
    ctx.font = font(500, false)(cf.size);
    ctx.fillStyle = c.text;
    drawLines(ctx, cf.lines, pad, H - pad - cf.lines.length * cf.size * 1.3, cf.size * 1.3);
  }
  if (v.qr) {
    drawQr(ctx, v.qr, W - pad - qrSize, H - pad - qrSize - 34, qrSize);
    ctx.fillStyle = c.muted;
    ctx.font = font(600, false)(24);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(v.fields.cta || "Scan to book", W - pad - qrSize / 2, H - pad - 26, qrSize + 30);
  }
}
