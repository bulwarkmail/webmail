/** Stands in for Element.animate, which jsdom lacks: records each animation, which runs until the test paints. */
export type Recorded = { el: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean; anim: Animation; index: number };

export const animations: Recorded[] = [];
let painted = 0;
const fresh = (r: Recorded) => r.index >= painted;
const span = (o: KeyframeAnimationOptions) => Number(o.delay ?? 0) + Number(o.duration);

function fakeAnimate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
  const rec = { el: this, keyframes, options, cancelled: false, index: animations.length } as Recorded;
  let at: number | undefined;
  rec.anim = {
    onfinish: null,
    cancel() { rec.cancelled = true; },
    get playState() { return rec.cancelled ? 'idle' : fresh(rec) && (at ?? 0) < span(options) ? 'running' : 'finished'; },
    get currentTime() { return at ?? (fresh(rec) ? 0 : span(options)); },
    set currentTime(t: number) { at = t; },
  } as unknown as Animation;
  animations.push(rec);
  return rec.anim;
}

/** Starts with no animations, in a browser and an app that don't ask for reduced motion. */
export function recordAnimations() {
  animations.length = 0;
  painted = 0;
  Element.prototype.animate = fakeAnimate as unknown as Element['animate'];
  delete document.documentElement.dataset.motion;
  window.matchMedia = ((q: string) => ({ matches: false, media: q })) as unknown as typeof window.matchMedia;
}

/** Lets every animation started since the last paint run to its end. */
export function paint() {
  const started = animations.slice(painted);
  painted = animations.length;
  started.forEach((r) => { if (!r.cancelled) r.anim.onfinish?.(new Event('finish') as AnimationPlaybackEvent); });
}

/** The x and y of a `translate` or `transform` in px. */
export const parse = (t: unknown) => {
  const m = /([-\d.]+)px[, ]+([-\d.]+)px/.exec(String(t));
  return m ? { x: +m[1], y: +m[2] } : { x: 0, y: 0 };
};
export const moving = (a: Recorded) => String(a.keyframes[0].transform).startsWith('translate(');
export const holding = (a: Recorded) => a.keyframes[0].translate !== undefined;
export const on = (el: Element) => animations.filter((a) => a.el === el);
export const lastOf = (el: Element, kind: (a: Recorded) => boolean) => on(el).filter((a) => !a.cancelled && kind(a)).at(-1);
