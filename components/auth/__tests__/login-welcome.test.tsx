import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LoginWelcome } from '../login-welcome';

const html = (text: string) => {
  const { container, unmount } = render(<LoginWelcome place="card" text={text} />);
  const out = Array.from(container.querySelectorAll('p')).map((p) => p.innerHTML.replace(/ (?:class|target|rel)="[^"]*"/g, ''));
  unmount();
  return out;
};

describe('LoginWelcome', () => {
  it('draws nothing without a title or text', () => {
    const { container } = render(<LoginWelcome place="side" title=" " text={' \n\n '} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('takes a title alone', () => {
    render(<LoginWelcome place="card" title="Welcome" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome' })).toBeInTheDocument();
  });

  it('splits paragraphs at empty lines and keeps line breaks, written as \\n too', () => {
    const expected = ['one<br>two', 'three'];
    expect(html('one\ntwo\n\nthree')).toEqual(expected);
    expect(html('one\r\ntwo\r\n \r\n\r\nthree\r\n')).toEqual(expected);
    expect(html('one\\ntwo\\n\\nthree')).toEqual(expected);
  });

  it('formats bold, italic and links, also inside each other', () => {
    expect(html('a **b** *c* d')).toEqual(['a <strong>b</strong> <em>c</em> d']);
    expect(html('**a *b* c** and **d**')).toEqual(['<strong>a <em>b</em> c</strong> and <strong>d</strong>']);
    expect(html('[**Help**](https://acme.example/help)')).toEqual(['<a href="https://acme.example/help"><strong>Help</strong></a>']);
    expect(html('2 * 3 * 4 and 5 ** 6')).toEqual(['2 * 3 * 4 and 5 ** 6']);
  });

  it('opens web links in a new tab and mail links in place', () => {
    render(<LoginWelcome place="card" text="[web](https://acme.example) [mail](mailto:help@acme.example)" />);
    expect(screen.getByRole('link', { name: 'web' })).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('link', { name: 'web' })).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: 'mail' })).not.toHaveAttribute('target');
  });

  it('keeps parentheses in a link address', () => {
    expect(html('([Mail](https://en.wikipedia.org/wiki/Mail_(armour)))')).toEqual(['(<a href="https://en.wikipedia.org/wiki/Mail_(armour)">Mail</a>)']);
  });

  it('links no other scheme and keeps HTML as text', () => {
    expect(html('[x](javascript:alert) [y](/admin) [z](data:text/html,a)')).toEqual(['[x](javascript:alert) [y](/admin) [z](data:text/html,a)']);
    expect(html('<img src=x onerror=alert(1)>')).toEqual(['&lt;img src=x onerror=alert(1)&gt;']);
  });
});
