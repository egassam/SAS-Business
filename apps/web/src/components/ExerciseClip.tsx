import { useEffect, useRef, useState } from "react";
import { VIDEO_SPACE_BYTES, gigabytes } from "@sas/core";
import { ApiError } from "../lib/api";
import { checkVideo, sendVideo } from "../lib/video";
import { fitness, type Exercise } from "../lib/workouts";
import { Alert } from "./Alert";
import { SendingVideo, VideoPlayer } from "./VideoPlayer";

/** The business's own video for an exercise (owner, 2026-12-23), played on the machine's page. */
export function ExerciseClip({ businessId, exercise, used, reload }: { businessId: string; exercise: Exercise; used: number; reload: (inBackground?: boolean) => Promise<void> }) {
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const working = exercise.clipState === "processing";
  const again = useRef(reload);
  again.current = reload;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void again.current(true).catch(() => undefined), 5000);
    return () => clearInterval(t);
  }, [working]);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await work();
      await reload();
      setMessage({ kind: "success", text });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Check your signal and try again." });
    } finally {
      setPercent(null);
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="clip-title">
      <h2 id="clip-title" style={{ margin: 0 }}>Your own video</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {exercise.clipUrl && <VideoPlayer key={exercise.clipUrl} src={exercise.clipUrl} name={exercise.name} />}
      <p className="hint" style={{ margin: 0 }}>
        Up to 1 minute. Anyone who scans the code can watch it, so leave members out. If you talk in it, write the same steps in "How to do it", for people who can't hear it.
      </p>
      <div role="status">
        {working ? <p style={{ margin: 0 }}>Getting the video ready. It takes a few minutes, and you can leave this page.</p> : exercise.clipState === "failed" ? <p className="error-text" style={{ margin: 0 }}>The last video didn't work. Please try it again.</p> : null}
      </div>
      {percent !== null && <SendingVideo percent={percent} />}
      <input
        ref={file}
        type="file"
        accept="video/*"
        className="visually-hidden"
        tabIndex={-1}
        aria-label="Choose a video"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f)
            void run(async () => {
              const problem = used >= VIDEO_SPACE_BYTES ? "The space for videos is full. Remove a video from another exercise first." : await checkVideo(f);
              if (problem) throw new ApiError(400, "invalid_input", problem);
              setPercent(0);
              await sendVideo(fitness.clipAt(businessId, exercise.id), f, setPercent);
              return "Video sent.";
            });
        }}
      />
      <div className="row">
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => file.current?.click()}>{exercise.clipUrl ? "Change video" : "Add a video"}</button>
        {(exercise.clipUrl || exercise.clipState) && (
          <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => window.confirm("Remove this video?") && void run(async () => (await fitness.removeClip(businessId, exercise.id), "Video removed."))}>
            Remove video
          </button>
        )}
      </div>
      <p className="hint" style={{ margin: 0 }}>All your workout videos use {gigabytes(used)} of {gigabytes(VIDEO_SPACE_BYTES)}.</p>
    </section>
  );
}
