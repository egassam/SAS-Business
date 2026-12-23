import { VIDEO_TOO_BIG, videoProblem } from "@sas/core";
import { ApiError } from "./api";

/** How long a chosen video is, or null when this browser can't tell (the server checks again). */
function secondsOf(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (s: number | null) => {
      clearTimeout(timer);
      v.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(s);
    };
    const timer = setTimeout(() => done(null), 5000);
    v.preload = "metadata";
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
    v.onerror = () => done(null);
    v.src = url;
  });
}

/** What's wrong with a chosen video, checked before sending a big file over a phone's data. */
export async function checkVideo(file: File): Promise<string | null> {
  return videoProblem({ bytes: file.size }) ?? videoProblem({ bytes: file.size, seconds: await secondsOf(file) });
}

/** Sends a video as it is, saying how far along it is (0 to 100). XMLHttpRequest, because fetch can't say. */
export function sendVideo(url: string, file: File, onProgress: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("x-sas-request", "1");
    x.setRequestHeader("content-type", file.type.startsWith("video/") ? file.type : "video/mp4");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) return resolve();
      let data: { error?: string; message?: string } = {};
      try {
        data = JSON.parse(x.responseText) as typeof data;
      } catch {
        // Not from the app itself.
      }
      reject(new ApiError(x.status, data.error ?? "error", data.message ?? (x.status === 413 ? VIDEO_TOO_BIG : "The video didn't send. Please try again.")));
    };
    x.onerror = () => reject(new TypeError("The video didn't send. Check your signal and try again."));
    x.send(file);
  });
}
