/**
 * HTML someone else wrote, shown in the app's own page (a quoted original, a
 * signature in a re-opened draft, a template's preview), is confined to its
 * box: a positioned element in it would otherwise cover the app with whatever
 * its author drew. `contain:paint` makes the box the containing block of
 * fixed elements too, and clips.
 */
export const CONTAINED_HTML_CSS = 'position:relative;overflow:hidden;contain:paint;';

/** The same for a box with a size limit, which scrolls. */
export const CONTAINED_HTML_SCROLL_CLASS = 'relative overflow-auto [contain:paint]';
