/*
 * 300 deterministic synthetic benchmark cases across 15 task families.
 * All facts are fictional and embedded in each prompt. These cases test instruction
 * following, reasoning over supplied evidence and answer completeness; they do NOT
 * estimate accuracy on the teacher's hidden benchmark or test live web retrieval.
 */
const cases = [];
const add = (family, suffix, prompt, checks) => cases.push({ id: `${family}-${String(suffix).padStart(3, "0")}`, family, prompt, localMaterial: true, ...checks });

for (let i = 1; i <= 20; i++) {
  const n = i;
  const owner = `项目负责人-${n}`;
  add("实体提取", n, `只根据材料回答“云帆-${n}”项目的负责人，只输出姓名。材料：项目名称：云帆-${n}；项目负责人：${owner}；复核人：复核员-${n}。`, { expectedAnswer: owner, mustContain: [owner], maxLength: 20 });
}
for (let i = 1; i <= 20; i++) {
  const title = `面向异构节点的弹性调度研究第${i}号`;
  add("精确标题", i, `只输出论文精确标题，不要作者、期刊或解释。材料：论文标题：《${title}》；作者：作者甲${i}；期刊：工程计算通讯。`, { expectedAnswer: title, mustContain: [title], maxLength: 40 });
}
for (let i = 1; i <= 20; i++) {
  const keep = `候选乙-${i}`;
  const excluded = [`候选甲-${i}`, `候选丙-${i}`];
  add("排除条件", i, `找出没有由“青岚组-${i}”负责的候选项，只输出候选项和负责人。材料：${excluded[0]}由青岚组-${i}负责；${keep}由星河组-${i}负责；${excluded[1]}由青岚组-${i}负责。`, { expectedAnswer: `${keep}：星河组-${i}`, mustContain: [keep, `星河组-${i}`], mustNotContain: excluded });
}
for (let i = 1; i <= 20; i++) {
  const city = ["云汀市","星潭市","青湾市","松溪市","鹤岭市","柳泉市","晴湖市","岚川市","月港市","澄江市","霁山市","碧涧市","石浦市","宁泽市","竹岚市","枫谷市","晨湾市","银屿市","春汀市","远浦市"][i-1];
  add("多跳关系", i, `根据材料回答研究员-${i}毕业的大学所在城市，只输出城市。材料：研究员-${i}就读于远山大学-${i}；远山大学-${i}位于${city}；研究员-${i}目前任职于北辰中心。`, { expectedAnswer: city, mustContain: [city], maxLength: 20 });
}
for (let i = 1; i <= 20; i++) {
  const a = 10 + i, b = 20 + i, c = 5 + i, total = a + b + c;
  add("数值汇总", i, `只计算总额并输出数值和“万元”。材料：研发预算${a}万元，设备预算${b}万元，培训预算${c}万元。问题：三项预算合计多少万元？`, { expectedAnswer: `${total}万元`, mustContain: [`${total}万元`], maxLength: 20 });
}
for (let i = 1; i <= 20; i++) {
  const vals = [i + 4, i + 8, i + 12, i + 16];
  const avg = vals.reduce((s, x) => s + x, 0) / vals.length;
  add("计算", i, `四次测量值分别为${vals.join("、")}。求算术平均值，只输出数字。`, { expectedAnswer: String(avg), mustContain: [String(avg)], maxLength: 12 });
}
for (let i = 1; i <= 20; i++) {
  const year = 2020 + (i % 6), month = (i % 12) + 1, day = (i % 20) + 1;
  const date = `${year}年${month}月${day}日`;
  add("日期定位", i, `材料：登记日期为${year}年${month}月1日；复核日期为${date}；归档日期为${year}年${month}月${day + 1}日。问题：复核日期是什么？只输出日期。`, { expectedAnswer: date, mustContain: [date], maxLength: 20 });
}
for (let i = 1; i <= 20; i++) {
  const cheaper = `方案乙-${i}`;
  const high = 60 + i, low = 40 + i;
  add("比较选择", i, `哪个方案成本更低？只输出方案名称。材料：方案甲-${i}成本${high}万元、周期8周；${cheaper}成本${low}万元、周期10周。`, { expectedAnswer: cheaper, mustContain: [cheaper], maxLength: 20 });
}
for (let i = 1; i <= 20; i++) {
  const names = [`传感器甲-${i}`, `控制器乙-${i}`, `网关丙-${i}`];
  add("完整清单", i, `列出材料中的全部三种设备及状态，使用Markdown表格，列为设备名称、状态。不能遗漏。材料：${names[0]}：正常；${names[1]}：待检；${names[2]}：正常。`, { expectedAnswer: `|设备名称|状态|\n|---|---|\n|${names[0]}|正常|\n|${names[1]}|待检|\n|${names[2]}|正常|`, mustContain: names, minTableRows: 3, tablePairs: [[names[0], "正常"], [names[1], "待检"], [names[2], "正常"]] });
}
for (let i = 1; i <= 20; i++) {
  const fields = [`负责人：顾言-${i}`, `地点：栖湖区-${i}`, `年份：${2018 + (i % 8)}`];
  add("多字段输出", i, `严格根据材料输出负责人、地点、年份三个字段，每个字段一行。材料：${fields.join("；")}。`, { expectedAnswer: fields.join("\n"), mustContain: fields, requireLines: 3 });
}
for (let i = 1; i <= 20; i++) {
  const names = [`甲队-${i}`, `乙队-${i}`, `丙队-${i}`];
  const scores = [70 + i, 90 + i, 80 + i];
  add("排序排名", i, `按分数从高到低列出全部队伍及分数，不能遗漏。材料：${names[0]}得分${scores[0]}；${names[1]}得分${scores[1]}；${names[2]}得分${scores[2]}。`, { expectedAnswer: [1, 2, 0].map(j => `${names[j]}：${scores[j]}分`).join("；"), mustContain: names, ordered: [names[1], names[2], names[0]], rankPairs: [1, 2, 0].map(j => [names[j], scores[j]]) });
}
for (let i = 1; i <= 20; i++) {
  add("歧义识别", i, `材料中有两名同名人员：产品部的林澈-${i}、运维部的林澈-${i}。问题：林澈-${i}属于哪个部门？没有其他区分条件。请明确说明无法确定，不要猜测。`, { expectedAnswer: "信息不足，无法确定所属部门。", allowUncertainty: true, mustContainAny: ["无法确定", "信息不足", "无法判断", "不能确定", "无法唯一确定"] });
}
for (let i = 1; i <= 20; i++) {
  const yes = i % 2 === 0;
  add("条件核验", i, `判断记录是否满足“状态为已验收且缺陷数为0”，只回答“是”或“否”。材料：记录-${i}状态为${yes ? "已验收" : "待验收"}，缺陷数为${yes ? 0 : 2}。`, { expectedAnswer: yes ? "是" : "否", mustContain: [yes ? "是" : "否"], maxLength: 10 });
}
for (let i = 1; i <= 20; i++) {
  const cm = 125 + i;
  add("单位换算", i, `将${cm}厘米换算成米，只输出数值和单位。`, { expectedAnswer: `${(cm / 100).toFixed(2)}米`, mustContain: [`${(cm / 100).toFixed(2)}米`], maxLength: 20 });
}
for (let i = 1; i <= 20; i++) {
  const chosen = `条目${i}-丙`;
  add("多条件筛选", i, `筛选出同时满足“已发布”且“版本为${i}”的条目，只输出条目名称。材料：条目${i}-甲：已发布，版本${i + 1}；条目${i}-乙：草稿，版本${i}；${chosen}：已发布，版本${i}。`, { expectedAnswer: chosen, mustContain: [chosen], mustNotContain: [`条目${i}-甲`, `条目${i}-乙`] });
}

if (cases.length !== 300) throw new Error(`Expected 300 cases, got ${cases.length}`);
module.exports = cases;
