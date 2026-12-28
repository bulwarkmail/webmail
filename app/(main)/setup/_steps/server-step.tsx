'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { JmapServerForm } from './jmap-server-form';
import { ImapServer } from './imap-server';
import type { StepProps } from './step-content';

/**
 * The first step: which mail server there is. Stalwart (or another JMAP
 * server) needs its address; any other one goes through the mail proxy.
 */
export function ServerStep(props: Pick<StepProps, 'config' | 'setConfig' | 'onNext' | 'onSaved' | 'onSessionExpired'>) {
  const t = useTranslations('setup');
  const { config, setConfig } = props;
  const name = useId();
  const [picked, setPicked] = useState<'jmap' | 'imap' | null>(null);
  // What the installer or an earlier visit saved arrives after the first
  // paint, so it is read here rather than kept from then.
  const kind = picked ?? (config.usesMailProxy ? 'imap' : config.jmapServerUrl ? 'jmap' : null);

  function pick(value: 'jmap' | 'imap') {
    setPicked(value);
    setConfig((prev) => ({ ...prev, usesMailProxy: value === 'imap' }));
  }
  const options = [
    { value: 'jmap', label: 'Stalwart', hint: t('server.kind_stalwart_hint') },
    { value: 'imap', label: t('server.kind_other'), hint: t('server.kind_other_hint') },
  ] as const;

  return (
    <div className="space-y-6">
      <fieldset>
        <legend className="mb-4"><h2 className="text-lg font-semibold">{t('server.kind')}</h2></legend>
        <div className="space-y-3">
          {options.map(({ value, label, hint }) => (
            <label key={value} className="flex cursor-pointer items-start gap-3">
              <input
                type="radio"
                name={name}
                value={value}
                checked={kind === value}
                onChange={() => pick(value)}
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <span>
                <span className="block text-sm font-medium">{label}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {kind === 'jmap' && <JmapServerForm {...props} />}
      {kind === 'imap' && <ImapServer onSaved={props.onSaved} onSessionExpired={() => props.onSessionExpired('Wizard session required')} />}
    </div>
  );
}
