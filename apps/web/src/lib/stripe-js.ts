/**
 * Stripe's card form, loaded from Stripe's own site (card numbers go straight to Stripe and never
 * touch our servers). Only what the online gift certificate page uses is typed here.
 */
export interface StripeElement {
  mount(target: HTMLElement): void;
  unmount(): void;
  on(event: "change", handler: (e: { complete: boolean; error?: { message: string } }) => void): void;
}
export interface StripeElements {
  create(type: "payment", options?: object): StripeElement;
  update(options: { amount: number }): void;
  submit(): Promise<{ error?: { message?: string } }>;
}
export interface StripeJs {
  elements(options: object): StripeElements;
  createConfirmationToken(options: { elements: StripeElements }): Promise<{ confirmationToken?: { id: string }; error?: { message?: string } }>;
  handleNextAction(options: { clientSecret: string }): Promise<{ error?: { message?: string } }>;
}
declare global {
  interface Window {
    Stripe?: (publishableKey: string) => StripeJs;
  }
}

let loading: Promise<void> | null = null;

/** Loads Stripe.js once and starts it with the business's publishable key. */
export async function loadStripe(publishableKey: string): Promise<StripeJs> {
  if (!window.Stripe) {
    loading ??= new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://js.stripe.com/v3/";
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        loading = null;
        reject(new Error("Couldn't load the card form. Check your connection and try again."));
      };
      document.head.appendChild(s);
    });
    await loading;
  }
  if (!window.Stripe) throw new Error("Couldn't load the card form. Please try again.");
  return window.Stripe(publishableKey);
}
