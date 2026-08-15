import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Root } from '../src/Root';
import { ja } from '../src/i18n/ja';
import { encodeFrame } from '../src/lib/protocol';
import { STORAGE_KEY } from '../src/lib/storage';
import type { ServerConfig } from '../src/lib/types';
import { render } from '@testing-library/react';
import { FakeWebSocket, JPEG_BYTES, makeCamera, toArrayBuffer } from './helpers';

const BASE_CONFIG: ServerConfig = {
  maxFps: 15,
  maxFrameBytes: 512 * 1024,
  maxCameras: 8,
  maxViewers: 24,
  allowRemoteControl: true,
  analysisMode: 'size',
  authRequired: false,
  version: '1.0.0',
  authenticated: true,
};

function Harness({ config, autoJoin = false }: { config?: Partial<ServerConfig>; autoJoin?: boolean }) {
  return (
    <Root
      initialPrefs={{ autoJoin, lang: 'ja' }}
      configLoader={async () => ({ ...BASE_CONFIG, ...config })}
    />
  );
}

/** The viewer socket is created first, so instance 0 is the viewer. */
function viewerSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances.find((entry) => entry.url.includes('role=viewer'));
  if (!socket) throw new Error('viewer socket was never opened');
  return socket;
}

beforeEach(() => {
  FakeWebSocket.reset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openViewer() {
  await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
  const socket = viewerSocket();
  await act(async () => {
    socket.open();
    socket.emitJson({ type: 'welcome', peerId: 'viewer-1', role: 'viewer', config: BASE_CONFIG });
  });
  return socket;
}

describe('App bootstrap', () => {
  it('shows the empty state once connected with no cameras', async () => {
    render(<Harness />);
    await openViewer();
    expect(await screen.findByTestId('empty-state')).toBeInTheDocument();
  });

  it('shows the login gate when the server requires a passphrase', async () => {
    render(<Harness config={{ authRequired: true, authenticated: false }} />);
    expect(await screen.findByText(ja['login.title'])).toBeInTheDocument();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('reports a blocked connection and offers a retry', async () => {
    render(
      <Root
        initialPrefs={{ lang: 'ja' }}
        configLoader={async () => {
          throw new Error('403');
        }}
      />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(ja['error.outsideLan']);
    expect(screen.getByRole('button', { name: ja['error.retry'] })).toBeInTheDocument();
  });
});

describe('App roster and video', () => {
  it('adds a tab when a camera joins', async () => {
    render(<Harness />);
    const socket = await openViewer();
    await act(async () => {
      socket.emitJson({
        type: 'roster',
        cameras: [makeCamera({ id: 'cam-a', name: '玄関' })],
        viewerCount: 1,
        peerCount: 2,
      });
    });
    expect(await screen.findByRole('tab', { name: /玄関/ })).toBeInTheDocument();
    expect(screen.getByText('カメラ 1')).toBeInTheDocument();
  });

  it('renders an incoming frame in the grid', async () => {
    render(<Harness />);
    const socket = await openViewer();
    await act(async () => {
      socket.emitJson({
        type: 'roster',
        cameras: [makeCamera({ id: 'cam-a', name: 'Front' })],
        viewerCount: 1,
        peerCount: 2,
      });
      socket.emitBinary(toArrayBuffer(encodeFrame('cam-a', JPEG_BYTES)));
    });
    const image = await screen.findByRole('img', { name: 'Front' });
    expect(image.getAttribute('src')).toMatch(/^blob:/);
  });

  it('switches to a single camera view via its tab', async () => {
    render(<Harness />);
    const socket = await openViewer();
    await act(async () => {
      socket.emitJson({
        type: 'roster',
        cameras: [makeCamera({ id: 'cam-a', name: 'Front' }), makeCamera({ id: 'cam-b', name: 'Back' })],
        viewerCount: 1,
        peerCount: 3,
      });
    });
    await userEvent.click(await screen.findByRole('tab', { name: /Back/ }));
    expect(screen.queryByTestId('camera-grid')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: ja['controls.mirror'] })).toBeInTheDocument();
  });

  it('falls back to the overview when the open camera disappears', async () => {
    render(<Harness />);
    const socket = await openViewer();
    await act(async () => {
      socket.emitJson({
        type: 'roster',
        cameras: [makeCamera({ id: 'cam-a', name: 'Front' })],
        viewerCount: 1,
        peerCount: 2,
      });
    });
    await userEvent.click(await screen.findByRole('tab', { name: /Front/ }));
    await act(async () => {
      socket.emitJson({ type: 'roster', cameras: [], viewerCount: 1, peerCount: 1 });
    });
    expect(await screen.findByTestId('empty-state')).toBeInTheDocument();
  });

  it('lists detection events', async () => {
    render(<Harness />);
    const socket = await openViewer();
    await act(async () => {
      socket.emitJson({
        type: 'roster',
        cameras: [makeCamera({ id: 'cam-a', name: 'Front' })],
        viewerCount: 1,
        peerCount: 2,
      });
      socket.emitJson({
        type: 'analysis',
        cameraId: 'cam-a',
        events: [{ cameraId: 'cam-a', kind: 'motion', score: 0.55, at: 1700000000, detail: {} }],
      });
    });
    expect(await screen.findByText(ja['analysis.motion'])).toBeInTheDocument();
  });

  it('hides the detection list when the server has analysis off', async () => {
    render(<Harness config={{ analysisMode: 'off' }} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = viewerSocket();
    await act(async () => {
      socket.open();
      socket.emitJson({
        type: 'welcome',
        peerId: 'v',
        role: 'viewer',
        config: { ...BASE_CONFIG, analysisMode: 'off' },
      });
    });
    expect(await screen.findByText(ja['analysis.disabled'])).toBeInTheDocument();
  });

  it('surfaces a capacity rejection with a retry action', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = viewerSocket();
    await act(async () => {
      socket.open();
      socket.emitClose(4409, 'camera_limit');
    });
    expect(await screen.findByText(ja['error.capacity'])).toBeInTheDocument();
  });
});

describe('App settings', () => {
  it('opens the settings drawer', async () => {
    render(<Harness />);
    await openViewer();
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    expect(screen.getByRole('dialog')).toHaveTextContent(ja['settings.title']);
  });

  it('changes the theme and persists it', async () => {
    render(<Harness />);
    await openViewer();
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    await userEvent.click(screen.getByRole('button', { name: 'フォレスト' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('forest'));
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toContain('forest'));
  });

  it('switches the interface language from the drawer', async () => {
    render(<Harness />);
    await openViewer();
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    await userEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(await screen.findByText('Settings')).toBeInTheDocument();
  });

  it('caps the frame-rate slider at the server limit', async () => {
    render(<Harness config={{ maxFps: 6 }} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = viewerSocket();
    await act(async () => {
      socket.open();
      socket.emitJson({ type: 'welcome', peerId: 'v', role: 'viewer', config: { ...BASE_CONFIG, maxFps: 6 } });
    });
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    const slider = screen.getByLabelText(/フレームレート/);
    expect(slider).toHaveAttribute('max', '6');
  });

  it('closes on the scrim', async () => {
    render(<Harness />);
    await openViewer();
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    await userEvent.click(screen.getByTestId('settings-scrim'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('App local camera panel', () => {
  it('offers a manual join button when auto-join is off', async () => {
    render(<Harness autoJoin={false} />);
    await openViewer();
    expect(screen.getByRole('button', { name: new RegExp(ja['camera.join']) })).toBeInTheDocument();
  });

  it('persists the camera name', async () => {
    render(<Harness />);
    await openViewer();
    await userEvent.type(screen.getByLabelText(ja['camera.name']), '玄関');
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toContain('玄関'));
  });

  it('toggles the auto-join preference', async () => {
    render(<Harness autoJoin={false} />);
    await openViewer();
    const checkbox = screen.getByLabelText(ja['camera.autoJoin']);
    expect(checkbox).not.toBeChecked();
    await userEvent.click(checkbox);
    expect(checkbox).toBeChecked();
  });

  it('reports a camera failure in the panel', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: {
        getUserMedia: async () => {
          throw Object.assign(new Error('no'), { name: 'NotAllowedError' });
        },
        enumerateDevices: async () => [],
      },
    });
    render(<Harness autoJoin={false} />);
    await openViewer();
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.join']) }));
    expect(await screen.findByRole('alert')).toHaveTextContent(ja['camera.error.denied']);
  });
});
