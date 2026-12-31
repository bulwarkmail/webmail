"use client";

import { Component, lazy, Suspense, useEffect, type ComponentType, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/stores/toast-store";

/** The code of a part didn't arrive: no connection, or a deploy took this build's files away. */
class PartNotLoadedError extends Error {}

/**
 * A part that doesn't load closes again and says why, where the error would
 * otherwise take the whole page down. After a deploy the prompt to reload says
 * it (components/app-update-prompt.tsx).
 */
function PartNotLoaded({ onClose }: { onClose?: () => void }) {
  const t = useTranslations("mail_p2_desk");
  useEffect(() => {
    if (!navigator.onLine) toast.info(t("action_offline"));
    onClose?.();
    // Once: closing it may change `onClose`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

class LoadBoundary extends Component<{ onClose?: () => void; draw: () => ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  /** What stays on the page without closing loads once there is a connection again. */
  retry = () => {
    if (this.state.error instanceof PartNotLoadedError) this.setState({ error: null });
  };

  componentDidMount() {
    window.addEventListener("online", this.retry);
  }

  componentWillUnmount() {
    window.removeEventListener("online", this.retry);
  }

  render() {
    const { error } = this.state;
    if (error instanceof PartNotLoadedError) return <PartNotLoaded onClose={this.props.onClose} />;
    if (error) throw error;
    return this.props.draw();
  }
}

/**
 * A component whose code is fetched the first time it renders, in a chunk of
 * its own, instead of with the page. Until it arrives it draws `fallback`
 * (nothing by default) in place, inside its own Suspense boundary, so the rest
 * of the page stays as it is. When it doesn't arrive, it calls its own
 * `onClose`, if it has one, and the next time it renders it is fetched again.
 *
 * For what only shows on request: a dialog drawn while it's open, a pane that
 * needs a click first. Unlike next/dynamic it renders in unit tests too.
 */
export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback: ReactNode = null,
): ComponentType<P> {
  const fetched = (): ComponentType<P> => lazy(async () => {
    try {
      return { default: await load() };
    } catch (error) {
      // React keeps a failed one failed.
      Loaded = fetched();
      throw new PartNotLoadedError("A part of the app did not load", { cause: error });
    }
  }) as unknown as ComponentType<P>;
  let Loaded = fetched();
  function LazyComponent(props: P) {
    return (
      <LoadBoundary
        onClose={(props as { onClose?: () => void }).onClose}
        draw={() => <Suspense fallback={fallback}><Loaded {...props} /></Suspense>}
      />
    );
  }
  return LazyComponent;
}
