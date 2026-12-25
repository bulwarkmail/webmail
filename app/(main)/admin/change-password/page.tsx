'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Loader2 } from '@/components/icons';
import { apiFetch } from '@/lib/browser-navigation';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { useAdminFeedback } from '@/components/admin/feedback';
import { inputClass } from '@/components/admin/config-items';
import { cn } from '@/lib/cn';
import { useTimeoutWhileMounted } from '@/hooks/use-timeout-while-mounted';

export default function ChangePasswordPage() {
  const router = useRouter();
  const t = useTranslations('admin.password');
  // The same field names as the user's own password change.
  const tFields = useTranslations('settings.security.password');
  const tShell = useTranslations('admin.shell');
  const tSidebar = useTranslations('sidebar');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const setMessage = useAdminFeedback();
  const [loading, setLoading] = useState(false);
  const later = useTimeoutWhileMounted();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);

    if (newPassword.length < 8) {
      setMessage({ type: 'error', text: t('too_short') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage({ type: 'error', text: t('mismatch') });
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch('/api/admin/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      if (res.ok) {
        setMessage({ type: 'success', text: t('changed') });
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        later(() => router.push('/admin'), 2000);
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || t('failed') });
      }
    } catch {
      setMessage({ type: 'error', text: t('failed') });
    } finally {
      setLoading(false);
    }
  }

  const fields = [
    { id: 'current', label: tFields('current'), value: currentPassword, set: setCurrentPassword, autoComplete: 'current-password' },
    { id: 'new', label: tFields('new'), value: newPassword, set: setNewPassword, autoComplete: 'new-password' },
    { id: 'confirm', label: tFields('confirm'), value: confirmPassword, set: setConfirmPassword, autoComplete: 'new-password' },
  ] as const;

  return (
    <div className="max-w-md">
      <AdminPageHeader title={tShell('change_password')} description={t('description')} back={{ href: '/admin', label: tSidebar('admin') }} />


      <form onSubmit={handleSubmit} className="space-y-4">
        {fields.map((field) => (
          <div key={field.id} className="space-y-1.5">
            <label htmlFor={`password-${field.id}`} className="text-sm font-medium text-foreground">{field.label}</label>
            <input
              id={`password-${field.id}`}
              type="password"
              value={field.value}
              onChange={(e) => field.set(e.target.value)}
              required
              minLength={field.id === 'current' ? undefined : 8}
              autoComplete={field.autoComplete}
              className={cn(inputClass, 'w-full')}
            />
          </div>
        ))}

        <Button type="submit" size="sm" disabled={loading} className="gap-2">
          {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          {tShell('change_password')}
        </Button>
      </form>
    </div>
  );
}
