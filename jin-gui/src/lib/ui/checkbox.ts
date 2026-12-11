/** Native checkbox primitive for Jin form choices. */
export interface JinCheckbox {
  element: HTMLLabelElement;
  input: HTMLInputElement;
  mark: HTMLSpanElement;
  text: HTMLSpanElement;
}

/**
 * The native input owns semantics and interaction. The mark is visual only,
 * preserving keyboard, disabled, and indeterminate behavior in every use.
 */
export function createJinCheckbox(label: string, className = ''): JinCheckbox {
  const element = document.createElement('label');
  element.className = ['jin-checkbox', className].filter(Boolean).join(' ');
  const input = document.createElement('input');
  input.type = 'checkbox';
  const mark = document.createElement('span');
  mark.className = 'jin-checkbox__mark';
  mark.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  element.append(input, mark, text);
  return { element, input, mark, text };
}
