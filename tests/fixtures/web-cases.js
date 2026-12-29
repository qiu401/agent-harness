/* Independent public-source practice only. Expected answers/URLs are never sent to the Agent.
 * Sources independently checked 2026-12-28; static historical/technical facts, not teacher questions. */
const make = (id, family, prompt, source, acceptExact) => ({
  id, family, prompt, sources: Array.isArray(source) ? source : [source],
  expectedAnswer: acceptExact[0], acceptExact, localMaterial: false
});
module.exports = [
  make("WEB-001","英文历史定位","According to NASA's mission summary, what is the English name of the lunar region in which Apollo 11 landed? Give only the region name.",
    "https://nssdc.gsfc.nasa.gov/planetary/lunar/apollo11info.html", ["Sea of Tranquility","Mare Tranquillitatis","Mare Tranquillitatis (Sea of Tranquility)","Sea of Tranquillity"]),
  make("WEB-002","排除条件","According to ESA, the Philae lander first touched down at Agilkia, but that was not its final resting site. What is the name of the location where it eventually came to rest? Name only.",
    "https://www.esa.int/articles/about-us/directorates/science/rosetta/philae-found", ["Abydos"]),
  make("WEB-003","历史日期","世界卫生大会通过全球消灭天花宣言 WHA33.3 的日期是什么？只输出 YYYY-MM-DD。",
    "https://www.who.int/publications/i/item/WHA33-3", ["1980-05-08"]),
  make("WEB-004","官方精确标题","What is the complete title of RFC 8259? Provide the title only, excluding its RFC number.",
    "https://www.rfc-editor.org/rfc/rfc8259", ["The JavaScript Object Notation (JSON) Data Interchange Format"]),
  make("WEB-005","官方数值","According to NIST CODATA, give the exact numerical value of the speed of light in vacuum in m/s. Only output the integer without separators.",
    "https://physics.nist.gov/cuu/Constants/Value/c.html", ["299792458"]),
  make("WEB-006","期间统计","联合国在1945年成立时拥有多少个创始会员国？只输出整数。",
    "https://www.un.org/en/about-us/growth-in-un-membership", ["51"]),
  make("WEB-007","跨领域多跳","In 2012 CERN confirmed the existence of a field that gives mass to elementary particles. In what year had that field originally been proposed, according to CERN's Higgs boson explanation? Give only the year.",
    "https://home.cern/science/physics/higgs-boson", ["1964"]),
  make("WEB-008","论文作者","What is the first author's full English name on the arXiv paper 1706.03762? Only the author's name.",
    "https://arxiv.org/abs/1706.03762", ["Ashish Vaswani"]),
  make("WEB-009","规范状态码","According to RFC 6585, which HTTP status code indicates that a client has sent too many requests in a given amount of time? Output only the three-digit code.",
    "https://www.rfc-editor.org/rfc/rfc6585.html", ["429"]),
  make("WEB-010","机构档案","According to the Library of Congress copyright blog, which book was the first item registered under the US federal copyright law in 1790? Give the English title only.",
    "https://blogs.loc.gov/copyright/2022/09/find-u-s-history-in-copyright/", ["Philadelphia Spelling Book","The Philadelphia Spelling Book"]),
  make("WEB-011","世界遗产年份","联合国教科文组织世界遗产编号154的遗产是哪一年列入《世界遗产名录》的？只输出年份。",
    "https://whc.unesco.org/en/list/154", ["1981"]),
  make("WEB-012","跨来源计算","查联合国官网的1945年创始会员国数，以及 NASA Apollo 11 返回地球日期中的日（7月的第几天）。求两数的乘积。仅输出整数。",
    ["https://www.un.org/en/about-us/growth-in-un-membership","https://nssdc.gsfc.nasa.gov/planetary/lunar/apollo11info.html"], ["1224"]),
];
