import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Root } from '../src/Root';
import { ja } from '../src/i18n/ja';
import { decodePairing, encodePairing } from '../src/lib/pairing';
import { extractPayload } from '../src/lib/pairing';
import { STORAGE_KEY } from '../src/lib/storage';
import { FakeRTCPeerConnection, fakeStream, makeSdp } from './helpers';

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
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// --------------------------------------------------------------------------- //
// First run
// --------------------------------------------------------------------------- //
describe('first run', () => {
  it('asks what the device should be', () => {
    render(<Root initialPrefs={{ lang: 'ja' }} />);
    expect(screen.getByText(ja['role.title'])).toBeInTheDocument();
  });

  it('remembers the choice so the question is asked once', async () => {
    render(<Root initialPrefs={{ lang: 'ja' }} />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['role.monitor']) }));
    expect(screen.queryByText(ja['role.title'])).not.toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toContain('"seenIntro":true'));
  });

  it('goes straight to the monitor once the intro is seen', () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} />);
    expect(screen.getByTestId('empty-state')).toBeInTheDocument();
  });

  it('refuses to run without WebRTC', () => {
    vi.stubGlobal('RTCPeerConnection', undefined);
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(ja['error.noWebrtc']);
  });

  it('warns when the page is not served over HTTPS', () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    try {
      render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} />);
      expect(screen.getByRole('alert')).toHaveTextContent(ja['error.insecure']);
    } finally {
      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    }
  });
});

// --------------------------------------------------------------------------- //
// Monitor mode
// --------------------------------------------------------------------------- //
describe('monitor mode', () => {
  function renderMonitor() {
    return render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
  }

  it('starts empty and explains what to do', () => {
    renderMonitor();
    expect(screen.getByTestId('empty-state')).toHaveTextContent(ja['cameras.emptyHint']);
  });

  it('opens the pairing dialog and shows an invite QR', async () => {
    renderMonitor();
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    expect(await screen.findByRole('dialog')).toHaveTextContent(ja['pairing.title']);
    await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());
  });

  it('builds an invite that decodes back to a local-only offer', async () => {
    renderMonitor();
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.copyLink'] }));

    const url = writeText.mock.calls.at(-1)?.[0] as string;
    const payload = extractPayload(url);
    expect(payload?.kind).toBe('invite');
    const envelope = await decodePairing(payload!.blob, 'invite');
    expect(envelope.d).toContain('a=ice-ufrag:');
  });

  it('adds a camera when a matching reply is pasted', async () => {
    renderMonitor();
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.copyLink'] }));
    const session = (await decodePairing(extractPayload(writeText.mock.calls.at(-1)![0] as string)!.blob)).s;

    const reply = await encodePairing({ v: 1, k: 'reply', s: session, n: '玄関', d: makeSdp() });
    await pasteInto(screen.getByLabelText(ja['pairing.manualPlaceholder']), reply);
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.manualSubmit'] }));

    expect(await screen.findByRole('tab', { name: /玄関/ })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('カメラ 1')).toBeInTheDocument();
  });

  it('refuses a reply whose offer routes off the network', async () => {
    renderMonitor();
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());

    const hostile = await encodePairing({
      v: 1,
      k: 'reply',
      s: '',
      n: 'evil',
      d: makeSdp({ candidates: ['a=candidate:1 1 udp 1 8.8.8.8 5000 typ host'] }),
    });
    await pasteInto(screen.getByLabelText(ja['pairing.manualPlaceholder']), hostile);
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.manualSubmit'] }));

    // The auto-started scanner may raise its own alert alongside this one.
    await waitFor(() =>
      expect(screen.getAllByRole('alert').some((node) => node.textContent?.includes(ja['pairing.error.notLocal']))).toBe(
        true,
      ),
    );
    expect(screen.queryByRole('tab', { name: /evil/ })).not.toBeInTheDocument();
  });

  it('cancels pairing from the dialog', async () => {
    renderMonitor();
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.cancel'] }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('switches to a single camera view and back', async () => {
    renderMonitor();
    await pairCamera();
    await userEvent.click(await screen.findByRole('tab', { name: /玄関/ }));
    expect(screen.queryByTestId('camera-grid')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: ja['controls.mirror'] })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: new RegExp(ja['tabs.all']) }));
    expect(screen.getByTestId('camera-grid')).toBeInTheDocument();
  });

  it('drops a camera and returns to the overview', async () => {
    renderMonitor();
    await pairCamera();
    await userEvent.click(await screen.findByRole('tab', { name: /玄関/ }));
    await userEvent.click(screen.getByRole('button', { name: ja['cameras.remove'] }));
    expect(await screen.findByTestId('empty-state')).toBeInTheDocument();
  });

  it('shows the detection panel', async () => {
    renderMonitor();
    expect(screen.getByText(ja['analysis.empty'])).toBeInTheDocument();
  });
});

/** Paste rather than type: a pairing blob is hundreds of characters long. */
async function pasteInto(element: HTMLElement, text: string) {
  await userEvent.click(element);
  await userEvent.paste(text);
}

/** Walk the monitor through a full pairing with a synthetic reply. */
async function pairCamera(name = '玄関') {
  await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
  const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
  await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());
  await userEvent.click(screen.getByRole('button', { name: ja['pairing.copyLink'] }));
  const session = (await decodePairing(extractPayload(writeText.mock.calls.at(-1)![0] as string)!.blob)).s;
  const reply = await encodePairing({ v: 1, k: 'reply', s: session, n: name, d: makeSdp() });
  await pasteInto(screen.getByLabelText(ja['pairing.manualPlaceholder']), reply);
  await userEvent.click(screen.getByRole('button', { name: ja['pairing.manualSubmit'] }));
  await screen.findByRole('tab', { name: new RegExp(name) });
}

// --------------------------------------------------------------------------- //
// Camera mode
// --------------------------------------------------------------------------- //
describe('camera mode', () => {
  it('is entered automatically when opened from an invite link', async () => {
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'sess1', n: 'PC', d: makeSdp() });
    render(<Root initialPrefs={{ lang: 'ja' }} initialHash={`#i=${invite}`} />);
    expect(screen.getByText(ja['camera.title'])).toBeInTheDocument();
    expect(screen.queryByText(ja['role.title'])).not.toBeInTheDocument();
  });

  it('starts the camera and shows a reply QR without any extra taps', async () => {
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'sess1', n: 'PC', d: makeSdp() });
    render(<Root initialPrefs={{ lang: 'ja' }} initialHash={`#i=${invite}`} />);
    expect(await screen.findByTestId('reply-card')).toBeInTheDocument();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled();
    expect(screen.getByTestId('qr-canvas')).toBeInTheDocument();
  });

  it('produces a reply that decodes as a local-only answer', async () => {
    const invite = await encodePairing({ v: 1, k: 'invite', s: 'sess1', n: 'PC', d: makeSdp() });
    render(<Root initialPrefs={{ lang: 'ja' }} initialHash={`#i=${invite}`} />);
    await screen.findByTestId('reply-card');
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.reply.copy'] }));
    const blob = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string;
    // The reply is diffed against the offer, so decoding needs that offer.
    const envelope = await decodePairing(blob, 'reply', { base: makeSdp() });
    expect(envelope.s).toBe('sess1');
  });

  it('offers a manual scan when there is no invite in the URL', () => {
    render(<Root initialPrefs={{ lang: 'ja' }} initialRole="camera" />);
    expect(screen.getByTestId('scan-card')).toHaveTextContent(ja['camera.waitingInvite']);
  });

  it('starts and stops the camera by hand', async () => {
    render(<Root initialPrefs={{ lang: 'ja' }} initialRole="camera" />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.start']) }));
    await waitFor(() => expect(screen.getByTestId('camera-badge')).toHaveTextContent(ja['camera.live']));
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.stop']) }));
    await waitFor(() => expect(screen.getByTestId('camera-badge')).toHaveTextContent(ja['camera.offline']));
  });

  it('pauses without dropping the connection', async () => {
    render(<Root initialPrefs={{ lang: 'ja' }} initialRole="camera" />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.start']) }));
    await userEvent.click(await screen.findByRole('button', { name: new RegExp(ja['controls.pause']) }));
    await waitFor(() => expect(screen.getByTestId('camera-badge')).toHaveTextContent(ja['camera.paused']));
  });

  it('reports a denied camera', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: {
        getUserMedia: vi.fn(async () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }))),
        enumerateDevices: vi.fn(async () => []),
      },
    });
    render(<Root initialPrefs={{ lang: 'ja' }} initialRole="camera" />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.start']) }));
    expect(await screen.findByRole('alert')).toHaveTextContent(ja['camera.error.denied']);
  });

  it('persists the camera name', async () => {
    render(<Root initialPrefs={{ lang: 'ja' }} initialRole="camera" />);
    await userEvent.type(screen.getByLabelText(ja['camera.name']), '玄関');
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toContain('玄関'));
  });
});

// --------------------------------------------------------------------------- //
// Cross-cutting
// --------------------------------------------------------------------------- //
describe('role switching and settings', () => {
  it('switches between monitor and camera', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['role.switchToCamera']) }));
    expect(screen.getByText(ja['camera.title'])).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['role.switchToMonitor']) }));
    expect(screen.getByTestId('empty-state')).toBeInTheDocument();
  });

  it('changes the theme and persists it', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    await userEvent.click(screen.getByRole('button', { name: 'フォレスト' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('forest'));
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toContain('forest'));
  });

  it('switches the interface language from the top bar', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getByRole('button', { name: /English/ }));
    expect(await screen.findByText('No cameras yet')).toBeInTheDocument();
  });

  it('turns detection off from the settings drawer', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    await userEvent.click(screen.getByRole('button', { name: ja['settings.analysis.off'] }));
    await userEvent.click(screen.getByTestId('settings-scrim'));
    expect(await screen.findByText(ja['analysis.disabled'])).toBeInTheDocument();
  });

  it('creates every connection with an empty ICE server list', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    await waitFor(() => expect(FakeRTCPeerConnection.instances.length).toBeGreaterThan(0));
    for (const peer of FakeRTCPeerConnection.instances) {
      expect(peer.config.iceServers).toEqual([]);
    }
  });
});

// --------------------------------------------------------------------------- //
// Full round trip
// --------------------------------------------------------------------------- //
describe('end-to-end pairing', () => {
  it('carries an invite from the monitor to a camera and back', async () => {
    // 1. The monitor produces an invite.
    const monitor = render(<Root initialPrefs={{ lang: 'ja', seenIntro: true }} initialRole="monitor" />);
    await userEvent.click(screen.getAllByRole('button', { name: new RegExp(ja['pairing.add']) })[0]);
    const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    await waitFor(() => expect(screen.getByTestId('qr-canvas')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.copyLink'] }));
    const inviteUrl = writeText.mock.calls.at(-1)![0] as string;
    monitor.unmount();

    // 2. A phone opens that URL and answers automatically.
    const invitePayload = extractPayload(inviteUrl);
    expect(invitePayload?.kind).toBe('invite');
    render(<Root initialPrefs={{ lang: 'ja' }} initialHash={`#i=${invitePayload!.blob}`} />);
    await screen.findByTestId('reply-card');
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.reply.copy'] }));
    const replyBlob = writeText.mock.calls.at(-1)![0] as string;

    // 3. The reply is a valid, local-only answer for the same session.
    const inviteEnvelope = await decodePairing(invitePayload!.blob, 'invite');
    const replyEnvelope = await decodePairing(replyBlob, 'reply', { base: inviteEnvelope.d });
    expect(replyEnvelope.s).toBe(inviteEnvelope.s);
    expect(replyEnvelope.d).toContain('a=ice-ufrag:');
  });
});

describe('analysis wiring', () => {
  it('keeps the monitor pipeline in step with the preference', async () => {
    render(<Root initialPrefs={{ lang: 'ja', seenIntro: true, analysis: 'off' }} initialRole="monitor" />);
    expect(screen.getByText(ja['analysis.disabled'])).toBeInTheDocument();
  });

  it('samples nothing while in camera mode', async () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    render(<Root initialPrefs={{ lang: 'ja' }} initialRole="camera" />);
    await act(async () => undefined);
    // The motion watch never arms outside monitor mode.
    expect(spy.mock.calls.filter(([, delay]) => delay === 400)).toHaveLength(0);
  });
});
