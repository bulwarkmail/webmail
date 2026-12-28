"use client";

import { createContext, forwardRef, useContext, type ReactNode, type Ref } from 'react';
import type { IconProps, TablerIcon } from '@tabler/icons-react';

/** The filled variants by export name while a theme asks for filled icons and they are loaded, else null. */
export const FilledIconsContext = createContext<Record<string, TablerIcon> | null>(null);

type DrawIcon = (props: IconProps, ref: Ref<SVGSVGElement>) => ReactNode;

/**
 * An icon that is drawn filled under a theme with `iconStyle: "filled"`
 * (components/icons/icon-style-provider.tsx). A Tabler icon is a forwardRef
 * around a function without hooks: calling that function keeps an icon at one
 * component, as the lists draw hundreds of them.
 */
export function withFilled(name: string, outline: TablerIcon): TablerIcon {
  const Icon = forwardRef<SVGSVGElement, IconProps>(function Icon(props, ref) {
    const drawn = useContext(FilledIconsContext)?.[name] ?? outline;
    return (drawn as unknown as { render: DrawIcon }).render(props, ref);
  });
  Icon.displayName = name;
  return Icon as TablerIcon;
}
