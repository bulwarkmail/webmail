"use client";

import * as React from "react";

type ControlProps = {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
};

export interface FieldProps {
  /** The visible label. It names the control, so a placeholder never has to. */
  label: React.ReactNode;
  /** The error under the control: read with it, announced, and marks it invalid. */
  error?: React.ReactNode;
  /** The one control (Input, select, textarea, ...). */
  children: React.ReactElement<ControlProps>;
}

/**
 * A labelled form field: label above, control, error below (the
 * plugin kit's Field, for the app). The control gets an id when it has none,
 * the label points at it, and the error is tied to it with aria-describedby,
 * so a screen reader reads all three together.
 *
 * ```tsx
 * <Field label={t("title")} error={titleError}>
 *   <Input value={title} onChange={...} />
 * </Field>
 * ```
 */
export function Field({ label, error, children }: FieldProps) {
  const autoId = React.useId();
  const controlId = children.props.id ?? `${autoId}-control`;
  const noteId = `${autoId}-note`;
  const control = React.cloneElement(children, {
    id: controlId,
    "aria-describedby": [children.props["aria-describedby"], error ? noteId : null].filter(Boolean).join(" ") || undefined,
    ...(error ? { "aria-invalid": true } : {}),
  });
  return (
    <div>
      <label htmlFor={controlId} className="block text-sm font-medium text-foreground mb-1.5">
        {label}
      </label>
      {control}
      {error ? <p id={noteId} role="alert" className="mt-1 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
