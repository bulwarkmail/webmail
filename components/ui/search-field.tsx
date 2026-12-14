import * as React from "react";
import { Search } from "@/components/icons";
import { Input, type InputProps } from "@/components/ui/input";
import { cn } from "@/lib/cn";

export interface SearchFieldProps extends Omit<InputProps, "aria-label" | "placeholder"> {
  /** The field's name and placeholder ("Search templates"). */
  label: string;
  /** Classes of the box around icon and field. Default "relative". */
  wrapperClassName?: string;
}

/** A search field in a dialog or a list: the magnifier at its start, the label as placeholder. */
export const SearchField = React.forwardRef<HTMLInputElement, SearchFieldProps>(
  ({ label, wrapperClassName = "relative", className, ...props }, ref) => (
    <div className={wrapperClassName}>
      <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
      <Input ref={ref} aria-label={label} placeholder={label} className={cn("ps-9", className)} {...props} />
    </div>
  ),
);
SearchField.displayName = "SearchField";
