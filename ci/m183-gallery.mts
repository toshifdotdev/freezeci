// Copied only to the disposable gallery entry. No project or protocol imports.
'use client';

import { createElement as h, useState } from 'react';
import { Button } from '@heroui/react/button';

export default function Gallery() {
  const [count, setCount] = useState(0);
  const [theme, setTheme] = useState('System');
  return h(
    'main',
    { className: 'compat paired', 'data-palette': theme, 'data-fixture': 'm183-synthetic-only' },
    h('h1', null, 'Synthetic control gallery'),
    h(
      'fieldset',
      null,
      h('legend', null, 'Appearance'),
      ...['System', 'Carbon', 'Frost'].map((name) =>
        h(
          'label',
          { key: name },
          h('input', {
            type: 'radio',
            name: 'theme',
            checked: theme === name,
            onChange: () => setTheme(name),
          }),
          h('span', null, name),
        ),
      ),
    ),
    h(Button, { className: 'action', onPress: () => setCount((n) => n + 1) }, 'Count press'),
    h(Button, { className: 'quiet-action', isDisabled: true }, 'Disabled'),
    h('p', { role: 'status' }, 'Presses ' + count),
  );
}
