/**
 * Losing a peer, and getting back from it.
 *
 * A WebRTC connection cannot survive a page reload: the DTLS key and the ICE
 * credentials are minted per connection and nothing can be resumed. What the
 * app can do is refuse to lose them by accident, explain what happened, and
 * make the way back one step rather than a fresh start.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Root } from '../src/Root';
import { useCameraSession } from '../src/hooks/useCameraSession';
import { encodePairing } from '../src/lib/pairing';
import { PeerLink, type PeerLinkOptions } from '../src/lib/peer';
import { ja } from '../src/i18n/ja';
import { FakeRTCPeerConnection, fakeConnectionFactory, fakeStream, makeSdp } from './helpers';

function linkFactory() {
  return (options: PeerLinkOptions) =>
    new PeerLink({ ...options, createConnection: fakeConnectionFactory(), gatherTimeoutMs: 20 });
}

async function invite(session = 'mon1') {
  return encodePairing({ v: 1, k: 'invite', s: session, n: 'PC', d: makeSdp() });
}

// --------------------------------------------------------------------------- //
// The camera side
// --------------------------------------------------------------------------- //
describe('camera when the monitor disappears', () => {
  function setup() {
    FakeRTCPeerConnection.reset();
    const getUserMedia = vi.fn(async () => fakeStream());
    const view = renderHook(() =>
      useCameraSession({
        deviceName: 'Cam',
        cameraDeps: { getUserMedia, enumerateDevices: async () => [] },
        createLink: linkFactory(),
      }),
    );
    return { view, getUserMedia };
  }

  it('starts out connected, not disconnected', async () => {
    const { view } = setup();
    expect(view.result.current.disconnected).toBe(false);
    await act(async () => {
      await view.result.current.acceptInvite(await invite());
    });
    expect(view.result.current.disconnected).toBe(false);
    expect(view.result.current.reply).toBeTruthy();
  });

  it('notices when the only monitor goes away', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await invite());
    });
    await act(async () => {
      FakeRTCPeerConnection.last.setConnectionState('closed');
    });
    await waitFor(() => expect(view.result.current.disconnected).toBe(true));
    expect(view.result.current.viewers).toHaveLength(0);
  });

  it('clears the stale reply so a fresh code can be scanned', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await invite());
    });
    await act(async () => {
      FakeRTCPeerConnection.last.setConnectionState('failed');
    });
    await waitFor(() => expect(view.result.current.reply).toBeNull());
    expect(view.result.current.replyId).toBe('');
  });

  it('stays connected while another monitor is still watching', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await invite('mon1'));
    });
    const first = FakeRTCPeerConnection.last;
    await act(async () => {
      await view.result.current.acceptInvite(await invite('mon2'));
    });
    expect(view.result.current.viewers).toHaveLength(2);

    await act(async () => {
      first.setConnectionState('closed');
    });
    await waitFor(() => expect(view.result.current.viewers).toHaveLength(1));
    expect(view.result.current.disconnected).toBe(false);
  });

  it('recovers when a new invite arrives', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await invite('mon1'));
    });
    await act(async () => {
      FakeRTCPeerConnection.last.setConnectionState('closed');
    });
    await waitFor(() => expect(view.result.current.disconnected).toBe(true));

    await act(async () => {
      await view.result.current.acceptInvite(await invite('mon2'));
    });
    expect(view.result.current.disconnected).toBe(false);
    expect(view.result.current.reply).toBeTruthy();
    expect(view.result.current.viewers).toHaveLength(1);
  });

  it('clears the flag when the user stops the camera', async () => {
    const { view } = setup();
    await act(async () => {
      await view.result.current.acceptInvite(await invite());
    });
    await act(async () => {
      FakeRTCPeerConnection.last.setConnectionState('closed');
    });
    await waitFor(() => expect(view.result.current.disconnected).toBe(true));
    act(() => view.result.current.stop());
    expect(view.result.current.disconnected).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// The whole app
// --------------------------------------------------------------------------- //
describe('reload handling', () => {
  beforeEach(() => {
    FakeRTCPeerConnection.reset();
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        constructor(config: RTCConfiguration) {
          return new FakeRTCPeerConnection(config) as unknown as RTCPeerConnection;
        }
      },
    );
    vi.stubGlobal('navigator', {
      ...navigator,
      languages: ['ja'],
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream()),
        enumerateDevices: vi.fn(async () => []),
      },
      clipboard: { writeText: vi.fn(async () => undefined) },
    });
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('says nothing on a first, clean load', () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    expect(screen.queryByTestId('reload-notice')).not.toBeInTheDocument();
  });

  it('explains the loss when the previous session had connections', () => {
    sessionStorage.setItem('browsecam.hadConnections', '1');
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    expect(screen.getByTestId('reload-notice')).toHaveTextContent(ja['cameras.lostOnReload']);
  });

  it('offers one-tap re-pairing from the notice', async () => {
    sessionStorage.setItem('browsecam.hadConnections', '1');
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getByRole('button', { name: ja['cameras.reconnect'] }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(ja['pairing.title']);
    expect(screen.queryByTestId('reload-notice')).not.toBeInTheDocument();
  });

  it('clears the marker so the notice appears only once', () => {
    sessionStorage.setItem('browsecam.hadConnections', '1');
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    expect(sessionStorage.getItem('browsecam.hadConnections')).toBeNull();
  });

  it('survives storage being unavailable', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      expect(() =>
        render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />),
      ).not.toThrow();
    } finally {
      if (original) Object.defineProperty(window, 'sessionStorage', original);
    }
  });

  it('does not warn before leaving when nothing is connected', () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('warns before leaving once a camera is live', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await pairOneCamera();

    // The link only counts once it actually reaches "live".
    await act(async () => {
      FakeRTCPeerConnection.instances[0].setConnectionState('connected');
    });
    await waitFor(() => expect(sessionStorage.getItem('browsecam.hadConnections')).toBe('1'));

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('stops warning once the last camera is removed', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await pairOneCamera();
    await act(async () => {
      FakeRTCPeerConnection.instances[0].setConnectionState('connected');
    });
    await waitFor(() => expect(sessionStorage.getItem('browsecam.hadConnections')).toBe('1'));

    await userEvent.click(await screen.findByRole('tab', { name: /Cam/ }));
    await userEvent.click(screen.getByRole('button', { name: ja['cameras.remove'] }));

    await waitFor(() => expect(sessionStorage.getItem('browsecam.hadConnections')).toBeNull());
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

/** Drive the monitor UI through a full pairing with a synthetic reply. */
async function pairOneCamera() {
  await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
  const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
  await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());
  await userEvent.click(screen.getByRole('button', { name: ja['pairing.copyLink'] }));

  const url = writeText.mock.calls.at(-1)![0] as string;
  const { extractPayload, decodePairing } = await import('../src/lib/pairing');
  const inviteEnvelope = await decodePairing(extractPayload(url)!.blob, 'invite');

  const reply = await encodePairing(
    { v: 1, k: 'reply', s: inviteEnvelope.s, n: 'Cam', d: makeSdp() },
    { base: inviteEnvelope.wire },
  );
  const box = screen.getByLabelText(ja['pairing.manualPlaceholder']);
  await userEvent.click(box);
  await userEvent.paste(reply);
  await userEvent.click(screen.getByRole('button', { name: ja['pairing.manualSubmit'] }));
  await screen.findByRole('tab', { name: /Cam/ });
}
