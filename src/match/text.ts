// What gets embedded. Job postings open with company boilerplate that says nothing about the role,
// so the job text is the title plus the parts that describe the work and who they want.

const ROLE = /(about the role|the role|role overview|summary|responsibilities|what you(?:'|’)ll do|what you will do|in this role|your impact|the opportunity)\s*:?/i;
const WANT = /(qualifications|requirements|what you(?:'|’)ll bring|you have|you might be|about you|who you are|what we(?:'|’)re looking for|you should have|we(?:'|’)d love to hear from you if)\s*:?/i;

function section(text: string, re: RegExp): { start: number; end: number } | null {
  const m = re.exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

export function jobText(title: string, description: string): string {
  const d = description.replace(/\s+/g, " ").trim();
  const role = section(d, ROLE), want = section(d, WANT);
  const parts: string[] = [];
  // The role part stops where the "what we want" part starts, so nothing is repeated.
  if (role) parts.push(d.slice(role.end, Math.min(role.end + 500, want && want.start > role.end ? want.start : Infinity)).trim());
  if (want) parts.push(d.slice(want.end, want.end + 700).trim());
  const body = parts.filter(Boolean).join(" ") || d.slice(0, 1000);
  return `${title}. ${body}`.slice(0, 1300);
}

/**
 * Splits a resume into short passages (a bullet or a few lines each), so one strong line is not
 * averaged away by the rest of the page. Contact lines and headings are dropped.
 */
export function resumeChunks(text: string, max = 40): string[] {
  const lines = text.split(/\n+|(?<=\.)\s+(?=[•\-–▪●]\s)|\s+[•▪●]\s+/).map((l) => l.replace(/^[•\-–▪●*]\s*/, "").trim());
  const chunks: string[] = [];
  let cur = "";
  for (const l of lines) {
    if (l.length < 25 && !cur) continue; // headings, names
    if (/@|https?:\/\/|linkedin\.com|github\.com|\+?\d[\d\s().-]{8,}\d/.test(l) && l.length < 120) continue; // contact line
    cur = cur ? `${cur} ${l}` : l;
    if (cur.length >= 120) { chunks.push(cur.slice(0, 400)); cur = ""; }
  }
  if (cur.length >= 40) chunks.push(cur.slice(0, 400));
  return chunks.slice(0, max);
}
