import { HttpError, CODE_MINUTES, type CodeMailer, type CodePurpose } from "./auth.js";
import type { Config } from "./config.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail, type MailSettings } from "./email.js";

/** The install's own sender (SYSTEM_SMTP_URL), when it has one. */
export function systemMailSettings(config: Config): MailSettings | null {
  if (!config.SYSTEM_SMTP_URL || !config.SYSTEM_MAIL_FROM) return null;
  const u = new URL(config.SYSTEM_SMTP_URL);
  const secure = u.protocol === "smtps:";
  return {
    host: u.hostname,
    port: Number(u.port) || (secure ? 465 : 587),
    secure,
    user: decodeURIComponent(u.username),
    pass: decodeURIComponent(u.password),
    fromName: "No SAS Business",
    fromAddress: config.SYSTEM_MAIL_FROM,
  };
}

/**
 * Where a person's codes are sent from: the install's own sender, or else the email account
 * set up in one of their businesses (an owner's or admin's business first). Null: none yet.
 */
export async function codeMailSettings(db: Db, crypto: FieldCrypto, config: Config, userId: string): Promise<MailSettings | null> {
  const system = systemMailSettings(config);
  if (system) return system;
  const { rows } = await db.query<{ business_id: string }>(
    `SELECT m.business_id FROM memberships m JOIN businesses b ON b.id = m.business_id
      WHERE m.user_id = $1 AND b.closed_at IS NULL AND b.smtp_host IS NOT NULL AND b.email_from_address IS NOT NULL
      ORDER BY (m.role IN ('owner', 'admin')) DESC, m.created_at`,
    [userId],
  );
  for (const r of rows) {
    const s = await mailSettings(db, crypto, r.business_id);
    if (s) return s;
  }
  return null;
}

const WHAT: Record<CodePurpose, string> = {
  login: "sign in",
  enable: "turn on two-step sign-in",
  confirm: "confirm it's you",
};

export function codeEmail(code: string, purpose: CodePurpose) {
  const subject = `${code} is your No SAS Business code`;
  const text =
    `Your code to ${WHAT[purpose]}: ${code}\n\n` +
    `It works once, for ${CODE_MINUTES} minutes.\n\n` +
    "If you did not just try this, someone may know your password: change it in the app under More, Account and security.";
  const html =
    `<p>Your code to ${WHAT[purpose]}:</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p>` +
    `<p>It works once, for ${CODE_MINUTES} minutes.</p>` +
    "<p>If you did not just try this, someone may know your password: change it in the app under More, Account and security.</p>";
  return { subject, text, html };
}

export function defaultCodeMailer(db: Db, crypto: FieldCrypto, config: Config): CodeMailer {
  return async (userId, to, code, purpose) => {
    const s = await codeMailSettings(db, crypto, config, userId);
    if (!s) throw new HttpError(409, "email_not_set_up", "Set up the business email first (More, Email and reminders), so the code can be emailed to you.");
    const m = codeEmail(code, purpose);
    try {
      await sendMail(s, to, m.subject, m.text, m.html);
    } catch {
      throw new HttpError(503, "code_email_failed", "The code email could not be sent. Try again in a minute; if it keeps failing, check More, Email and reminders.");
    }
  };
}
