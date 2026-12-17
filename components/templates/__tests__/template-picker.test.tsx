import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { TemplatePicker } from '../template-picker';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { resolvePolicy } from '@/lib/admin/policy-scopes';
import { usePolicyStore } from '@/stores/policy-store';
import { useTemplateStore } from '@/stores/template-store';
import { useAccountTemplatesStore } from '@/stores/account-templates-store';
import { accessibleTemplate } from '@/lib/templates/built-in-templates';
import type { EmailTemplate } from '@/lib/template-types';
import en from '@/locales/en/common.json';

// The template picker. The global next-intl mock returns keys.


describe('examples', () => {
  // The accessible example template (MA-06) comes with the app. The global
  // next-intl mock returns keys.

  beforeEach(() => {
    const subject = { email: 'alice@example.org', groups: [] };
    usePolicyStore.setState({ rawPolicy: DEFAULT_POLICY, policy: resolvePolicy(DEFAULT_POLICY, subject).policy, subject });
    useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
    useAccountTemplatesStore.setState({ personal: {}, teams: {}, active: null });
  });

  describe('built-in example templates', () => {
    it('offers the accessible message under Examples, also with no templates of the user', () => {
      const onSelect = vi.fn();
      render(<TemplatePicker isOpen onClose={() => {}} onSelect={onSelect} />);
      const examples = screen.getByRole('region', { name: 'section_examples' });
      fireEvent.click(within(examples).getByText('builtin.accessible.name'));

      expect(onSelect).toHaveBeenCalledTimes(1);
      const [template, values] = onSelect.mock.calls[0];
      expect(values).toEqual({});
      expect(template.isHTML).toBe(true);
      expect(template.body).toContain('<h1>');
      // Picking an example does not list it under recently used.
      expect(useTemplateStore.getState().recentTemplateIds).toEqual([]);
    });

    it('finds it by search', () => {
      render(<TemplatePicker isOpen onClose={() => {}} onSelect={() => {}} />);
      fireEvent.change(screen.getByPlaceholderText('search_placeholder'), { target: { value: 'accessible' } });
      expect(screen.getByText('builtin.accessible.name')).toBeInTheDocument();
      expect(screen.queryByText('no_results')).toBeNull();
    });
  });

  describe('accessibleTemplate', () => {
    const text = (key: string) => key.split('.').reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      en.templates.builtin,
    ) as string;

    it('uses real headings and a list, and no colours or images', () => {
      const template = accessibleTemplate(text);
      const doc = new DOMParser().parseFromString(template.body, 'text/html');
      expect(template.name).toBe('Accessible message');
      expect(doc.querySelector('h1')?.textContent).toBe('What this message is about');
      expect(doc.querySelectorAll('h2')).toHaveLength(2);
      expect(doc.querySelectorAll('ul > li')).toHaveLength(3);
      expect(doc.querySelector('img, [style], font')).toBeNull();
    });

    it('escapes the translated text', () => {
      const template = accessibleTemplate((key) => (key.endsWith('heading') ? '<b>x</b>' : 'y'));
      expect(template.body).toContain('&lt;b&gt;x&lt;/b&gt;');
    });
  });
});

describe('headings', () => {
  // compose-18: a template saved from the composer showed its name twice
  // ("Meeting follow-up / Meeting follow-up") under the heading "Other", with
  // no other heading for it to stand apart from. The next-intl mock returns keys.

  const own = (id: string, name: string, extra: Partial<EmailTemplate> = {}): EmailTemplate => ({
    id, name, subject: name, body: `${name} body`, category: '', isFavorite: false,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra,
  });

  beforeEach(() => {
    const subject = { email: 'alice@example.org', groups: [] };
    usePolicyStore.setState({ rawPolicy: DEFAULT_POLICY, policy: resolvePolicy(DEFAULT_POLICY, subject).policy, subject });
    useTemplateStore.setState({ templates: [own('t1', 'Meeting follow-up')], recentTemplateIds: [], deletedTemplateIds: {} });
    useAccountTemplatesStore.setState({ personal: {}, teams: {}, active: null });
  });

  describe('the template picker', () => {
    it('shows a name once, and no "Other" heading without categories', () => {
      render(<TemplatePicker isOpen onClose={() => {}} onSelect={() => {}} />);

      expect(screen.getAllByText('Meeting follow-up')).toHaveLength(1);
      expect(screen.queryByText('section_uncategorized')).not.toBeInTheDocument();
    });

    it('keeps the subject when it says more than the name', () => {
      useTemplateStore.setState({ templates: [own('t1', 'Follow-up', { subject: 'Thanks for meeting today' })] });
      render(<TemplatePicker isOpen onClose={() => {}} onSelect={() => {}} />);

      expect(screen.getByText('Thanks for meeting today')).toBeInTheDocument();
    });

    it('keeps "Other" apart from the categories', () => {
      useTemplateStore.setState({ templates: [own('t1', 'Follow-up'), own('t2', 'Invoice', { category: 'Billing' })] });
      render(<TemplatePicker isOpen onClose={() => {}} onSelect={() => {}} />);

      expect(screen.getByText('Billing', { selector: 'h3' })).toBeInTheDocument();
      expect(screen.getByText('section_uncategorized')).toBeInTheDocument();
    });
  });
});
