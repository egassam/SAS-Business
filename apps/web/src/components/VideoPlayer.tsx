import { useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api";

/**
 * A video that's fetched only when someone taps Play (it costs data), and plays from the page's memory: it has no address
 * of its own to share, and it's let go when the screen closes.
 */
export function VideoPlayer({ src, name, play = "Play the video" }: { src: string; name: string; play?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | string>("idle");
  const video = useRef<HTMLVideoElement>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), [src]);
  useEffect(() => {
    if (!url) return;
    video.current?.focus();
    return () => URL.revokeObjectURL(url);
  }, [url]);

  async function load() {
    setState("loading");
    stop.current = new AbortController();
    try {
      const res = await fetch(src, { credentials: "same-origin", headers: { "x-sas-request": "1" }, signal: stop.current.signal });
      if (!res.ok) throw new ApiError(res.status, "error", res.status === 404 ? "That video isn't there any more." : res.status === 429 ? "Too many videos at once. Please wait a minute." : "The video didn't open. Try again.");
      setUrl(URL.createObjectURL(await res.blob()));
      setState("idle");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setState(err instanceof ApiError ? err.message : "The video didn't open. Check your signal and try again.");
    }
  }
  if (url) return <video ref={video} className="workout-video" src={url} controls autoPlay playsInline tabIndex={0} aria-label={name} />;
  return (
    <>
      <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" aria-disabled={state === "loading"} onClick={() => state !== "loading" && void load()}>
        {state === "loading" ? "Opening…" : play}
        <span className="visually-hidden">: {name}</span>
      </button>
      {state !== "idle" && state !== "loading" && <p className="error-text" role="alert" style={{ margin: 0 }}>{state}</p>}
    </>
  );
}

/** How far along a video being sent is. */
export function SendingVideo({ percent }: { percent: number }) {
  return (
    <div>
      <p id="sending-video" role="status" style={{ margin: "0 0 0.35rem" }}>{percent < 100 ? "Sending the video. Keep this page open." : "Checking the video…"}</p>
      <progress className="video-progress" aria-labelledby="sending-video" max={100} value={percent} />
    </div>
  );
}
