/** A debt brought in from an old book is an invoice row numbered OLD-… with a zero total (see import_contacts). */
export const isOldDebt = (invoiceNumber?: string | null) => !!invoiceNumber?.startsWith('OLD-');
/** For .or(): keeps those rows out of lists and counts of sales. */
export const SALES_ONLY = 'invoice_number.is.null,invoice_number.not.like.OLD-*';
