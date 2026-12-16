'use client';

// Kit parts whose code loads on first use, so a slot frame that doesn't draw
// them doesn't parse them: the date and time fields and Markdown. Each draws
// a stand-in of the same height while its chunk loads (a few ms from the
// sandbox's own origin), so nothing jumps.

import * as React from 'react';
import type { KitDateFieldProps, KitTimeFieldProps } from './date-fields';
import type { KitMarkdownProps } from './markdown';

const LazyDate = React.lazy(() => import('./date-fields').then((m) => ({ default: m.DateFieldImpl })));
const LazyTime = React.lazy(() => import('./date-fields').then((m) => ({ default: m.TimeFieldImpl })));
const LazyMarkdown = React.lazy(() => import('./markdown').then((m) => ({ default: m.MarkdownImpl })));
const LazySwatches = React.lazy(() => import('./color-swatches').then((m) => ({ default: m.ColorSwatchPickerImpl })));

export interface KitColorSwatchPickerProps {
  /** A colour key: "blue", "red-light", "green-dark". */
  value?: string | null;
  onChange: (key: string) => void;
  /** `base`: only the middle row of 13 hues. */
  rows?: 'all' | 'base';
  /** The group's name for screen readers. */
  label?: string;
}

/**
 * The tag colours as the app's tag settings offer them: three rows (lighter,
 * base, darker) of 13 hues, or only the base row. The value is the colour
 * key the app stores for a tag. The arrow keys move between swatches.
 */
export function ColorSwatchPicker(props: KitColorSwatchPickerProps) {
  const rows = props.rows === 'base' ? 1 : 3;
  // Rows of 1.5rem swatches, 0.375rem apart, while the code loads.
  return (
    <React.Suspense fallback={<div className="bk" aria-hidden="true" style={{ height: `${rows * 1.5 + (rows - 1) * 0.375}rem` }} />}>
      <LazySwatches {...props} />
    </React.Suspense>
  );
}

/** The field's outline while its code loads. */
function FieldStandIn() {
  return <div className="bk h-10 large-targets:h-11 w-full rounded-md border border-input bg-background" aria-hidden="true" />;
}

/**
 * A date typed in the user's date format, with a month grid under the field
 * to pick from (weeks start on the user's first day). The value is
 * "yyyy-mm-dd". Put it in a Field for its label.
 */
export function DateField(props: KitDateFieldProps) {
  return <React.Suspense fallback={<FieldStandIn />}><LazyDate {...props} /></React.Suspense>;
}

/**
 * A time of day typed as text and shown in the user's 12- or 24-hour clock
 * ("14:30", "2:30 pm", "1430" all work; the arrow keys step it). The value is
 * "HH:mm".
 */
export function TimeField(props: KitTimeFieldProps) {
  return <React.Suspense fallback={<FieldStandIn />}><LazyTime {...props} /></React.Suspense>;
}

/**
 * Text written in Markdown (an assistant's answer), drawn safely: no HTML,
 * web links open through the app's link checks in a new tab.
 */
export function Markdown(props: KitMarkdownProps) {
  const text = typeof props.text === 'string' ? props.text : typeof props.children === 'string' ? props.children : '';
  return (
    <React.Suspense fallback={<div className="bk whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{text}</div>}>
      <LazyMarkdown {...props} />
    </React.Suspense>
  );
}
