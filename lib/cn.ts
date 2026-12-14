import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

// Imports nothing of the app: almost every component uses it, the plugin
// sandbox's Button and Input among them, and every sandbox frame runs what
// they import.
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
