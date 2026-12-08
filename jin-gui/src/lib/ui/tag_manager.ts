import { createTag, deleteTag, listTags, renameTag, setTagColor } from '../../invoke';
import { applyJinColor, JIN_PALETTE } from './color_picker';

const LEGACY_COLORS: Record<string, string> = { blue: 'sky', red: 'danger', green: 'success', yellow: 'warning' };
const displayColor = (color: string): string => LEGACY_COLORS[color.toLowerCase()] ?? color;

export async function openTagManager(onChanged?: () => void): Promise<void> {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement('dialog');
  dialog.className = 'jin-modal tag-manager';
  dialog.setAttribute('aria-label', 'Manage shared tags');

  const panel = document.createElement('section'); panel.className = 'tag-manager__panel';
  const heading = document.createElement('h2'); heading.textContent = 'Manage shared tags';
  const introduction = document.createElement('p'); introduction.className = 'tag-manager__intro';
  introduction.textContent = 'Names and colors are shared by notes and tasks.';
  const feedback = document.createElement('p'); feedback.className = 'tag-manager__feedback';
  feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
  const create = document.createElement('form'); create.className = 'tag-manager__create';
  const newName = document.createElement('input'); newName.className = 'form-input'; newName.placeholder = 'New tag name'; newName.setAttribute('aria-label', 'New tag name');
  const add = document.createElement('button'); add.type = 'submit'; add.className = 'jin-control'; add.textContent = 'Create tag';
  create.append(newName, add);
  const list = document.createElement('ul'); list.className = 'tag-manager__list';
  const footer = document.createElement('div'); footer.className = 'tag-manager__footer';
  const done = document.createElement('button'); done.type = 'button'; done.className = 'jin-control'; done.textContent = 'Done';
  done.addEventListener('click', () => dialog.close()); footer.append(done);
  panel.append(heading, introduction, create, feedback, list, footer); dialog.append(panel);

  const announceError = (error: unknown): void => {
    feedback.textContent = error instanceof Error ? error.message : 'Jin could not update this tag.';
    feedback.dataset.state = 'error';
  };
  create.addEventListener('submit', async event => {
    event.preventDefault();
    const label = newName.value.trim();
    if (!label) { feedback.textContent = 'Enter a tag name.'; feedback.dataset.state = 'error'; newName.focus(); return; }
    try {
      add.disabled = true;
      await createTag(label);
      newName.value = ''; onChanged?.(); await render(); newName.focus();
    } catch (error) { announceError(error); }
    finally { add.disabled = false; }
  });
  const render = async (): Promise<void> => {
    feedback.textContent = 'Loading tags…'; feedback.dataset.state = 'loading';
    list.replaceChildren();
    try {
      const tags = await listTags();
      feedback.textContent = ''; feedback.removeAttribute('data-state');
      if (!tags.length) {
        const empty = document.createElement('li'); empty.className = 'tag-manager__empty';
        empty.textContent = 'Tags appear here after you add one to a note or task.';
        list.append(empty); return;
      }

      for (const tag of tags) {
        const row = document.createElement('li'); row.className = 'tag-manager__row';
        const identity = document.createElement('div'); identity.className = 'tag-manager__identity';
        const slug = document.createElement('span'); slug.className = 'tag-manager__slug';
        slug.textContent = `#${tag.slug}`; slug.title = 'Used as the tag identity in existing notes and tasks';
        const name = document.createElement('input'); name.className = 'form-input tag-manager__name';
        name.value = tag.name; name.setAttribute('aria-label', `Display name for #${tag.slug}`);
        identity.append(slug, name);

        const controls = document.createElement('div'); controls.className = 'tag-manager__controls';
        const colorLabel = document.createElement('label'); colorLabel.className = 'tag-manager__color-label';
        colorLabel.setAttribute('aria-label', `Color for #${tag.slug}`);
        const swatch = document.createElement('span'); swatch.className = 'tag-manager__swatch';
        const currentColor = displayColor(tag.color);
        applyJinColor(swatch, currentColor);
        const color = document.createElement('select'); color.className = 'form-select tag-manager__color';
        color.setAttribute('aria-label', `Color for #${tag.slug}`);
        for (const value of [...new Set([currentColor, ...JIN_PALETTE])]) {
          const option = new Option(value.startsWith('#') ? value : value[0].toUpperCase() + value.slice(1), value, false, value === currentColor);
          color.add(option);
        }
        colorLabel.append(swatch, color);

        const save = document.createElement('button'); save.type = 'button'; save.className = 'jin-control'; save.textContent = 'Save name';
        save.addEventListener('click', async () => {
          const nextName = name.value.trim();
          if (!nextName) { feedback.textContent = 'Enter a display name.'; feedback.dataset.state = 'error'; name.focus(); return; }
          try {
            save.disabled = true;
            await renameTag(tag.slug, nextName);
            feedback.textContent = `Name updated for #${tag.slug}.`; feedback.removeAttribute('data-state');
            onChanged?.(); name.focus();
          } catch (error) { announceError(error); name.focus(); }
          finally { save.disabled = false; }
        });
        color.addEventListener('change', async () => {
          try {
            color.disabled = true;
            const updated = await setTagColor(tag.slug, color.value);
            applyJinColor(swatch, updated.color);
            feedback.textContent = `Color updated for #${tag.slug}.`; feedback.removeAttribute('data-state');
            onChanged?.();
          } catch (error) { announceError(error); color.value = currentColor; }
          finally { color.disabled = false; }
        });

        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'jin-control tag-manager__delete'; remove.textContent = 'Delete';
        remove.setAttribute('aria-label', `Delete tag #${tag.slug}`);
        remove.addEventListener('click', () => {
          const confirmation = document.createElement('div'); confirmation.className = 'tag-manager__confirm';
          confirmation.setAttribute('role', 'group'); confirmation.setAttribute('aria-label', `Confirm deleting #${tag.slug}`);
          const message = document.createElement('span'); message.textContent = `Remove #${tag.slug} from notes and tasks?`;
          const confirm = document.createElement('button'); confirm.type = 'button'; confirm.className = 'btn-danger'; confirm.textContent = 'Delete tag';
          const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'jin-control'; cancel.textContent = 'Cancel';
          cancel.addEventListener('click', () => { confirmation.remove(); remove.focus(); });
          confirm.addEventListener('click', async () => {
            try {
              confirm.disabled = true; cancel.disabled = true;
              await deleteTag(tag.slug); onChanged?.(); await render();
              list.querySelector<HTMLElement>('input')?.focus();
            } catch (error) { announceError(error); confirm.disabled = false; cancel.disabled = false; }
          });
          confirmation.append(message, confirm, cancel); row.append(confirmation); confirm.focus();
        });

        controls.append(colorLabel, save, remove);
        row.append(identity, controls); list.append(row);
      }
    } catch (error) { announceError(error); }
  };

  dialog.addEventListener('close', () => { dialog.remove(); opener?.focus(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.body.append(dialog); dialog.showModal(); await render();
}
