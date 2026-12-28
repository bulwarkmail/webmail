"use client";

import { useEffect, useState, type ComponentType } from "react";
import type { AppIcon } from "./index";

type NamedModule = typeof import("./named");

let cachedModule: NamedModule | null = null;
let loadingPromise: Promise<NamedModule> | null = null;
const waiters = new Set<() => void>();

function loadNamedModule(): Promise<NamedModule> {
  if (!loadingPromise) {
    loadingPromise = import("./named").then((mod) => {
      cachedModule = mod;
      for (const cb of waiters) cb();
      return mod;
    });
    // A load that failed is not kept: the next icon tries again.
    loadingPromise.catch(() => { loadingPromise = null; });
  }
  return loadingPromise;
}

export function getLoadedIconForName(name: string | null | undefined): AppIcon | undefined {
  return name ? cachedModule?.iconForName(name) : undefined;
}

export function useNamedIcon(name: string | null | undefined): AppIcon | undefined {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!name || cachedModule) return;
    let active = true;
    const notify = () => {
      if (active) setTick((t) => t + 1);
    };
    waiters.add(notify);
    void loadNamedModule();
    return () => {
      active = false;
      waiters.delete(notify);
    };
  }, [name]);

  return getLoadedIconForName(name);
}

export function NamedIcon({
  name,
  fallback: Fallback,
  className,
  "aria-hidden": ariaHidden,
  "data-badge-icon": dataBadgeIcon,
}: {
  name: string | null | undefined;
  fallback?: ComponentType<{ className?: string }>;
  className?: string;
  "aria-hidden"?: boolean | "true" | "false";
  "data-badge-icon"?: string;
}) {
  const Icon = useNamedIcon(name);
  const Resolved = Icon ?? Fallback;
  if (!Resolved) return null;
  const Comp = Resolved as ComponentType<{
    className?: string;
    "aria-hidden"?: boolean | "true" | "false";
    "data-badge-icon"?: string;
  }>;
  return <Comp className={className} aria-hidden={ariaHidden} data-badge-icon={dataBadgeIcon} />;
}

const dynamicIconCache = new Map<string, ComponentType<{ className?: string }>>();
const fallbackIds = new WeakMap<ComponentType<{ className?: string }>, number>();
let nextFallbackId = 1;

export function lazyNamedIconComponent(
  name: string | undefined,
  Fallback: ComponentType<{ className?: string }>,
): ComponentType<{ className?: string }> {
  if (!name) return Fallback;
  const loaded = getLoadedIconForName(name);
  if (loaded) return loaded;
  if (cachedModule) return Fallback;

  let fbId = fallbackIds.get(Fallback);
  if (!fbId) {
    fbId = nextFallbackId++;
    fallbackIds.set(Fallback, fbId);
  }
  const cacheKey = `${fbId}:${name}`;
  let Comp = dynamicIconCache.get(cacheKey);
  if (!Comp) {
    Comp = function LazyNamedIconComponent({ className }: { className?: string }) {
      return <NamedIcon name={name} fallback={Fallback} className={className} />;
    };
    dynamicIconCache.set(cacheKey, Comp);
  }
  return Comp;
}
