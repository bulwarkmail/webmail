import { afterEach, describe, expect, it } from 'vitest';
import { flatFieldsCSS, flatFieldsSkin } from '../theme-flat-fields';

// The skin has to beat the app's own utilities, so each test loads the
// utility it competes with before the skin and reads the computed style.
function mount(appCss: string, html: string, id: string) {
  document.body.setAttribute('data-theme-skin', 'builtin-flat-fields');
  const style = document.createElement('style');
  style.textContent = appCss + flatFieldsCSS + flatFieldsSkin;
  document.head.appendChild(style);
  document.body.innerHTML = html;
  return getComputedStyle(document.getElementById(id)!);
}

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.body.removeAttribute('data-theme-skin');
});

// The sidebar's Compose button is the one always-full-round element in the
// default skin (rounded-full). Flat fields is a square system, and its
// `.rounded-full:not(.animate-spin)` rule must square the pill too, so the one
// main action doesn't float as a lone circle over an otherwise square UI.
describe('Flat fields squares the Compose pill', () => {
  const ROUND = '.rounded-full { border-radius: 9999px; }';

  it('flattens the sidebar button with rounded-full (2px, not 9999px)', () => {
    // The Button default plus the pill class, as sidebar.tsx renders it.
    // jsdom keeps var() unresolved, so assert the token the skin sets.
    const { borderRadius } = mount(ROUND, `
      <div data-tour="sidebar">
        <button id="compose" data-tour="compose-button" class="inline-flex items-center justify-center rounded-full h-9 px-3 font-medium bg-primary">写邮件</button>
      </div>`, 'compose');
    expect(borderRadius).toBe('var(--radius-md)');
  });

  it('leaves spinners round', () => {
    expect(mount(ROUND, '<div id="spin" class="rounded-full animate-spin"></div>', 'spin').borderRadius).toBe('9999px');
  });
});

// Flat fields gives every field the control border with an unlayered rule,
// which also beat the red border of a field holding an error. A field that
// says it is invalid keeps the error colour.
describe('Flat fields error borders', () => {
  // jsdom computes no border colours, so this reads the rules: the error
  // rule comes after the control-border rule and adds the error condition to
  // the same selector list, so it wins on order and on specificity.
  it('colours an invalid field with the destructive colour, after the control-border rule', () => {
    const controlRule = flatFieldsSkin.indexOf('border-color: var(--color-input)');
    const errorRule = flatFieldsSkin.split('}').find((block) => block.includes('[aria-invalid="true"]') && block.includes('border-color: var(--color-destructive)'));
    expect(errorRule).toBeTruthy();
    expect(flatFieldsSkin.indexOf(errorRule!)).toBeGreaterThan(controlRule);
    expect(errorRule).toContain(':is(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), select, textarea, .border-input):is(');
    expect(errorRule).toContain('.border-destructive');
  });
});

// Under Flat fields an unread sender (600) and a read one (500) looked the
// same in Hanken Grotesk, so nobody could tell which mail was unread. The
// skin pushes unread to 700 and read senders to 400.
describe('Flat fields unread weight', () => {
  const WEIGHTS = `
    .font-medium { font-weight: 500; }
    .font-semibold { font-weight: 600; }
    .font-bold { font-weight: 700; }
  `;
  const weight = (unread: boolean, nameClass: string) => mount(WEIGHTS, `
    <div data-tour="email-list">
      <div data-unread="${unread}">
        <span id="name" class="${nameClass}">Ada</span>
      </div>
    </div>`, 'name').fontWeight;

  it('sets unread senders and subjects in 700', () => {
    expect(weight(true, 'truncate text-sm font-semibold text-foreground')).toBe('700');
    expect(weight(true, 'truncate text-sm font-bold text-foreground')).toBe('700');
  });

  it('sets read senders in 400', () => {
    expect(weight(false, 'w-32 shrink-0 truncate text-sm font-medium text-foreground/80')).toBe('400');
    expect(weight(false, 'truncate text-sm font-medium text-muted-foreground')).toBe('400');
  });

  it('leaves other medium text in read rows alone', () => {
    expect(weight(false, 'inline-flex text-xs font-medium text-sky-700')).toBe('500');
  });
});
