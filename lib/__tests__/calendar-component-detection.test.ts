import { describe, it, expect } from 'vitest';
import { isTaskLikeObject } from '@/lib/calendar-component-detection';

describe('isTaskLikeObject', () => {
  it('treats an explicit @type Task as a task', () => {
    expect(isTaskLikeObject({ '@type': 'Task' })).toBe(true);
    expect(isTaskLikeObject({ '@type': 'task' })).toBe(true);
  });

  it('treats an @type Event as not a task even with a stray field', () => {
    expect(isTaskLikeObject({ '@type': 'Event' })).toBe(false);
    expect(isTaskLikeObject({ '@type': 'Event', due: '2026-01-01T00:00:00' })).toBe(false);
  });

  it('detects a CalDAV task lacking @type by its task-only fields', () => {
    expect(isTaskLikeObject({ due: '2026-01-01T00:00:00' })).toBe(true);
    expect(isTaskLikeObject({ progress: 'needs-action' })).toBe(true);
    expect(isTaskLikeObject({ percentComplete: 0 })).toBe(true);
  });

  it('treats a plain object with no task markers as an event', () => {
    expect(isTaskLikeObject({})).toBe(false);
    expect(isTaskLikeObject({ '@type': 'Event', title: 'Standup' })).toBe(false);
  });
});
