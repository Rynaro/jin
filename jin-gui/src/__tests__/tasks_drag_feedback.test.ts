// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildTaskItem, createTaskDragPreview } from '../lib/tasks/item';
import { renderListViewWithSections } from '../lib/tasks/render';
import type { TaskDto } from '../types/dto';

const markup = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const documentTemplate = new DOMParser().parseFromString(markup, 'text/html');
const taskItem = documentTemplate.querySelector<HTMLTemplateElement>('#tmpl-task-item')!;
const templates = { taskItem, backlinkRow: document.createElement('template') };
const task: TaskDto = {
  id: 'a', title: 'A long title with a date', status: 'todo', priority: 'none',
  due: '2026-12-23', list: 'inbox', completed_at: null, deleted_at: null,
  created: '2026-06-01T00:00:00Z', updated: '2026-06-01T00:00:00Z',
  backlinks: [], body: '',
};

function dragEvent(type: string, y: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientY: { value: y },
    dataTransfer: { value: {
      types: ['application/x-jin-section-id'], setData: vi.fn(),
      getData: () => 'b', effectAllowed: '', dropEffect: '',
    } },
  });
  return event;
}

describe('task drag feedback', () => {
  it('keeps the preview noninteractive and removes source state', () => {
    const row = buildTaskItem(taskItem, task, 'row', () => {}, { onDrop: vi.fn() });
    row.classList.add('task-item--dragging', 'task-item--drop-below');
    const preview = createTaskDragPreview(row);
    expect(preview.getAttribute('aria-hidden')).toBe('true');
    expect(preview.hasAttribute('inert')).toBe(true);
    expect(preview.querySelector('button, input, a')).toBeNull();
    expect(preview.querySelector('.task-item--dragging, .task-item--drop-below')).toBeNull();
  });

  it('shows the section insertion side and clears it on leave and drop', () => {
    const root = document.createElement('div');
    const reorder = vi.fn();
    renderListViewWithSections(root, templates, [], [
      { id: 'a', list_id: 'inbox', name: 'First', position: 'b', task_count: 0 },
      { id: 'b', list_id: 'inbox', name: 'Second', position: 'd', task_count: 0 },
    ], 'manual', () => {}, undefined, { onReorderSection: reorder });
    const section = root.querySelector<HTMLElement>('[data-section-id="a"]')!;
    const header = section.querySelector<HTMLElement>('.tasks-section-group__header')!;
    vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({ top: 10, height: 100 } as DOMRect);
    header.dispatchEvent(dragEvent('dragover', 20));
    expect(section.classList.contains('tasks-section-group--drop-above')).toBe(true);
    header.dispatchEvent(dragEvent('dragover', 90));
    expect(section.classList.contains('tasks-section-group--drop-above')).toBe(false);
    expect(section.classList.contains('tasks-section-group--drop-below')).toBe(true);
    header.dispatchEvent(dragEvent('dragleave', 90));
    expect(section.classList.contains('tasks-section-group--drop-below')).toBe(false);
    header.dispatchEvent(dragEvent('dragover', 20));
    header.dispatchEvent(dragEvent('drop', 20));
    expect(section.classList.contains('tasks-section-group--drop-above')).toBe(false);
    expect(reorder).toHaveBeenCalledWith('b', expect.any(String));
  });
});
