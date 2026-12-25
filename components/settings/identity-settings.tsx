'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, Select } from './settings-section';
import { AddressesSection } from './addresses-section';
import { SignatureDetailsSection } from './signature-details-section';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import {
  SUPPORTED_SUB_ADDRESS_DELIMITERS,
  isSupportedSubAddressDelimiter,
  isValidSubAddressDelimiter,
} from '@/lib/sub-addressing';

const CUSTOM_DELIMITER_SENTINEL = '__custom__';
const DEFAULT_CUSTOM_DELIMITER = '~';

/**
 * The Account page's "Addresses and signatures" section: the addresses you
 * send from, each with its name and signature (addresses-section.tsx),
 * sub-addressing and, with Advanced on, the delimiter the server uses for it.
 */
export function EmailAddressesSection() {
  const t = useTranslations('settings.identities');
  const tEmail = useTranslations('settings.email_behavior');
  const { subAddressDelimiter, updateSetting } = useSettingsStore();
  const { isSettingLocked, isSettingHidden } = usePolicyStore();

  return (
    <>
      <AddressesSection>
        {/* Sub-Addressing Info: the description says it all. Its "Learn
            more" opened the identity manager, which says nothing about it. */}
        <SettingItem
          label={t('sub_addressing.label')}
          description={t('sub_addressing.description')}
          term="sub_addressing"
        >
          {null}
        </SettingItem>

        {!isSettingHidden('subAddressDelimiter') && (
        <SettingItem
          nested
          advanced
          label={tEmail('sub_address_delimiter.label')}
          description={tEmail('sub_address_delimiter.description', { delimiter: subAddressDelimiter })}
          locked={isSettingLocked('subAddressDelimiter')}
        >
          <div className="flex flex-col items-end gap-2">
            <Select
              value={isSupportedSubAddressDelimiter(subAddressDelimiter) ? subAddressDelimiter : CUSTOM_DELIMITER_SENTINEL}
              onChange={(value) => {
                if (value === CUSTOM_DELIMITER_SENTINEL) {
                  if (isSupportedSubAddressDelimiter(subAddressDelimiter)) {
                    updateSetting('subAddressDelimiter', DEFAULT_CUSTOM_DELIMITER);
                  }
                } else {
                  updateSetting('subAddressDelimiter', value);
                }
              }}
              options={[
                ...SUPPORTED_SUB_ADDRESS_DELIMITERS.map((delim) => ({
                  value: delim,
                  label: tEmail('sub_address_delimiter.option', { delimiter: delim }),
                })),
                { value: CUSTOM_DELIMITER_SENTINEL, label: tEmail('sub_address_delimiter.custom') },
              ]}
            />
            {!isSupportedSubAddressDelimiter(subAddressDelimiter) && (
              <input
                type="text"
                maxLength={1}
                value={subAddressDelimiter}
                onChange={(e) => {
                  const next = e.target.value.slice(0, 1);
                  if (next && isValidSubAddressDelimiter(next)) {
                    updateSetting('subAddressDelimiter', next);
                  }
                }}
                aria-label={tEmail('sub_address_delimiter.custom_input_label')}
                placeholder={DEFAULT_CUSTOM_DELIMITER}
                className="w-16 px-2 py-1 text-sm font-mono text-center bg-background border border-border rounded-md focus:outline-hidden"
              />
            )}
          </div>
        </SettingItem>
        )}
      </AddressesSection>

      {/* The details the organisation signature asks for, if it asks. */}
      <SignatureDetailsSection />
    </>
  );
}
