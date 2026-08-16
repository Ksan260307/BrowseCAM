import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AddCameraDialog } from '../src/components/AddCameraDialog';
import { CameraGrid } from '../src/components/CameraGrid';
import { CameraTabs, ALL_TAB } from '../src/components/CameraTabs';
import { CameraView } from '../src/components/CameraView';
import { EventLog } from '../src/components/EventLog';
import { QrCode } from '../src/components/QrCode';
import { RoleChooser } from '../src/components/RoleChooser';
import { SettingsPanel } from '../src/components/SettingsPanel';
import { StatusPill } from '../src/components/StatusPill';
import { TopBar } from '../src/components/TopBar';
import { DEFAULT_PREFERENCES } from '../src/lib/storage';
import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';
import { makeCamera, renderWithProviders } from './helpers';

// --------------------------------------------------------------------------- //
// StatusPill
// --------------------------------------------------------------------------- //
describe('StatusPill', () => {
  it('renders the localized state', () => {
    renderWithProviders(<StatusPill state="live" />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent(ja['state.live']);
  });

  it('switches language', () => {
    renderWithProviders(<StatusPill state="connecting" />, { lang: 'en' });
    expect(screen.getByTestId('status-pill')).toHaveTextContent(en['state.connecting']);
  });

  it('carries a modifier class for styling', () => {
    renderWithProviders(<StatusPill state="failed" />);
    expect(screen.getByTestId('status-pill').className).toContain('pill--failed');
  });
});

// --------------------------------------------------------------------------- //
// RoleChooser
// --------------------------------------------------------------------------- //
describe('RoleChooser', () => {
  it('offers both roles', () => {
    renderWithProviders(<RoleChooser onChoose={() => undefined} />);
    expect(screen.getByRole('button', { name: new RegExp(ja['role.monitor']) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(ja['role.camera']) })).toBeInTheDocument();
  });

  it('reports the choice', async () => {
    const onChoose = vi.fn();
    renderWithProviders(<RoleChooser onChoose={onChoose} />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['role.camera']) }));
    expect(onChoose).toHaveBeenCalledWith('camera');
  });

  it('explains that video stays on the network', () => {
    renderWithProviders(<RoleChooser onChoose={() => undefined} />);
    expect(screen.getByText(ja['info.lanOnly'])).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// QrCode
// --------------------------------------------------------------------------- //
describe('QrCode', () => {
  it('renders a labelled canvas', () => {
    renderWithProviders(<QrCode value="https://example.test/#i=zABC" label="invite" />);
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('aria-label', 'invite');
  });

  it('reports a payload it cannot encode', () => {
    renderWithProviders(<QrCode value={'x'.repeat(6000)} label="too big" />);
    expect(screen.getByTestId('qr-failed')).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// CameraTabs
// --------------------------------------------------------------------------- //
describe('CameraTabs', () => {
  const cameras = [makeCamera({ id: 'a', name: 'Front' }), makeCamera({ id: 'b', name: 'Garage' })];

  it('renders an overview tab plus one per camera', () => {
    renderWithProviders(
      <CameraTabs cameras={cameras} active={ALL_TAB} onSelect={() => undefined} onAdd={() => undefined} />,
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveTextContent(ja['tabs.all']);
    expect(tabs[0]).toHaveTextContent('2');
  });

  it('names an unnamed camera after its id', () => {
    renderWithProviders(
      <CameraTabs
        cameras={[makeCamera({ id: 'abcd1234', name: '' })]}
        active={ALL_TAB}
        onSelect={() => undefined}
        onAdd={() => undefined}
      />,
    );
    expect(screen.getByRole('tab', { name: /ABCD/ })).toBeInTheDocument();
  });

  it('marks the active tab for assistive tech', () => {
    renderWithProviders(
      <CameraTabs cameras={cameras} active="b" onSelect={() => undefined} onAdd={() => undefined} />,
    );
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Garage');
  });

  it('selects a camera on click', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <CameraTabs cameras={cameras} active={ALL_TAB} onSelect={onSelect} onAdd={() => undefined} />,
    );
    await userEvent.click(screen.getByRole('tab', { name: /Garage/ }));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('moves with the arrow keys and wraps', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <CameraTabs cameras={cameras} active={ALL_TAB} onSelect={onSelect} onAdd={() => undefined} />,
    );
    screen.getAllByRole('tab')[0].focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenLastCalledWith('a');
    await userEvent.keyboard('{ArrowLeft}');
    expect(onSelect).toHaveBeenLastCalledWith('b');
  });

  it('jumps to the ends with Home and End', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <CameraTabs cameras={cameras} active="a" onSelect={onSelect} onAdd={() => undefined} />,
    );
    screen.getByRole('tab', { selected: true }).focus();
    await userEvent.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith('b');
    await userEvent.keyboard('{Home}');
    expect(onSelect).toHaveBeenLastCalledWith(ALL_TAB);
  });

  it('offers the add button', async () => {
    const onAdd = vi.fn();
    renderWithProviders(
      <CameraTabs cameras={cameras} active={ALL_TAB} onSelect={() => undefined} onAdd={onAdd} />,
    );
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['pairing.add']) }));
    expect(onAdd).toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------- //
// CameraGrid
// --------------------------------------------------------------------------- //
describe('CameraGrid', () => {
  it('guides the user when nothing is paired', async () => {
    const onAdd = vi.fn();
    renderWithProviders(
      <CameraGrid cameras={[]} onSelect={() => undefined} onCommand={() => undefined} onAdd={onAdd} />,
    );
    expect(screen.getByTestId('empty-state')).toHaveTextContent(ja['cameras.empty']);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['pairing.add']) }));
    expect(onAdd).toHaveBeenCalled();
  });

  it('renders a tile per camera', () => {
    renderWithProviders(
      <CameraGrid
        cameras={[makeCamera({ id: 'a', name: 'A' }), makeCamera({ id: 'b', name: 'B' })]}
        onSelect={() => undefined}
        onCommand={() => undefined}
        onAdd={() => undefined}
      />,
    );
    expect(within(screen.getByTestId('camera-grid')).getAllByRole('button')).toHaveLength(2);
  });

  it('opens a camera when its tile is clicked', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <CameraGrid
        cameras={[makeCamera({ id: 'a', name: 'A' })]}
        onSelect={onSelect}
        onCommand={() => undefined}
        onAdd={() => undefined}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(onSelect).toHaveBeenCalledWith('a');
  });
});

// --------------------------------------------------------------------------- //
// CameraView
// --------------------------------------------------------------------------- //
describe('CameraView', () => {
  const base = { mirror: false, onMirrorChange: () => undefined, onCommand: () => undefined };

  it('shows the link state until the stream is live', () => {
    renderWithProviders(<CameraView camera={makeCamera({ state: 'connecting' })} {...base} />);
    expect(screen.getByTestId('view-placeholder')).toHaveTextContent(ja['state.connecting']);
  });

  it('labels the video with the camera name', () => {
    renderWithProviders(<CameraView camera={makeCamera({ name: 'Front door' })} {...base} />);
    expect(screen.getByLabelText('Front door')).toBeInTheDocument();
  });

  it('mirrors on request', () => {
    renderWithProviders(<CameraView camera={makeCamera()} {...base} mirror />);
    expect(screen.getByLabelText('Front door')).toHaveStyle({ transform: 'scale(1) scaleX(-1)' });
  });

  it('toggles mirroring', async () => {
    const onMirrorChange = vi.fn();
    renderWithProviders(<CameraView camera={makeCamera()} {...base} onMirrorChange={onMirrorChange} />);
    await userEvent.click(screen.getByRole('button', { name: ja['controls.mirror'] }));
    expect(onMirrorChange).toHaveBeenCalledWith(true);
  });

  it('sends a remote pause', async () => {
    const onCommand = vi.fn();
    renderWithProviders(<CameraView camera={makeCamera()} {...base} onCommand={onCommand} />);
    await userEvent.click(screen.getByRole('button', { name: ja['controls.remotePause'] }));
    expect(onCommand).toHaveBeenCalledWith('cam1', 'pause');
  });

  it('sends a remote resume when the camera is paused', async () => {
    const onCommand = vi.fn();
    renderWithProviders(
      <CameraView camera={makeCamera({ videoEnabled: false })} {...base} onCommand={onCommand} />,
    );
    await userEvent.click(screen.getByRole('button', { name: ja['controls.remoteResume'] }));
    expect(onCommand).toHaveBeenCalledWith('cam1', 'resume');
  });

  it('sends a camera flip', async () => {
    const onCommand = vi.fn();
    renderWithProviders(<CameraView camera={makeCamera()} {...base} onCommand={onCommand} />);
    await userEvent.click(screen.getByRole('button', { name: ja['controls.switch'] }));
    expect(onCommand).toHaveBeenCalledWith('cam1', 'flip');
  });

  it('hides the torch button unless the camera reports support', () => {
    renderWithProviders(<CameraView camera={makeCamera()} {...base} />);
    expect(screen.queryByRole('button', { name: ja['controls.torchOn'] })).not.toBeInTheDocument();
  });

  it('sends a torch command with the inverted value', async () => {
    const onCommand = vi.fn();
    renderWithProviders(
      <CameraView camera={makeCamera({ torchSupported: true })} {...base} onCommand={onCommand} />,
    );
    await userEvent.click(screen.getByRole('button', { name: ja['controls.torchOn'] }));
    expect(onCommand).toHaveBeenCalledWith('cam1', 'torch', true);
  });

  it('disables remote controls while the link is not live', () => {
    renderWithProviders(<CameraView camera={makeCamera({ state: 'connecting' })} {...base} />);
    expect(screen.getByRole('button', { name: ja['controls.remotePause'] })).toBeDisabled();
  });

  it('offers removal when a handler is supplied', async () => {
    const onRemove = vi.fn();
    renderWithProviders(<CameraView camera={makeCamera()} {...base} onRemove={onRemove} />);
    await userEvent.click(screen.getByRole('button', { name: ja['cameras.remove'] }));
    expect(onRemove).toHaveBeenCalledWith('cam1');
  });

  it('registers and unregisters its video element', () => {
    const registerVideo = vi.fn();
    const { unmount } = renderWithProviders(
      <CameraView camera={makeCamera()} {...base} registerVideo={registerVideo} />,
    );
    expect(registerVideo).toHaveBeenCalledWith('cam1', expect.any(HTMLVideoElement));
    unmount();
    expect(registerVideo).toHaveBeenLastCalledWith('cam1', null);
  });

  it('hides the control bar in compact mode', () => {
    renderWithProviders(<CameraView camera={makeCamera()} {...base} compact />);
    expect(screen.queryByRole('button', { name: ja['controls.mirror'] })).not.toBeInTheDocument();
  });

  it('shows resolution and frame rate when known', () => {
    renderWithProviders(<CameraView camera={makeCamera({ width: 1280, height: 720, frameRate: 24 })} {...base} />);
    expect(screen.getByText('1280×720')).toBeInTheDocument();
    expect(screen.getByText('24 fps')).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// EventLog
// --------------------------------------------------------------------------- //
describe('EventLog', () => {
  const cameras = [makeCamera({ id: 'a', name: 'Front' })];

  it('explains when detection is off', () => {
    renderWithProviders(<EventLog events={[]} cameras={cameras} enabled={false} />);
    expect(screen.getByText(ja['analysis.disabled'])).toBeInTheDocument();
  });

  it('shows an empty state when enabled but quiet', () => {
    renderWithProviders(<EventLog events={[]} cameras={cameras} enabled />);
    expect(screen.getByText(ja['analysis.empty'])).toBeInTheDocument();
  });

  it('lists detections with the camera name and score', () => {
    renderWithProviders(
      <EventLog
        events={[{ cameraId: 'a', kind: 'motion', score: 0.42, at: 1700000000, detail: {} }]}
        cameras={cameras}
        enabled
      />,
    );
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('Front');
    expect(item).toHaveTextContent(ja['analysis.motion']);
    expect(item).toHaveTextContent('42%');
  });

  it('falls back to a shortened id for an unknown camera', () => {
    renderWithProviders(
      <EventLog
        events={[{ cameraId: 'deadbeefcafe', kind: 'motion', score: 0.1, at: 1700000000, detail: {} }]}
        cameras={[]}
        enabled
      />,
    );
    expect(screen.getByRole('listitem')).toHaveTextContent('deadbe');
  });
});

// --------------------------------------------------------------------------- //
// TopBar
// --------------------------------------------------------------------------- //
describe('TopBar', () => {
  const base = { cameraCount: 2, onSwitchRole: () => undefined, onOpenSettings: () => undefined };

  it('shows the camera count in monitor mode', () => {
    renderWithProviders(<TopBar role="monitor" {...base} />);
    expect(screen.getByText('カメラ 2')).toBeInTheDocument();
  });

  it('hides the camera count in camera mode', () => {
    renderWithProviders(<TopBar role="camera" {...base} />);
    expect(screen.queryByText('カメラ 2')).not.toBeInTheDocument();
  });

  it('switches to camera mode', async () => {
    const onSwitchRole = vi.fn();
    renderWithProviders(<TopBar role="monitor" {...base} onSwitchRole={onSwitchRole} />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['role.switchToCamera']) }));
    expect(onSwitchRole).toHaveBeenCalledWith('camera');
  });

  it('switches back to monitor mode', async () => {
    const onSwitchRole = vi.fn();
    renderWithProviders(<TopBar role="camera" {...base} onSwitchRole={onSwitchRole} />);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(ja['role.switchToMonitor']) }));
    expect(onSwitchRole).toHaveBeenCalledWith('monitor');
  });

  it('opens settings', async () => {
    const onOpenSettings = vi.fn();
    renderWithProviders(<TopBar role="monitor" {...base} onOpenSettings={onOpenSettings} />);
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it('switches language with one click', async () => {
    renderWithProviders(<TopBar role="monitor" {...base} />);
    await userEvent.click(screen.getByRole('button', { name: /English/ }));
    expect(screen.getByText('2 cameras')).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// SettingsPanel
// --------------------------------------------------------------------------- //
describe('SettingsPanel', () => {
  function renderPanel(overrides: Partial<Parameters<typeof SettingsPanel>[0]> = {}) {
    const onChange = vi.fn();
    const onReset = vi.fn();
    const onClose = vi.fn();
    renderWithProviders(
      <SettingsPanel
        open
        onClose={onClose}
        prefs={DEFAULT_PREFERENCES}
        onChange={onChange}
        onReset={onReset}
        version="2.0.0"
        {...overrides}
      />,
    );
    return { onChange, onReset, onClose };
  }

  it('renders nothing while closed', () => {
    renderPanel({ open: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('changes the theme', async () => {
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'フォレスト' }));
    expect(document.documentElement.dataset.theme).toBe('forest');
  });

  it('changes the colour mode', async () => {
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: ja['nav.mode.dark'] }));
    expect(document.documentElement.dataset.scheme).toBe('dark');
  });

  it('changes the language', async () => {
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByText('Settings')).toBeInTheDocument();
  });

  it('edits the device name', async () => {
    const { onChange } = renderPanel();
    await userEvent.type(screen.getByLabelText(ja['settings.deviceName']), 'A');
    expect(onChange).toHaveBeenCalledWith({ deviceName: 'A' });
  });

  it('changes the resolution and applies it to the live camera', async () => {
    const camera = { setResolution: vi.fn(async () => true) } as never;
    const { onChange } = renderPanel({ camera });
    await userEvent.selectOptions(screen.getByLabelText(ja['settings.resolution']), 'hd');
    expect(onChange).toHaveBeenCalledWith({ resolution: 'hd' });
    expect((camera as { setResolution: ReturnType<typeof vi.fn> }).setResolution).toHaveBeenCalledWith('hd');
  });

  it('toggles detection off', async () => {
    const { onChange } = renderPanel();
    await userEvent.click(screen.getByRole('button', { name: ja['settings.analysis.off'] }));
    expect(onChange).toHaveBeenCalledWith({ analysis: 'off' });
  });

  it('explains that detection is local', () => {
    renderPanel();
    expect(screen.getByText(ja['settings.analysisHint'])).toBeInTheDocument();
  });

  it('resets and closes', async () => {
    const { onReset, onClose } = renderPanel();
    await userEvent.click(screen.getByRole('button', { name: ja['settings.reset'] }));
    expect(onReset).toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('settings-scrim'));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the version and the LAN-only reminder', () => {
    renderPanel();
    expect(screen.getByText(/2\.0\.0/)).toHaveTextContent(ja['footer.lanOnly']);
  });
});

// --------------------------------------------------------------------------- //
// AddCameraDialog
// --------------------------------------------------------------------------- //
describe('AddCameraDialog', () => {
  const pending = { id: 'sess1', blob: 'zABCDEFGHIJKLMNOP', createdAt: Date.now() };

  function renderDialog(overrides: Partial<Parameters<typeof AddCameraDialog>[0]> = {}) {
    const onSubmit = vi.fn(async () => true);
    const onClose = vi.fn();
    const onRestart = vi.fn();
    renderWithProviders(
      <AddCameraDialog
        open
        pending={pending}
        error={null}
        busy={false}
        onSubmit={onSubmit}
        onClose={onClose}
        onRestart={onRestart}
        baseUrl="https://example.test/BrowseCAM/"
        {...overrides}
      />,
    );
    return { onSubmit, onClose, onRestart };
  }

  it('renders nothing while closed', () => {
    renderDialog({ open: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows both steps', () => {
    renderDialog();
    expect(screen.getByText(ja['pairing.step1'])).toBeInTheDocument();
    expect(screen.getByText(ja['pairing.step2'])).toBeInTheDocument();
  });

  it('renders the invite as a QR code', () => {
    renderDialog();
    expect(screen.getByTestId('qr-canvas')).toBeInTheDocument();
  });

  it('shows a spinner until the invite is ready', () => {
    renderDialog({ pending: null });
    expect(screen.getByTestId('pairing-preparing')).toBeInTheDocument();
  });

  it('disables scanning until the invite exists', () => {
    renderDialog({ pending: null });
    expect(screen.getByRole('button', { name: ja['pairing.startScan'] })).toBeDisabled();
  });

  it('copies the invite link', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.copyLink'] }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('#i=zABCDEFGHIJKLMNOP'));
    expect(await screen.findByRole('button', { name: ja['pairing.copied'] })).toBeInTheDocument();
  });

  it('accepts a pasted code', async () => {
    const { onSubmit } = renderDialog();
    await userEvent.type(screen.getByLabelText(ja['pairing.manualPlaceholder']), 'zPASTED');
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.manualSubmit'] }));
    expect(onSubmit).toHaveBeenCalledWith('zPASTED');
  });

  it('keeps the submit button disabled with an empty box', () => {
    renderDialog();
    expect(screen.getByRole('button', { name: ja['pairing.manualSubmit'] })).toBeDisabled();
  });

  it('surfaces a pairing error', () => {
    renderDialog({ error: 'pairing.error.notLocal' });
    // The scanner starts itself and may report its own problem too, so the
    // assertion looks for this message rather than assuming a single alert.
    const alerts = screen.getAllByRole('alert').map((node) => node.textContent ?? '');
    expect(alerts.some((text) => text.includes(ja['pairing.error.notLocal']))).toBe(true);
  });

  it('warns when the code is dense', () => {
    renderDialog({ pending: { ...pending, blob: 'z'.repeat(2000) } });
    expect(screen.getByText(ja['pairing.heavy'])).toBeInTheDocument();
  });

  it('closes on the scrim and on cancel', async () => {
    const { onClose } = renderDialog();
    await userEvent.click(screen.getByTestId('pairing-scrim'));
    await userEvent.click(screen.getByRole('button', { name: ja['pairing.cancel'] }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('offers a fresh code without leaving the dialog', async () => {
    const { onRestart, onClose } = renderDialog();
    await userEvent.click(screen.getAllByRole('button', { name: ja['pairing.restart'] })[0]);
    expect(onRestart).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('offers the same recovery next to a pairing error', async () => {
    const { onRestart } = renderDialog({ error: 'pairing.error.expired' });
    const alert = screen.getAllByRole('alert').find((node) => node.textContent?.includes(ja['pairing.error.expired']));
    expect(alert).toBeTruthy();
    await userEvent.click(within(alert!).getByRole('button', { name: ja['pairing.restart'] }));
    expect(onRestart).toHaveBeenCalled();
  });
});
