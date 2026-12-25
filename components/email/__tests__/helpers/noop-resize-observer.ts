import { vi } from 'vitest';

// jsdom has no ResizeObserver, and the reader's toolbar and body frame make one. Import this for
// one that never reports a size.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
