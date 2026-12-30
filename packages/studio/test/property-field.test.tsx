import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PropertyField } from '../src/panels/PropertyField.js';

it('keeps a local style edit when the selected element’s computed value arrives before blur', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const commit = vi.fn();
  const render = (value: string, context = 'selected layer') => act(async () => {
    root.render(<PropertyField label="Text color" value={value} context={context} disabled={false} commit={commit} />);
  });
  try {
    await render('');
    const input = container.querySelector('input')!;
    const edit = (value: string) => act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await edit('purple');
    await render('blue');
    expect(input.value).toBe('purple');
    await act(async () => input.blur());
    expect(commit).toHaveBeenCalledExactlyOnceWith('purple');

    await edit('red');
    await render('green', 'different layer');
    expect(input.value).toBe('green');
    await act(async () => input.blur());
    expect(commit).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
