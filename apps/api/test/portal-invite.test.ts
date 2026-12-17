import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { sendPortalInviteBatch } from "../src/routes/portal-invite.js";
import type { FieldCrypto } from "../src/crypto.js";
import { H, lastPortalCode, portalCodes, setupApp, signUp } from "./helpers.js";

// Fake data only.
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let smtpPort = 0;
const inbox: Array<{ to: string; raw: string }> = [];
const PUBLIC = "https://app.example.com";

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: PUBLIC }));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "test" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  smtpPort = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const plain = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mailTo = (to: string) => inbox.filter((m) => m.to === to).map((m) => plain(m.raw));

let n = 0;
/** A business with email set up, the portal in testing, a family on one email and another client. */
async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const remoteAddress = `10.9.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const slug = `pi-${n}-${Date.now() % 100000}`;
  const settings = (portalEnabled: boolean, portalTesting: boolean) => req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled, portalTesting });
  expect((await settings(true, true)).statusCode).toBe(200);
  await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "info@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  const family = `rivera.${n}.${Date.now()}@example.com`;
  const samEmail = `sam.${n}.${Date.now()}@example.com`;
  const jamie = (await req("POST", "/clients", { name: "Jamie Rivera", email: family })).json().id as string;
  const riley = (await req("POST", "/clients", { name: "Riley Rivera", email: family.toUpperCase() })).json().id as string;
  const sam = (await req("POST", "/clients", { name: "Sam Lee", email: samEmail })).json().id as string;
  const noEmail = (await req("POST", "/clients", { name: "Pat Kim" })).json().id as string;
  const pub = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/portal/${slug}${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  /** Asks for a sign-in code; whether one was emailed. */
  const codeSent = async (email: string) => {
    const before = portalCodes.filter((c) => c.to.toLowerCase() === email.toLowerCase()).length;
    expect((await pub("POST", "/code", { email })).statusCode).toBe(200);
    return portalCodes.filter((c) => c.to.toLowerCase() === email.toLowerCase()).length > before;
  };
  return { businessId, req, slug, settings, family, samEmail, jamie, riley, sam, noEmail, pub, codeSent };
}

describe("client portal invitations (owner, 2026-12-14)", () => {
  it("testing: only invited clients sign in; the link stays out of other pages; one invitation with a note", async () => {
    const t = await setup();
    expect((await t.req("GET", "/booking/settings")).json()).toMatchObject({ portalEnabled: true, portalTesting: true });
    // The booking page doesn't link to the portal while it's in testing.
    expect((await app.inject({ method: "GET", url: `/api/book/${t.slug}` })).json().portalPath).toBeNull();
    expect((await t.req("GET", `/clients/${t.jamie}/portal-invite`)).json()).toEqual({ portal: "testing", invitedAt: null });

    // Before an invitation nobody gets a code (the answer looks the same).
    expect(await t.codeSent(t.family)).toBe(false);

    // Invite Jamie, with a note.
    const sent = await t.req("POST", `/clients/${t.jamie}/portal-invite`, { note: "Hi Jamie, would you try our new portal?\nThanks!" });
    expect(sent.statusCode, sent.body).toBe(200);
    const mail = mailTo(t.family);
    expect(mail).toHaveLength(1);
    expect(mail[0]).toContain("Subject: Your client portal at BCS Wellness");
    expect(mail[0]).toContain(`${PUBLIC}/portal/${t.slug}`);
    expect(mail[0]).toContain("would you try our new portal?");
    expect(mail[0]).toContain("You're one of the first to try");
    expect(mail[0]).toContain("6-digit code");
    expect((await t.req("GET", `/clients/${t.jamie}/portal-invite`)).json().invitedAt).toBe(sent.json().invitedAt);

    // Jamie (and Riley, on the same email) can sign in; Sam can't.
    expect(await t.codeSent(t.family)).toBe(true);
    const login = await t.pub("POST", "/login", { email: t.family, code: lastPortalCode(t.family) });
    expect(login.statusCode, login.body).toBe(200);
    const me = await app.inject({ method: "GET", url: `/api/portal/${t.slug}/me`, headers: { cookie: `sas_portal=${login.cookies.find((c) => c.name === "sas_portal")!.value}` } });
    expect(me.json().clients.map((c: { name: string }) => c.name).sort()).toEqual(["Jamie Rivera", "Riley Rivera"]);
    expect(await t.codeSent(t.samEmail)).toBe(false);

    // Invite all isn't offered in testing; a client without email can't be invited.
    expect((await t.req("POST", "/portal/invite-all", {})).statusCode).toBe(400);
    expect((await t.req("POST", `/clients/${t.noEmail}/portal-invite`, {})).json().error).toBe("no_email");

    // The activity log has ids only: no note, no email.
    const audit = (await db.query("SELECT action, resource_id, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'portal.invite%'", [t.businessId])).rows;
    expect(audit).toEqual([expect.objectContaining({ action: "portal.invite_sent", resource_id: t.jamie })]);
    expect(audit[0].m).toContain('"note": true');
    expect(audit[0].m).not.toContain("Jamie");
    expect(audit[0].m).not.toContain(t.family);
  });

  it("portal off: no invitations; for everyone: anyone signs in, and Invite all clients emails each address once", async () => {
    const t = await setup();
    await t.settings(false, false);
    expect((await t.req("GET", `/clients/${t.sam}/portal-invite`)).json().portal).toBe("off");
    expect((await t.req("POST", `/clients/${t.sam}/portal-invite`, {})).json().error).toBe("portal_off");

    // Testing first, with Sam invited.
    await t.settings(true, true);
    expect((await t.req("POST", `/clients/${t.sam}/portal-invite`, {})).statusCode).toBe(200);

    // Then on for everyone: the booking page links to it, and the family can sign in without an invitation.
    await t.settings(true, false);
    expect((await app.inject({ method: "GET", url: `/api/book/${t.slug}` })).json().portalPath).toBe(`/portal/${t.slug}`);
    expect(await t.codeSent(t.family)).toBe(true);

    // One email per address not yet invited: the family once; Sam (invited) and Pat (no email) not.
    expect((await t.req("GET", "/portal/invites")).json()).toMatchObject({ toInvite: 1, sent: 1 });
    const queued = await t.req("POST", "/portal/invite-all", {});
    expect(queued.json()).toEqual({ queued: 1 });
    for (let i = 0; i < 50 && (await t.req("GET", "/portal/invites")).json().sending; i++) {
      await sendPortalInviteBatch(db, crypto);
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((await t.req("GET", "/portal/invites")).json()).toEqual({ toInvite: 0, sending: 0, sent: 2, failed: 0 });
    const family = mailTo(t.family);
    expect(family).toHaveLength(1);
    expect(family[0]).toContain("BCS Wellness has a client portal");
    expect(family[0]).not.toContain("one of the first");
    expect(mailTo(t.samEmail)).toHaveLength(1);

    // A second press sends nothing more.
    expect((await t.req("POST", "/portal/invite-all", {})).json()).toEqual({ queued: 0 });
  });

  it("the background sender never re-sends a single invitation that is still on its way (upkeep, 2026-12-17)", async () => {
    const t = await setup();
    // A one-client invitation mid-send, as the request leaves it until the email is out.
    await db.query("INSERT INTO portal_invites (business_id, client_id, source, link, status, attempts) VALUES ($1,$2,'one','https://app.example.com/x','sending',1)", [t.businessId, t.sam]);
    await sendPortalInviteBatch(db, crypto);
    expect(mailTo(t.samEmail)).toHaveLength(0);
    expect((await db.query("SELECT status FROM portal_invites WHERE client_id = $1", [t.sam])).rows[0].status).toBe("sending");
    // One stuck far longer than any send never went: it shows as failed, so it can be sent again.
    await db.query("UPDATE portal_invites SET created_at = now() - interval '1 hour' WHERE client_id = $1", [t.sam]);
    await sendPortalInviteBatch(db, crypto);
    expect((await db.query("SELECT status FROM portal_invites WHERE client_id = $1", [t.sam])).rows[0].status).toBe("failed");
    expect(mailTo(t.samEmail)).toHaveLength(0);
  });

  it("only the owner invites everyone; invitations need someone who can see the client", async () => {
    const t = await setup();
    const { cookie: stranger } = await signUp(app);
    const res = await app.inject({ method: "POST", url: `/api/businesses/${t.businessId}/clients/${t.jamie}/portal-invite`, headers: { ...H, cookie: stranger }, payload: {} });
    expect([403, 404]).toContain(res.statusCode);
    const all = await app.inject({ method: "POST", url: `/api/businesses/${t.businessId}/portal/invite-all`, headers: { ...H, cookie: stranger }, payload: {} });
    expect([403, 404]).toContain(all.statusCode);
    expect(mailTo(t.family)).toHaveLength(0);
  });
});
