/** jsdom has no IntersectionObserver; this one never reports anything. */
export class SilentIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}
