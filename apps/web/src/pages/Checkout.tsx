import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import {
  GIFT_DESIGNS,
  GIFT_DESIGN_GROUPS,
  GIFT_IDEA_PROMPT_MAX,
  GIFT_GOOD_FOR_MAX,
  GIFT_HEADLINES,
  GIFT_HEADLINE_MAX,
  giftDesignInfo,
  giftLook,
  seasonalGiftDesign,
  PAYMENT_METHOD_LABELS,
  LATER_REASONS,
  LATER_REASON_LABELS,
  type LaterReason,
  giftCodeForLookup,
  giftExpiresOn,
  giftLongDate,
  type GiftDesign,
  type GiftIdea,
  checkPayments,
  computeTotals,
  formatCents,
  parseDollars,
  validateSale,
  type PaymentMethod,
  type SaleLine,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { GiftBand, GiftCard } from "../components/GiftCard";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";
import { clientPrices, credit as creditApi, feeName, fees, gifts as giftsApi, packages as packagesApi, pos, type ClientPackage, type OwedFee, type CardRequest, type PackageType, type PosSettings, type Product } from "../lib/pos";
import { scheduling, type Client, type Service, type Visit } from "../lib/scheduling";
import { CHARGE_NAMES, memberships, type ClientMembership, type MemberDue } from "../lib/memberships";
import { saleDrafts, useDraftSaver } from "../lib/sale-drafts";
import { SalesInProgress } from "../components/SalesInProgress";
import { CardsToCharge } from "../components/CardsToCharge";

interface Line extends SaleLine {
  key: number;
  priceText: string;
  serviceId?: string | null;
  productId?: string | null;
  packageTypeId?: string | null;
  visitOutcomeId?: string | null;
  /** For a membership payment: the dues or fee it pays. */
  membershipChargeId?: string | null;
  gift?: GiftDetails;
  /** Set when one session of this client package pays for this line. */
  coveredBy?: string | null;
  /** The price was typed in at checkout, so the client's own price doesn't replace it. */
  typed?: boolean;
  originalCents?: number;
  /** The price came from this client's own prices. */
  ownPrice?: boolean;
}

interface PaymentRow {
  key: number;
  method: PaymentMethod;
  amountText: string;
  givenText: string;
  reference: string;
  /** For a card payment: the QR code the client pays on their phone. */
  card?: CardRequest | null;
  /** For Card, charge later: why the card can't be charged now. */
  laterReason?: LaterReason | "";
}

const METHODS: PaymentMethod[] = ["cash", "check", "venmo", "cashapp", "card_external", "other"];
let seq = 0;

/** What Quick sale hands to checkout: the cart, the client, or a gift certificate amount to fill in. */
export interface QuickSaleHandoff {
  /** The sale in progress Quick sale saved, carried on here (2026-12-20). */
  draftId?: string;
  cart?: Array<Omit<SaleLine, "discountCents"> & { serviceId?: string | null; productId?: string | null; packageTypeId?: string | null }>;
  clientId?: string;
  giftCents?: number;
}

interface GiftDetails {
  recipientName: string;
  recipientEmail: string;
  fromName: string;
  message: string;
  design: GiftDesign;
  headline: string;
  goodFor: string;
  deliver: "print" | "email";
  deliverAt?: string;
}

/** A checkout line paying a no-show or late-cancel fee (never taxed; a discount can lower it). */
function feeLine(f: OwedFee): Line {
  return { key: ++seq, kind: "fee", name: `${feeName(f.kind)} (${shortDate(f.date)})`, unitCents: f.cents, priceText: (f.cents / 100).toFixed(2), quantity: 1, taxable: false, visitOutcomeId: f.id };
}

/** A checkout line paying membership dues or a membership fee (taxed as the plan says; a discount can lower it). */
function duesLine(d: MemberDue): Line {
  const name = `${CHARGE_NAMES[d.kind]}: ${d.plan}${d.kind === "period" && d.periodStart ? ` (from ${shortDate(d.periodStart)})` : ""}`;
  return { key: ++seq, kind: "membership", name, unitCents: d.cents, priceText: (d.cents / 100).toFixed(2), quantity: 1, taxable: d.taxable, membershipChargeId: d.id };
}

/** What a checkout in progress saves (owner, 2026-12-20). */
interface CheckoutDraft {
  appointmentId: string | null;
  visitDate: string | null;
  clientId: string;
  lines: Line[];
  discountText: string;
  tipText: string;
  payments: PaymentRow[];
  giftUses: Array<{ code: string; amountCents: number }>;
  memberDiscountOn: boolean;
}

/** Checkout: what was bought, then how it was paid. Opened from a visit or on its own. */
export function Checkout() {
  // Each visit to the page (Pick up, a new sale) starts afresh.
  return <CheckoutPage key={useLocation().key} />;
}

function CheckoutPage() {
  const { business } = useCurrentBusiness();
  const businessId = business?.id;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // A cart handed over from Quick sale.
  const handoff = (useLocation().state ?? null) as QuickSaleHandoff | null;
  const appointmentId = params.get("appointmentId");
  const visitDate = params.get("date");
  // A sale in progress picked up from the list, or handed on from Quick sale.
  const draftParam = params.get("draft");
  const startDraftId = draftParam ?? handoff?.draftId ?? null;
  const restoreDiscount = useRef<boolean | null>(null);
  const [touched, setTouched] = useState(false);
  // Marked after the click or typing has done its own work: a render in the middle of a click undoes a radio's choice.
  const touchedOnce = useRef(false);
  const markTouched = () => {
    if (touchedOnce.current) return;
    touchedOnce.current = true;
    setTimeout(() => setTouched(true));
  };

  const [settings, setSettings] = useState<PosSettings | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [packageTypes, setPackageTypes] = useState<PackageType[]>([]);
  const [clientPackages, setClientPackages] = useState<ClientPackage[]>([]);
  const [owedFees, setOwedFees] = useState<OwedFee[]>([]);
  const feeParam = params.get("fee");
  const chargeParam = params.get("charge");
  const [member, setMember] = useState<ClientMembership | null>(null);
  const [memberDiscountOn, setMemberDiscountOn] = useState(true);
  const [giftUses, setGiftUses] = useState<Array<{ code: string; amountCents: number }>>([]);
  const [giftCode, setGiftCode] = useState("");
  const [giftCheck, setGiftCheck] = useState<{ code: string; balanceCents: number; recipientName: string } | null>(null);
  const [selling, setSelling] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [clientId, setClientId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [discountText, setDiscountText] = useState("");
  const [tipText, setTipText] = useState("");
  const [payments, setPayments] = useState<PaymentRow[]>([{ key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" }]);
  const [customName, setCustomName] = useState("");
  const [customPrice, setCustomPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!businessId) return;
    const b = businessId;
    // Only the latest load may fill in the sale: an earlier one finishing late must never
    // replace lines (or prices already typed in).
    let current = true;
    // A sale picked up, or (after a refresh) one handed on from Quick sale and already saved here.
    const draftP = startDraftId
      ? saleDrafts.get<CheckoutDraft>(b, startDraftId).then((d) => (draftParam || d.screen === "checkout" ? d : null)).catch((e) => {
          if (!draftParam) return null;
          setError(e instanceof ApiError ? e.message : "Could not open that sale in progress.");
          return null;
        })
      : Promise.resolve(null);
    draftP
      .then((draft) => {
        const apptId = draft ? draft.data.appointmentId : appointmentId;
        const vDate = draft ? draft.data.visitDate : visitDate;
        return Promise.all([pos.settings(b), scheduling.services(b), pos.products(b), scheduling.clients(b), apptId && vDate ? scheduling.visits(b, vDate, vDate) : null, draft, apptId] as const);
      })
      .then(([st, sv, pr, cl, vs, draft, apptId]) => {
        if (!current) return;
        setSettings(st);
        setServices(sv.services);
        setProducts(pr.products);
        packagesApi.types(b).then((r) => setPackageTypes(r.packageTypes)).catch(() => {});
        setClients(cl.clients);
        const v = vs?.visits.find((x) => x.appointmentId === apptId) ?? null;
        setVisit(v);
        if (draft) {
          // Picked up where it was left: everything as it was entered.
          const d = draft.data;
          setClientId(d.clientId ?? "");
          setLines((d.lines ?? []).map((l) => ({ ...l, key: ++seq })));
          setDiscountText(d.discountText ?? "");
          setTipText(d.tipText ?? "");
          const ps = (d.payments ?? []).map((p) => ({ ...p, key: ++seq }));
          setPayments(ps.length ? ps : [{ key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" }]);
          setGiftUses(d.giftUses ?? []);
          restoreDiscount.current = d.memberDiscountOn ?? true;
          setMemberDiscountOn(d.memberDiscountOn ?? true);
        } else if (v) {
          setClientId(v.clientId);
          const svc = sv.services.find((s) => s.id === v.serviceId);
          setLines([
            {
              key: ++seq,
              kind: "service",
              name: svc?.name ?? v.serviceName ?? `${v.durationMinutes}-minute appointment`,
              unitCents: svc?.priceCents ?? 0,
              priceText: ((svc?.priceCents ?? 0) / 100).toFixed(2),
              quantity: 1,
              taxable: svc?.taxable ?? false,
              serviceId: svc?.id ?? null,
            },
          ]);
          // The deposit paid when booking online is on the client's account credit: it comes off here.
          if (v.deposit?.status === "paid" && !v.saleId) {
            setPayments([
              { key: ++seq, method: "credit", amountText: (v.deposit.cents / 100).toFixed(2), givenText: "", reference: "" },
              { key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" },
            ]);
          }
        } else if (params.get("clientId") && cl.clients.some((c) => c.id === params.get("clientId"))) {
          setClientId(params.get("clientId")!);
        } else if (handoff?.cart?.length) {
          if (handoff.clientId) setClientId(handoff.clientId);
          setLines(handoff.cart.map((c) => ({ ...c, key: ++seq, priceText: (c.unitCents / 100).toFixed(2) })));
        }
        if (handoff?.giftCents) setSelling(true);
        setLoaded(true);
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load checkout."));
    return () => {
      current = false;
    };
    // Only a different business or visit starts the sale over; a refresh of the business's details must never undo prices typed in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, appointmentId, visitDate, draftParam]);

  // The client's account credit, offered as a way to pay.
  const [creditBalance, setCreditBalance] = useState(0);
  useEffect(() => {
    if (!business || !clientId) return setCreditBalance(0);
    creditApi
      .get(business.id, clientId)
      .then((r) => setCreditBalance(r.balanceCents))
      .catch(() => setCreditBalance(0));
  }, [business, clientId]);
  // Card, charge later (owner, 2026-12-20) is always there, for when card payments are down.
  const methods: PaymentMethod[] = [...(settings?.stripeConnected ? (["card_online"] as PaymentMethod[]) : []), ...METHODS, ...(creditBalance > 0 ? (["credit"] as PaymentMethod[]) : []), "later"];
  const chosenClient = clients.find((c) => c.id === clientId) ?? null;

  // Card payments made by QR code that never reached a sale (the page was closed): use one here, or give it back.
  const [unusedCards, setUnusedCards] = useState<CardRequest[]>([]);
  const loadUnusedCards = useCallback(() => {
    if (!business || !settings?.stripeConnected) return;
    pos.cardRequestsUnused(business.id).then((r) => setUnusedCards(r.requests)).catch(() => setUnusedCards([]));
  }, [business, settings?.stripeConnected]);
  useEffect(loadUnusedCards, [loadUnusedCards]);

  // The client's own prices (if they pay something other than the usual price), filled in on services and packages.
  const [ownPrices, setOwnPrices] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    if (!business || !clientId) return setOwnPrices(new Map());
    clientPrices
      .map(business.id, clientId)
      .then(setOwnPrices)
      .catch(() => setOwnPrices(new Map()));
  }, [business, clientId]);
  const ownPrice = (l: Pick<Line, "kind" | "serviceId" | "packageTypeId">): number | null =>
    (l.kind === "service" && l.serviceId ? ownPrices.get(`service:${l.serviceId}`) : l.kind === "package" && l.packageTypeId ? ownPrices.get(`package:${l.packageTypeId}`) : undefined) ?? null;
  useEffect(() => {
    setLines((ls) =>
      ls.map((l) => {
        if (l.typed || l.coveredBy) return l;
        const own = ownPrice(l);
        if (own === null || own === l.unitCents) return l;
        return { ...l, unitCents: own, priceText: (own / 100).toFixed(2), ownPrice: true };
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownPrices]);

  // Fees the client still owes; one named in the address (from the schedule or client page) is added.
  useEffect(() => {
    if (!business || !clientId) return setOwedFees([]);
    fees
      .owed(business.id, clientId)
      .then((r) => {
        setOwedFees(r.fees);
        const named = r.fees.find((f) => f.id === feeParam);
        if (named) setLines((ls) => (ls.some((l) => l.visitOutcomeId === named.id) ? ls : [...ls, feeLine(named)]));
      })
      .catch(() => setOwedFees([]));
  }, [business, clientId, feeParam]);

  // The client's membership: dues to add (one named in the address is added), and the member discount.
  useEffect(() => {
    if (!business || !clientId) return setMember(null);
    memberships
      .ofClient(business.id, clientId)
      .then((r) => {
        setMember(r);
        // A picked-up sale keeps its choice; otherwise the member discount starts on.
        setMemberDiscountOn(restoreDiscount.current ?? true);
        restoreDiscount.current = null;
        // "all" adds every membership payment due (from the membership's Take payment button).
        const named = r.dues.filter((d) => chargeParam === "all" || d.id === chargeParam);
        if (named.length) setLines((ls) => [...ls, ...named.filter((d) => !ls.some((l) => l.membershipChargeId === d.id)).map(duesLine)]);
      })
      .catch(() => setMember(null));
  }, [business, clientId, chargeParam]);
  const discountPercent = memberDiscountOn ? (member?.membership?.discountPercent ?? 0) : 0;
  /** The member discount on a line: services and products only, not ones a package session pays for. */
  const memberOff = (l: Pick<Line, "kind" | "unitCents" | "quantity" | "coveredBy">) =>
    discountPercent > 0 && (l.kind === "service" || l.kind === "product") && !l.coveredBy ? Math.floor((l.unitCents * l.quantity * discountPercent) / 100) : 0;

  useEffect(() => {
    if (!business || !clientId) return setClientPackages([]);
    packagesApi
      .ofClient(business.id, clientId)
      .then((r) => setClientPackages(r.packages.filter((p) => !p.closed && p.sessionsLeft > 0)))
      .catch(() => setClientPackages([]));
  }, [business, clientId]);

  const discountCents = parseDollars(discountText || "0") ?? 0;
  const tipCents = parseDollars(tipText || "0") ?? 0;
  // A client who paid by QR with a credit card paid the surcharge on top: the server adds it to the sale as its own line.
  const surchargeLines = payments.flatMap((p) =>
    p.method === "card_online" && p.card?.status === "paid" && p.card.feeCents > 0
      ? [{ kind: "surcharge" as const, name: p.card.feeLabel ?? "Credit card surcharge", unitCents: p.card.feeCents, quantity: 1, taxable: false }]
      : [],
  );
  const surchargeKey = surchargeLines.map((l) => l.unitCents).join(",");
  const saleInput = useMemo(
    () => ({
      lines: [...lines.map((l) => ({ kind: l.kind, name: l.name, unitCents: l.unitCents, quantity: l.quantity, taxable: l.taxable, discountCents: memberOff(l) })), ...surchargeLines],
      orderDiscountCents: discountCents,
      tipCents,
      taxRateBps: settings?.taxRateBps ?? 0,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, discountCents, tipCents, settings, surchargeKey, discountPercent],
  );
  const totals = computeTotals(saleInput);
  // Package sessions pay for the lines they cover; the rest is paid the usual ways.
  const packageTenders = lines
    .filter((l) => l.coveredBy)
    .map((l) => ({ method: "package" as PaymentMethod, amountCents: l.unitCents, clientPackageId: l.coveredBy! }));
  const packagePaid = packageTenders.reduce((t, p) => t + p.amountCents, 0);
  const giftTenders = giftUses.map((g) => ({ method: "gift" as PaymentMethod, amountCents: g.amountCents, giftCode: g.code }));
  const giftPaid = giftUses.reduce((t, g) => t + g.amountCents, 0);
  const toPay = totals.totalCents - packagePaid - giftPaid;
  // A card payment is for what the client paid on their phone (with any surcharge).
  const paidCard = (p: PaymentRow) => p.method === "card_online" && p.card?.status === "paid";
  // In a split, the one payment left without an amount takes whatever is still to pay.
  const blankRows = payments.filter((p) => !paidCard(p) && !p.amountText.trim());
  const typedCents = payments.reduce((s, p) => s + (paidCard(p) ? p.card!.amountCents + p.card!.feeCents : p.amountText.trim() ? Math.max(0, parseDollars(p.amountText) ?? 0) : 0), 0);
  const restCents = Math.max(0, toPay - typedCents);
  const moneyTenders = payments.map((p) => ({
    method: p.method,
    amountCents: paidCard(p) ? p.card!.amountCents + p.card!.feeCents : p.amountText.trim() ? parseDollars(p.amountText) ?? -1 : blankRows.length === 1 ? restCents : 0,
    ...(p.method === "card_online" && p.card?.status === "paid" ? { cardRequestId: p.card.id } : {}),
    ...(p.method === "cash" && p.givenText ? { tenderedCents: parseDollars(p.givenText) ?? -1 } : {}),
    ...(p.reference ? { reference: p.reference } : {}),
    ...(p.method === "later" && p.laterReason ? { laterReason: p.laterReason } : {}),
  }));
  const tenders = [...packageTenders, ...giftTenders, ...(toPay === 0 && payments.length === 1 && !payments[0]!.amountText ? [] : moneyTenders.filter((t, i) => payments.length === 1 || t.amountCents !== 0 || paidCard(payments[i]!) || payments[i]!.amountText.trim()))];
  const paymentCheck = checkPayments(totals.totalCents, tenders);
  const paidSoFar = tenders.reduce((s, t) => s + Math.max(0, t.amountCents), 0);

  // Saved as it's filled in (owner, 2026-12-20): once someone changes something, or straight away for
  // a sale picked up or handed on from Quick sale. A card payment still waiting isn't kept; a paid one is.
  const saver = useDraftSaver(
    businessId,
    "checkout",
    {
      clientId: clientId || null,
      totalCents: Math.max(0, totals.totalCents),
      data: {
        appointmentId: visit?.appointmentId ?? null,
        visitDate: visit?.date ?? null,
        clientId,
        lines,
        discountText,
        tipText,
        payments: payments.map((p) => (p.method === "card_online" && p.card?.status !== "paid" ? { ...p, card: null } : p)),
        giftUses,
        memberDiscountOn,
      } satisfies CheckoutDraft,
    },
    loaded && (touched || !!startDraftId || !!handoff?.cart?.length),
    startDraftId,
  );
  const [confirmThrow, setConfirmThrow] = useState(false);

  /** Uses one session of a client package for the first service it covers. */
  function usePackage(pk: ClientPackage) {
    setError(null);
    const used = lines.filter((l) => l.coveredBy === pk.id).length;
    if (used >= pk.sessionsLeft) return setError(`${pk.name} has no more sessions left.`);
    const line = lines.find((l) => l.kind === "service" && !l.coveredBy && (pk.serviceIds.length === 0 || (l.serviceId && pk.serviceIds.includes(l.serviceId))));
    if (!line) return setError(`Add a service that ${pk.name} covers first.`);
    // Every session after the first in one sale is worth the same, except a package's final session (which the server checks).
    const value = used === 0 ? pk.nextSessionCents : Math.floor(pk.priceCents / pk.sessionsTotal);
    setLines(lines.map((l) => (l.key === line.key ? { ...l, coveredBy: pk.id, originalCents: l.unitCents, unitCents: value, priceText: (value / 100).toFixed(2) } : l)));
  }

  async function checkGift() {
    setError(null);
    setGiftCheck(null);
    const code = giftCodeForLookup(giftCode);
    if (!code) return setError("Check the code: it looks like GFT-XXXX-XXXX-XXXX.");
    try {
      const r = await api<{ code: string; balanceCents: number; voided: boolean; expired: boolean; expiresOn: string | null; recipientName: string }>(
        `/api/businesses/${business!.id}/gift-certificates/lookup?code=${encodeURIComponent(code)}`,
      );
      if (r.voided) return setError("That gift certificate is void.");
      if (r.expired) return setError(`That gift certificate expired on ${giftLongDate(r.expiresOn!)}.`);
      const already = giftUses.filter((g) => g.code === r.code).reduce((t, g) => t + g.amountCents, 0);
      setGiftCheck({ code: r.code, balanceCents: r.balanceCents - already, recipientName: r.recipientName });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not check that code.");
    }
  }

  function applyGift() {
    if (!giftCheck) return;
    const amount = Math.min(giftCheck.balanceCents, toPay);
    if (amount <= 0) return setError("Nothing is left to pay, or the certificate is empty.");
    setGiftUses([...giftUses, { code: giftCheck.code, amountCents: amount }]);
    setGiftCheck(null);
    setGiftCode("");
  }

  function stopUsingPackage(key: number) {
    setLines(lines.map((l) => (l.key === key ? { ...l, coveredBy: null, unitCents: l.originalCents ?? l.unitCents, priceText: ((l.originalCents ?? l.unitCents) / 100).toFixed(2) } : l)));
  }

  if (!business || (!loaded && !error)) return <p role="status">Loading…</p>;

  const addLine = (l: Omit<Line, "key" | "priceText">) => {
    const own = ownPrice(l);
    const unitCents = own ?? l.unitCents;
    setLines([...lines, { ...l, unitCents, ownPrice: own !== null, key: ++seq, priceText: (unitCents / 100).toFixed(2) }]);
  };
  const updateLine = (key: number, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const updatePayment = (key: number, patch: Partial<PaymentRow>) => {
    const next = payments.map((p) => (p.key === key ? { ...p, ...patch } : p));
    // Account credit that doesn't cover what's left: use all of it and split the rest into another payment.
    const row = next.find((p) => p.key === key)!;
    if (patch.method === "credit" && !row.amountText.trim()) {
      const others = next.filter((p) => p.key !== key);
      const left = Math.max(0, toPay - others.reduce((s, p) => s + (paidCard(p) ? p.card!.amountCents + p.card!.feeCents : Math.max(0, parseDollars(p.amountText) ?? 0)), 0));
      if (creditBalance < left) {
        row.amountText = (creditBalance / 100).toFixed(2);
        if (!others.some((p) => !paidCard(p) && !p.amountText.trim())) next.push({ key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" });
      }
    }
    setPayments(next);
  };
  const servicesSubtotal = lines.filter((l) => l.kind === "service").reduce((s, l) => s + l.unitCents * l.quantity, 0);

  async function throwAway() {
    if (!saver.draftId) return;
    saver.stop();
    try {
      await saleDrafts.remove(business!.id, saver.draftId);
      navigate("/checkout");
    } catch (err) {
      saver.resume();
      setConfirmThrow(false);
      setError(err instanceof ApiError ? err.message : "Could not throw it away.");
    }
  }

  // Card, charge later: for a client who can get the pay link, once, with the reason.
  const laterRows = payments.filter((p) => p.method === "later");
  const laterProblem = !laterRows.length
    ? null
    : laterRows.length > 1
      ? "Use Card, charge later once on a sale."
      : !clientId
        ? "Choose the client: a card to charge later is for a client."
        : chosenClient && !chosenClient.email && !chosenClient.phone
          ? "Add the client's email or phone first, so they can get the pay link."
          : !laterRows[0]!.laterReason
            ? "Say why the card can't be charged now."
            : null;

  async function complete(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (payments.some((p) => p.method === "card_online" && p.card?.status !== "paid")) {
      return setError("The card payment isn't finished: wait until it shows as paid, or choose another way to pay.");
    }
    const problem = validateSale(saleInput) ?? paymentCheck.problem ?? laterProblem;
    if (problem) return setError(problem);
    setBusy(true);
    // No more saving while the sale is finished; the server throws the saved copy away with it.
    saver.stop();
    try {
      const res = await api<{ id: string; changeCents: number }>(`/api/businesses/${business!.id}/sales`, {
        body: {
          ...(saver.currentId() ? { draftId: saver.currentId() } : {}),
          clientId: clientId || null,
          appointmentId: visit ? visit.appointmentId : null,
          visitDate: visit ? visit.date : null,
          lines: lines.map((l) => ({ l, off: memberOff(l) })).map(({ l: { kind, name, unitCents, quantity, taxable, serviceId, productId, packageTypeId, visitOutcomeId, membershipChargeId, gift }, off }) => ({
            kind, name, unitCents, quantity, taxable, serviceId: serviceId ?? null, productId: productId ?? null, packageTypeId: packageTypeId ?? null,
            ...(off ? { discountCents: off } : {}),
            ...(kind === "fee" ? { visitOutcomeId } : {}),
            ...(kind === "membership" ? { membershipChargeId } : {}),
            ...(gift ? { gift: { ...gift, recipientEmail: gift.recipientEmail || undefined, message: gift.message || undefined } } : {}),
          })),
          orderDiscountCents: discountCents,
          tipCents,
          payments: tenders,
        },
      });
      navigate(`/sales/${res.id}?new=1`);
    } catch (err) {
      saver.resume();
      setError(err instanceof ApiError ? err.message : "The sale was not saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub={visit ? `${visit.clientName} · ${shortDate(visit.date)}` : "A sale without an appointment"}>Check out</PageTitle>
      {!visit && !saver.draftId && <SalesInProgress businessId={business.id} />}
      {saver.draftId && (
        <div className="stack" style={{ gap: "0.5rem" }}>
          <p className="hint" style={{ margin: 0 }}>
            Saved as you go. If you leave, find it under Sales in progress.
          </p>
          {confirmThrow ? (
            <div className="row" role="group" aria-label="Throw away this sale?">
              <span>Throw away this sale?</span>
              <button type="button" className="btn btn-danger" onClick={throwAway}>
                Yes, throw it away
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmThrow(false)}>
                Keep it
              </button>
            </div>
          ) : (
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmThrow(true)}>
                Throw away this sale
              </button>
            </div>
          )}
        </div>
      )}
      {saver.state === "offline" && (
        <p role="alert" className="error-text" style={{ margin: 0 }}>
          Not saved: no connection. It keeps trying; don't close this page yet.
        </p>
      )}
      {saver.state === "gone" && (
        <p role="alert" className="error-text" style={{ margin: 0 }}>
          This sale was finished or thrown away on another device, so it's no longer saved here.
        </p>
      )}
      <form className="stack" onSubmit={complete} noValidate onChangeCapture={markTouched} onClickCapture={markTouched}>
        {error && <Alert kind="error">{error}</Alert>}

        {!visit && (
          <div className="field">
            <label htmlFor="sale-client">Client (optional)</label>
            <select id="sale-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">No client</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {member?.membership && (
          <p className="hint" style={{ margin: 0 }}>
            Member: {member.membership.planName} · {member.membership.statusLabel}
          </p>
        )}
        {(member?.membership?.discountPercent ?? 0) > 0 && (
          <label className="choice">
            <input type="checkbox" checked={memberDiscountOn} onChange={(e) => setMemberDiscountOn(e.target.checked)} />
            <span>
              <strong>Member discount: {member!.membership!.discountPercent}% off services and products</strong>
              <span className="hint">Taken off automatically while the membership is active.</span>
            </span>
          </label>
        )}
        {member?.dues.some((d) => !lines.some((l) => l.membershipChargeId === d.id)) && (
          <div className="alert alert-caution stack">
            <strong>Membership payments due</strong>
            <ul className="visit-list">
              {member.dues
                .filter((d) => !lines.some((l) => l.membershipChargeId === d.id))
                .map((d) => (
                  <li key={d.id} className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      {CHARGE_NAMES[d.kind]}, due {shortDate(d.dueDate)}: {formatCents(d.cents)}
                    </span>
                    <button type="button" className="btn btn-secondary" onClick={() => setLines((ls) => [...ls, duesLine(d)])}>
                      Add <span className="visually-hidden">{`${CHARGE_NAMES[d.kind].toLowerCase()} due ${shortDate(d.dueDate)}`}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        )}

        {owedFees.some((f) => !lines.some((l) => l.visitOutcomeId === f.id)) && (
          <div className="alert alert-caution stack">
            <strong>Unpaid fees</strong>
            <ul className="visit-list">
              {owedFees
                .filter((f) => !lines.some((l) => l.visitOutcomeId === f.id))
                .map((f) => (
                  <li key={f.id} className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      {feeName(f.kind)}, {shortDate(f.date)}: {formatCents(f.cents)}
                    </span>
                    <button type="button" className="btn btn-secondary" onClick={() => setLines((ls) => [...ls, feeLine(f)])}>
                      Add <span className="visually-hidden">{`${feeName(f.kind).toLowerCase()} from ${shortDate(f.date)}`}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        )}

        {clientId && <CardsToCharge businessId={business.id} clientId={clientId} stripeConnected={!!settings?.stripeConnected} />}

        <fieldset className="card stack">
          <legend className="legend">Items</legend>
          {lines.length === 0 && <p className="muted">Add a service or product below.</p>}
          <ul className="visit-list" aria-label="Items in this sale">
            {lines.map((l) => (
              <li key={l.key} className="sale-line">
                <strong>
                  {l.name}
                  {l.kind === "package" && " (prepaid package)"}
                </strong>
                {l.gift && (
                  <p className="hint" style={{ margin: 0 }}>
                    For {l.gift.recipientName}, from {l.gift.fromName} ·{" "}
                    {l.gift.deliver === "print" ? "to print" : l.gift.deliverAt ? `emailed ${new Date(l.gift.deliverAt).toLocaleString()}` : "emailed now"}
                  </p>
                )}
                {l.coveredBy && (
                  <p className="hint" style={{ margin: 0 }}>
                    Paid with 1 session of {clientPackages.find((p) => p.id === l.coveredBy)?.name ?? "a package"}.{" "}
                    <button type="button" className="link-button" onClick={() => stopUsingPackage(l.key)}>
                      Don't use the package
                    </button>
                  </p>
                )}
                <div className="row">
                  <Field
                    label={`Price for ${l.name}`}
                    inputMode="decimal"
                    value={l.priceText}
                    readOnly={!!l.coveredBy || l.kind === "fee" || l.kind === "membership"}
                    hint={
                      l.kind === "fee" || l.kind === "membership"
                        ? "The amount owed. To charge less, use a discount below."
                        : memberOff(l) > 0
                          ? `Member discount: −${formatCents(memberOff(l))}`
                          : l.ownPrice && !l.typed
                            ? "This client's price."
                            : undefined
                    }
                    onChange={(e) => updateLine(l.key, { priceText: e.target.value, unitCents: parseDollars(e.target.value) ?? l.unitCents, typed: true })}
                  />
                  {l.kind !== "fee" && l.kind !== "membership" && (
                  <div className="field">
                    <label htmlFor={`qty-${l.key}`}>Quantity</label>
                    <select id={`qty-${l.key}`} value={l.quantity} onChange={(e) => updateLine(l.key, { quantity: Number(e.target.value) })}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                  )}
                  <button type="button" className="btn btn-secondary" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>
                    Remove<span className="visually-hidden"> {l.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="row">
            {services.length > 0 && (
              <div className="field" style={{ flex: "1 1 12rem" }}>
                <label htmlFor="add-service">Add a service</label>
                <select
                  id="add-service"
                  value=""
                  onChange={(e) => {
                    const s = services.find((x) => x.id === e.target.value);
                    if (s) addLine({ kind: "service", name: s.name, unitCents: s.priceCents, quantity: 1, taxable: s.taxable, serviceId: s.id });
                  }}
                >
                  <option value="">Choose…</option>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({formatCents(s.priceCents)})
                    </option>
                  ))}
                </select>
              </div>
            )}
            {products.length > 0 && (
              <div className="field" style={{ flex: "1 1 12rem" }}>
                <label htmlFor="add-product">Add a product</label>
                <select
                  id="add-product"
                  value=""
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    if (p) addLine({ kind: "product", name: p.name, unitCents: p.priceCents, quantity: 1, taxable: p.taxable, productId: p.id });
                  }}
                >
                  <option value="">Choose…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({formatCents(p.priceCents)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {packageTypes.length > 0 && (
            <div className="field">
              <label htmlFor="add-package">Sell a package</label>
              <select
                id="add-package"
                value=""
                onChange={(e) => {
                  const t = packageTypes.find((x) => x.id === e.target.value);
                  if (!t) return;
                  if (!clientId) return setError("Choose the client first: packages belong to a client.");
                  addLine({ kind: "package", name: t.name, unitCents: t.priceCents, quantity: 1, taxable: false, packageTypeId: t.id });
                }}
              >
                <option value="">Choose…</option>
                {packageTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}: {t.sessions} sessions ({formatCents(t.priceCents)})
                  </option>
                ))}
              </select>
            </div>
          )}
          {!selling ? (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setSelling(true)}>
              Sell a gift certificate
            </button>
          ) : (
            <GiftForm
              services={services}
              initialCents={handoff?.giftCents}
              onCancel={() => setSelling(false)}
              onAdd={(cents, gift) => {
                addLine({ kind: "gift", name: `Gift certificate for ${gift.recipientName}`, unitCents: cents, quantity: 1, taxable: false, gift });
                setSelling(false);
              }}
            />
          )}
          <details>
            <summary>Add something else</summary>
            <div className="row" style={{ marginTop: "0.5rem" }}>
              <Field label="Item name" value={customName} onChange={(e) => setCustomName(e.target.value)} />
              <Field label="Item price" inputMode="decimal" value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const c = parseDollars(customPrice);
                  if (!customName.trim() || c === null) return setError("Enter the item's name and price.");
                  addLine({ kind: "custom", name: customName.trim(), unitCents: c, quantity: 1, taxable: false });
                  setCustomName("");
                  setCustomPrice("");
                }}
              >
                Add item
              </button>
            </div>
          </details>
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">Discount and tip</legend>
          <Field label="Discount in dollars (optional)" inputMode="decimal" value={discountText} onChange={(e) => setDiscountText(e.target.value)} />
          <div className="stack">
            <Field label="Tip in dollars (optional)" inputMode="decimal" value={tipText} onChange={(e) => setTipText(e.target.value)} />
            {servicesSubtotal > 0 && (
              <div className="row" role="group" aria-label="Quick tip">
                {[15, 18, 20, 25].map((pct) => (
                  <button key={pct} type="button" className="btn btn-secondary" onClick={() => setTipText((Math.round((servicesSubtotal * pct) / 100) / 100).toFixed(2))}>
                    {pct}%
                  </button>
                ))}
              </div>
            )}
          </div>
        </fieldset>

        <section className="card" aria-labelledby="totals-title">
          <h2 id="totals-title" className="visually-hidden">
            Totals
          </h2>
          <dl className="totals">
            <dt>Subtotal</dt>
            <dd>{formatCents(totals.subtotalCents)}</dd>
            {totals.discountCents > 0 && (
              <>
                <dt>Discount</dt>
                <dd>−{formatCents(totals.discountCents)}</dd>
              </>
            )}
            {(settings?.taxRateBps ?? 0) > 0 && (
              <>
                <dt>Tax ({((settings?.taxRateBps ?? 0) / 100).toFixed(2)}%)</dt>
                <dd>{formatCents(totals.taxCents)}</dd>
              </>
            )}
            {totals.tipCents > 0 && (
              <>
                <dt>Tip</dt>
                <dd>{formatCents(totals.tipCents)}</dd>
              </>
            )}
            {surchargeLines.map((l, i) => (
              <div key={i} style={{ display: "contents" }}>
                <dt>{l.name}</dt>
                <dd>{formatCents(l.unitCents)}</dd>
              </div>
            ))}
            <dt className="total">Total</dt>
            <dd className="total" aria-live="polite">
              {formatCents(totals.totalCents)}
            </dd>
          </dl>
        </section>

        {clientPackages.length > 0 && (
          <section className="card stack" aria-labelledby="use-pkg-title">
            <h2 id="use-pkg-title">Packages this client has</h2>
            <ul className="visit-list">
              {clientPackages.map((pk) => (
                <li key={pk.id} className="row" style={{ justifyContent: "space-between" }}>
                  <span>
                    <strong>{pk.name}</strong>: {pk.sessionsLeft} session{pk.sessionsLeft === 1 ? "" : "s"} left ({formatCents(pk.valueLeftCents)})
                  </span>
                  <button type="button" className="btn btn-secondary" onClick={() => usePackage(pk)}>
                    Use 1 session<span className="visually-hidden"> of {pk.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <fieldset className="card stack">
          <legend className="legend">Payment</legend>
          {packagePaid > 0 && (
            <p role="status" style={{ margin: 0 }}>
              Package sessions pay {formatCents(packagePaid)}. {toPay > 0 ? `${formatCents(toPay)} is left to pay.` : "Nothing else to pay."}
            </p>
          )}
          {!lines.some((l) => l.kind === "gift") && (
            <details className="stack" open={giftUses.length > 0}>
              <summary>Pay with a gift certificate</summary>
              <div className="row" style={{ alignItems: "flex-end", marginTop: "0.5rem" }}>
                <Field label="Gift certificate code" placeholder="GFT-XXXX-XXXX-XXXX" autoComplete="off" value={giftCode} onChange={(e) => setGiftCode(e.target.value)} />
                <button type="button" className="btn btn-secondary" onClick={checkGift} disabled={!giftCode.trim()}>
                  Check balance
                </button>
              </div>
              {giftCheck && (
                <div className="row" role="status">
                  <span>
                    {giftCheck.recipientName}'s certificate has <strong>{formatCents(giftCheck.balanceCents)}</strong>.
                  </span>
                  <button type="button" className="btn" onClick={applyGift} disabled={giftCheck.balanceCents <= 0 || toPay <= 0}>
                    Use {formatCents(Math.min(giftCheck.balanceCents, Math.max(0, toPay)))}
                  </button>
                </div>
              )}
              {giftUses.map((g, i) => (
                <p key={i} style={{ margin: 0 }}>
                  Gift certificate …{g.code.slice(-4)} pays {formatCents(g.amountCents)}.{" "}
                  <button type="button" className="link-button" onClick={() => setGiftUses(giftUses.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </p>
              ))}
              {giftPaid > 0 && <p role="status" style={{ margin: 0 }}>{toPay > 0 ? `${formatCents(toPay)} is left to pay.` : "Nothing else to pay."}</p>}
            </details>
          )}
          {unusedCards.filter((c) => !payments.some((p) => p.card?.id === c.id)).length > 0 && (
            <UnusedCards
              businessId={business.id}
              cards={unusedCards.filter((c) => !payments.some((p) => p.card?.id === c.id))}
              onUse={(card) => {
                const blank = payments.length === 1 && !payments[0]!.amountText && !payments[0]!.card;
                const row = { key: ++seq, method: "card_online" as PaymentMethod, amountText: ((card.amountCents + card.feeCents) / 100).toFixed(2), givenText: "", reference: "", card };
                setPayments(blank && card.amountCents === toPay ? [{ ...row, amountText: "" }] : blank ? [row, { key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" }] : [...payments, row]);
              }}
              onRefunded={loadUnusedCards}
            />
          )}
          {(toPay > 0 || payments.length > 1) && payments.map((p, i) => {
            const amount = moneyTenders[i]!.amountCents;
            return (
              <div key={p.key} className="stack payment-row">
                <fieldset>
                  <legend className="legend">{payments.length > 1 ? `Payment ${i + 1}: how is it paid?` : "How is it paid?"}</legend>
                  <div className="method-grid">
                    {methods.map((mth) => (
                      <label key={mth} className="choice">
                        <input type="radio" name={`method-${p.key}`} checked={p.method === mth} disabled={!!p.card && p.card.status !== "canceled" && p.card.status !== "expired" && mth !== p.method} onChange={() => updatePayment(p.key, { method: mth })} />
                        <span>
                          {mth === "card_online" ? "Card (QR code)" : PAYMENT_METHOD_LABELS[mth]}
                          {mth === "credit" && ` (${formatCents(creditBalance)})`}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {payments.length > 1 && (
                  <Field
                    label={`Amount for payment ${i + 1}`}
                    hint={!p.amountText.trim() && !paidCard(p) && blankRows.length === 1 ? `Left empty, it's the rest: ${formatCents(restCents)}.` : undefined}
                    inputMode="decimal"
                    value={p.amountText} onChange={(e) => updatePayment(p.key, { amountText: e.target.value })} />
                )}
                {p.method === "cash" && (
                  <>
                    <Field label={payments.length > 1 ? `Cash given for payment ${i + 1} (optional)` : "Cash given (optional)"} hint="To work out change." inputMode="decimal" value={p.givenText} onChange={(e) => updatePayment(p.key, { givenText: e.target.value })} />
                    {p.givenText && parseDollars(p.givenText) !== null && amount > 0 && (parseDollars(p.givenText) ?? 0) >= amount && (
                      <p className="change-due" role="status">
                        Change due: <strong>{formatCents((parseDollars(p.givenText) ?? 0) - amount)}</strong>
                      </p>
                    )}
                  </>
                )}
                {p.method === "credit" && (
                  <p className="hint" style={{ margin: 0 }}>
                    {formatCents(creditBalance)} is on this client's account.
                    {amount > creditBalance && ` That's ${formatCents(amount - creditBalance)} short: split the rest into another payment.`}
                  </p>
                )}
                {p.method === "check" && <Field label={payments.length > 1 ? `Check number for payment ${i + 1} (optional)` : "Check number (optional)"} value={p.reference} maxLength={60} onChange={(e) => updatePayment(p.key, { reference: e.target.value })} />}
                {(p.method === "venmo" || p.method === "cashapp") && amount > 0 && <PayQr businessId={business.id} method={p.method} cents={amount} />}
                {p.method === "later" && (
                  <div className="stack">
                    <div className="field">
                      <label htmlFor={`later-reason-${p.key}`}>Why can't the card be charged now?</label>
                      <select id={`later-reason-${p.key}`} value={p.laterReason ?? ""} onChange={(e) => updatePayment(p.key, { laterReason: e.target.value as LaterReason | "" })}>
                        <option value="">Choose a reason</option>
                        {LATER_REASONS.map((r) => (
                          <option key={r} value={r}>
                            {LATER_REASON_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </div>
                    {!clientId ? (
                      <p className="error-text" style={{ margin: 0 }}>
                        Choose the client first: a card to charge later is for a client.
                      </p>
                    ) : chosenClient && !chosenClient.email && !chosenClient.phone ? (
                      <p className="error-text" style={{ margin: 0 }}>
                        This client has no email or phone. Add one on their page, so they can get the pay link.
                      </p>
                    ) : (
                      <p className="hint" style={{ margin: 0 }}>
                        The sale is finished now and {amount > 0 ? formatCents(amount) : "the amount"} waits on Cards to charge (on Sales). Send the client a pay link, or collect it at their next
                        visit. {chosenClient?.email ? "If cards work again, the pay link is emailed by itself tomorrow morning." : ""}
                      </p>
                    )}
                  </div>
                )}
                {p.method === "card_online" && (
                  <CardQr businessId={business.id} cents={amount} card={p.card ?? null} label={payments.length > 1 ? `payment ${i + 1}` : null} onChange={(card) => updatePayment(p.key, { card })} />
                )}
                {payments.length > 1 && p.card?.status !== "paid" && p.card?.status !== "paying" && (
                  <button type="button" className="btn btn-secondary" onClick={() => setPayments(payments.filter((x) => x.key !== p.key))}>
                    Remove payment {i + 1}
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              const first = payments.length === 1 && !payments[0]!.amountText ? [{ ...payments[0]!, amountText: "" }] : payments;
              setPayments([...first, { key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" }]);
            }}
          >
            Split into another payment
          </button>
          {payments.length > 1 && (
            <p role="status" className={paymentCheck.problem ? "error-text" : "muted"}>
              Paid so far {formatCents(paidSoFar)} of {formatCents(totals.totalCents)}.
            </p>
          )}
        </fieldset>

        <button className="btn btn-block" type="submit" disabled={busy || lines.length === 0}>
          {busy ? "Saving…" : `Complete sale · ${formatCents(totals.totalCents)}`}
        </button>
      </form>
    </div>
  );
}

/**
 * Card by QR code: the client scans it and pays on their own phone through Stripe. The screen
 * checks every few seconds and says when it's paid; then Complete sale puts it on the sale.
 */
function CardQr({ businessId, cents, card, label, onChange }: { businessId: string; cents: number; card: CardRequest | null; label: string | null; onChange: (c: CardRequest | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const waiting = card && (card.status === "open" || card.status === "paying");
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  // Ask every 2 seconds until the client has paid (or the code is no longer good).
  useEffect(() => {
    if (!waiting || !card) return;
    let current = true;
    const t = setInterval(() => {
      pos
        .cardRequestStatus(businessId, card.id)
        .then((r) => current && r.status !== card.status && changeRef.current({ ...card, ...r }))
        .catch(() => undefined);
    }, 2000);
    return () => {
      current = false;
      clearInterval(t);
    };
  }, [businessId, card, waiting]);

  async function show() {
    setBusy(true);
    setProblem(null);
    try {
      if (card && card.status === "open") await pos.cancelCardRequest(businessId, card.id).catch(() => undefined);
      onChange(await pos.cardRequest(businessId, cents));
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "Could not make the code. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (!card) return;
    setBusy(true);
    setProblem(null);
    try {
      await pos.cancelCardRequest(businessId, card.id);
      onChange(null);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "Could not cancel the code.");
    } finally {
      setBusy(false);
    }
  }
  const forWhat = label ? ` for ${label}` : "";

  if (card?.status === "paid") {
    return (
      <div role="status">
        <Alert kind="success">
          {card.feeCents > 0
            ? `${formatCents(card.amountCents + card.feeCents)} paid by credit card${forWhat}, including the ${(card.feeLabel ?? "credit card surcharge").replace(/^Credit/, "credit")} of ${formatCents(card.feeCents)}. Choose Complete sale.`
            : `${formatCents(card.amountCents)} paid by card${forWhat}. Choose Complete sale.`}
        </Alert>
      </div>
    );
  }
  return (
    <div className="stack">
      {problem && <Alert kind="error">{problem}</Alert>}
      {waiting && card ? (
        <>
          <p style={{ margin: 0 }}>
            The client scans this with their phone camera and pays <strong>{formatCents(card.amountCents)}</strong> by card. This screen updates by itself when they've paid.
          </p>
          <div className="qr" role="img" aria-label={`QR code to pay ${formatCents(card.amountCents)} by card`} dangerouslySetInnerHTML={{ __html: card.svg ?? "" }} />
          <p role="status" className="muted" style={{ margin: 0 }}>
            {card.status === "paying" ? "The client is paying…" : "Waiting for the client to pay…"}
          </p>
          {card.status === "open" && card.amountCents !== cents && cents > 0 && (
            <button type="button" className="btn" onClick={show} disabled={busy}>
              The amount changed: show a new code for {formatCents(cents)}
            </button>
          )}
          {card.status === "open" && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={cancel} disabled={busy}>
                Cancel this code{label ? <span className="visually-hidden"> for {label}</span> : null}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          {card && (card.status === "expired" || card.status === "canceled") && <p className="hint" style={{ margin: 0 }}>That code was canceled or is too old.</p>}
          <div>
            <button type="button" className="btn" onClick={show} disabled={busy || cents <= 0}>
              {busy ? "Making the code…" : `Show the QR code for ${formatCents(Math.max(0, cents))}`}
              {label ? <span className="visually-hidden"> ({label})</span> : null}
            </button>
          </div>
          <p className="hint" style={{ margin: 0 }}>The client pays on their own phone through your Stripe account. Their card number never reaches the app.</p>
        </>
      )}
    </div>
  );
}

/** Card payments a client made by QR code that aren't on a sale yet: use one on this sale, or give it back. */
function UnusedCards({ businessId, cards, onUse, onRefunded }: { businessId: string; cards: CardRequest[]; onUse: (c: CardRequest) => void; onRefunded: () => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  async function refund(c: CardRequest) {
    setBusy(true);
    setMessage(null);
    try {
      await pos.cancelCardRequest(businessId, c.id);
      setMessage({ kind: "success", text: `${formatCents(c.amountCents + c.feeCents)} was refunded to the client's card through Stripe.` });
      setConfirm(null);
      onRefunded();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "The refund didn't go through." });
    } finally {
      setBusy(false);
    }
  }
  const time = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <section className="card stack" aria-labelledby="unused-cards-title">
      <h2 id="unused-cards-title" style={{ margin: 0 }}>Card payments not on a sale yet</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <ul className="visit-list">
        {cards.map((c) => {
          const what = `${formatCents(c.amountCents + c.feeCents)} from ${time(c.createdAt)}`;
          return (
            <li key={c.id} className="stack">
              <span>
                <strong>{formatCents(c.amountCents + c.feeCents)}</strong> · {c.status === "paid" ? "paid by card" : "the client is paying"} · {time(c.createdAt)}
              </span>
              {c.status === "paid" &&
                (confirm === c.id ? (
                  <span className="row">
                    <span>Give {formatCents(c.amountCents + c.feeCents)} back to the client's card through Stripe?</span>
                    <button type="button" className="btn btn-danger" onClick={() => refund(c)} disabled={busy}>
                      Yes, refund<span className="visually-hidden"> {what}</span>
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
                      Keep it
                    </button>
                  </span>
                ) : (
                  <span className="row">
                    <button type="button" className="btn" onClick={() => onUse(c)}>
                      Use on this sale<span className="visually-hidden"> ({what})</span>
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => setConfirm(c.id)}>
                      Refund<span className="visually-hidden"> {what}</span>
                    </button>
                  </span>
                ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Scan-to-pay QR for Venmo or Cash App, with the amount filled in. */
function PayQr({ businessId, method, cents }: { businessId: string; method: "venmo" | "cashapp"; cents: number }) {
  const [qr, setQr] = useState<{ url: string; svg: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setProblem(null);
    pos
      .payQr(businessId, method, cents)
      .then((r) => current && setQr(r))
      .catch((e) => current && setProblem(e instanceof ApiError ? e.message : "Could not make the code."));
    return () => {
      current = false;
    };
  }, [businessId, method, cents]);
  const name = method === "venmo" ? "Venmo" : "Cash App";
  if (problem) return <p className="hint">{problem}</p>;
  if (!qr) return null;
  return (
    <div className="stack">
      <p>
        The client points their phone's Camera app at this code to pay {formatCents(cents)} by {name}. Choose Complete sale once you see the payment arrive.
      </p>
      <div className="qr" role="img" aria-label={`QR code to pay ${formatCents(cents)} by ${name}`} dangerouslySetInnerHTML={{ __html: qr.svg }} />
      <p className="hint">
        Or send them this link: <a href={qr.url} target="_blank" rel="noreferrer">{qr.url}</a>
      </p>
    </div>
  );
}

/**
 * The gift helper: a few words about the occasion, and three ready-made looks to
 * pick from. Names and health details stay out of it (the API strips identifiers too).
 */
function GiftHelper({ businessId, today, brandColor, onUse }: { businessId?: string; today: string; brandColor?: string | null; onUse: (idea: GiftIdea) => void }) {
  const [prompt, setPrompt] = useState("");
  const [ideas, setIdeas] = useState<GiftIdea[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [used, setUsed] = useState<string | null>(null);

  async function suggest() {
    if (!businessId) return;
    if (!prompt.trim()) return setProblem("Type a few words about the occasion first.");
    setBusy(true);
    setProblem(null);
    setUsed(null);
    try {
      const res = await api<{ ideas: GiftIdea[] }>(`/api/businesses/${businessId}/ai/gift-ideas`, { body: { prompt, today } });
      setIdeas(res.ideas);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "Could not get ideas just now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gift-helper stack" aria-labelledby="gift-helper-title">
      <h3 id="gift-helper-title" style={{ margin: 0 }}>
        Need ideas?
      </h3>
      <Field
        label="Describe the occasion"
        value={prompt}
        maxLength={GIFT_IDEA_PROMPT_MAX}
        placeholder="Birthday, loves gardening"
        hint="A few words about the occasion or what they enjoy. Leave out names and health details."
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void suggest();
          }
        }}
      />
      <div className="row">
        <button type="button" className="btn btn-secondary" onClick={() => void suggest()} disabled={busy}>
          {busy ? "Thinking…" : "Suggest designs"}
        </button>
      </div>
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
      <div aria-live="polite">
        {ideas && (
          <>
            <p className="hint" style={{ margin: 0 }}>
              {ideas.length} ideas. Pick one to fill in the design and words (and the message, if it's empty). You can still change anything.
            </p>
            <ul className="gift-ideas">
              {ideas.map((idea) => {
                const look = giftLook(idea.design, brandColor);
                return (
                  <li key={idea.design} className="gift-idea">
                    <span className="gift-swatch" style={{ background: look.background }} aria-hidden="true">
                      <GiftBand shapes={look.top} />
                    </span>
                    <strong>{giftDesignInfo(idea.design).label}</strong>
                    {idea.headline && <span>“{idea.headline}”</span>}
                    {idea.message && <span className="hint">{idea.message}</span>}
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        onUse(idea);
                        setUsed(idea.design);
                      }}
                    >
                      Use {giftDesignInfo(idea.design).label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {used && <p className="hint">Using {giftDesignInfo(used).label}. The preview shows how it looks.</p>}
      </div>
    </section>
  );
}

/** The details of a gift certificate being sold, with a live preview of the certificate. */
function GiftForm({ onAdd, onCancel, initialCents, services }: { onAdd: (cents: number, gift: GiftDetails) => void; onCancel: () => void; initialCents?: number; services: Service[] }) {
  const { business } = useCurrentBusiness();
  const firstDesign = seasonalGiftDesign(todayIn(business?.timezone));
  const [amount, setAmount] = useState(initialCents ? String(initialCents / 100) : "");
  const [g, setG] = useState<GiftDetails>({
    recipientName: "",
    recipientEmail: "",
    fromName: "",
    message: "",
    design: firstDesign,
    headline: giftDesignInfo(firstDesign).headline,
    goodFor: "",
    deliver: "print",
  });
  // The words at the top follow the design until someone picks their own.
  const [ownHeadline, setOwnHeadline] = useState(false);
  const [typing, setTyping] = useState(false);
  const [goodForService, setGoodForService] = useState("");
  const [when, setWhen] = useState<"now" | "later">("now");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("09:00");
  const [problem, setProblem] = useState<string | null>(null);
  const cents = parseDollars(amount);
  // The date it would expire if sold today (printed on it when the business sets an expiration).
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  useEffect(() => {
    if (business) giftsApi.expiry(business.id).then((r) => setExpiresOn(giftExpiresOn(r.today, r.expireYears))).catch(() => setExpiresOn(null));
  }, [business]);

  function chooseDesign(design: GiftDesign) {
    setG({ ...g, design, headline: ownHeadline ? g.headline : giftDesignInfo(design).headline });
  }
  function chooseGoodFor(id: string) {
    setGoodForService(id);
    const s = services.find((x) => x.id === id);
    if (id === "") setG({ ...g, goodFor: "" });
    else if (s) {
      setG({ ...g, goodFor: `a ${s.name}`.replace(/^a ([aeiou])/i, "an $1") });
      if (!amount && s.priceCents) setAmount((s.priceCents / 100).toFixed(2));
    }
  }

  function add() {
    if (cents === null || cents < 100) return setProblem("Enter an amount of at least $1.00.");
    if (!g.recipientName.trim() || !g.fromName.trim()) return setProblem("Enter who it is for and who it is from.");
    if (g.headline.trim().length > GIFT_HEADLINE_MAX) return setProblem(`Keep the words at the top to ${GIFT_HEADLINE_MAX} characters.`);
    if (g.deliver === "email" && !/^\S+@\S+\.\S+$/.test(g.recipientEmail)) return setProblem("Enter the recipient's email address.");
    let deliverAt: string | undefined;
    if (g.deliver === "email" && when === "later") {
      if (!date) return setProblem("Choose the day to send it.");
      const at = new Date(`${date}T${time}`);
      if (Number.isNaN(at.getTime()) || at.getTime() < Date.now()) return setProblem("Choose a time in the future.");
      deliverAt = at.toISOString();
    }
    onAdd(cents, { ...g, headline: g.headline.trim(), goodFor: g.goodFor.trim(), deliverAt });
  }

  const designTile = (d: (typeof GIFT_DESIGNS)[number]) => {
    const look = giftLook(d.id, business?.branding.brandColor);
    return (
      <label key={d.id} className="gift-design">
        <span className="gift-swatch" style={{ background: look.background }}>
          <GiftBand shapes={look.top} />
        </span>
        <span className="gift-design-name">
          <input type="radio" name="gift-design" checked={g.design === d.id} onChange={() => chooseDesign(d.id)} />
          {d.label}
        </span>
      </label>
    );
  };

  return (
    <fieldset className="card stack gift-form">
      <legend className="legend">Gift certificate</legend>
      {problem && <p className="error-text" role="alert">{problem}</p>}
      <div className="gift-sell">
        <div className="stack">
          <Field label="Amount in dollars" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <div className="row">
            {[50, 75, 100, 150].map((d) => (
              <button key={d} type="button" className="btn btn-secondary" onClick={() => setAmount(String(d))}>
                ${d}
              </button>
            ))}
          </div>
          <Field label="For (recipient's name)" value={g.recipientName} maxLength={80} onChange={(e) => setG({ ...g, recipientName: e.target.value })} />
          <Field label="From" value={g.fromName} maxLength={80} onChange={(e) => setG({ ...g, fromName: e.target.value })} />
          <TextArea label="Message (optional)" rows={3} maxLength={300} value={g.message} onChange={(e) => setG({ ...g, message: e.target.value })} />
          <GiftHelper
            businessId={business?.id}
            today={todayIn(business?.timezone)}
            brandColor={business?.branding.brandColor}
            onUse={(idea) => {
              setOwnHeadline(true);
              setTyping(false);
              // A message already typed is kept; the idea only fills an empty one.
              setG({ ...g, design: idea.design, headline: idea.headline, message: g.message.trim() ? g.message : idea.message });
            }}
          />
          <fieldset>
            <legend className="legend">Design</legend>
            {GIFT_DESIGN_GROUPS.map((group, n) => (
              <div key={group.id}>
                <p className="hint" style={{ margin: n ? "0.75rem 0 0" : "0.25rem 0 0" }}>{group.label}</p>
                <div className="gift-designs">{GIFT_DESIGNS.filter((d) => d.group === group.id).map(designTile)}</div>
              </div>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor="gift-headline">Words at the top</label>
            <select
              id="gift-headline"
              value={typing ? "__own" : g.headline}
              onChange={(e) => {
                setOwnHeadline(true);
                if (e.target.value === "__own") {
                  setTyping(true);
                } else {
                  setTyping(false);
                  setG({ ...g, headline: e.target.value });
                }
              }}
            >
              <option value="">None</option>
              {GIFT_HEADLINES.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
              {!typing && g.headline && !(GIFT_HEADLINES as readonly string[]).includes(g.headline) && <option value={g.headline}>{g.headline}</option>}
              <option value="__own">Your own words…</option>
            </select>
          </div>
          {typing && (
            <Field label="Your words at the top" value={g.headline} maxLength={GIFT_HEADLINE_MAX} autoFocus hint={`Up to ${GIFT_HEADLINE_MAX} characters.`} onChange={(e) => setG({ ...g, headline: e.target.value })} />
          )}
          <div className="field">
            <label htmlFor="gift-good-for">Good for (optional)</label>
            <span id="gift-good-for-hint" className="hint">
              Printed on it, like “Good for a 60-minute massage”. The value is still the amount.
            </span>
            <select id="gift-good-for" aria-describedby="gift-good-for-hint" value={goodForService} onChange={(e) => chooseGoodFor(e.target.value)}>
              <option value="">Any service (amount only)</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          {goodForService && <Field label="Good for, as printed" value={g.goodFor} maxLength={GIFT_GOOD_FOR_MAX} onChange={(e) => setG({ ...g, goodFor: e.target.value })} />}
        </div>

        <section className="stack gift-preview" aria-labelledby="gift-preview-title">
          <h3 id="gift-preview-title" style={{ margin: 0 }}>
            How it will look
          </h3>
          <GiftCard
            design={g.design}
            brandColor={business?.branding.brandColor}
            business={business?.branding.displayName ?? ""}
            logoUrl={business?.branding.logoUrl}
            headline={g.headline.trim()}
            amountCents={cents && cents > 0 ? cents : null}
            goodFor={g.goodFor.trim()}
            recipient={g.recipientName.trim()}
            from={g.fromName.trim()}
            message={g.message.trim()}
            code={null}
            expiresOn={expiresOn}
          />
          <p className="hint" style={{ margin: 0 }}>
            The code is made when the sale is saved. Printed, it fills a letter page; emailed, it comes as a PDF to print or keep on a phone.
          </p>
        </section>
      </div>
      <fieldset>
        <legend className="legend">How to give it</legend>
        <div className="method-grid">
          <label className="choice compact">
            <input type="radio" name="gift-deliver" checked={g.deliver === "print"} onChange={() => setG({ ...g, deliver: "print" })} />
            <span>Print it</span>
          </label>
          <label className="choice compact">
            <input type="radio" name="gift-deliver" checked={g.deliver === "email"} onChange={() => setG({ ...g, deliver: "email" })} />
            <span>Email it</span>
          </label>
        </div>
      </fieldset>
      {g.deliver === "email" && (
        <>
          <Field label="Recipient's email" type="email" value={g.recipientEmail} onChange={(e) => setG({ ...g, recipientEmail: e.target.value })} />
          <fieldset>
            <legend className="legend">When to send it</legend>
            <div className="method-grid">
              <label className="choice compact">
                <input type="radio" name="gift-when" checked={when === "now"} onChange={() => setWhen("now")} />
                <span>Right away</span>
              </label>
              <label className="choice compact">
                <input type="radio" name="gift-when" checked={when === "later"} onChange={() => setWhen("later")} />
                <span>On a date and time</span>
              </label>
            </div>
          </fieldset>
          {when === "later" && (
            <div className="row">
              <Field label="Send on" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              <Field label="At" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
            </div>
          )}
        </>
      )}
      <div className="row">
        <button type="button" className="btn" onClick={add}>
          Add gift certificate
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </fieldset>
  );
}
