import { designFormat, designLayout, ensureContrast, photoRef, qrLabel, readableTextOn, shortUrl, themeColors, type DesignFields, type ThemeColors } from "@sas/core";
import { api } from "./api";
import { ensureFont, fontSet } from "./fonts";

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

/** The business's own photos for designs (owner, 2026-12-18). */
export interface MyPhoto {
  id: string;
  width: number;
  height: number;
  createdAt: string;
}
export const photos = {
  list: (id: string) => api<{ photos: MyPhoto[]; limit: number }>(`${b(id)}/photos`),
  add: (id: string, body: { image: string; thumb: string }) => api<{ id: string; width: number; height: number }>(`${b(id)}/photos`, { body }),
  remove: (id: string, photoId: string) => api(`${b(id)}/photos/${photoId}`, { method: "DELETE" }),
};

/** Where a design's photo is: a built-in one, or one of the business's own (signed-in only). */
export function photoUrl(businessId: string, ref: string | null | undefined, thumb = false): string | null {
  const p = photoRef(ref);
  if (!p) return null;
  if (p.kind === "stock") return `/stock/${p.id}${thumb ? "-thumb" : ""}.jpg`;
  return `/api/businesses/${businessId}/photos/${p.id}${thumb ? "?size=thumb" : ""}`;
}

/** Makes a photo from the phone or computer smaller (at most 2000 pixels across) and a thumbnail, both JPEG. */
export async function preparePhoto(file: File): Promise<{ image: string; thumb: string }> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("That file isn't a photo this browser can open. Try a JPG or PNG.");
  const draw = (max: number, quality: number) => {
    const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * k));
    c.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bitmap, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", quality);
  };
  const out = { image: draw(2000, 0.85), thumb: draw(320, 0.75) };
  bitmap.close();
  return out;
}

const photoCache = new Map<string, Promise<HTMLImageElement | null>>();
/** Loads a design's photo once per visit. */
export function loadPhoto(businessId: string, ref: string | null | undefined): Promise<HTMLImageElement | null> {
  const url = photoUrl(businessId, ref);
  if (!url) return Promise.resolve(null);
  if (!photoCache.has(url)) photoCache.set(url, loadImage(url));
  return photoCache.get(url)!;
}
export const forgetPhoto = (url: string) => photoCache.delete(url);

/** Everything a saved design needs to be drawn: logo, QR code, photo and its fonts. */
export async function designAssets(businessId: string, profile: MarketingProfile, f: DesignFields) {
  const url = f.qrUrl?.trim() ?? "";
  const [logo, qr, photo] = await Promise.all([
    loadImage(profile.logoUrl),
    f.qr && /^https?:\/\/\S+$/i.test(url) ? designs.qr(businessId, url).then((r) => r.rows).catch(() => null) : Promise.resolve(null),
    designLayout(f.layout).photo ? loadPhoto(businessId, f.photo) : Promise.resolve(null),
    ensureFont(f.font),
  ]);
  return { logo, qr, photo };
}

/** Up to three strong colors from the logo, for "colors from your logo". */
export function logoColors(img: HTMLImageElement): string[] {
  const n = 64;
  const c = document.createElement("canvas");
  c.width = n;
  c.height = n;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, n, n);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, n, n).data;
  } catch {
    return [];
  }
  const bins = new Map<number, { w: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    if (a < 200) continue;
    const max = Math.max(r, g, b) / 255;
    const min = Math.min(r, g, b) / 255;
    const l = (max + min) / 2;
    const sat = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
    if (sat < 0.3 || l < 0.12 || l > 0.88) continue;
    let h = 0;
    const d = max - min;
    const [rr, gg, bb] = [r / 255, g / 255, b / 255];
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    const bin = Math.floor((((h * 60 + 360) % 360) / 360) * 18);
    const e = bins.get(bin) ?? { w: 0, r: 0, g: 0, b: 0 };
    e.w += sat;
    e.r += r * sat;
    e.g += g * sat;
    e.b += b * sat;
    bins.set(bin, e);
  }
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, "0");
  const picked: number[] = [];
  for (const [bin] of [...bins.entries()].sort((a, b) => b[1].w - a[1].w)) {
    if (picked.every((p) => Math.min(Math.abs(p - bin), 18 - Math.abs(p - bin)) >= 2)) picked.push(bin);
    if (picked.length === 3) break;
  }
  return picked.map((bin) => {
    const e = bins.get(bin)!;
    return `#${hex(e.r / e.w)}${hex(e.g / e.w)}${hex(e.b / e.w)}`;
  });
}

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
  /** The design's photo, for the photo layouts. */
  photo?: HTMLImageElement | null;
  /** Draw at another size (the wide copy for a Facebook link card). */
  size?: { width: number; height: number };
}

type Fonts = ReturnType<typeof fontSet>;
interface Ink {
  text: string;
  muted: string;
  accent: string;
  accentText: string;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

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

function drawLogo(ctx: CanvasRenderingContext2D, logo: HTMLImageElement, x: number, y: number, maxW: number, maxH: number, tile = false): number {
  const k = Math.min(maxW / logo.naturalWidth, maxH / logo.naturalHeight);
  const w = logo.naturalWidth * k;
  const h = logo.naturalHeight * k;
  if (tile) {
    // On a photo, the logo sits on a white tile so it always shows.
    const p = maxH * 0.12;
    ctx.fillStyle = "#ffffff";
    pill(ctx, x - p, y - p, w + p * 2, h + p * 2, p);
  }
  ctx.drawImage(logo, x, y, w, h);
  return w;
}

/** A photo filling the box, cropped to keep the top, middle or bottom. */
function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, b: Box, focus: string | undefined) {
  const k = Math.max(b.w / img.naturalWidth, b.h / img.naturalHeight);
  const sw = b.w / k;
  const sh = b.h / k;
  const sx = (img.naturalWidth - sw) / 2;
  const fy = focus === "top" ? 0 : focus === "bottom" ? 1 : 0.5;
  const sy = (img.naturalHeight - sh) * fy;
  ctx.drawImage(img, sx, sy, sw, sh, b.x, b.y, b.w, b.h);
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

function shapes(ctx: CanvasRenderingContext2D, W: number, H: number, u: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(W - 120 * u, 140 * u, 340 * u, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(60 * u, H - 40 * u, 220 * u, 0, Math.PI * 2);
  ctx.fill();
}

/** Draws the design on the canvas at its full size (for example 1080 x 1080 for a square post). */
export function renderDesign(canvas: HTMLCanvasElement, v: RenderInput): void {
  const f = designFormat(v.format);
  const W = v.size?.width ?? f.width;
  const H = v.size?.height ?? f.height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const c = themeColors(v.theme, v.brandColor, v.fields.color);
  const fonts = fontSet(v.fields.font, c.serif);
  if (v.format === "card") return drawCard(ctx, W, H, c, v, fonts);

  const u = Math.min(W, H) / 1080;
  const wide = W / H > 1.4;
  const layout = designLayout(v.fields.layout).id;
  const photo = v.photo ?? null;
  const ink: Ink = { text: c.text, muted: c.muted, accent: c.accent, accentText: c.accentText };
  const full: Box = { x: 0, y: 0, w: W, h: H };

  if (layout === "photo" && photo) {
    drawCover(ctx, photo, full, v.fields.photoY);
    // Darkened enough that white words read on any photo (black at 55% or more).
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, H * 0.45, 0, H);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0,0.3)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const accent = ensureContrast(c.accent === c.text ? c.background : c.accent, "#262626", 3);
    const photoInk: Ink = { text: "#ffffff", muted: "#f3f4f6", accent, accentText: readableTextOn(accent) };
    return drawContent(ctx, full, "left", photoInk, v, fonts, u, { pad: 80 * u, logoTile: true });
  }
  if (layout === "split" && photo) {
    ctx.fillStyle = c.background;
    ctx.fillRect(0, 0, W, H);
    if (wide) {
      const pw = Math.round(W * 0.45);
      drawCover(ctx, photo, { x: 0, y: 0, w: pw, h: H }, v.fields.photoY);
      return drawContent(ctx, { x: pw, y: 0, w: W - pw, h: H }, "left", ink, v, fonts, u, { pad: 64 * u, oneColumn: true });
    }
    const ph = Math.round(H * (H / W > 1.2 ? 0.5 : 0.44));
    drawCover(ctx, photo, { x: 0, y: 0, w: W, h: ph }, v.fields.photoY);
    if (v.logo) drawLogo(ctx, v.logo, 56 * u, 56 * u, 220 * u, 96 * u, true);
    return drawContent(ctx, { x: 0, y: ph, w: W, h: H - ph }, "left", ink, v, fonts, u, { pad: 64 * u, noHeader: !!v.logo, nameOnly: !!v.logo, compact: true });
  }
  if (layout === "frame" && photo) {
    drawCover(ctx, photo, full, v.fields.photoY);
    const inset = (wide ? 48 : 72) * u;
    const panel: Box = wide ? { x: W * 0.2, y: inset, w: W * 0.6, h: H - inset * 2 } : { x: inset, y: inset * (H / W > 1.2 ? 2.2 : 1), w: W - inset * 2, h: H - inset * 2 * (H / W > 1.2 ? 2.2 : 1) };
    ctx.fillStyle = c.background;
    pill(ctx, panel.x, panel.y, panel.w, panel.h, 28 * u);
    return drawContent(ctx, panel, "center", ink, v, fonts, u, { pad: 56 * u, compact: true });
  }
  ctx.fillStyle = c.background;
  ctx.fillRect(0, 0, W, H);
  if (layout === "centered" || layout === "frame") {
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 4 * u;
    ctx.strokeRect(36 * u, 36 * u, W - 72 * u, H - 72 * u);
    return drawContent(ctx, full, "center", ink, v, fonts, u, { pad: 96 * u });
  }
  shapes(ctx, W, H, u, c.shape);
  drawContent(ctx, full, "left", ink, v, fonts, u, { pad: 80 * u });
}

interface ContentOpts {
  pad: number;
  /** A white tile behind the logo (on photos). */
  logoTile?: boolean;
  /** The logo is drawn elsewhere: show only the business name at the top. */
  nameOnly?: boolean;
  noHeader?: boolean;
  /** Everything in one column (no QR code beside the words). */
  oneColumn?: boolean;
  /** Less room: smaller headline. */
  compact?: boolean;
}

/** The words, button, contact line, web address and QR code, laid out in the box. */
function drawContent(ctx: CanvasRenderingContext2D, box: Box, align: "left" | "center", ink: Ink, v: RenderInput, fonts: Fonts, u: number, o: ContentOpts) {
  const center = align === "center";
  const pad = o.pad;
  const W = box.w;
  const H = box.h;
  const left = box.x + pad;
  const mid = box.x + W / 2;
  const wide = W / H > 1.4 && !o.oneColumn;
  const tall = H / W > 1.2;
  const textW = wide && !center ? W * 0.6 - pad : W - pad * 2;
  const fields = v.fields;
  const link = fields.qrUrl?.trim() ?? "";
  const qr = fields.qr ? v.qr : null;
  const address = fields.address && /^https?:\/\/\S+$/i.test(link) ? shortUrl(link) : "";
  // The contact line leaves out the web address when it's printed on its own line.
  const contact = address ? fields.contact.split(/\s*·\s*/).filter((part) => part && shortUrl(part) !== address).join("  ·  ") : fields.contact;
  const tx = center ? mid : left;
  const ta: CanvasTextAlign = center ? "center" : "left";

  // Top: logo and the business name.
  let y = box.y + pad;
  if (!o.noHeader || o.nameOnly) {
    if (center) {
      if (v.logo && !o.nameOnly) {
        const lh = 96 * u;
        const k = Math.min((260 * u) / v.logo.naturalWidth, lh / v.logo.naturalHeight);
        drawLogo(ctx, v.logo, mid - (v.logo.naturalWidth * k) / 2, y, 260 * u, lh, o.logoTile);
        y += lh + 20 * u;
      }
      ctx.fillStyle = ink.text;
      const nf = fit(ctx, v.business, (s) => fonts.bold(s), W - pad * 2, 40 * u, 2);
      ctx.font = fonts.bold(nf.size);
      y = drawLines(ctx, nf.lines, mid, y, nf.size * 1.2, "center") + (tall ? 70 : 40) * u;
    } else {
      let x = left;
      const rowH = (o.compact ? 80 : 110) * u;
      if (v.logo && !o.nameOnly) x += drawLogo(ctx, v.logo, left, y, 260 * u, rowH, o.logoTile) + 28 * u;
      ctx.fillStyle = ink.text;
      const nf = fit(ctx, v.business, (s) => fonts.bold(s), (wide ? box.x + W * 0.6 : box.x + W) - x - pad, (o.compact ? 38 : 44) * u, 2);
      ctx.font = fonts.bold(nf.size);
      const nameH = nf.lines.length * nf.size * 1.2;
      drawLines(ctx, nf.lines, x, y + Math.max(0, ((o.nameOnly ? nameH : rowH) - nameH) / 2), nf.size * 1.2);
      y += Math.max(o.nameOnly ? nameH : rowH, nameH) + (o.compact ? 36 : wide ? 50 : 90) * u;
    }
  }

  // Bottom, from the bottom up: web address, contact line, QR code (centered layouts), button.
  const bottom = box.y + H - pad;
  let foot = bottom;
  const qrSize = qr ? (center ? (o.compact ? 170 : 200) * u : wide ? H * 0.42 : (o.compact ? 190 : 230) * u) : 0;
  // Beside a QR code (left layouts), the footer words stay clear of it.
  const footW = qr && !center && !wide ? textW - qrSize - 30 * u : textW;
  if (address) {
    ctx.fillStyle = ink.text;
    const af = fit(ctx, address, (s) => fonts.bold(s), footW, 34 * u, 2);
    ctx.font = fonts.bold(af.size);
    foot -= af.lines.length * af.size * 1.25;
    drawLines(ctx, af.lines, tx, foot, af.size * 1.25, ta);
    foot -= 12 * u;
  }
  if (contact) {
    ctx.fillStyle = ink.muted;
    const cf = fit(ctx, contact, (s) => fonts.body(s, 500), footW, (o.compact ? 32 : 38) * u, 2);
    ctx.font = fonts.body(cf.size, 500);
    foot -= cf.lines.length * cf.size * 1.25;
    drawLines(ctx, cf.lines, tx, foot, cf.size * 1.25, ta);
  }
  let qrTop = box.y + H;
  if (qr) {
    const label = qrLabel(link);
    if (center) {
      ctx.fillStyle = ink.muted;
      ctx.font = fonts.bold(26 * u);
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      foot -= (contact || address ? 28 : 0) * u;
      ctx.fillText(label, mid, foot, W - pad * 2);
      foot -= 34 * u + qrSize;
      drawQr(ctx, qr, mid - qrSize / 2, foot, qrSize);
      foot -= 24 * u;
    } else {
      const qx = box.x + W - pad - qrSize;
      const qy = bottom - qrSize - (wide ? 0 : 46 * u);
      if (!wide) qrTop = qy;
      drawQr(ctx, qr, qx, qy, qrSize);
      if (!wide) {
        ctx.fillStyle = ink.muted;
        ctx.font = fonts.bold(28 * u);
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(label, qx + qrSize / 2, bottom - 4 * u, qrSize + 60 * u);
      }
    }
  }

  // The call to action, above the footer.
  let ctaTop = foot;
  if (fields.cta) {
    ctx.font = fonts.bold((o.compact ? 38 : 44) * u);
    const tw = Math.min(ctx.measureText(fields.cta).width, (center ? W - pad * 2 : footW) - 80 * u);
    const h = (o.compact ? 84 : 96) * u;
    ctaTop = foot - (contact || address ? 32 * u : 0) - h;
    const pw = tw + 80 * u;
    const px = center ? mid - pw / 2 : left;
    ctx.fillStyle = ink.accent;
    pill(ctx, px, ctaTop, pw, h, h / 2);
    ctx.fillStyle = ink.accentText;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(fields.cta, px + pw / 2, ctaTop + h / 2, pw - 80 * u);
  }

  // Middle: badge, headline and message, sized for the space left; centered in it on tall and centered designs.
  const top = y;
  const middleBottom = Math.min(ctaTop, qrTop) - (o.compact ? 32 : 50) * u;
  const room = Math.max(40 * u, middleBottom - top);
  const headMax = (o.compact ? (tall ? 110 : 84) : tall ? 160 : wide ? 100 : 124) * u;
  const bodyMax = (o.compact ? 38 : tall ? 58 : 46) * u;
  let badgeH = 0;
  let badgeW = 0;
  const badgeFont = (o.compact ? 40 : tall ? 56 : 48) * u;
  if (fields.badge) {
    ctx.font = fonts.bold(badgeFont);
    badgeW = Math.min(ctx.measureText(fields.badge).width + 64 * u, textW);
    badgeH = (o.compact ? 72 : tall ? 96 : 84) * u;
  }
  const gapBadge = (o.compact ? 28 : 44) * u;
  const headLines = Math.max(1, Math.floor((room * 0.6) / (headMax * 1.08)) || 1);
  const head = fit(ctx, fields.headline, fonts.head, textW, headMax, tall && !o.compact ? 5 : headLines);
  const headH = head.lines.length * head.size * 1.08;
  const bodyRoom = room - (badgeH ? badgeH + gapBadge : 0) - headH - 28 * u;
  let body = fields.body && bodyRoom > 0 ? fit(ctx, fields.body, (s) => fonts.body(s), textW, bodyMax, Math.max(1, Math.floor(bodyRoom / (bodyMax * 1.35)))) : null;
  // Too little room for the message to read well (or to fit at all): leave it out rather than crowd the button.
  if (body && (body.size < 24 * u || body.lines.length * body.size * 1.35 > bodyRoom)) body = null;
  const total = (badgeH ? badgeH + gapBadge : 0) + headH + (body ? 28 * u + body.lines.length * body.size * 1.35 : 0);
  y = tall || center ? top + Math.max(0, (room - total) / 2) : top;
  if (badgeH) {
    ctx.font = fonts.bold(badgeFont);
    ctx.fillStyle = ink.accent;
    pill(ctx, center ? mid - badgeW / 2 : left, y, badgeW, badgeH, 18 * u);
    ctx.fillStyle = ink.accentText;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(fields.badge, (center ? mid - badgeW / 2 : left) + badgeW / 2, y + badgeH / 2, badgeW - 48 * u);
    y += badgeH + gapBadge;
  }
  ctx.font = fonts.head(head.size);
  ctx.fillStyle = ink.text;
  y = drawLines(ctx, head.lines, tx, y, head.size * 1.08, ta) + 28 * u;
  if (body) {
    ctx.font = fonts.body(body.size);
    ctx.fillStyle = ink.muted;
    drawLines(ctx, body.lines, tx, y, body.size * 1.35, ta);
  }
}

function drawCard(ctx: CanvasRenderingContext2D, W: number, H: number, c: ThemeColors, v: RenderInput, fonts: Fonts) {
  const pad = 60;
  ctx.fillStyle = c.background;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = c.shape;
  ctx.beginPath();
  ctx.arc(W - 40, -20, 260, 0, Math.PI * 2);
  ctx.fill();
  const qrSize = v.qr && v.fields.qr ? 230 : 0;
  const textW = W - pad * 2 - (qrSize ? qrSize + 40 : 0);
  let y = pad;
  let x = pad;
  if (v.logo) x += drawLogo(ctx, v.logo, pad, y, 170, 90) + 22;
  ctx.fillStyle = c.text;
  const nf = fit(ctx, v.business, (s) => fonts.bold(s), W - x - pad - (qrSize ? qrSize + 20 : 0), 40, 2);
  ctx.font = fonts.bold(nf.size);
  drawLines(ctx, nf.lines, x, y + Math.max(0, (90 - nf.lines.length * nf.size * 1.2) / 2), nf.size * 1.2);
  y += 90 + 50;
  if (v.fields.person) {
    const pf = fit(ctx, v.fields.person, fonts.head, textW, 58, 1);
    ctx.font = fonts.head(pf.size);
    ctx.fillStyle = c.text;
    y = drawLines(ctx, pf.lines, pad, y, pf.size * 1.15);
  }
  if (v.fields.title) {
    const tf = fit(ctx, v.fields.title, (s) => fonts.body(s, 500), textW, 32, 1);
    ctx.font = fonts.body(tf.size, 500);
    ctx.fillStyle = c.muted;
    y = drawLines(ctx, tf.lines, pad, y + 4, tf.size * 1.25);
  }
  const address = v.fields.address && /^https?:\/\/\S+$/i.test(v.fields.qrUrl?.trim() ?? "") ? shortUrl(v.fields.qrUrl) : "";
  const own = address ? v.fields.contact.split(/\s*·\s*/).filter((part) => part && shortUrl(part) !== address).join("\n") : v.fields.contact;
  const contact = [own, v.fields.body, address].filter(Boolean).join("\n");
  if (contact) {
    const cf = fit(ctx, contact, (s) => fonts.body(s, 500), textW, 30, 5);
    ctx.font = fonts.body(cf.size, 500);
    ctx.fillStyle = c.text;
    drawLines(ctx, cf.lines, pad, H - pad - cf.lines.length * cf.size * 1.3, cf.size * 1.3);
  }
  if (qrSize && v.qr) {
    drawQr(ctx, v.qr, W - pad - qrSize, H - pad - qrSize - 34, qrSize);
    ctx.fillStyle = c.muted;
    ctx.font = fonts.bold(24);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(v.fields.cta || qrLabel(v.fields.qrUrl), W - pad - qrSize / 2, H - pad - 26, qrSize + 30);
  }
}
