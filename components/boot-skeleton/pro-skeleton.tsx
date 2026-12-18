import { SkeletonBody } from "./bodies";
import { LoginSkeleton } from "./login-skeleton";
import { ProFrameSkeleton, type ProSkeletonProps } from "./pro-frame-skeleton";
export { ProFrameSkeleton, type ProSkeletonProps };

/**
 * Skeleton of the Pro page, for its gate and the server HTML of /pro. A
 * visitor with nothing stored that could sign them back in gets the login
 * card's shape, as on every signed-in page.
 */
export function ProSkeleton({ label }: ProSkeletonProps) {
  return (
    <>
      <div className="hidden boot-out:block">
        <LoginSkeleton label={label} />
      </div>
      <ProFrameSkeleton
        label={label}
        className="boot-out:hidden"
        renderBody={(surface) => <SkeletonBody surface={surface} embedded />}
      />
    </>
  );
}
