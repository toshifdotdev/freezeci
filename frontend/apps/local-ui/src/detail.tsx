import { useEffect, useRef } from 'react';

export function Detail({ limit, done }: { limit: number; done: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="detail-title"
      onClose={(event) => {
        if (!event.currentTarget.open) done();
      }}
    >
      <span className="index">Loaded on demand</span>
      <h2 id="detail-title">Compatibility details</h2>
      <p>
        The version response is limited to {limit} bytes. No service connection is required for this
        check.
      </p>
      <button className="action" type="button" onClick={() => ref.current?.close()}>
        Close details
      </button>
    </dialog>
  );
}
