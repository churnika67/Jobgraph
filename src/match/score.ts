import { DIMS, dot } from "./embed.js";

/**
 * How well a resume fits a job: the mean of the job's similarity to the resume's 3 closest passages
 * (cosine, -1 to 1). Also returns the closest passage, shown as the reason.
 */
export function fit(job: Float32Array, resume: Float32Array, k = 3): { score: number; best: number } {
  const n = resume.length / DIMS;
  const sims: number[] = [];
  let best = 0;
  for (let i = 0; i < n; i++) {
    sims.push(dot(job, resume, i * DIMS));
    if (sims[i] > sims[best]) best = i;
  }
  const top = [...sims].sort((a, b) => b - a).slice(0, k);
  return { score: top.reduce((s, x) => s + x, 0) / (top.length || 1), best };
}
