"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractPdfText = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
function errorText(err) {
    return String((err && err.message) || err);
}
/** 统一空白：换行保留语义，制表符/连续空格压成单个空格，避免表格列错位后取不到数 */
function normalize(text) {
    return String(text || "")
        .replace(/\r\n?/g, "\n")
        .replace(/\u0000/g, "")
        .replace(/[ \t\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
/** expect 里任意一项出现即算命中；比对时忽略大小写和空白差异 */
function matchesExpect(text, expect) {
    if (!text || expect.length === 0)
        return false;
    const lower = text.toLowerCase();
    const compact = lower.replace(/\s+/g, "");
    return expect.some((item) => {
        const needle = String(item || "").toLowerCase().trim();
        if (!needle)
            return false;
        return lower.indexOf(needle) >= 0 || compact.indexOf(needle.replace(/\s+/g, "")) >= 0;
    });
}
/** 首轮：pdf-parse（快、无额外配置，但对 CJK 字体容易丢字） */
async function runPdfParse(bytes) {
    // @ts-ignore pdf-parse v2 没有类型声明，导出的是 PDFParse 类
    const { PDFParse } = require("pdf-parse");
    // 传副本：pdf-parse 会把 data 的底层 ArrayBuffer 转移给 worker，原数组会被 detach
    const parser = new PDFParse({ data: new Uint8Array(bytes) });
    try {
        const parsed = await parser.getText();
        const pages = parsed && Array.isArray(parsed.pages) ? parsed.pages.length : 0;
        return { text: normalize(parsed && parsed.text), pages };
    }
    finally {
        try {
            if (parser && typeof parser.destroy === "function")
                await parser.destroy();
        }
        catch {
            /* 释放资源失败不影响结果 */
        }
    }
}
let pdfjsModule = null;
/** 加载 pdfjs-dist：v5 只有 ESM 入口，本项目编译成 CommonJS，用 Function 包一层避免 import() 被降级成 require() */
async function loadPdfjs() {
    if (pdfjsModule)
        return pdfjsModule;
    const dynamicImport = new Function("specifier", "return import(specifier);");
    pdfjsModule = await dynamicImport("pdfjs-dist/legacy/build/pdf.mjs");
    return pdfjsModule;
}
/** CMap / 标准字体资源目录：没有这两个目录，中文和部分英文字体都会被丢掉 */
function pdfjsResourceDirs() {
    const dirs = {};
    try {
        const root = path_1.default.dirname(require.resolve("pdfjs-dist/package.json"));
        const cMapDir = path_1.default.join(root, "cmaps");
        // pdf.js 会校验结尾必须是 "/"，Windows 的 "\" 会被判为 Invalid factory url
        if (fs_1.default.existsSync(cMapDir))
            dirs.cMapUrl = cMapDir + "/";
        const fontDir = path_1.default.join(root, "standard_fonts");
        if (fs_1.default.existsSync(fontDir))
            dirs.standardFontDataUrl = fontDir + "/";
    }
    catch {
        /* 资源目录找不到就退回 pdf.js 默认行为（中文可能丢字，但不至于整篇失败） */
    }
    return dirs;
}
/**
 * 拼接同一页的文本项。
 * 规则：跨行断行；同一行内只有“空隙明显”或“两侧都不是中文”时才补空格。
 * 这样既能保住英文词间空格（Listing expenses），又不会把中文标签拆成“上市 開支”。
 */
function joinTextItems(items) {
    let out = "";
    let prevEndX = null;
    let prevY = null;
    /** 换行只补一次：坐标换行和 hasEOL 经常同时成立，重复补会白白吃掉窗口长度 */
    const newline = () => {
        if (out && !out.endsWith("\n"))
            out += "\n";
    };
    for (const item of items) {
        if (!item || typeof item.str !== "string")
            continue; // marked content 等没有 str 的项
        const transform = Array.isArray(item.transform) ? item.transform : null;
        const x = transform ? Number(transform[4]) : null;
        const y = transform ? Number(transform[5]) : null;
        const prevChar = out ? out.slice(-1) : "";
        if (prevY !== null && y !== null && Math.abs(y - prevY) > 1) {
            newline();
        }
        else if (prevEndX !== null && x !== null) {
            const gap = x - prevEndX;
            const nextChar = item.str.charAt(0);
            const bothCjk = CJK_RE.test(prevChar) && CJK_RE.test(nextChar);
            if (gap > 1 || (gap > 0.1 && !bothCjk))
                out += " ";
        }
        out += item.str;
        prevEndX = typeof item.width === "number" && x !== null ? x + item.width : null;
        prevY = y;
        if (item.hasEOL) {
            newline();
            prevEndX = null;
            prevY = null;
        }
    }
    return out;
}
/** 回退：pdfjs-dist，逐页取文本项并按坐标还原空白 */
async function runPdfjs(bytes) {
    const pdfjs = await loadPdfjs();
    // pdf.js 会把 data 转移给 worker，用独立副本，原数据留给其他引擎
    const data = new Uint8Array(bytes);
    const doc = await pdfjs.getDocument({
        data: data.buffer,
        useSystemFonts: true,
        ...pdfjsResourceDirs(),
    }).promise;
    const pages = [];
    try {
        for (let i = 1; i <= doc.numPages; i++) {
            const page = await doc.getPage(i);
            try {
                const content = await page.getTextContent();
                pages.push(joinTextItems(content.items));
            }
            finally {
                page.cleanup();
            }
        }
    }
    finally {
        try {
            if (typeof doc.destroy === "function")
                await doc.destroy();
        }
        catch {
            /* 释放资源失败不影响结果 */
        }
    }
    return normalize(pages.join("\n\n"));
}
/**
 * 抽取 PDF 正文。
 * 回退条件（任一成立）：pdf-parse 抛错、抽不到文本、平均每页字符数过低、expect 一个都没命中。
 * 回退成功时优先采用命中 expect 或内容更长的那一份——字数更多通常意味着字体映射没丢。
 */
async function extractPdfText(bytes, options) {
    const opts = options || {};
    const expect = (opts.expect || []).map((item) => String(item || "").trim()).filter((item) => item.length > 0);
    const minCharsPerPage = typeof opts.minCharsPerPage === "number" && opts.minCharsPerPage > 0 ? opts.minCharsPerPage : 250;
    const notes = [];
    let primaryText = "";
    let primaryChars = 0;
    let pageCount = 0;
    let matched = false;
    if (opts.skipPrimary) {
        notes.push("已跳过 pdf-parse（skipPrimary）");
    }
    else {
        try {
            const primary = await runPdfParse(bytes);
            primaryText = primary.text;
            primaryChars = primaryText.length;
            pageCount = primary.pages;
            matched = matchesExpect(primaryText, expect);
        }
        catch (err) {
            notes.push("pdf-parse 失败：" + errorText(err));
        }
    }
    const charsPerPage = pageCount > 0 ? primaryChars / pageCount : primaryChars;
    const tooSparse = pageCount >= 2 && charsPerPage < minCharsPerPage;
    const needFallback = !!opts.skipPrimary || !primaryText || tooSparse || (expect.length > 0 && !matched);
    if (!needFallback) {
        return {
            text: primaryText,
            engine: "pdf-parse",
            primaryChars: primaryChars,
            fallbackChars: -1,
            matched: matched,
            notes: notes,
        };
    }
    if (primaryChars === 0) {
        notes.push("pdf-parse 未抽到文本，改用 pdfjs-dist");
    }
    else if (expect.length > 0 && !matched) {
        notes.push("pdf-parse 正文未命中期望内容（" + expect.join(" / ") + "），改用 pdfjs-dist 复核");
    }
    else if (tooSparse) {
        notes.push("pdf-parse 平均每页仅 " + Math.round(charsPerPage) + " 字符，疑似字体映射丢失，改用 pdfjs-dist 复核");
    }
    try {
        const fallbackText = await runPdfjs(bytes);
        const fallbackMatched = matchesExpect(fallbackText, expect);
        notes.push("pdfjs-dist 抽取 " + fallbackText.length + " 字符（pdf-parse " + primaryChars + " 字符）");
        const useFallback = fallbackMatched || fallbackText.length > primaryChars || !primaryText;
        if (useFallback) {
            return {
                text: fallbackText,
                engine: "pdfjs-dist",
                primaryChars: primaryChars,
                fallbackChars: fallbackText.length,
                matched: fallbackMatched,
                notes: notes,
            };
        }
        return {
            text: primaryText,
            engine: "pdf-parse",
            primaryChars: primaryChars,
            fallbackChars: fallbackText.length,
            matched: matched,
            notes: notes,
        };
    }
    catch (err) {
        notes.push("pdfjs-dist 失败：" + errorText(err));
        if (primaryText) {
            return {
                text: primaryText,
                engine: "pdf-parse",
                primaryChars: primaryChars,
                fallbackChars: -1,
                matched: matched,
                notes: notes,
            };
        }
        return {
            text: "",
            engine: "none",
            primaryChars: primaryChars,
            fallbackChars: -1,
            matched: false,
            notes: notes,
        };
    }
}
exports.extractPdfText = extractPdfText;
