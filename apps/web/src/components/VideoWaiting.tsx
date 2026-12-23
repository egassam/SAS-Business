import { Link } from "react-router";

/** At the top of the Schedule: form-check videos waiting for the person signed in. */
export function VideoWaiting({ n }: { n: number }) {
  if (!n) return null;
  return (
    <section className="alert alert-info stack" aria-label="Videos to answer">
      <span><span aria-hidden="true">🎥 </span><strong>{n === 1 ? "One video is waiting for your answer." : `${n} videos are waiting for your answer.`}</strong></span>
      <Link className="btn" style={{ justifySelf: "start" }} to="/workouts">Answer videos</Link>
    </section>
  );
}
