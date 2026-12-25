"use client";

import { useRef, useState } from 'react';
import { X } from '@/components/icons';
import { TOUCH_HIT_AREA } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { isComposingKey } from '@/lib/composing-key';

interface TagInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** Why an entry can't be added, or null. */
  validate?: (entry: string) => string | null;
  /** Tidies an entry (lower case, no spaces) before it is checked. */
  normalize?: (entry: string) => string;
  /** Told about a refused entry, and null again once the field is fine. */
  onError?: (message: string | null) => void;
  /** The remove button's name for one entry ("Remove example.org"). */
  removeLabel: (entry: string) => string;
  id?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** At most this many entries; what is typed past it is not added. */
  max?: number;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-required'?: boolean;
  className?: string;
}

/**
 * A list of short entries (addresses, domains, words) in one field: each
 * entry is a tag with a remove button, typed text becomes a tag on Enter, a
 * comma, a semicolon or when the field loses focus, and a pasted list is
 * split, with the refused entries left in the field. Backspace in the empty field takes the last tag off.
 */
export function TagInput({
  value, onChange, placeholder, validate, normalize, onError, removeLabel, id, invalid, disabled, max, className,
  'aria-label': ariaLabel, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy, 'aria-required': required,
}: TagInputProps) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (raw: string): boolean => {
    const parts = raw.split(/[,;\n]+/).map((p) => (normalize ? normalize(p.trim()) : p.trim())).filter(Boolean);
    if (parts.length === 0) {
      onError?.(null);
      return true;
    }
    const next = [...value];
    for (const part of parts) {
      const problem = validate?.(part);
      if (problem) {
        onError?.(problem);
        return false;
      }
      if (max !== undefined && next.length >= max) break;
      if (!next.includes(part)) next.push(part);
    }
    onError?.(null);
    if (next.length !== value.length) onChange(next);
    return true;
  };

  /** Adds the entries of a pasted list that can be added and leaves the refused ones in the field. */
  const addPasted = (raw: string) => {
    const next = [...value];
    const refused: string[] = [];
    let firstProblem: string | null = null;
    for (const part of raw.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean)) {
      const entry = normalize ? normalize(part) : part;
      if (!entry) continue;
      const problem = validate?.(entry);
      if (problem) {
        firstProblem ??= problem;
        refused.push(part);
      } else if ((max === undefined || next.length < max) && !next.includes(entry)) {
        next.push(entry);
      }
    }
    if (next.length !== value.length) onChange(next);
    onError?.(firstProblem);
    setDraft(refused.join(', '));
  };

  const remove = (entry: string) => {
    onChange(value.filter((v) => v !== entry));
    inputRef.current?.focus();
  };

  return (
    <div
      onClick={() => { if (!disabled) inputRef.current?.focus(); }}
      className={cn(
        'flex w-full min-h-10 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 transition-colors duration-200 pointer-coarse:min-h-11 large-targets:min-h-11',
        'hover:border-muted-foreground focus-within:border-ring',
        invalid ? 'border-destructive' : 'border-input',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      {value.map((entry) => (
        <span key={entry} className="inline-flex max-w-full items-center gap-1 rounded bg-muted ps-2 pe-1 py-0.5 text-sm text-foreground">
          <span className="truncate" dir="auto">{entry}</span>
          {!disabled && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); remove(entry); }}
              aria-label={removeLabel(entry)}
              className={cn('rounded p-0.5 text-muted-foreground hover:text-foreground', TOUCH_HIT_AREA)}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
      <input
        ref={inputRef}
        id={id}
        type="text"
        dir="auto"
        autoComplete="off"
        disabled={disabled}
        value={draft}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        placeholder={value.length === 0 ? placeholder : undefined}
        onChange={(e) => {
          const text = e.target.value;
          if (/[,;]/.test(text)) {
            if (add(text)) setDraft('');
            else setDraft(text.replace(/[,;]+$/, ''));
          } else {
            setDraft(text);
            if (invalid) onError?.(null);
          }
        }}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (!/[,;\n]/.test(text)) return;
          e.preventDefault();
          addPasted(draft + text);
        }}
        onKeyDown={(e) => {
          if (isComposingKey(e)) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            if (add(draft)) setDraft('');
          } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => { if (draft.trim() && add(draft)) setDraft(''); }}
        className="min-w-32 flex-1 border-0 bg-transparent p-0 text-sm text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:min-h-8 large-targets:min-h-8"
      />
    </div>
  );
}
