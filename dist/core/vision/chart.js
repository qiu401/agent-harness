"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareChartFromUrl = exports.compareBlueOrangeChart = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const pngjs_1 = require("pngjs");
const jpeg_js_1 = __importDefault(require("jpeg-js"));
const proxy_1 = require("../proxy");
function decodeImage(buf) {
    try {
        if (buf.length > 8 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
            const png = pngjs_1.PNG.sync.read(buf);
            return { width: png.width, height: png.height, data: png.data };
        }
    }
    catch {
        /* 尝试 JPEG */
    }
    try {
        if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
            const img = jpeg_js_1.default.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 });
            return { width: img.width, height: img.height, data: img.data };
        }
    }
    catch {
        /* 解码失败 */
    }
    try {
        const png = pngjs_1.PNG.sync.read(buf);
        return { width: png.width, height: png.height, data: png.data };
    }
    catch {
        return null;
    }
}
function rgbHsv(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    if (d > 0) {
        if (max === r)
            h = ((g - b) / d) % 6;
        else if (max === g)
            h = (b - r) / d + 2;
        else
            h = (r - g) / d + 4;
        h *= 60;
        if (h < 0)
            h += 360;
    }
    return { h, s: max === 0 ? 0 : d / max, v: max / 255 };
}
function classify(r, g, b) {
    const { h, s, v } = rgbHsv(r, g, b);
    if (s < 0.35 || v < 0.3)
        return null;
    if (h >= 190 && h <= 255)
        return "blue";
    if (h >= 5 && h <= 45)
        return "orange";
    return null;
}
/** 对某一列，找出指定颜色像素的 y 聚类中心（相邻像素合并成一条线） */
function colorClusters(img, x, color) {
    const ys = [];
    for (let y = 0; y < img.height; y++) {
        const i = (y * img.width + x) * 4;
        const r = img.data[i];
        const g = img.data[i + 1];
        const b = img.data[i + 2];
        if (img.data[i + 3] < 80)
            continue;
        if (classify(r, g, b) === color)
            ys.push(y);
    }
    if (ys.length === 0)
        return [];
    const clusters = [];
    let cur = [ys[0]];
    for (let i = 1; i < ys.length; i++) {
        if (ys[i] - ys[i - 1] <= 3)
            cur.push(ys[i]);
        else {
            clusters.push(cur);
            cur = [ys[i]];
        }
    }
    clusters.push(cur);
    return clusters
        .filter((c) => c.length >= 1)
        .map((c) => c.reduce((a, b) => a + b, 0) / c.length);
}
/**
 * 从右往左连续追踪一条曲线：每一列选离上一列最近的聚类，
 * 避免图例里的同色小线段把左边几列带偏。
 */
function trackCurve(img, color, fallbackStartY) {
    const result = new Array(img.width).fill(null);
    let prevY = null;
    // 找到最右列存在的曲线位置：取该列最下方/最长的聚类作为起点（曲线通常在图例下方）
    for (let x = img.width - 1; x >= 0; x--) {
        const clusters = colorClusters(img, x, color);
        if (clusters.length === 0)
            continue;
        if (prevY === null) {
            // 从最右侧开始：若有多个，优先选靠下的（图例一般在上方）
            prevY = clusters[clusters.length - 1];
            result[x] = prevY;
            continue;
        }
        let best = clusters[0];
        let bestDist = Math.abs(best - prevY);
        for (const c of clusters) {
            const d = Math.abs(c - prevY);
            if (d < bestDist) {
                best = c;
                bestDist = d;
            }
        }
        // 允许一定斜率跳变；跳太远说明该列只是图例/文字或曲线中断
        if (bestDist <= Math.max(12, img.height * 0.06)) {
            result[x] = best;
            prevY = best;
        }
    }
    return result;
}
/**
 * 找到坐标轴边框（matplotlib 默认四边都有深色细线）。
 * 横轴 0 点通常位于左边框，而不是第一段折线的起点（例如数据从 epoch=1 开始画）。
 */
function detectPlotBounds(img) {
    const darkCols = [];
    for (let x = 0; x < img.width; x++) {
        let dark = 0;
        for (let y = 0; y < img.height; y++) {
            const i = (y * img.width + x) * 4;
            const r = img.data[i];
            const g = img.data[i + 1];
            const b = img.data[i + 2];
            // 坐标轴/边框是深灰或黑色（RGB 接近且较暗）
            if (r < 175 && g < 175 && b < 175 && Math.abs(r - g) < 22 && Math.abs(g - b) < 22)
                dark++;
        }
        if (dark > img.height * 0.32)
            darkCols.push(x);
    }
    if (darkCols.length < 2)
        return null;
    // 合并连续列，取每条竖直边框的平均 x
    const groups = [];
    let cur = [darkCols[0]];
    for (let i = 1; i < darkCols.length; i++) {
        if (darkCols[i] - darkCols[i - 1] <= 3)
            cur.push(darkCols[i]);
        else {
            groups.push(cur);
            cur = [darkCols[i]];
        }
    }
    groups.push(cur);
    const centers = groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
    if (centers.length < 2)
        return null;
    const left = centers[0];
    const right = centers[centers.length - 1];
    if (right - left < img.width * 0.3)
        return null;
    return { left, right };
}
function validRange(track) {
    let left = -1;
    let right = -1;
    let count = 0;
    for (let x = 0; x < track.length; x++) {
        if (track[x] !== null) {
            if (left < 0)
                left = x;
            right = x;
            count++;
        }
    }
    return { left, right, count };
}
function sampleAt(track, x) {
    const xi = Math.round(x);
    for (let d = 0; d <= 3; d++) {
        if (xi - d >= 0 && track[xi - d] !== null)
            return track[xi - d];
        if (xi + d < track.length && track[xi + d] !== null)
            return track[xi + d];
    }
    return null;
}
/** 找到横轴底边框下方的小刻度线，返回刻度中心的 x 坐标。 */
function detectXAxisTicks(img) {
    const rows = [];
    for (let y = Math.floor(img.height * 0.35); y < img.height; y++) {
        let dark = 0;
        for (let x = 0; x < img.width; x++) {
            const i = (y * img.width + x) * 4;
            const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
            if (img.data[i + 3] >= 80 && r < 175 && g < 175 && b < 175 && Math.abs(r - g) < 22 && Math.abs(g - b) < 22)
                dark++;
        }
        if (dark > img.width * 0.25)
            rows.push(y);
    }
    if (!rows.length)
        return [];
    const yb = Math.max(...rows);
    const cols = [];
    for (let x = 0; x < img.width; x++) {
        let hit = false;
        for (let dy = 2; dy <= 5 && yb + dy < img.height; dy++) {
            const i = ((yb + dy) * img.width + x) * 4;
            const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
            if (img.data[i + 3] >= 80 && r < 175 && g < 175 && b < 175 && Math.abs(r - g) < 22 && Math.abs(g - b) < 22) {
                hit = true;
                break;
            }
        }
        if (hit)
            cols.push(x);
    }
    const groups = [];
    let cur = [];
    for (const x of cols) {
        if (!cur.length || x - cur[cur.length - 1] <= 2)
            cur.push(x);
        else {
            groups.push(cur);
            cur = [x];
        }
    }
    if (cur.length)
        groups.push(cur);
    return groups
        .filter((g) => g.length >= 1 && g.length <= 7)
        .map((g) => g.reduce((a, b) => a + b, 0) / g.length)
        .sort((a, b) => a - b);
}
function median(nums) {
    const a = nums.slice().sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)] || 0;
}
/** 合并两条曲线的转折点间距：折线每个数据点（epoch）通常是一个明显拐点。 */
function estimateCurvePointGap(tracks) {
    const gaps = [];
    for (const track of tracks) {
        let first = -1, last = -1;
        for (let x = 0; x < track.length; x++)
            if (track[x] !== null) {
                if (first < 0)
                    first = x;
                last = x;
            }
        if (first < 0 || last - first < 30)
            continue;
        const ys = [];
        let prev = track[first];
        for (let x = first; x <= last; x++) {
            if (track[x] !== null)
                prev = track[x];
            ys.push(prev);
        }
        const pts = ys.map((y, i) => {
            const win = [];
            for (let j = Math.max(0, i - 2); j <= Math.min(ys.length - 1, i + 2); j++)
                win.push(ys[j]);
            return [first + i, median(win)];
        });
        const rdp = (arr, eps) => {
            if (arr.length < 3)
                return arr;
            const a = arr[0], b = arr[arr.length - 1];
            const dx = b[0] - a[0], dy = b[1] - a[1];
            const len = Math.hypot(dx, dy) || 1;
            let md = 0, idx = 0;
            for (let i = 1; i < arr.length - 1; i++) {
                const d = Math.abs(dy * (arr[i][0] - a[0]) - dx * (arr[i][1] - a[1])) / len;
                if (d > md) {
                    md = d;
                    idx = i;
                }
            }
            if (md > eps)
                return rdp(arr.slice(0, idx + 1), eps).slice(0, -1).concat(rdp(arr.slice(idx), eps));
            return [a, b];
        };
        const verts = rdp(pts, 1.2);
        for (let i = 1; i < verts.length; i++) {
            const d = verts[i][0] - verts[i - 1][0];
            if (d >= 3 && d <= 80)
                gaps.push(d);
        }
    }
    return median(gaps);
}
function inferMaxEpoch(ocrText, xLeft, xRight, img, tracks) {
    // 优先用坐标轴刻度线 + 曲线拐点间距推断横轴终点（不依赖 OCR 是否读出数字）。
    const ticks = detectXAxisTicks(img);
    if (ticks.length >= 3) {
        const tickGaps = [];
        for (let i = 1; i < ticks.length; i++)
            tickGaps.push(ticks[i] - ticks[i - 1]);
        const tickSpacing = median(tickGaps);
        const pointGap = estimateCurvePointGap(tracks);
        if (tickSpacing > 5 && pointGap > 3) {
            const rawStep = tickSpacing / pointGap;
            const niceSteps = [1, 2, 5, 10, 20, 25, 50, 100];
            let step = niceSteps[0];
            for (const n of niceSteps)
                if (Math.abs(n - rawStep) < Math.abs(step - rawStep))
                    step = n;
            const tickMax = step * (ticks.length - 1);
            if (tickMax >= 3 && tickMax <= 200) {
                return { xMax: Math.min(120, tickMax), confident: true };
            }
        }
    }
    // 再降级到 OCR 刻度文字。
    // 先去掉小数刻度（0.90/0.80 等纵轴标签），避免被误当成横轴刻度 90/80。
    const cleaned = (ocrText || "").replace(/\d+[.．]\d+/g, " ");
    const nums = [];
    const re = /\b(\d{1,2})\b/g;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
        const n = Number(m[1]);
        if (n >= 5 && n <= 120)
            nums.push(n);
    }
    const geo = Math.max(5, Math.min(60, Math.round(Math.max(1, (xRight - xLeft) / 18))));
    const uniq = Array.from(new Set(nums)).sort((a, b) => a - b);
    if (uniq.length === 0)
        return { xMax: geo, confident: false };
    const max = uniq[uniq.length - 1];
    // OCR 有时只认出一个中间刻度（如 0,10,20,30 中只认出 10）。
    if (uniq.length < 2 && max > 0 && geo / max > 1.5) {
        return { xMax: Math.max(max, Math.min(60, Math.round(geo / 5) * 5)), confident: false };
    }
    return { xMax: max, confident: uniq.length >= 2 };
}
/** 分析图片中的蓝/橙双折线；不像双曲线图时返回 null */
function compareBlueOrangeChart(buf, ocrText, xMaxOverride) {
    const img = decodeImage(buf);
    if (!img || img.width < 120 || img.height < 80)
        return null;
    // 统计两种颜色的像素量，太少说明不是目标对比图
    let bluePixels = 0;
    let orangePixels = 0;
    for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i + 3] < 80)
            continue;
        const c = classify(img.data[i], img.data[i + 1], img.data[i + 2]);
        if (c === "blue")
            bluePixels++;
        else if (c === "orange")
            orangePixels++;
    }
    if (bluePixels < 80 || orangePixels < 80)
        return null;
    const blueTrack = trackCurve(img, "blue", img.height * 0.5);
    const orangeTrack = trackCurve(img, "orange", img.height * 0.5);
    const br = validRange(blueTrack);
    const or = validRange(orangeTrack);
    if (br.count < img.width * 0.15 || or.count < img.width * 0.15)
        return null;
    // 优先使用坐标轴左右边框作为 0 与 xMax 的像素位置；找不到边框时退回曲线公共范围
    const bounds = detectPlotBounds(img);
    const curveLeft = Math.max(br.left, or.left);
    const curveRight = Math.min(br.right, or.right);
    let xLeft = curveLeft;
    let xRight = curveRight;
    if (bounds) {
        xLeft = bounds.left;
        xRight = bounds.right;
    }
    if (xRight - xLeft < img.width * 0.15)
        return null;
    const inferred = inferMaxEpoch(ocrText, xLeft, xRight, img, [blueTrack, orangeTrack]);
    let xMax = inferred.xMax;
    // 手动 x_max 只作为辅助：图像已能高置信推断横轴时，忽略与图像明显冲突的覆盖值
    // （例如题目问“前 10 个 epoch”，模型误把 10 当成整张图的横轴终点）。
    if (xMaxOverride &&
        xMaxOverride > 0 &&
        xMaxOverride <= 500 &&
        (!inferred.confident || Math.abs(xMaxOverride - inferred.xMax) <= inferred.xMax * 0.25)) {
        xMax = Math.round(xMaxOverride);
    }
    const orangeHigherAt = [];
    const blueHigherAt = [];
    const checked = [];
    for (let epoch = 0; epoch <= xMax; epoch++) {
        const x = xLeft + (epoch / xMax) * (xRight - xLeft);
        const yb = sampleAt(blueTrack, x);
        const yo = sampleAt(orangeTrack, x);
        if (yb === null || yo === null)
            continue;
        checked.push(epoch);
        // 两条线靠得很近时（<2.5px）可能是线宽/抗锯齿重叠，不强行判高低
        if (Math.abs(yb - yo) < 2.5)
            continue;
        if (yo < yb)
            orangeHigherAt.push(epoch);
        else
            blueHigherAt.push(epoch);
    }
    if (checked.length < Math.min(5, xMax + 1) * 0.5)
        return null;
    const fmt = (arr) => (arr.length ? arr.join(", ") : "无");
    const summary = "蓝色曲线靠上的整数横坐标：" + fmt(blueHigherAt) + "\n" +
        "橙色曲线靠上的整数横坐标：" + fmt(orangeHigherAt) + "\n" +
        "（横轴按 0–" + xMax + " 等距采样，依据两张彩色曲线的像素高低自动判定；可结合坐标轴刻度人工复核）";
    // 如果两条曲线几乎全程重合或只有一两个点，置信度低
    const confidence = checked.length >= Math.max(5, xMax * 0.6) ? "high" : "low";
    return { summary, orangeHigherAt, blueHigherAt, xMax, confidence };
}
exports.compareBlueOrangeChart = compareBlueOrangeChart;
/** 下载图片并做曲线比较；失败返回 null（不影响 OCR 结果） */
async function compareChartFromUrl(url, ocrText, xMaxOverride) {
    try {
        url = String(url || "").trim().replace(/^http:\/\//i, "https://");
        const headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            Accept: "image/*,*/*;q=0.8",
        };
        try {
            const host = new URL(url).hostname.toLowerCase();
            if (/sinaimg\.cn|weibo|\.cdn|img\./.test(host))
                headers.Referer = "https://weibo.com/";
        }
        catch {
            /* ignore */
        }
        const res = await (0, node_fetch_1.default)(url, { headers, timeout: 20000, agent: (0, proxy_1.proxyAgentForUrl)(url, "chart-image") });
        if (!res.ok)
            return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 300 || buf.length > 15 * 1024 * 1024)
            return null;
        return compareBlueOrangeChart(buf, ocrText, xMaxOverride);
    }
    catch {
        return null;
    }
}
exports.compareChartFromUrl = compareChartFromUrl;
