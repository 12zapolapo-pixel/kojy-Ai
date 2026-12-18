/**
 * Uploads a bot's .zip (up to 200 MB): the raw file is streamed to the API's
 * /uploads/zip (so it never sits in memory as base64), then
 * projects.uploadZip unpacks it into the bot with the usual permission checks.
 * `onProgress` gets 0..1 while the file is sent.
 */
import { trpcClient } from "./trpc";
import { useAuthStore } from "../state/authStore";

export const MAX_ZIP_MB = 200;
export const MAX_ZIP_BYTES = MAX_ZIP_MB * 1024 * 1024;

/** Why this file can't be uploaded, or null. */
export function zipProblem(file: File): string | null {
  if (!/\.zip$/i.test(file.name)) return "That isn't a .zip file.";
  if (file.size > MAX_ZIP_BYTES) return `That zip is over ${MAX_ZIP_MB} MB (it's ${Math.ceil(file.size / 1024 / 1024)} MB).`;
  if (file.size === 0) return "That zip is empty.";
  return null;
}

function sendFile(file: File, onProgress?: (p: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${import.meta.env.VITE_API_URL ?? "/api"}/uploads/zip`);
    const token = useAuthStore.getState().token;
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Content-Type", "application/zip");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body: { uploadId?: string; error?: string } = {};
      try { body = JSON.parse(xhr.responseText) as typeof body; } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.uploadId) resolve(body.uploadId);
      else reject(new Error(body.error ?? (xhr.status === 413 ? `That zip is over ${MAX_ZIP_MB} MB.` : `The upload failed (${xhr.status || "no answer"}). Try again.`)));
    };
    xhr.onerror = () => reject(new Error("The upload was cut off (connection lost). Try again."));
    xhr.send(file);
  });
}

/** Sends the zip and unpacks it into the bot; returns what projects.uploadZip returns. */
export async function uploadBotZip(projectId: string, file: File, onProgress?: (p: number) => void) {
  const problem = zipProblem(file);
  if (problem) throw new Error(problem);
  const uploadId = await sendFile(file, onProgress);
  onProgress?.(1);
  return trpcClient.projects.uploadZip.mutate({ id: projectId, uploadId });
}
