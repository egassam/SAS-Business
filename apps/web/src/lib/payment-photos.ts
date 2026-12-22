import { fileToBase64 } from "./accounting";
import { api } from "./api";
import { preparePhoto } from "./designs";

export interface PaymentPhoto {
  id: string;
  mime: string;
}

export const MAX_PAYMENT_PHOTOS = 5;

/** Where pictures of a payment live: one payment on an invoice, or a sale. */
export const invoicePhotosUrl = (businessId: string, invoiceId: string, paymentId: string) => `/api/businesses/${businessId}/invoices/${invoiceId}/payments/${paymentId}/photos`;
export const salePhotosUrl = (businessId: string, saleId: string) => `/api/businesses/${businessId}/sales/${saleId}/photos`;

/** Sends a picture, made smaller first (which also drops where it was taken). One this browser can't open goes as it is. */
export async function addPaymentPhoto(url: string, file: File): Promise<PaymentPhoto> {
  const dataBase64 = await preparePhoto(file)
    .then((p) => p.image.replace(/^data:[^,]*,/, ""))
    .catch(() => fileToBase64(file));
  return api<PaymentPhoto>(url, { body: { dataBase64 } });
}

export const removePaymentPhoto = (url: string, photoId: string) => api(`${url}/${photoId}`, { method: "DELETE" });
