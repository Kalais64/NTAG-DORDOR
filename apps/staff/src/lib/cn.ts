import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Helper shadcn/ui: gabung kelas Tailwind tanpa bentrok. */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
