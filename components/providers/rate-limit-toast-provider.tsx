"use client";

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useConfig } from '@/hooks/use-config';
import { setHookVetoNotifier } from '@/lib/plugin-hook-bus';
import { productName } from '@/lib/product-name';
import { toast } from '@/stores/toast-store';
import { LOGIN_REFUSED_EVENT } from '@/lib/auth/login-news';

type RateLimitBlockedDetail = {
  retryAfterMs?: number;
};

export function RateLimitToastProvider({ children }: { children: React.ReactNode }) {
  const tCommon = useTranslations('common');
  const tNotifications = useTranslations('notifications');
  const appName = productName(useConfig().appName);

  useEffect(() => {
    const onRateLimitBlocked = (event: Event) => {
      const detail = (event as CustomEvent<RateLimitBlockedDetail>).detail;
      const seconds = Math.max(1, Math.ceil((detail?.retryAfterMs ?? 0) / 1000));

      toast.warning(
        tCommon('rate_limited_action_title'),
        tCommon('rate_limited_action_detail', { seconds, appName }),
      );
    };

    window.addEventListener('bulwark:rate-limit-blocked', onRateLimitBlocked);
    return () => window.removeEventListener('bulwark:rate-limit-blocked', onRateLimitBlocked);
  }, [tCommon, appName]);

  useEffect(() => {
    const onLoginRefused = (event: Event) => {
      const { account } = (event as CustomEvent<{ account: string }>).detail;
      toast.error(tNotifications('login_refused', { account }), tNotifications('login_refused_hint'));
    };
    window.addEventListener(LOGIN_REFUSED_EVENT, onLoginRefused);
    return () => window.removeEventListener(LOGIN_REFUSED_EVENT, onLoginRefused);
  }, [tNotifications]);

  useEffect(() => {
    setHookVetoNotifier(() => {
      toast.info(tNotifications('plugin_stopped_action'));
    });
    return () => setHookVetoNotifier(null);
  }, [tNotifications]);

  return <>{children}</>;
}