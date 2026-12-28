import { describe, it, expect } from 'vitest';
import { mailFrameCss, mailOwnTextCss } from '../mail-reading';
import { ownPart, protectOwnParts } from '../own-body-parts';

// The app's own parts of a body (a gateway's line, a list's footer) stay on
// top: each stretch of the sender's HTML is a stacking context below them.
describe('protectOwnParts', () => {
  const body = (html: string) => new DOMParser().parseFromString(`<body>${protectOwnParts(html, { padding: '0' }).html}</body>`, 'text/html').body;

  it('boxes the sender\'s HTML between the app\'s parts', () => {
    const boxes = [...body(`<style>p{color:red}</style>${ownPart('above')}<p id="a">one</p>two${ownPart('between')}<div style="position:fixed">three</div>`).children];
    expect(boxes.map((el) => (el.tagName.startsWith('BW-') ? 'box' : el.tagName))).toEqual(['STYLE', 'SECTION', 'box', 'SECTION', 'box']);
    const [, above, first, between, second] = boxes as HTMLElement[];
    expect([above.textContent, first.textContent, between.textContent, second.textContent]).toEqual(['above', 'onetwo', 'between', 'three']);
    for (const box of [first, second]) {
      expect([box.style.position, box.style.zIndex, box.style.getPropertyPriority('z-index')]).toEqual(['relative', '0', 'important']);
    }
  });

  // A mail that styles `section`, as newsletters do, must not style the box.
  it('boxes it in an element no mail\'s selector names, with every style of the mail off it', () => {
    const box = body(`${ownPart('a')}<p>b</p>`).lastElementChild as HTMLElement;
    expect(box.matches('section,div,article,main')).toBe(false);
    expect(box.getAttribute('style')).toMatch(/^all:unset!important;/);
  });

  it('holds the page the parts stand on where it is, whatever the mail\'s sheets say', () => {
    const { css } = protectOwnParts(`${ownPart('a')}<p>b</p>`, { padding: '0', gutter: { wide: '1rem', narrow: '0' } });
    const page = /html,body\{([^}]*)\}/.exec(css)![1];
    for (const lock of ['margin:0 auto', 'transform:none', 'translate:none', 'scale:none', 'zoom:1', 'animation:none', 'position:static', 'min-width:min(100%,480px)']) {
      expect(page).toContain(`${lock}!important`);
    }
    expect(css).toContain('body{padding:1rem!important}');
  });

  it('leaves a body without parts of its own as it is', () => {
    expect(protectOwnParts('<div>x</div>', { padding: '0' }).html).toBe('<div>x</div>');
  });
});

// A mail can define `Roboto` or the user's reading font as one that draws nothing.
describe('the font of the app\'s own lines', () => {
  it('is one no sheet of the mail can define', () => {
    expect(protectOwnParts(ownPart('a'), { padding: '0' }).html).toContain('font-family:system-ui,sans-serif!important');
    const override = { fontFamily: '"Lexend"', foreground: '#000', background: '#fff', link: '#00f', lineSpacing: 'normal', letterSpacing: 'normal', wordSpacing: 'normal', paragraphSpacing: 'normal', textFactor: 1, minPx: 0 } as const;
    const own = mailOwnTextCss(override);
    expect(own).not.toContain('Lexend');
    const family = /font-family:"(bw-font-[0-9a-f]+)",system-ui,sans-serif/.exec(own)![1];
    const css = mailFrameCss({ reduceMotion: false, override, fontFaceCss: '@font-face { font-family: "Lexend"; src: url("https://app.test/l.woff2"); }' });
    expect(css).toContain(`@font-face { font-family: "${family}"; src: url("https://app.test/l.woff2"); }`);
  });
});

