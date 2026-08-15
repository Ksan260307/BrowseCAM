import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { LocalCameraCard } from '../src/components/LocalCameraCard';
import { SettingsPanel } from '../src/components/SettingsPanel';
import type { CameraShare } from '../src/hooks/useCameraShare';
import { DEFAULT_SETTINGS, type PublisherState } from '../src/lib/publisher';
import { DEFAULT_PREFERENCES } from '../src/lib/storage';
import { ja } from '../src/i18n/ja';
import { renderWithProviders } from './helpers';

function makeShare(state: Partial<PublisherState> = {}, devices: MediaDeviceInfo[] = []): CameraShare {
  return {
    status: 'open',
    state: {
      ...DEFAULT_SETTINGS,
      active: false,
      paused: false,
      width: 640,
      height: 480,
      torch: false,
      torchSupported: false,
      framesSent: 0,
      error: null,
      ...state,
    },
    devices,
    audience: 2,
    peerId: 'cam-1',
    start: vi.fn(async () => true),
    stop: vi.fn(),
    togglePause: vi.fn(),
    setFps: vi.fn(),
    setQuality: vi.fn(),
    setResolution: vi.fn(async () => true),
    setFacing: vi.fn(async () => true),
    setDevice: vi.fn(async () => true),
    setTorch: vi.fn(async () => true),
    snapshot: vi.fn(async () => null),
    publisher: {} as never,
  };
}

function renderCard(share: CameraShare, overrides: Partial<Parameters<typeof LocalCameraCard>[0]> = {}) {
  const props = {
    share,
    cameraName: 'Front',
    onNameChange: vi.fn(),
    autoJoin: true,
    onAutoJoinChange: vi.fn(),
    ...overrides,
  };
  renderWithProviders(<LocalCameraCard {...props} />);
  return props;
}

describe('LocalCameraCard when stopped', () => {
  it('offers a join button', async () => {
    const share = makeShare();
    renderCard(share);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.join']) }));
    expect(share.start).toHaveBeenCalled();
  });

  it('shows the offline badge', () => {
    renderCard(makeShare());
    expect(screen.getByText(ja['camera.offline'])).toBeInTheDocument();
  });

  it('surfaces a camera error', () => {
    renderCard(makeShare({ error: 'camera.error.insecure' }));
    expect(screen.getByRole('alert')).toHaveTextContent(ja['camera.error.insecure']);
  });
});

describe('LocalCameraCard when live', () => {
  it('shows the live badge and the audience', () => {
    renderCard(makeShare({ active: true, framesSent: 42 }));
    expect(screen.getByText(ja['camera.live'])).toBeInTheDocument();
    expect(screen.getByText(ja['camera.watching'].replace('{count}', '2'))).toBeInTheDocument();
    expect(screen.getByText(ja['camera.framesSent'].replace('{count}', '42'))).toBeInTheDocument();
  });

  it('stops sharing', async () => {
    const share = makeShare({ active: true });
    renderCard(share);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['camera.leave']) }));
    expect(share.stop).toHaveBeenCalled();
  });

  it('pauses and resumes', async () => {
    const share = makeShare({ active: true });
    renderCard(share);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['controls.pause']) }));
    expect(share.togglePause).toHaveBeenCalled();
  });

  it('shows resume while paused', () => {
    renderCard(makeShare({ active: true, paused: true }));
    expect(screen.getByRole('button', { name: new RegExp(ja['controls.resume']) })).toBeInTheDocument();
    expect(screen.getByText(ja['camera.paused'])).toBeInTheDocument();
  });

  it('flips the facing mode', async () => {
    const share = makeShare({ active: true, facing: 'environment' });
    renderCard(share);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['controls.switch']) }));
    expect(share.setFacing).toHaveBeenCalledWith('user');
  });

  it('hides the torch button when unsupported', () => {
    renderCard(makeShare({ active: true, torchSupported: false }));
    expect(screen.queryByRole('button', { name: new RegExp(ja['controls.torchOn']) })).not.toBeInTheDocument();
  });

  it('toggles the torch when supported', async () => {
    const share = makeShare({ active: true, torchSupported: true, torch: false });
    renderCard(share);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['controls.torchOn']) }));
    expect(share.setTorch).toHaveBeenCalledWith(true);
  });
});

describe('LocalCameraCard inputs', () => {
  it('reports name edits', async () => {
    const props = renderCard(makeShare(), { cameraName: '' });
    await userEvent.type(screen.getByLabelText(ja['camera.name']), 'A');
    expect(props.onNameChange).toHaveBeenCalledWith('A');
  });

  it('toggles auto-join', async () => {
    const props = renderCard(makeShare(), { autoJoin: true });
    await userEvent.click(screen.getByLabelText(ja['camera.autoJoin']));
    expect(props.onAutoJoinChange).toHaveBeenCalledWith(false);
  });

  it('hides the device picker with a single camera', () => {
    renderCard(makeShare({}, [{ deviceId: 'a', kind: 'videoinput', label: 'Back', groupId: '' } as MediaDeviceInfo]));
    expect(screen.queryByLabelText(ja['settings.device'])).not.toBeInTheDocument();
  });

  it('offers a device picker with several cameras', async () => {
    const devices = [
      { deviceId: 'a', kind: 'videoinput', label: 'Back', groupId: '' },
      { deviceId: 'b', kind: 'videoinput', label: '', groupId: '' },
    ] as MediaDeviceInfo[];
    const share = makeShare({}, devices);
    renderCard(share);
    const select = screen.getByLabelText(ja['settings.device']);
    expect(screen.getByRole('option', { name: 'Back' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: `${ja['tabs.mine']} 2` })).toBeInTheDocument();
    await userEvent.selectOptions(select, 'a');
    expect(share.setDevice).toHaveBeenCalledWith('a');
  });
});

describe('SettingsPanel video controls', () => {
  function renderPanel(share: CameraShare) {
    const onChange = vi.fn();
    renderWithProviders(
      <SettingsPanel
        open
        onClose={vi.fn()}
        prefs={DEFAULT_PREFERENCES}
        onChange={onChange}
        onReset={vi.fn()}
        share={share}
        serverMaxFps={15}
        version="1.0.0"
      />,
    );
    return onChange;
  }

  it('renders nothing while closed', () => {
    renderWithProviders(
      <SettingsPanel
        open={false}
        onClose={vi.fn()}
        prefs={DEFAULT_PREFERENCES}
        onChange={vi.fn()}
        onReset={vi.fn()}
        share={makeShare()}
        serverMaxFps={15}
        version="1.0.0"
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('changes the resolution on both the preference and the camera', async () => {
    const share = makeShare();
    const onChange = renderPanel(share);
    await userEvent.selectOptions(screen.getByLabelText(ja['settings.resolution']), 'hd');
    expect(onChange).toHaveBeenCalledWith({ resolution: 'hd' });
    expect(share.setResolution).toHaveBeenCalledWith('hd');
  });

  it('changes the frame rate', () => {
    const share = makeShare();
    const onChange = renderPanel(share);
    fireEvent.change(screen.getByLabelText(/フレームレート/), { target: { value: '4' } });
    expect(onChange).toHaveBeenCalledWith({ fps: 4 });
    expect(share.setFps).toHaveBeenCalledWith(4);
  });

  it('changes the quality', () => {
    const share = makeShare();
    const onChange = renderPanel(share);
    fireEvent.change(screen.getByLabelText(/画質/), { target: { value: '80' } });
    expect(onChange).toHaveBeenCalledWith({ quality: 80 });
    expect(share.setQuality).toHaveBeenCalledWith(80);
  });

  it('shows the version and the LAN-only reminder', () => {
    renderPanel(makeShare());
    expect(screen.getByText(/1\.0\.0/)).toHaveTextContent(ja['footer.lanOnly']);
  });
});
