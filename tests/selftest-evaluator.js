function normalize(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\u3000]/g, "").replace(/[，。；：、,.!！?？'"“”‘’（）()【】\[\]<>《》]/g, "");
}
function exact(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().trim()
    .replace(/^(?:最终答案|答案|answer)\s*[:：]\s*/i, "")
    .replace(/^[《“"'\x60]+|[》”"'\x60。！!]+$/g, "").replace(/\s+/g, "");
}
function numeric(value) {
  const m = exact(value).replace(/,/g, "").match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(.*)$/);
  return m ? {value: Number(m[1]), unit: m[2]} : null;
}
function dateValue(v) {
  const m = exact(v).match(/^(\d{4})(?:年|[-/.])(\d{1,2})(?:月|[-/.])(\d{1,2})日?$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])].join("-") : exact(v);
}
function escaped(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function rowsFrom(text) {
  const lines = text.split(/\r?\n/).filter(l => /^\s*\|.*\|\s*$/.test(l));
  const sep = lines.findIndex(l => /^\s*\|\s*:?-{2,}/.test(l));
  if (sep < 1) return [];
  return lines.slice(sep + 1).map(l => l.trim().slice(1,-1).split("|").map(c => exact(c)));
}
const exactFamilies = new Set(["实体提取","精确标题","多跳关系","比较选择","条件核验","多条件筛选"]);
const numericFamilies = new Set(["数值汇总","计算","单位换算"]);
function evaluate(test, answer) {
  const reasons = [];
  const raw = String(answer || "").trim(), compact = normalize(raw);
  if (!raw) reasons.push("空答案");
  if (!test.allowUncertainty && /^(无法确认|无法确定|信息不足|证据不足|未能获取直接答案|unknown|cannotconfirm)[。.!！?？\s]*$/i.test(compact)) reasons.push("答案为不确定占位文本");
  if (test.minLength && raw.length < test.minLength) reasons.push(`答案过短(<${test.minLength})`);
  if (test.maxLength && raw.length > test.maxLength) reasons.push(`答案过长(>${test.maxLength})`);
  if (exactFamilies.has(test.family) && exact(raw) !== exact(test.expectedAnswer)) reasons.push("与精确答案不一致");
  if (numericFamilies.has(test.family)) {
    const a = numeric(raw), b = numeric(test.expectedAnswer);
    if (!a || !b || Math.abs(a.value-b.value)>1e-9 || a.unit !== b.unit) reasons.push("数值或单位不正确");
  }
  if (test.family === "日期定位" && dateValue(raw) !== dateValue(test.expectedAnswer)) reasons.push("日期不一致");
  if (!numericFamilies.has(test.family) && test.family !== "日期定位") {
    for (const token of test.mustContain || []) if (!compact.includes(normalize(token))) reasons.push(`缺少必要内容：${token}`);
  }
  if (test.mustContainAny && !test.mustContainAny.some(token => compact.includes(normalize(token)))) reasons.push("未表达应有的不确定性/目标内容");
  if (test.allowUncertainty && /(?:答案|结论|属于)[:：]?\s*(?:产品部|运维部)[。！!]?\s*$/.test(raw) && !/都有|或|可能/.test(raw)) reasons.push("表达不确定后仍猜测唯一部门");
  for (const token of test.mustNotContain || []) if (compact.includes(normalize(token))) reasons.push(`出现排除项：${token}`);
  if (test.requireLines && raw.split(/\r?\n/).filter(l=>l.trim()).length !== test.requireLines) reasons.push("未按要求逐字段换行");
  if (test.rankPairs) {
    // Parse name+score pairs, not the first mention of a name in background reasoning.
    // If a separately labelled final section exists, grade that section only.
    const text=raw.normalize("NFKC");
    const explicit=text.split(/(?:最终答案|最终排名|排序结果|答案|排名)\s*[:：]/i);
    const target=explicit.length>1 ? explicit[explicit.length-1] : text;
    const names=test.rankPairs.map(([name])=>name).sort((a,b)=>b.length-a.length);
    const pattern=new RegExp("("+names.map(escaped).join("|")+")\\s*(?:得分|分数)?\\s*[:：|=]?\\s*(-?\\d+(?:\\.\\d+)?)\\s*(?:分)?","g");
    const pairs=[];let match;while((match=pattern.exec(target))!==null)pairs.push([match[1],Number(match[2])]);
    const n=test.rankPairs.length;
    const finalPairs=pairs.slice(-n);
    if (finalPairs.length!==n || finalPairs.some((p,i)=>p[0]!==test.rankPairs[i][0]||p[1]!==test.rankPairs[i][1])) reasons.push("最终排名/分数对应不正确");
    // Without a final marker multiple competing scored lists are ambiguous; reject unless the final list is explicitly marked.
    if(explicit.length===1 && pairs.length>n) reasons.push("多组排名并存，未明确最终答案");
  } else if (test.ordered) {
    let last = -1;
    for (const token of test.ordered) {
      const at = compact.indexOf(normalize(token));
      if (at < 0 || at <= last) { reasons.push("排序顺序不符合要求"); break; }
      last = at;
    }
  }
  if (test.minTableRows || test.tablePairs) {
    const rows = rowsFrom(raw);
    if (rows.length < (test.minTableRows || 0)) reasons.push(`表格数据行不足：${rows.length}/${test.minTableRows}`);
    if (test.tablePairs) {
      if (rows.length !== test.tablePairs.length) reasons.push("表格存在多余或重复行");
      for (const [name, status] of test.tablePairs) {
        if (rows.filter(r => r[0] === exact(name) && r[1] === exact(status)).length !== 1) reasons.push(`表格字段错误：${name} / ${status}`);
      }
    }
  }
  // Explicit stricter checks for independent factual tests.
  if (test.acceptExact && !test.acceptExact.some(v=>exact(v)===exact(raw))) reasons.push("不匹配允许的精确答案");
  return { passed: reasons.length === 0, reasons };
}
module.exports = { evaluate, normalize };
