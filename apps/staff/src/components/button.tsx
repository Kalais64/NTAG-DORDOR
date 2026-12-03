import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';

import { cn } from '../lib/cn';

// Tombol shadcn/ui dengan gaya prototipe pos.css (pil, gradien matcha/lime). Semua ukuran ≥44px.
const button = cva(
  'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full text-center leading-tight font-bold wrap-break-word transition-transform duration-200 ease-glass active:scale-95 disabled:pointer-events-none disabled:opacity-40',
  {
    variants: {
      variant: {
        primary: 'bg-primary',
        glass: 'border border-field-line bg-chip text-ink',
        ghost: 'text-ink-dim hover:bg-field',
      },
      size: {
        md: 'px-4 text-sm',
        lg: 'h-14 px-6 text-base',
        icon: 'size-11',
      },
    },
    defaultVariants: { variant: 'glass', size: 'md' },
  },
);

type Props = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>;

export function Button({ className, variant, size, type = 'button', ...props }: Props) {
  return <button type={type} className={cn(button({ variant, size }), className)} {...props} />;
}
