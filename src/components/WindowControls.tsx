import React, { useEffect, useState } from 'react';
import { isDesktop } from '../api';

/**
 * Windows caption buttons for the frameless desktop window. The app's own top
 * navigation bars double as the title bar (they carry `data-tauri-drag-region`)
 * and these controls sit in the top-right corner above the view headers.
 * Renders nothing in the browser build.
 */
export const WindowControls: React.FC = () => {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isDesktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        const sync = () => {
          void win
            .isMaximized()
            .then((value) => {
              if (!disposed) setMaximized(value);
            })
            .catch(() => {});
        };
        sync();
        const stop = await win.onResized(sync);
        if (disposed) stop();
        else unlisten = stop;
      } catch {
        // Window APIs are unavailable outside the desktop shell.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!isDesktop) return null;

  const control = async (action: 'minimize' | 'maximize' | 'close') => {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      if (action === 'minimize') await win.minimize();
      else if (action === 'maximize') await win.toggleMaximize();
      else await win.close();
    } catch {
      // Ignore focus/race errors from rapid clicks.
    }
  };

  return (
    <div className="quire-titlebar-controls" role="group" aria-label="Window controls">
      <button
        type="button"
        tabIndex={-1}
        title="Minimize"
        aria-label="Minimize"
        className="quire-titlebar-btn"
        onClick={() => void control('minimize')}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        tabIndex={-1}
        title={maximized ? 'Restore down' : 'Maximize'}
        aria-label={maximized ? 'Restore down' : 'Maximize'}
        className="quire-titlebar-btn"
        onClick={() => void control('maximize')}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M2.5 2.5V1.6a1 1 0 0 1 1-1h4.9a1 1 0 0 1 1 1v4.9a1 1 0 0 1-1 1h-.9"
              stroke="currentColor"
              strokeWidth="1"
              fill="none"
            />
            <rect
              x="0.5"
              y="2.5"
              width="7"
              height="7"
              rx="0.6"
              stroke="currentColor"
              strokeWidth="1"
              fill="none"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              rx="0.6"
              stroke="currentColor"
              strokeWidth="1"
              fill="none"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        tabIndex={-1}
        title="Close"
        aria-label="Close"
        className="quire-titlebar-btn quire-titlebar-close"
        onClick={() => void control('close')}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1.1" fill="none" />
        </svg>
      </button>
    </div>
  );
};
