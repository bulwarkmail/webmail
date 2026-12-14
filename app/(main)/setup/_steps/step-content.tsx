'use client';

import type { WizardConfig } from '@/lib/setup/wizard-config';
import { ServerStep } from './server-step';
import { AuthStep } from './auth-step';
import { PasswordStep } from './password-step';


export interface StepProps {
  stepIndex: number;
  config: WizardConfig;
  setConfig: React.Dispatch<React.SetStateAction<WizardConfig>>;
  /** Saves a step and goes on to the next one; errors go to the banner. */
  onNext: (step: string, values: Record<string, unknown>) => Promise<void>;
  /** Saves a step and throws on failure, for the last step's own error line. */
  saveStep: (step: string, values: Record<string, unknown>) => Promise<void>;
  /** Back to the token when the wizard session ran out. */
  onSessionExpired: (message: string) => void;
  onBack: () => void;
  onFinish: (adminSignedIn: boolean) => void;
}

export function StepContent({ stepIndex, config, setConfig, onNext, saveStep, onSessionExpired, onBack, onFinish }: StepProps) {
  switch (stepIndex) {
    case 0:
      return <ServerStep config={config} setConfig={setConfig} onNext={onNext} />;
    case 1:
      return <AuthStep config={config} setConfig={setConfig} onNext={onNext} onBack={onBack} />;
    default:
      return (
        <PasswordStep
          config={config}
          setConfig={setConfig}
          saveStep={saveStep}
          onSessionExpired={onSessionExpired}
          onBack={onBack}
          onFinish={onFinish}
        />
      );
  }
}
