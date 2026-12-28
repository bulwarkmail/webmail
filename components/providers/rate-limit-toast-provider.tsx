"use client";

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useConfig } from '@/hooks/use-config';
import { setHookVetoNotifier } from '@/lib/plugin-hook-bus';
import { productName } from '@/lib/product-name';
import { toast } from '@/stores/toast-store';
import { LOGIN_CHECK_EVENT, LOGIN_REFUSED_EVENT, type LoginCheckDetail, type LoginRefusedDetail } from '@/lib/auth/login-news';

type RateLimitBlockedDetail = {
  retryAfterMs?: number;
};

export function RateLimitToastProvider({ children }: { children: React.ReactNode }) {
  const tCommon = useTranslations('common');
  const tNotifications = useTranslations('notifications');
  const tSessionLimits = useTranslations('session_limits');
  const tSidebar = useTranslations('sidebar');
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
      const { account, ended, draftsUnsaved } = (event as CustomEvent<LoginRefusedDetail>).detail;
      toast.error(
        ended ? tNotifications('login_refused', { account }) : account,
        [ended && tNotifications('login_refused_hint'), draftsUnsaved && tSessionLimits('drafts_not_saved')].filter(Boolean).join(' '),
      );
    };
    const onLoginCheck = (event: Event) => {
      const { account, signIn, until } = (event as CustomEvent<LoginCheckDetail>).detail;
      const id = toast.warning(account, {
        message: tNotifications('login_check'),
        duration: 0,
        group: `login-check:${account}`,
        action: { label: tSidebar('sign_in_again'), onClick: signIn },
      });
      until.addEventListener('abort', () => toast.dismiss(id), { once: true });
    };
    window.addEventListener(LOGIN_REFUSED_EVENT, onLoginRefused);
    window.addEventListener(LOGIN_CHECK_EVENT, onLoginCheck);
    return () => {
      window.removeEventListener(LOGIN_REFUSED_EVENT, onLoginRefused);
      window.removeEventListener(LOGIN_CHECK_EVENT, onLoginCheck);
    };
  }, [tNotifications, tSessionLimits, tSidebar]);

  useEffect(() => {
    setHookVetoNotifier(() => {
      toast.info(tNotifications('plugin_stopped_action'));
    });
    return () => setHookVetoNotifier(null);
  }, [tNotifications]);

  return <>{children}</>;
}