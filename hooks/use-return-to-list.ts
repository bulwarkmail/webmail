"use client";

import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { returnToListChoice, returnToListChoices, returnToListSetByPolicy, type ReturnToListChoice } from "@/lib/return-to-list";

/**
 * What the user (or the organisation) chose for after deleting, archiving,
 * moving or marking unread (lib/return-to-list), and what there is to pick.
 */
export function useReturnToListChoice(): { choice: ReturnToListChoice; choices: ReturnToListChoice[] } {
  const value = useSettingsStore((s) => s.returnToListAfterAction);
  const explicitSettings = useSettingsStore((s) => s.explicitSettings);
  // Re-read when the policy arrives or changes.
  usePolicyStore((s) => s.policy);
  const policySet = returnToListSetByPolicy();
  return {
    choice: returnToListChoice({ returnToListAfterAction: value, explicitSettings }, policySet),
    choices: returnToListChoices(policySet),
  };
}
