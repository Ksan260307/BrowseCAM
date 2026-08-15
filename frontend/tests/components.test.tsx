import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ALL_TAB, CameraTabs } from '../src/components/CameraTabs';
import { CameraGrid } from '../src/components/CameraGrid';
import { CameraView } from '../src/components/CameraView';
import { EventLog } from '../src/components/EventLog';
import { LoginGate } from '../src/components/LoginGate';
import { StatusPill } from '../src/components/StatusPill';
import { TopBar } from '../src/components/TopBar';
import { ApiRequestError } from '../src/lib/api';
import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';
import { makeCamera, renderWithProviders } from './helpers';

describe('StatusPill', () => {
  it('renders the localized status', () => {
    renderWithProviders(<StatusPill status="open" />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent(ja['status.open']);
  });

  it('switches language', () => {
    renderWithProviders(<StatusPill status="reconnecting" />, { lang: 'en' });
    expect(screen.getByTestId('status-pill')).toHaveTextContent(en['status.reconnecting']);
  });

  it('carries a status modifier class for styling', () => {
    renderWithProviders(<StatusPill status="error" />);
    expect(screen.getByTestId('status-pill').className).toContain('pill--error');
  });
});

describe('CameraTabs', () => {
  const cameras = [makeCamera({ id: 'a', name: 'Front' }), makeCamera({ id: 'b', name: 'Garage' })];

  it('renders an "all" tab plus one per camera', () => {
    renderWithProviders(<CameraTabs cameras={cameras} active={ALL_TAB} onSelect={() => undefined} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveTextContent(ja['tabs.all']);
    expect(tabs[1]).toHaveTextContent('Front');
  });

  it('shows the camera count on the overview tab', () => {
    renderWithProviders(<CameraTabs cameras={cameras} active={ALL_TAB} onSelect={() => undefined} />);
    expect(screen.getAllByRole('tab')[0]).toHaveTextContent('2');
  });

  it('marks the active tab for assistive tech', () => {
    renderWithProviders(<CameraTabs cameras={cameras} active="b" onSelect={() => undefined} />);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Garage');
  });

  it('selects a camera on click', async () => {
    const onSelect = vi.fn();
    renderWithProviders(<CameraTabs cameras={cameras} active={ALL_TAB} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('tab', { name: /Garage/ }));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('moves between tabs with the arrow keys', async () => {
    const onSelect = vi.fn();
    renderWithProviders(<CameraTabs cameras={cameras} active={ALL_TAB} onSelect={onSelect} />);
    screen.getAllByRole('tab')[0].focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('wraps around at the ends', async () => {
    const onSelect = vi.fn();
    renderWithProviders(<CameraTabs cameras={cameras} active={ALL_TAB} onSelect={onSelect} />);
    screen.getAllByRole('tab')[0].focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('jumps to the ends with Home and End', async () => {
    const onSelect = vi.fn();
    renderWithProviders(<CameraTabs cameras={cameras} active="a" onSelect={onSelect} />);
    screen.getByRole('tab', { selected: true }).focus();
    await userEvent.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith('b');
    await userEvent.keyboard('{Home}');
    expect(onSelect).toHaveBeenLastCalledWith(ALL_TAB);
  });

  it('labels the tab belonging to this device', () => {
    renderWithProviders(<CameraTabs cameras={cameras} active={ALL_TAB} onSelect={() => undefined} selfId="a" />);
    expect(screen.getByRole('tab', { name: /Front/ })).toHaveTextContent(ja['camera.you']);
  });
});

describe('CameraGrid', () => {
  it('shows guidance when nothing has joined', () => {
    renderWithProviders(
      <CameraGrid cameras={[]} frames={{}} onSelect={() => undefined} onCommand={() => undefined} remoteControl />,
    );
    expect(screen.getByTestId('empty-state')).toHaveTextContent(ja['camera.noCameras']);
    expect(screen.getByTestId('empty-state')).toHaveTextContent(ja['camera.noCamerasHint']);
  });

  it('renders a tile per camera', () => {
    renderWithProviders(
      <CameraGrid
        cameras={[makeCamera({ id: 'a', name: 'A' }), makeCamera({ id: 'b', name: 'B' })]}
        frames={{}}
        onSelect={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(within(screen.getByTestId('camera-grid')).getAllByRole('button')).toHaveLength(2);
  });

  it('opens a camera when its tile is clicked', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <CameraGrid
        cameras={[makeCamera({ id: 'a', name: 'A' })]}
        frames={{}}
        onSelect={onSelect}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(onSelect).toHaveBeenCalledWith('a');
  });
});

describe('CameraView', () => {
  const camera = makeCamera();

  it('shows a placeholder until the first frame arrives', () => {
    renderWithProviders(
      <CameraView
        camera={camera}
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(screen.getByText(ja['camera.joining'])).toBeInTheDocument();
  });

  it('renders the latest frame', () => {
    renderWithProviders(
      <CameraView
        camera={camera}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(screen.getByRole('img', { name: camera.name })).toHaveAttribute('src', 'blob:frame');
  });

  it('mirrors the image when asked', () => {
    renderWithProviders(
      <CameraView
        camera={camera}
        frameUrl="blob:frame"
        mirror
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(screen.getByRole('img', { name: camera.name })).toHaveStyle({ transform: 'scale(1) scaleX(-1)' });
  });

  it('toggles mirroring from the control bar', async () => {
    const onMirrorChange = vi.fn();
    renderWithProviders(
      <CameraView
        camera={camera}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={onMirrorChange}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: ja['controls.mirror'] }));
    expect(onMirrorChange).toHaveBeenCalledWith(true);
  });

  it('hides remote controls when the server disables them', () => {
    renderWithProviders(
      <CameraView
        camera={camera}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(screen.queryByRole('button', { name: ja['controls.remotePause'] })).not.toBeInTheDocument();
  });

  it('sends a pause command to the camera', async () => {
    const onCommand = vi.fn();
    renderWithProviders(
      <CameraView
        camera={camera}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={onCommand}
        remoteControl
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: ja['controls.remotePause'] }));
    expect(onCommand).toHaveBeenCalledWith(camera.id, 'pause');
  });

  it('sends a torch command with the inverted value', async () => {
    const onCommand = vi.fn();
    renderWithProviders(
      <CameraView
        camera={makeCamera({ torch: false })}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={onCommand}
        remoteControl
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: ja['controls.torchOn'] }));
    expect(onCommand).toHaveBeenCalledWith(camera.id, 'torch', true);
  });

  it('disables the snapshot button with no frame', () => {
    renderWithProviders(
      <CameraView
        camera={camera}
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(screen.getByRole('button', { name: ja['controls.snapshot'] })).toBeDisabled();
  });

  it('shows a paused badge for a stopped camera', () => {
    renderWithProviders(
      <CameraView
        camera={makeCamera({ videoEnabled: false })}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl={false}
      />,
    );
    expect(screen.getByText(ja['camera.paused'])).toBeInTheDocument();
  });

  it('hides the control bar in compact mode', () => {
    renderWithProviders(
      <CameraView
        camera={camera}
        frameUrl="blob:frame"
        mirror={false}
        onMirrorChange={() => undefined}
        onCommand={() => undefined}
        remoteControl
        compact
      />,
    );
    expect(screen.queryByRole('button', { name: ja['controls.mirror'] })).not.toBeInTheDocument();
  });
});

describe('EventLog', () => {
  const cameras = [makeCamera({ id: 'a', name: 'Front' })];

  it('explains when analysis is off', () => {
    renderWithProviders(<EventLog events={[]} cameras={cameras} enabled={false} />);
    expect(screen.getByText(ja['analysis.disabled'])).toBeInTheDocument();
  });

  it('shows an empty state when enabled but quiet', () => {
    renderWithProviders(<EventLog events={[]} cameras={cameras} enabled />);
    expect(screen.getByText(ja['analysis.empty'])).toBeInTheDocument();
  });

  it('lists detections with the camera name', () => {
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

describe('TopBar', () => {
  it('shows the camera and viewer counts', () => {
    renderWithProviders(
      <TopBar status="open" cameraCount={2} viewerCount={3} onOpenSettings={() => undefined} />,
    );
    expect(screen.getByText('カメラ 2')).toBeInTheDocument();
    expect(screen.getByText('視聴 3')).toBeInTheDocument();
  });

  it('opens settings', async () => {
    const onOpenSettings = vi.fn();
    renderWithProviders(<TopBar status="open" cameraCount={0} viewerCount={0} onOpenSettings={onOpenSettings} />);
    await userEvent.click(screen.getByRole('button', { name: ja['nav.settings'] }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it('switches language with one click', async () => {
    renderWithProviders(<TopBar status="open" cameraCount={1} viewerCount={0} onOpenSettings={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: /English/ }));
    expect(screen.getByText('1 cameras')).toBeInTheDocument();
  });
});

describe('LoginGate', () => {
  it('submits the passphrase', async () => {
    const loginFn = vi.fn(async () => ({ authenticated: true }));
    const onSuccess = vi.fn();
    renderWithProviders(<LoginGate onSuccess={onSuccess} loginFn={loginFn} />);
    await userEvent.type(screen.getByLabelText(ja['login.passphrase']), 'open-sesame');
    await userEvent.click(screen.getByRole('button', { name: ja['login.submit'] }));
    expect(loginFn).toHaveBeenCalledWith('open-sesame');
    expect(onSuccess).toHaveBeenCalled();
  });

  it('keeps the button disabled until something is typed', () => {
    renderWithProviders(<LoginGate onSuccess={() => undefined} loginFn={async () => ({ authenticated: true })} />);
    expect(screen.getByRole('button', { name: ja['login.submit'] })).toBeDisabled();
  });

  it('uses a password field so the passphrase is masked', () => {
    renderWithProviders(<LoginGate onSuccess={() => undefined} loginFn={async () => ({ authenticated: true })} />);
    expect(screen.getByLabelText(ja['login.passphrase'])).toHaveAttribute('type', 'password');
  });

  it('reports a wrong passphrase', async () => {
    const loginFn = vi.fn(async () => {
      throw new ApiRequestError(401, 'bad_passphrase', 'nope');
    });
    renderWithProviders(<LoginGate onSuccess={() => undefined} loginFn={loginFn} />);
    await userEvent.type(screen.getByLabelText(ja['login.passphrase']), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: ja['login.submit'] }));
    expect(await screen.findByRole('alert')).toHaveTextContent(ja['login.error']);
  });

  it('reports rate limiting separately', async () => {
    const loginFn = vi.fn(async () => {
      throw new ApiRequestError(429, 'rate_limited', 'slow down');
    });
    renderWithProviders(<LoginGate onSuccess={() => undefined} loginFn={loginFn} />);
    await userEvent.type(screen.getByLabelText(ja['login.passphrase']), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: ja['login.submit'] }));
    expect(await screen.findByRole('alert')).toHaveTextContent(ja['login.rateLimited']);
  });
});
