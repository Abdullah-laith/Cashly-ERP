export const SUPPORT_WHATSAPP = process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP || '9647704032276';

export function getWhatsAppUrl(message: string) {
  return `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(message)}`;
}
export const INSTAGRAM_URL = 'https://www.instagram.com/cashly.erp/';
