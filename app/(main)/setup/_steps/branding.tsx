'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch, withBasePath } from '@/lib/browser-navigation';
import { EMPTY_CONFIG } from '@/lib/setup/wizard-config';
import { humanError, Field, Input, MoreSection } from '../_wizard-ui';
import type { StepProps } from './step-content';


type BrandingSlot =
  | 'faviconUrl'
  | 'appLogoLightUrl'
  | 'appLogoDarkUrl'
  | 'loginLogoLightUrl'
  | 'loginLogoDarkUrl';

/**
 * One branding asset slot: shows a thumbnail preview if a value is set,
 * a file picker (uploads to /api/setup/branding), and a URL field for
 * operators who'd rather paste a link. Upload and URL are mutually
 * compatible - the URL field always reflects the persisted value.
 */
function BrandingAsset({
  label,
  hint,
  slot,
  value,
  onChange,
  previewBg = 'light',
}: {
  label: string;
  hint?: string;
  slot: BrandingSlot;
  value: string;
  onChange: (v: string) => void;
  previewBg?: 'light' | 'dark';
}) {
  const t = useTranslations('setup');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showUrlField, setShowUrlField] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  async function handleFile(file: File) {
    setUploadError(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('slot', slot);
      const res = await apiFetch('/api/setup/branding', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadError(data?.error ?? t('errors.upload_failed', { status: res.status }));
        return;
      }
      onChange(data.url);
    } catch (e) {
      setUploadError(humanError(e, t));
    } finally {
      setUploading(false);
    }
  }

  async function clearAsset() {
    setUploadError(null);
    try {
      await apiFetch('/api/setup/branding', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot }),
      }).catch(() => null);
    } finally {
      onChange('');
    }
  }

  const previewClasses =
    'shrink-0 w-16 h-16 rounded-md border border-border flex items-center justify-center overflow-hidden transition-colors ' +
    (previewBg === 'dark' ? 'bg-zinc-900' : 'bg-muted/40') +
    (dragOver ? ' ring-2 ring-primary border-primary' : '');

  return (
    <div>
      <div className="flex items-center gap-3">
        <label
          className={previewClasses + (uploading ? ' opacity-50' : ' cursor-pointer hover:border-foreground/30')}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFile(f);
          }}
        >
          <input
            type="file"
            aria-label={label}
            accept="image/svg+xml,image/png,image/jpeg,image/webp,image/x-icon,image/vnd.microsoft.icon"
            disabled={uploading}
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }}
          />
          {value ? (
            <img src={withBasePath(value)} alt="" className="max-w-full max-h-full object-contain" />
          ) : (
            <span className="text-[0.625rem] text-muted-foreground text-center px-1">{t('branding.drop')}</span>
          )}
        </label>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-sm font-medium truncate">{label}</div>
            {value && (
              <button
                type="button"
                onClick={clearAsset}
                className="text-xs text-muted-foreground hover:text-destructive shrink-0"
              >
                {t('remove')}
              </button>
            )}
          </div>
          {hint && <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>}
          <div className="mt-1.5 flex items-center gap-2 text-xs">
            {uploading ? (
              <span className="text-muted-foreground">{t('branding.uploading')}</span>
            ) : value ? (
              <span className="text-muted-foreground truncate">
                {value.startsWith('/api/') ? t('branding.uploaded') : value}
              </span>
            ) : (
              <span className="text-muted-foreground">{t('branding.formats')}</span>
            )}
            <button
              type="button"
              onClick={() => setShowUrlField((v) => !v)}
              className="text-muted-foreground hover:text-foreground underline shrink-0"
            >
              {showUrlField ? t('branding.hide_url') : t('branding.use_url')}
            </button>
          </div>
        </div>
      </div>

      {showUrlField && (
        <div className="mt-3 ps-[4.75rem]">
          <Input
            value={value}
            onChange={onChange}
            placeholder={t('branding.url_placeholder')}
            aria-label={label}
          />
        </div>
      )}

      {uploadError && (
        <p className="mt-2 ps-[4.75rem] text-xs text-destructive">{uploadError}</p>
      )}
    </div>
  );
}

/** The application name, company details and logos. */
export function BrandingSettings({ config, setConfig }: Pick<StepProps, 'config' | 'setConfig'>) {
  const t = useTranslations('setup');
  return (
    <MoreSection title={t('branding.title')} subtitle={t('branding.subtitle')}>
      <Field label={t('server.app_name')}>
        <Input value={config.appName} onChange={(v) => setConfig({ ...config, appName: v })} placeholder={EMPTY_CONFIG.appName} />
      </Field>
      <Field label={t('branding.company')}>
        <Input value={config.loginCompanyName} onChange={(v) => setConfig({ ...config, loginCompanyName: v })} />
      </Field>

      <div className="space-y-4">
        <BrandingAsset
          label={t('branding.favicon')}
          hint={t('branding.favicon_hint')}
          slot="faviconUrl"
          value={config.faviconUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, faviconUrl: v }))}
        />
        <BrandingAsset
          label={t('branding.login_light')}
          hint={t('branding.login_light_hint')}
          slot="loginLogoLightUrl"
          value={config.loginLogoLightUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, loginLogoLightUrl: v }))}
        />
        <BrandingAsset
          label={t('branding.login_dark')}
          hint={t('branding.login_dark_hint')}
          slot="loginLogoDarkUrl"
          value={config.loginLogoDarkUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, loginLogoDarkUrl: v }))}
          previewBg="dark"
        />
        <BrandingAsset
          label={t('branding.sidebar_light')}
          hint={t('branding.sidebar_light_hint')}
          slot="appLogoLightUrl"
          value={config.appLogoLightUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, appLogoLightUrl: v }))}
        />
        <BrandingAsset
          label={t('branding.sidebar_dark')}
          hint={t('branding.sidebar_dark_hint')}
          slot="appLogoDarkUrl"
          value={config.appLogoDarkUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, appLogoDarkUrl: v }))}
          previewBg="dark"
        />
      </div>

      <Field label={t('branding.website')}>
        <Input value={config.loginWebsiteUrl} onChange={(v) => setConfig({ ...config, loginWebsiteUrl: v })} type="url" />
      </Field>
      <Field label={t('branding.imprint')}>
        <Input value={config.loginImprintUrl} onChange={(v) => setConfig({ ...config, loginImprintUrl: v })} type="url" />
      </Field>
      <Field label={t('branding.privacy')}>
        <Input value={config.loginPrivacyPolicyUrl} onChange={(v) => setConfig({ ...config, loginPrivacyPolicyUrl: v })} type="url" />
      </Field>
    </MoreSection>
  );
}
