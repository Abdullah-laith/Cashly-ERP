import { redirect } from 'next/navigation';

// No finance landing page: send users to the cash movement ledger.
export default function FinancePage() { redirect('/dashboard/accounts'); }
