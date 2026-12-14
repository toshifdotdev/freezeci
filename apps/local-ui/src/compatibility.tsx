'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Detail as DetailComponent } from './detail';
import { Button } from '@heroui/react/button';
import { Group, Panel, Separator } from 'react-resizable-panels';

const themes = ['System', 'Carbon', 'Frost'] as const;
type Palette = (typeof themes)[number];
type Detail = typeof DetailComponent;

function Crystal() {
  return (
    <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32" fill="none">
      <g stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path d="M16 2 28 9v14l-12 7L4 23V9z" />
        <path d="m4 9 12 7 12-7M16 16v14M16 2v8m-4-2 4 3 4-3M9 21l7-5 7 5" />
      </g>
    </svg>
  );
}

function PanelCheck({ narrow }: { narrow: boolean }) {
  return (
    <div className="panes">
      <Group orientation={narrow ? 'vertical' : 'horizontal'} disableCursor>
        <Panel id="first" defaultSize="54%" minSize="32%">
          <section className="pane">
            <span className="index">01 / Layout</span>
            <h2>Resize the panels</h2>
            <p>
              Drag the divider or focus it and use the {narrow ? 'up and down' : 'left and right'}{' '}
              arrow keys.
            </p>
          </section>
        </Panel>
        <Separator aria-label="Resize panels" className="divider">
          <span aria-hidden="true" />
        </Separator>
        <Panel id="second" minSize="32%">
          <section className="pane">
            <span className="index">02 / Position</span>
            <h2>Check the edges</h2>
            <p>The marker should stay inside this panel as the layout changes.</p>
            <span className="marker" aria-hidden="true" />
          </section>
        </Panel>
      </Group>
    </div>
  );
}

export function Compatibility({ versionLimit }: { versionLimit: number }) {
  const [palette, select] = useState<Palette>('System');
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const [DetailView, setDetail] = useState<Detail | null>(null);
  const [state, setState] = useState<'ready' | 'loading' | 'error'>('ready');
  const trigger = useRef<HTMLButtonElement>(null);
  // Restore only a divider that was active when the axis changed. Panel
  // registration can finish after commit. Never take focus from another control.
  const returnToDivider = useRef(false);
  useLayoutEffect(() => {
    if (!returnToDivider.current) return;
    returnToDivider.current = false;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body && document.hasFocus())
        document.querySelector<HTMLElement>('[role="separator"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [narrow]);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 44rem)');
    const update = () => {
      returnToDivider.current = document.activeElement?.getAttribute('role') === 'separator';
      setNarrow(query.matches);
    };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  async function showDetail() {
    if (state === 'loading') return;
    setState('loading');
    try {
      const { Detail } = await import('./detail');
      setDetail(() => Detail);
      setState('ready');
    } catch {
      setState('error');
    }
  }

  return (
    <div className="compat" data-palette={palette}>
      <a className="skip" href="#main">
        Skip to main
      </a>
      <div className="frame">
        <header className="topline">
          <div className="brand">
            <Crystal />
            FreezeCI
          </div>
          <fieldset>
            <legend className="sr-only">Appearance</legend>
            {themes.map((name) => (
              <label key={name}>
                <input
                  className="sr-only"
                  type="radio"
                  name="appearance"
                  checked={palette === name}
                  onChange={() => select(name)}
                />
                <span>{name}</span>
              </label>
            ))}
          </fieldset>
        </header>
        <main id="main" tabIndex={-1}>
          <div className="intro">
            <span className="index">Static export / Local only</span>
            <h1>Local interface check</h1>
            <p>
              Try the color themes, panel controls and keyboard focus. This page has no access to
              projects or evidence.
            </p>
          </div>
          {narrow === null ? (
            <p role="status">Preparing layout…</p>
          ) : (
            <PanelCheck narrow={narrow} />
          )}
          <footer className="actions">
            <div>
              <h2>Check keyboard focus</h2>
              <p>Open the details, then press Escape to return here.</p>
            </div>
            <Button
              ref={trigger}
              className="action"
              aria-disabled={state === 'loading'}
              aria-haspopup="dialog"
              onPress={() => {
                void showDetail();
              }}
            >
              {state === 'loading' ? 'Opening…' : 'Open details'}
            </Button>
          </footer>
          {state === 'error' && (
            <p role="alert">Details could not load. Check the local files and reload.</p>
          )}
          {DetailView && (
            <DetailView
              limit={versionLimit}
              done={() => {
                setDetail(null);
                trigger.current?.focus();
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
