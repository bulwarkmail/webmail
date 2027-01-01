import { act, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { expect, it } from 'vitest';
import { EmailBodyFrame } from '../email-body-frame';

// A frame that loads another document is empty for a few frames: the body flashed on every step.
it('keeps the last body on screen until the next one is set up', () => {
  const ref = createRef<HTMLIFrameElement>();
  const body = (srcDoc: string) => (
    <EmailBodyFrame
      frameRef={ref} srcDoc={srcDoc} title="body" emailId={srcDoc} style={{ minHeight: '100px' }} printable recolorDark={false} ownDarkStyles={false} remoteContentAllowed={false}
      reading={{ textFactor: 1, minFontSize: 0, overrideStyles: false, pauseImages: false } as never} fit={{ enabled: false }} downloadsOffRef={{ current: false }}
      selectionMenu={{ openRef: { current: () => false } }} onCidLink={() => {}} cidParts={new Map()}
    />
  );
  const { container, rerender } = render(body('<p>one</p>'));
  const first = ref.current!;
  act(() => { fireEvent.load(first); });

  rerender(body('<p>two</p>'));
  const second = ref.current!;
  expect(second).not.toBe(first);
  expect([...container.querySelectorAll('iframe')]).toEqual([first, second]);
  expect(first.style.visibility).toBe('');
  expect(first.inert || first.hasAttribute('inert')).toBe(true);
  expect(second.style.visibility).toBe('hidden');

  act(() => { fireEvent.load(second); });
  expect([...container.querySelectorAll('iframe')]).toEqual([second]);
  expect(second.style.visibility).toBe('');
});
