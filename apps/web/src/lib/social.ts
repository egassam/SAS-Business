import { api } from "./api";
import { designAssets, designs, renderDesign, type Design } from "./designs";

export type SocialNetwork = "facebook" | "instagram";

export interface SocialStatus {
  /** No SAS Business's Meta app is set up (until then, posting isn't available). */
  ready: boolean;
  isOwner: boolean;
  account: { pageName: string; instagram: { username: string } | null; status: "active" | "needs_login"; connectedAt: string } | null;
  /** After signing in with Facebook: the owner's Pages to choose from. */
  choosePages: Array<{ id: string; name: string; instagram: string | null }> | null;
}

export interface PostPublish {
  status: "scheduled" | "publishing" | "published" | "failed";
  to: SocialNetwork[];
  at: string | null;
  publishedAt: string | null;
  error: string | null;
  facebookDone: boolean;
  instagramDone: boolean;
}

export type PublishResult = { status: "published" } | { status: "failed"; error: string } | { status: "scheduled"; publishAt: string };
export type FinishResult = { result: "connected" | "choose" | "cancelled" | "refused" | "no_pages" | "expired"; businessId?: string };

const b = (id: string) => `/api/businesses/${id}`;
export const social = {
  status: (id: string) => api<SocialStatus>(`${b(id)}/social`),
  connect: (id: string) => api<{ url: string }>(`${b(id)}/social/connect`, { body: {} }),
  finish: (body: { state: string; code: string; error: string }) => api<FinishResult>("/api/social/finish", { body }),
  choosePage: (id: string, pageId: string) => api(`${b(id)}/social/page`, { body: { pageId } }),
  disconnect: (id: string) => api<{ ok: true; stopped: number }>(`${b(id)}/social`, { method: "DELETE" }),
  publish: (id: string, postId: string, body: { to: SocialNetwork[]; when: string; image: string | null; fbCard?: { url: string; title: string; image: string } | null }) => api<PublishResult>(`${b(id)}/posts/${postId}/publish`, { body }),
  retry: (id: string, postId: string) => api<PublishResult>(`${b(id)}/posts/${postId}/publish/retry`, { body: {} }),
  cancel: (id: string, postId: string) => api(`${b(id)}/posts/${postId}/publish/cancel`, { body: {} }),
  adminGet: () => api<{ appId: string; secretSaved: boolean; ready: boolean; connected: number }>("/api/platform/social"),
  adminSave: (body: { appId: string; appSecret: string }) => api("/api/platform/social", { method: "PUT", body }),
};

/** Draws a saved design as a JPEG (what Instagram takes), the way the design studio shows it. `wide`: Facebook's link card size. */
export async function designJpeg(businessId: string, d: Design, opts: { wide?: boolean } = {}): Promise<{ dataUrl: string; width: number; height: number }> {
  const profile = await designs.profile(businessId);
  const { logo, qr, photo } = await designAssets(businessId, profile, d.fields);
  const canvas = document.createElement("canvas");
  renderDesign(canvas, { format: d.format, theme: d.theme, fields: d.fields, business: profile.name, brandColor: profile.brandColor, logo, qr, photo, size: opts.wide ? { width: 1200, height: 630 } : undefined });
  return { dataUrl: canvas.toDataURL("image/jpeg", 0.9), width: canvas.width, height: canvas.height };
}

/** Instagram takes pictures from 4:5 (tall) to 1.91:1 (wide). */
export const instagramShapeOk = (w: number, h: number) => w / h >= 0.795 && w / h <= 1.915;

export const networkLabel = (n: SocialNetwork) => (n === "facebook" ? "Facebook" : "Instagram");
export const networksText = (ns: SocialNetwork[]) => (["facebook", "instagram"] as const).filter((n) => ns.includes(n)).map(networkLabel).join(" and ");

/** A Meta data deletion request, by the confirmation code Facebook showed (public). */
export type DeletionStatus = { found: false } | { found: true; requestedAt: string; completedAt: string | null; removed: number };
export const deletionStatus = (code: string) => api<DeletionStatus>(`/api/social/data-deletion?code=${encodeURIComponent(code)}`);
