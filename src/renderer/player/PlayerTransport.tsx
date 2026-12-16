import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Maximize, Minimize, PanelBottom, PanelLeftOpen, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { useHololivePlayer, useYouTubeMedia } from "./HololivePlayerContext";

export type PlayerLayout = "split" | "watch" | "browse";

function timestamp(value: number) {
  return Math.floor(value / 60) + ":" + String(Math.floor(value % 60)).padStart(2, "0");
}

function progress(value: number, max: number) {
  return { "--played": (max ? 100 * value / max : 0) + "%" } as CSSProperties;
}

export function PlayerTransport({ layout, onLayout }: {
  layout: PlayerLayout;
  onLayout: (layout: PlayerLayout) => void;
}) {
  const { state, currentVideoId, playing, playNext, nextItem, canGoBack, togglePlayPause, updateState } = useHololivePlayer();
  const media = useYouTubeMedia();
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [ready, setReady] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const pendingSeek = useRef<{ seconds: number; until: number } | null>(null);
  const repeat = state?.repeatMode ?? "off";

  useEffect(() => {
    pendingSeek.current = null;
    setScrubbing(false);
    setPosition(0);
    setDuration(0);
    setReady(false);
  }, [currentVideoId]);

  useEffect(() => {
    if (!currentVideoId) return;
    function sync() {
      const player = media?.current;
      if (!player?.getCurrentTime || !player.getDuration) return;
      const length = player.getDuration();
      const elapsed = player.getCurrentTime();
      if (Number.isFinite(length) && length > 0) setDuration(length);
      // YouTube continues reporting the old time briefly after a seek.
      const target = pendingSeek.current;
      if (target && (Math.abs(elapsed - target.seconds) < 2 || performance.now() >= target.until)) {
        pendingSeek.current = null;
      }
      if (!scrubbing && !pendingSeek.current && Number.isFinite(elapsed)) setPosition(Math.max(elapsed, 0));
      setReady(true);
      setVolume(player.getVolume?.() ?? 100);
      setMuted(player.isMuted?.() ?? false);
    }
    sync();
    const id = window.setInterval(sync, playing ? 350 : 750);
    return () => window.clearInterval(id);
  }, [media, currentVideoId, playing, scrubbing]);

  const silent = muted || volume === 0;
  const seek = (seconds: number) => {
    pendingSeek.current = { seconds, until: performance.now() + 1500 };
    setPosition(seconds);
    media?.current?.seekTo?.(seconds, true);
  };

  return (
    <div className="hs-transport">
      <div className="hs-progress">
        <input type="range" aria-label="Seek" min={0} max={duration} step={1} value={Math.min(position, duration)}
          disabled={!ready || !duration} style={progress(position, duration)}
          aria-valuetext={timestamp(position)}
          onPointerDown={() => setScrubbing(true)}
          onPointerCancel={() => setScrubbing(false)}
          onBlur={() => setScrubbing(false)}
          onChange={event => scrubbing ? setPosition(event.target.valueAsNumber) : seek(event.target.valueAsNumber)}
          onPointerUp={event => { setScrubbing(false); seek(event.currentTarget.valueAsNumber); }} />
        <span>{timestamp(position)}</span><span>{duration ? timestamp(duration) : "–:––"}</span>
      </div>
      <div className="hololive-player-controls" aria-label="Playback controls">
        <div className="hs-center">
          <button type="button" title="Shuffle" aria-pressed={Boolean(state?.shuffleEnabled)} className={state?.shuffleEnabled ? "active" : ""}
            onClick={() => void updateState({ shuffleEnabled: !state?.shuffleEnabled })}><Shuffle /></button>
          <button type="button" title="Previous" disabled={!canGoBack} onClick={() => void playNext(-1)}><SkipBack fill="currentColor" /></button>
          <button className="hs-play" type="button" title={playing ? "Pause" : "Play"} disabled={!currentVideoId}
            onClick={togglePlayPause}>{playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}</button>
          <button type="button" title="Next" disabled={!nextItem} onClick={() => void playNext(1)}><SkipForward fill="currentColor" /></button>
          <button type="button" title={"Repeat: " + repeat} className={repeat !== "off" ? "active" : ""}
            onClick={() => void updateState({ repeatMode: repeat === "off" ? "all" : repeat === "all" ? "one" : "off" })}>
            {repeat === "one" ? <Repeat1 /> : <Repeat />}
          </button>
        </div>
        <div className="hs-options">
          <div className="hs-volume">
            <button type="button" aria-label={silent ? "Unmute" : "Mute"} disabled={!ready} onClick={() => {
              if (silent) {
                if (!volume) { media?.current?.setVolume?.(50); setVolume(50); }
                media?.current?.unMute?.();
              } else media?.current?.mute?.();
              setMuted(!silent);
            }}>{silent ? <VolumeX /> : <Volume2 />}</button>
            <input type="range" min={0} max={100} value={muted ? 0 : volume} disabled={!ready}
              aria-label="Volume" style={progress(muted ? 0 : volume, 100)}
              onChange={event => {
                const value = event.target.valueAsNumber;
                media?.current?.setVolume?.(value);
                media?.current?.unMute?.();
                setMuted(false);
                setVolume(value);
              }} />
          </div>
          <div className="hs-modes">
            <button type="button" aria-pressed={Boolean(state?.autoplayEnabled)}
              className={"hololive-autoplay-toggle" + (state?.autoplayEnabled ? " active" : "")}
              title={"Autoplay: " + (state?.autoplayEnabled ? "on" : "off")}
              onClick={() => void updateState({ autoplayEnabled: !state?.autoplayEnabled })}>Auto</button>
            {layout !== "split" ?
              <button type="button" aria-label="Restore split view" onClick={() => onLayout("split")}>
                {layout === "browse" ? <PanelLeftOpen /> : <Minimize />}
              </button> :
              <button type="button" aria-label="Dock player" onClick={() => onLayout("browse")}><PanelBottom /></button>}
            {layout !== "watch" && <button type="button" aria-label="Expand video" onClick={() => onLayout("watch")}><Maximize /></button>}
          </div>
        </div>
      </div>
    </div>
  );
}
