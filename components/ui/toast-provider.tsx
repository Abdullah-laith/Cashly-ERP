'use client';

import { useCallback, useMemo } from 'react';
import { Toaster as SonnerToaster, toast } from 'sonner';

export const ToastProvider = ({ children }: { children: React.ReactNode }) => {
  return (
    <>
      {children}
      <SonnerToaster richColors position="bottom-left" />
    </>
  );
};

export const useToast = () => {
  const showToast = useCallback((msg: string) => toast(msg), []);
  return useMemo(() => ({ showToast, toast }), [showToast]);
};
