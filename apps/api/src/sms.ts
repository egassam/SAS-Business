import { PinpointSMSVoiceV2Client, SendTextMessageCommand } from "@aws-sdk/client-pinpoint-sms-voice-v2";
import type { Config } from "./config.js";

/**
 * Text messages (owner, 2026-12-10): AWS End User Messaging, covered by the AWS BAA. Each business
 * texts from its own registered number (`businesses.text_number_id`; the carriers' rule, 2026-12-24). Texts hold no health details (see reminderText). Errors carry a reason code only, never the number.
 */
export interface SmsSender {
  readonly name: string;
  /** from: the business's own number, as its id in AWS (phone-...). */
  send(to: string, text: string, from: string): Promise<void>;
}

/** The person replied STOP: AWS keeps them on the opt-out list and refuses to text them. */
export class OptedOutError extends Error {
  override name = "OptedOutError";
}

export class AwsSmsSender implements SmsSender {
  readonly name = "aws";
  private readonly client: PinpointSMSVoiceV2Client;
  constructor(region: string, private readonly configurationSet?: string) {
    this.client = new PinpointSMSVoiceV2Client({ region });
  }
  async send(to: string, text: string, from: string): Promise<void> {
    try {
      await this.client.send(
        new SendTextMessageCommand({
          DestinationPhoneNumber: to,
          OriginationIdentity: from,
          MessageBody: text,
          MessageType: "TRANSACTIONAL",
          ...(this.configurationSet ? { ConfigurationSetName: this.configurationSet } : {}),
        }),
      );
    } catch (err) {
      const reason = (err as { Reason?: string }).Reason;
      if (reason === "DESTINATION_PHONE_NUMBER_OPTED_OUT") throw new OptedOutError("The client replied STOP to texts.");
      throw new Error(textErrorText(err));
    }
  }
}

/** Development and tests: texts are kept in memory. */
export class MockSmsSender implements SmsSender {
  readonly name = "mock";
  readonly sent: Array<{ to: string; text: string; from: string }> = [];
  /** Numbers that replied STOP. */
  readonly optedOut = new Set<string>();
  async send(to: string, text: string, from: string): Promise<void> {
    if (this.optedOut.has(to)) throw new OptedOutError("The client replied STOP to texts.");
    this.sent.push({ to, text, from });
  }
}

export function createSmsSender(config: Config): SmsSender | null {
  if (config.SMS_PROVIDER === "mock") return new MockSmsSender();
  if (config.SMS_PROVIDER === "aws") return new AwsSmsSender(config.AWS_REGION, config.SMS_CONFIGURATION_SET);
  return null;
}

/** A short reason for the owner's list of recent texts: the error's name and AWS reason only. */
export function textErrorText(err: unknown): string {
  const e = err as { name?: string; Reason?: string };
  return `Text not sent (${[e.name, e.Reason].filter(Boolean).join(": ") || "unknown error"}).`.slice(0, 300);
}
