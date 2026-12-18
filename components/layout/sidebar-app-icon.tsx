'use client';

import { useState } from 'react';
import { useNamedIcon } from '@/components/icons/use-named-icon';
import type { ResolvedSidebarApp } from '@/lib/sidebar-apps';
import { cn } from '@/lib/cn';

/**
 * A sidebar app's icon: the operator's image (`iconUrl`) for an app of the
 * policy, else the named icon, which also stands in when the image fails.
 */
export function SidebarAppIcon({ app, className }: { app: ResolvedSidebarApp; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = app.managed ? app.iconUrl : undefined;
  const showImage = Boolean(src && failed !== src);
  const Icon = useNamedIcon(showImage ? undefined : app.icon);
  if (showImage && src) {
    return (
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        draggable={false}
        className={cn(className, 'object-contain')}
        onError={() => setFailed(src)}
      />
    );
  }
  return Icon ? <Icon className={className} /> : null;
}
