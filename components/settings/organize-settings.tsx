"use client";

import { FolderSettings } from './folder-settings';
import { KeywordSettings } from './keyword-settings';
import { SharedTagSettings } from './shared-tag-settings';
import { usePolicyStore } from '@/stores/policy-store';
import { tagPolicy } from '@/stores/tag-policy';

/**
 * The Folders & tags page: what the sidebar lists and how mail is labelled.
 * The sidebar gears still deep-link to each half by section.
 */
export function OrganizeSettings() {
  const tagsEnabled = usePolicyStore((s) => s.isFeatureEnabled('customKeywordsEnabled'));
  // Locked, the list is the admin's: there is nothing to change.
  const mayEdit = usePolicyStore((s) => tagPolicy(null, s).allowed);
  return (
    <div className="space-y-8">
      <FolderSettings />
      {mayEdit && <KeywordSettings />}
      {tagsEnabled && <SharedTagSettings />}
    </div>
  );
}
