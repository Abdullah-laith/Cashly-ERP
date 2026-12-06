'use client';

import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

type Icon3DTone = 'orange' | 'emerald' | 'blue' | 'rose' | 'violet' | 'amber';

// Flat duotone tile: neutral surface, tone only tints the icon and a hairline.
const toneClasses: Record<Icon3DTone, string> = {
  orange: 'bg-[#d97736]/10 border-[#d97736]/20 text-[#e08a52]',
  amber: 'bg-[#d97736]/10 border-[#d97736]/20 text-[#e08a52]',
  violet: 'bg-[#d97736]/10 border-[#d97736]/20 text-[#e08a52]',
  emerald: 'bg-[#1e9e70]/10 border-[#1e9e70]/20 text-[#3fbf93]',
  rose: 'bg-rose-500/10 border-rose-500/20 text-rose-400',
  blue: 'bg-white/[0.04] border-white/[0.08] text-zinc-300',
};

export function Icon3D({ icon: Icon, tone = 'orange', size = 'md', className }: { icon: LucideIcon; tone?: Icon3DTone; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <span className={cn(
      'icon-3d relative inline-grid shrink-0 place-items-center rounded-[10px] border transition-colors duration-150',
      size === 'sm' && 'h-8 w-8',
      size === 'md' && 'h-10 w-10',
      size === 'lg' && 'h-12 w-12',
      toneClasses[tone],
      className,
    )}>
      <Icon strokeWidth={1.5} className={size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-6 w-6' : 'h-5 w-5'} />
    </span>
  );
}
