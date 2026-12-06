import { enabledFusionSetups, SETUPS } from './setups.js';

export function createSetupControls(container) {
  const document = container.ownerDocument;
  const inputs = new Map(Object.entries(SETUPS).map(([id, setup]) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    const text = document.createElement('span');
    input.type = 'checkbox';
    input.value = id;
    input.checked = true;
    text.textContent = setup.name;
    label.append(input, text);
    container.append(label);
    return [id, input];
  }));
  return {
    load(ids) {
      const enabled = enabledFusionSetups(ids);
      for (const [id, input] of inputs) input.checked = enabled.has(id);
    },
    read() { return [...inputs].filter(([, input]) => input.checked).map(([id]) => id); }
  };
}
