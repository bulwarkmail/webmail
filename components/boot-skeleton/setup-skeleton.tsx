/**
 * The setup wizard as it loads (app/(main)/setup/page.tsx): the title and
 * the setup token form, which a fresh install opens on; the three steps and
 * their progress bar come after the token. The wizard asks
 * /api/setup/status first; a wizard session that already passed the token
 * goes on to a later step.
 *
 * The page passes its translated strings, so the frame is drawn for real;
 * without them (a connector link to /setup) it is drawn in bars.
 */
import { cn } from "@/lib/cn";
import { SkeletonRegion } from "./kit";
import { TextLine } from "./login-skeleton";

export interface SetupSkeletonStrings {
  title: string;
  welcomeTitle: string;
  welcomeBody: string;
  tokenLabel: string;
  tokenPlaceholder: string;
  continueLabel: string;
}

export interface SetupSkeletonProps {
  /** common.loading */
  label?: string;
  strings?: SetupSkeletonStrings;
  className?: string;
}

export function SetupSkeleton({ label, strings, className }: SetupSkeletonProps) {
  return (
    <SkeletonRegion
      surface="setup"
      label={label}
      className={cn("min-h-screen px-4 pt-12 pb-16 sm:pt-[4.5rem]", className)}
    >
      <div aria-hidden="true" className="mx-auto w-full max-w-xl">
        {strings ? (
          <span className="block text-2xl font-semibold">{strings.title}</span>
        ) : (
          <TextLine className="text-2xl font-semibold" w="16rem" bar="h-6" />
        )}

        <div className="mt-10">
          <div className="space-y-4">
            {strings ? (
              <>
                <span className="block text-lg font-semibold">{strings.welcomeTitle}</span>
                <span className="block text-sm text-muted-foreground">{strings.welcomeBody}</span>
                <div>
                  <span className="block text-sm font-medium mb-1">{strings.tokenLabel}</span>
                  <span className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-muted-foreground">
                    {strings.tokenPlaceholder}
                  </span>
                </div>
                {/* Disabled until a token is typed in, as on the page. */}
                <div className="flex pt-4">
                  <span className="ms-auto inline-flex h-10 items-center justify-center rounded-md bg-primary text-primary-foreground px-4 text-sm font-medium opacity-50">
                    {strings.continueLabel}
                  </span>
                </div>
              </>
            ) : (
              <>
                <TextLine className="text-lg font-semibold" w="6rem" />
                <TextLine className="text-sm" w="85%" />
                <div>
                  <TextLine className="text-sm font-medium mb-1" w="6rem" />
                  <span className="block h-10 w-full rounded-md border border-input bg-background" />
                </div>
                <div className="flex pt-4">
                  <TextLine className="ms-auto text-sm w-24" w="100%" bar="h-10 rounded-md" />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </SkeletonRegion>
  );
}
