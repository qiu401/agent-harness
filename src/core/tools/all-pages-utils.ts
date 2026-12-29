/** Rank previously fetched URLs for the one-shot all_pages directory retry. */
export function rankAllPagesRetryCandidates(steps: Array<any>, limit = 2): string[] {
  const candidates = new Map<string, { score: number }>();
  for (const step of steps || []) {
    if (!/^tool:web_fetch/i.test(step.action || "")) continue;
    const url = String((step.args && step.args.url) || "").trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const rec = candidates.get(url) || { score: 0 };
    rec.score += 1;
    if (step.args && step.args.all_pages) rec.score += 5;
    if (/【自动抓取分页名录不完整】/.test(step.observation || "")) rec.score += 4;
    const head = `${url}\n${String(step.observation || "").slice(0, 600)}`;
    if (/免费开放|免费博物馆|名录|列表|博物馆|index\.html|list/i.test(head)) rec.score += 3;
    candidates.set(url, rec);
  }
  return [...candidates.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, Math.max(0, limit))
    .map(([url]) => url);
}
