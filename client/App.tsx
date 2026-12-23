import { useEffect, useRef, useState } from 'react';
import { game } from './game/Game';
import { audio } from './game/audio/audio';
import { boot } from './state/session';
import { getState, setState, useStore } from './state/store';
import { MainMenu } from './screens/MainMenu';
import { JoinScreen } from './screens/JoinScreen';
import { Lobby } from './screens/Lobby';
import { Garage } from './screens/Garage';
import { GameScreen } from './screens/GameScreen';
import { Toasts } from './components/Toasts';
import { SettingsModal } from './components/SettingsModal';
import { DebugOverlay } from './components/DebugOverlay';

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const screen = useStore((s) => s.screen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const showFps = useStore((s) => s.settings.showFps);
  const conn = useStore((s) => s.conn);
  const hasRoom = useStore((s) => !!s.room);
  const [ready, setReady] = useState(game.ready);

  useEffect(() => {
    game.attach(canvas.current!);
    const off = game.onReady(() => setReady(true));
    boot();
    const unlock = () => audio.unlock();
    addEventListener('pointerdown', unlock, { passive: true });
    addEventListener('keydown', unlock);
    const click = (e: MouseEvent) => { if ((e.target as HTMLElement).closest('button')) audio.click(); };
    addEventListener('click', click, true);
    const menu = () => {
      const s = getState();
      if (s.settingsOpen) setState({ settingsOpen: false });
      else if (s.screen === 'game') setState({ menuOpen: !s.menuOpen });
      else if (s.screen === 'garage') setState({ screen: 'lobby' });
    };
    addEventListener('UzbekRace:menu', menu);
    // Esc also works outside the game screen (the input manager only fires it while driving).
    const esc = (e: KeyboardEvent) => { if (e.code === 'Escape' && getState().screen !== 'game') menu(); };
    addEventListener('keydown', esc);
    return () => {
      off();
      removeEventListener('pointerdown', unlock);
      removeEventListener('keydown', unlock);
      removeEventListener('click', click, true);
      removeEventListener('UzbekRace:menu', menu);
      removeEventListener('keydown', esc);
    };
  }, []);

  useEffect(() => { game.paused = screen === 'garage'; }, [screen]);

  return (
    <>
      <canvas ref={canvas} className="scene" />
      <div className={`ui screen-${screen}`}>
        {screen === 'menu' && <MainMenu />}
        {screen === 'join' && <JoinScreen />}
        {screen === 'lobby' && <Lobby />}
        {screen === 'garage' && <Garage />}
        {screen === 'game' && <GameScreen />}
        {hasRoom && conn !== 'open' && <div className="reconnecting"><span className="spinner" /> Reconnecting…</div>}
        {settingsOpen && <SettingsModal />}
        {showFps && <DebugOverlay />}
        <Toasts />
        {!ready && (
          <div className="loading">
            <div className="brand-mark">UzbekRace</div>
            <div className="loading-bar"><span /></div>
            <p>Joiqulov Jonibek va Orifjonov Muhibilo tomonidan yaratilgan…</p>
          </div>
        )}
      </div>
    </>
  );
}


