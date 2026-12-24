"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { LayoutMock } from "@/components/settings/layout-preview";
import { resolveThemeColors, ThemePreview } from "@/components/settings/theme-preview";
import { INTERFACE_LAYOUT_KEYS, useInterfaceLayoutChoice, type InterfaceChoice } from "@/components/settings/use-interface-layout";
import type { FirstRunPage } from "@/lib/desktop/first-run";
import { cn } from "@/lib/cn";
import { useSettingsStore } from "@/stores/settings-store";
import { effectiveMailLayout } from "@/stores/settings-state";
import { useThemeStore } from "@/stores/theme-store";

const MODES = ["light", "dark", "system"] as const;

interface PictureOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
  picture: ReactNode;
}

/** The options one under the other, each with its picture. */
function PictureOptions<T extends string>({ labelledBy, value, options, onChange }: { labelledBy: string; value: T; options: PictureOption<T>[]; onChange: (value: T) => void }) {
  const id = useId();
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="mt-4 space-y-1">
      {options.map((option) => (
        <label
          key={option.value}
          data-option-value={option.value}
          className={cn(
            "flex items-center gap-4 rounded-md border p-2.5 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring",
            value === option.value ? "border-primary/30 bg-primary/10" : "border-transparent",
            option.disabled ? "opacity-60" : value !== option.value && "hover:bg-muted",
          )}
        >
          <input
            type="radio"
            name={id}
            value={option.value}
            checked={value === option.value}
            disabled={option.disabled}
            onChange={() => onChange(option.value)}
            aria-describedby={option.description ? `${id}-${option.value}` : undefined}
            className="size-4 shrink-0 accent-primary outline-hidden"
          />
          <span aria-hidden="true" className="block h-[4.8rem] w-48 shrink-0 overflow-hidden rounded border border-border bg-background max-sm:hidden">
            {option.picture}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-foreground">{option.label}</span>
            {option.description && <span id={`${id}-${option.value}`} className="block text-sm text-muted-foreground">{option.description}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

/** Light, dark, or both halves for the one that follows the system: in the colours of the theme in use. */
function ModePicture({ mode }: { mode: (typeof MODES)[number] }) {
  const theme = useThemeStore((s) => s.installedThemes.find((t) => t.id === s.activeThemeId));
  const picture = (isDark: boolean) => <ThemePreview colors={resolveThemeColors({ css: theme?.css, variants: theme?.variants, isDark, isDefaultTheme: !theme })} />;
  if (mode !== "system") return picture(mode === "dark");
  return (
    <span className="relative block size-full">
      {picture(false)}
      <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">{picture(true)}</span>
    </span>
  );
}

/** The drawing of Settings > Appearance > Interface layout, smaller. */
function LayoutPicture({ shell }: { shell: InterfaceChoice }) {
  const mailLayout = useSettingsStore((s) => s.mailLayout);
  return (
    <span className="block h-32 w-80 origin-top-left scale-60 rtl:origin-top-right">
      <LayoutMock shell={shell} mail={effectiveMailLayout(mailLayout, shell === "mountain-view" ? "mountain-view" : "default")} />
    </span>
  );
}

/**
 * The pages of the desktop app's first run, over the mail. In the page and not in a window of
 * its own, since what is chosen shows in the page around it.
 */
export function FirstRunDialog({ pages, onAnswered, onEnd }: {
  pages: FirstRunPage[];
  /** The page is done with, or open again after Back. */
  onAnswered: (page: FirstRunPage, answered: boolean) => void;
  onEnd: () => void;
}) {
  const t = useTranslations();
  const headingId = useId();
  const heading = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState(0);
  const page = pages[step];

  const { theme, themeChosen, setTheme } = useThemeStore();
  const layout = useInterfaceLayoutChoice();
  // What was set before the page: Skip puts it back.
  const [before] = useState(() => ({ theme, themeChosen, layout: layout.choice, interfaceLayout: useSettingsStore.getState().interfaceLayout, explicit: useSettingsStore.getState().explicitSettings }));
  // Leaving Tabs loads the page again, so they turn on with Continue, when the choice is made.
  const [tabs, setTabs] = useState(layout.choice === "tabs");
  const interfaceLayout = useSettingsStore((s) => s.interfaceLayout);
  const layoutChoice: InterfaceChoice = tabs ? "tabs" : interfaceLayout;

  // Each page's heading is read out, and the keys go on from there.
  useEffect(() => { heading.current?.focus(); }, [step]);

  const putLayoutBack = () => {
    if (useSettingsStore.getState().interfaceLayout === before.interfaceLayout) return;
    // Nothing chosen before: the operator's default counts again.
    if (before.explicit.includes("interfaceLayout")) layout.setLayout(before.interfaceLayout);
    else useSettingsStore.getState().resetSettings(["interfaceLayout"]);
  };
  const next = () => {
    onAnswered(page, true);
    if (step + 1 < pages.length) setStep(step + 1);
    else onEnd();
  };
  const goOn = () => {
    next();
    if (page === "layout") layout.setTabs(tabs);
  };
  const skip = () => {
    if (page === "theme") {
      if (theme !== before.theme || themeChosen !== before.themeChosen) setTheme(before.theme, { chosen: before.themeChosen });
    } else {
      putLayoutBack();
      setTabs(before.layout === "tabs");
    }
    next();
  };
  const back = () => {
    onAnswered(pages[step - 1], false);
    setStep(step - 1);
  };
  const chooseLayout = (value: InterfaceChoice) => {
    setTabs(value === "tabs");
    if (value === "tabs") putLayoutBack();
    else layout.setLayout(value);
  };

  return (
    <Dialog
      isOpen
      inPage
      size="lg"
      showClose={false}
      preventOutsideClose
      onClose={skip}
      onSubmit={(e) => { e.preventDefault(); goOn(); }}
      initialFocus={heading}
      testId="first-run"
      title={
        <span
          ref={heading}
          id={headingId}
          tabIndex={-1}
          className="outline-hidden"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); goOn(); } }}
        >
          {page === "theme" ? t("settings.appearance.theme.label") : t("first_run.layout_title")}
        </span>
      }
      description={t("first_run.change_later")}
      footer={
        <>
          {pages.length > 1 && <span className="me-auto text-sm text-muted-foreground">{t("tour.step_counter", { current: step + 1, total: pages.length })}</span>}
          {step > 0 && <Button type="button" variant="outline" onClick={back}>{t("tour.back")}</Button>}
          <Button type="button" variant="outline" onClick={skip}>{t("first_run.skip")}</Button>
          <Button type="submit">{t("first_run.continue")}</Button>
        </>
      }
    >
      {/* Both pages are as tall, so nothing jumps between them. In here, so that a large text scrolls above the buttons. */}
      <div className="min-h-[21rem]">
      {page === "theme" ? (
        <PictureOptions
          key="theme"
          labelledBy={headingId}
          value={theme}
          onChange={(value) => setTheme(value)}
          options={MODES.map((mode) => ({
            value: mode,
            label: t(`settings.appearance.theme.${mode}`),
            description: mode === "system" ? t("settings.appearance.theme.description") : undefined,
            picture: <ModePicture mode={mode} />,
          }))}
        />
      ) : (
        <PictureOptions
          key="layout"
          labelledBy={headingId}
          value={layoutChoice}
          onChange={chooseLayout}
          options={layout.choices.map((value) => ({
            value,
            label: t(`settings.appearance.interface_layout.${INTERFACE_LAYOUT_KEYS[value]}`),
            description: value === "tabs" && layout.narrow ? t("settings.appearance.interface_layout.tabs_narrow") : t(`layout_preview.${INTERFACE_LAYOUT_KEYS[value]}_description`),
            disabled: value === "tabs" && layout.narrow,
            picture: <LayoutPicture shell={value} />,
          }))}
        />
      )}
      </div>
    </Dialog>
  );
}
